import { describe, it, expect, beforeAll } from "vitest";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseChartBars, type DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { backfillSessions, barDateOf, vaultWindowArg } from "@/lib/harvester/universe/backfill";
import { SECTOR_ETFS, industryEtfFor } from "@/lib/harvester/universe/sector-rotation";
import { RESEARCH_SCREEN_BASE } from "@/lib/harvester/universe/finviz-screens";
import { alignmentSeries, type Alignment } from "@/lib/eval/aligned";
import { newHtfTagger } from "@/lib/eval/htf-tagger";
import { spyRegimeByDate } from "@/lib/eval/stp-sim";
import { e3SymbolTrades, layersFor, symbolInputFor } from "@/lib/eval/e3-symbol";
import type { FunnelContext, FunnelTrade } from "@/lib/eval/funnel-sim";
import {
  assertNotRun,
  fillVaultRow,
  parseCandidates,
  preflightCheck,
  resolvePopulation,
  VAULT_FROM,
  VAULT_POPULATIONS,
  VAULT_REFUSAL,
  VAULT_TO,
  vaultExperimentRow,
  vaultMode,
  vaultReportLines,
  vaultRowsFor,
  vaultVerdict,
  type VaultCandidate,
  type VaultScored,
  assertReportFree,
  vaultReportName,
  vaultReportPath,
} from "@/lib/eval/vault";
import { coverageShares, e3BaseTrades, windowSessions } from "@/lib/eval/vault-run";
import { FIXTURE_PROFILES, FIXTURE_SYMBOLS, writeRoot } from "./fixtures/vault/vault-root";

const CAND: VaultCandidate = { id: "E3-5", population: "e3:E3-5", explore_commit: "0c141e0", explore_report: "explore-e3-2026-12-07.md", tries: 11, logged: "2026-12-07" };
const LOG_HEAD = "| # | date | commit | return1d | return3d | return7d | n_features | model | status | top_features | top_source | key_thresholds | threshold_direction | description |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n| 32 | 2026-12-07 | PR 23u | n/a | n/a | n/a | 3 | none | keep | n/a | n/a | n/a | n/a | an older row naming candidate E3-5 (in prose) |\n";

describe("23v candidates file and the population registry", () => {
  it("the committed candidates file parses and resolves (E3-5 only)", () => {
    const cs = parseCandidates(JSON.parse(readFileSync("scripts/vault/candidates-2026-12-14.json", "utf8")));
    expect(cs).toEqual([CAND]);
    expect(resolvePopulation(cs[0].population).name).toBe("e3:E3-5");
  });

  it("an unknown population refuses, naming the known ones", () => {
    expect(() => resolvePopulation("e3:E3-99")).toThrow(/unknown vault population "e3:E3-99".*Nothing was read/);
    expect(() => resolvePopulation("p3k3_all")).toThrow(/unknown vault population/);
    expect([...VAULT_POPULATIONS.keys()]).toEqual([...Array.from({ length: 11 }, (_, k) => `e3:E3-${k + 1}`), "e3:base", "e15:E15b"]);
  });

  it("a malformed file or a repeated id in it refuses", () => {
    expect(() => parseCandidates({ candidates: [] })).toThrow(/no candidates/);
    expect(() => parseCandidates([{ ...CAND, tries: 0 }])).toThrow(/tries/);
    expect(() => parseCandidates([{ ...CAND, explore_commit: "" }])).toThrow(/explore_commit/);
    expect(() => parseCandidates([CAND, CAND])).toThrow(/E3-5 appears twice/);
  });

  it("each E3 population keeps only the headline stop-arm trades passing its test", () => {
    const p = resolvePopulation("e3:E3-5");
    const t = (atr: number, ranks: [number, number, number], arm = "stop") =>
      ({ arm, path: { atrEntry: atr }, htf: { sec_rank_1w: ranks[0], sec_rank_1m: ranks[1], sec_rank_1q: ranks[2] } }) as unknown as FunnelTrade;
    expect(p.keep(t(2, [1, 3, 9]))).toBe(true);
    expect(p.keep(t(2, [1, 4, 9]))).toBe(false);
    expect(p.keep(t(1.2, [1, 3, 9]))).toBe(false);
    expect(p.keep(t(2, [1, 3, 9], "pullback"))).toBe(false);
  });
});

describe("23v guard", () => {
  it("--from / --to (or --candidates) without --vault still refuses; --vault is the vault run; neither is a normal run", () => {
    expect(() => vaultMode(["--from", "2016-12-01", "--to", "2021-11-30"], true)).toThrow(VAULT_REFUSAL);
    expect(() => vaultMode(["--candidates", "x.json"], false)).toThrow(VAULT_REFUSAL);
    expect(vaultMode(["--vault", "--candidates", "x.json"], false)).toBe(true);
    expect(vaultMode(["--years", "5", "--explore", "e3"], false)).toBe(false);
  });

  it("a candidate with a vault row, pending or filled, refuses; other ids and prose mentions don't", () => {
    expect(() => assertNotRun(LOG_HEAD, [CAND])).not.toThrow();
    const row = vaultExperimentRow(CAND, { number: 33, date: "2026-12-15", commit: "abc1234", reportPath: "scripts/output/vault-2026-12-15-E3-5.md" });
    const md = LOG_HEAD + row + "\n";
    expect(vaultRowsFor(md, "E3-5")).toEqual([33]);
    expect(vaultRowsFor(md, "E3-1")).toEqual([]);
    expect(() => assertNotRun(md, [CAND])).toThrow(/already run in the vault.*E3-5 \(row 33\).*Nothing was read/);
    expect(() => assertNotRun(md, [{ ...CAND, id: "E3-1", population: "e3:E3-1" }])).not.toThrow();
    const filled = fillVaultRow(md, "E3-5", "drop", "DROP: 150 trades.");
    expect(filled).toContain("| vault run | drop |");
    expect(filled).toContain("Result: DROP: 150 trades.");
    expect(filled).not.toContain("result pending");
    expect(() => assertNotRun(filled, [CAND])).toThrow(/already run/);
    expect(() => fillVaultRow(filled, "E3-5", "keep", "x")).toThrow(/expected one pending vault row/);
  });

  it("the row is written pending, before the run, with the candidate's tries and exploration", () => {
    const row = vaultExperimentRow(CAND, { number: 33, date: "2026-12-15", commit: "abc1234", reportPath: "r.md" });
    expect(row.split("|").length).toBe(16);
    expect(row).toContain("| vault run | pending |");
    expect(row).toContain("candidate E3-5 (population e3:E3-5; exploration explore-e3-2026-12-07.md at 0c141e0; count of tries 11; logged 2026-12-07)");
    expect(row).toContain(`window ${VAULT_FROM} to ${VAULT_TO}`);
  });
});

const sc = (scanId: string, netR: number, controlNetR: number | null = -0.2): VaultScored => ({ scanId, netR, controlNetR });
const many = (n: number, date: string, r: number) => Array.from({ length: n }, () => sc(date, r));

describe("23v KEEP verdict", () => {
  const mid = "2019-06-03";
  it("200 trades positive and above control in both halves: KEEP; 199: DROP", () => {
    const keep = vaultVerdict([...many(100, "2018-01-02", 0.2), ...many(100, "2020-01-02", 0.1)], mid);
    expect(keep.whole.n).toBe(200);
    expect(keep.keep).toBe(true);
    const short = vaultVerdict([...many(100, "2018-01-02", 0.2), ...many(99, "2020-01-02", 0.1)], mid);
    expect(short.keep).toBe(false);
    expect(short.checks[0]).toEqual({ label: "≥ 200 trades", ok: false });
  });

  it("a half at or below 0, or not above its control, drops", () => {
    expect(vaultVerdict([...many(150, "2018-01-02", 0.5), ...many(150, "2020-01-02", -0.01)], mid).keep).toBe(false);
    const belowControl = [...many(150, "2018-01-02", 0.2), ...Array.from({ length: 150 }, () => sc("2020-01-02", 0.1, 0.3))];
    const v = vaultVerdict(belowControl, mid);
    expect(v.keep).toBe(false);
    expect(v.checks.map((c) => c.ok)).toEqual([true, true, false]);
  });

  it("half 2 starts on the midpoint session; win rate, ≥ 3R share and total R", () => {
    const v = vaultVerdict([sc("2019-05-31", 3), sc(mid, -1), sc("2020-01-02", 1, null)], mid);
    expect([v.half1.n, v.half2.n]).toEqual([1, 2]);
    expect(v.whole.winRate).toBeCloseTo(2 / 3);
    expect(v.whole.share3R).toBeCloseTo(1 / 3);
    expect(v.whole.totalR).toBe(3);
    expect(v.half2.nControl).toBe(1);
  });
});

describe("23v report", () => {
  it("has only the allowed sections: the slices, the verdict, the tries and a survivorship line", () => {
    const v = vaultVerdict([...many(120, "2018-01-02", 0.2), ...many(120, "2020-01-02", 0.1)], "2019-06-03");
    const lines = vaultReportLines([{ candidate: CAND, verdict: v }], { date: "2026-12-15", commit: "abc1234", from: "2016-12-01", to: "2021-11-30", mid: "2019-06-03", survivorship: "fixture survivorship" });
    const headings = lines.filter((l) => l.startsWith("#"));
    expect(headings).toEqual(["# Vault run (2026-12-15, abc1234)", "## Candidate E3-5 (e3:E3-5)"]);
    const rows = lines.filter((l) => l.startsWith("| ") && !l.startsWith("| slice"));
    expect(rows.map((l) => l.split("|")[1].trim())).toEqual(["whole vault", "half 1", "half 2"]);
    expect(lines).toContain("**Verdict: KEEP** (≥ 200 trades: yes; half 1: net > 0 and above control: yes; half 2: net > 0 and above control: yes).");
    expect(lines.some((l) => l.startsWith("Count of tries: 11"))).toBe(true);
    expect(lines).toContain("Survivorship: fixture survivorship");
    const text = lines.join("\n").toLowerCase();
    for (const banned of ["split", "gate", "spy", "csv", "quintile", "descriptive"]) expect(text).not.toContain(banned);
  });
});

describe("23v coverage preflight", () => {
  const five = { bars: 0.98, sectorEtfs: 1, earnings: 0.9, profiles: 0.96 };
  it("passes at or above 95% of the 5-year run's shares", () => {
    const r = preflightCheck({ bars: 0.98 * 0.95, sectorEtfs: 0.97, earnings: 0.9, profiles: 0.96 }, five);
    expect(r.ok).toBe(true);
    expect(r.missing).toEqual([]);
  });
  it("stops below 95%, and when a share is missing, naming each", () => {
    const r = preflightCheck({ bars: 0.98, sectorEtfs: 0.94, earnings: 0.9 * 0.94, profiles: null }, five);
    expect(r.ok).toBe(false);
    expect(r.missing).toHaveLength(3);
    expect(r.missing[0]).toMatch(/sector ETF sessions.*< 95%/);
    expect(r.missing[1]).toMatch(/earnings/);
    expect(r.missing[2]).toMatch(/sector profile: no vault data/);
    expect(preflightCheck(five, { ...five, earnings: null }).ok).toBe(false);
  });
});

// --- fixtures on disk: the same bars under a 5-year-style root and under a vault root ---

const W = { from: VAULT_FROM, to: VAULT_TO };
let tmp = "";
let plainRoot = "";
let vaultRoot = "";
const NOW = new Date("2026-12-14T21:00:00Z");

/**
 * The exploration path, wired as `simulate-aligned --explore e3` wires it (BARS_DIR / ETF_DIR / EARNINGS_DIR under
 * scripts/output, sessions from backfillSessions, the layers from SPY plus every cached ETF), calling the same
 * shared helpers its e3 branch calls.
 */
function explorationE3(root: string, since: string, until: string): FunnelTrade[] {
  const load = (dir: string, f: string): DailyBar[] => parseChartBars(JSON.parse(readFileSync(join(root, dir, f), "utf8")), NOW);
  const spy = load("backfill-bars", "SPY.json");
  const allSessions = [...new Set(spy.map(barDateOf).filter((d): d is string => d != null))].sort();
  const spyCloseOn = new Map(spy.map((b) => [barDateOf(b) ?? "", b.close]));
  const sessions = new Set(backfillSessions(spy, since, until));
  const ctx: FunnelContext = { sessions: allSessions, events: [], regime: spyRegimeByDate(spy), researchBase: RESEARCH_SCREEN_BASE };
  const align = new Map<string, Map<string, Alignment>>([["SPY", alignmentSeries(spy, barDateOf)]]);
  for (const f of readdirSync(join(root, "backfill-etf-bars"))) align.set(f.replace(/\.json$/, ""), alignmentSeries(load("backfill-etf-bars", f), barDateOf));
  const etf = (s: string) => (existsSync(join(root, "backfill-etf-bars", `${s}.json`)) ? load("backfill-etf-bars", `${s}.json`) : null);
  const htf = newHtfTagger((s) => (s === "SPY" ? spy : etf(s)), [...new Set(Object.values(SECTOR_ETFS))]);
  const out: FunnelTrade[] = [];
  for (const symbol of [...FIXTURE_SYMBOLS].sort()) {
    const bars = load("backfill-bars", `${symbol}.json`);
    const ef = join(root, "backfill-earnings", `${symbol}.json`);
    const efJson = existsSync(ef) ? (JSON.parse(readFileSync(ef, "utf8")) as unknown) : null;
    const prof = FIXTURE_PROFILES[symbol];
    const sectorEtf = SECTOR_ETFS[prof.sector] ?? null;
    const industryEtf = industryEtfFor(prof.industry);
    out.push(...e3SymbolTrades({ input: symbolInputFor(symbol, bars, sessions, efJson), layers: layersFor(align, sectorEtf, industryEtf), ctx, sessions, spyCloseOn, secBars: sectorEtf ? etf(sectorEtf) : null, sectorEtf, industryEtf, htf }));
  }
  htf.finish();
  for (const t of out) t.inOldUniverse = null;
  return out;
}

describe("23v vault runner on fixtures (no network)", () => {
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "vault-23v-"));
    plainRoot = join(tmp, "output");
    vaultRoot = join(tmp, "output", "vault");
    writeRoot(plainRoot, W);
    writeRoot(vaultRoot, W);
  });

  it("the vault window plumbing gives the same sessions as the exploration's backfillSessions", () => {
    const vw = vaultWindowArg(["--from", VAULT_FROM, "--to", VAULT_TO])!;
    const spy = parseChartBars(JSON.parse(readFileSync(join(vaultRoot, "backfill-bars", "SPY.json"), "utf8")), NOW);
    const sl = windowSessions(vaultRoot, VAULT_FROM, VAULT_TO, NOW);
    expect(sl).toEqual(backfillSessions(spy, vw.since, vw.until));
    expect(sl[0] >= VAULT_FROM && sl.at(-1)! <= VAULT_TO).toBe(true);
  });

  it("E3-5 (and the whole E3 base) gives identical trades with and without the --vault plumbing", () => {
    const vw = vaultWindowArg(["--from", VAULT_FROM, "--to", VAULT_TO])!;
    const explore = explorationE3(plainRoot, vw.since, vw.until);
    const { trades: vault, used } = e3BaseTrades({ root: vaultRoot, sessionList: windowSessions(vaultRoot, VAULT_FROM, VAULT_TO, NOW), profiles: FIXTURE_PROFILES, events: [], now: NOW });
    expect(used).toBe(FIXTURE_SYMBOLS.length);
    expect(explore.length).toBeGreaterThan(5);
    const keep = resolvePopulation("e3:E3-5").keep;
    expect(vault.filter(keep).length).toBeGreaterThan(0);
    expect(JSON.stringify(vault.filter(keep))).toBe(JSON.stringify(explore.filter(keep)));
    expect(JSON.stringify(vault)).toBe(JSON.stringify(explore));
    expect(vault.every((t) => t.scanId >= VAULT_FROM && t.scanId <= VAULT_TO)).toBe(true);
  });

  it("the sector ranks at D use only bars ≤ D: changing every ETF bar after a cut leaves earlier trades' ranks unchanged", () => {
    const sl = windowSessions(vaultRoot, VAULT_FROM, VAULT_TO, NOW);
    const before = e3BaseTrades({ root: vaultRoot, sessionList: sl, profiles: FIXTURE_PROFILES, events: [], now: NOW }).trades;
    const dates = [...new Set(before.map((t) => t.scanId))].sort();
    const cut = dates[Math.floor(dates.length / 2)];
    const changed = join(tmp, "changed");
    writeRoot(changed, W);
    const etfDir = join(changed, "backfill-etf-bars");
    readdirSync(etfDir).forEach((f, k) => {
      const j = JSON.parse(readFileSync(join(etfDir, f), "utf8"));
      const r = j.chart.result[0];
      const q = r.indicators.quote[0];
      // after the cut, each ETF gets its own steep trend (ETF k: (k − 6) × 2% a session), which reorders the ranks
      const i0 = r.timestamp.findIndex((ts: number) => new Date(ts * 1000).toISOString().slice(0, 10) > cut);
      r.timestamp.forEach((_: number, i: number) => {
        if (i < i0) return;
        for (const key of ["open", "high", "low", "close"]) q[key][i] *= Math.exp((k - 6) * 0.02 * (i - i0 + 1));
      });
      writeFileSync(join(etfDir, f), JSON.stringify(j));
    });
    const after = e3BaseTrades({ root: changed, sessionList: sl, profiles: FIXTURE_PROFILES, events: [], now: NOW }).trades;
    const ranks = (ts: FunnelTrade[]) => ts.filter((t) => t.scanId <= cut).map((t) => [t.symbol, t.scanId, t.htf?.sec_rank_1w, t.htf?.sec_rank_1m, t.htf?.sec_rank_1q]);
    expect(ranks(before).length).toBeGreaterThan(0);
    expect(ranks(after)).toEqual(ranks(before));
    // and the change does reach the later ranks, so the check isn't vacuous
    const later = (ts: FunnelTrade[]) => ts.filter((t) => t.scanId > cut).map((t) => [t.htf?.sec_rank_1w, t.htf?.sec_rank_1m, t.htf?.sec_rank_1q]);
    expect(later(after)).not.toEqual(later(before));
  });

  it("the preflight counts on a root: bars, sector ETF sessions, earnings from the window start, profiles", () => {
    const c = coverageShares(vaultRoot, { AAA: FIXTURE_PROFILES.AAA, BBB: FIXTURE_PROFILES.BBB }, NOW);
    expect(c.symbols).toBe(6);
    expect(c.bars).toBe(1);
    expect(c.sectorEtfs).toBe(1);
    expect(c.earnings).toBeCloseTo(0.5);
    expect(c.profiles).toBeCloseTo(2 / 6);
    expect(coverageShares(join(tmp, "nothing"), {}, NOW).bars).toBeNull();
  });
});

describe("23aa vault report names", () => {
  const E30 = { ...CAND, id: "E3-0" };
  it("one candidate: vault-<date>-<id>.md under the output root", () => {
    expect(vaultReportName([CAND], "2026-12-14")).toBe("vault-2026-12-14-E3-5.md");
    expect(vaultReportPath("scripts/output", [CAND], "2026-12-14")).toBe("scripts/output/vault-2026-12-14-E3-5.md");
  });
  it("two candidates: ids joined by + in file order", () => {
    expect(vaultReportName([E30, CAND], "2026-12-14")).toBe("vault-2026-12-14-E3-0+E3-5.md");
    expect(() => vaultReportName([], "2026-12-14")).toThrow(/at least one candidate/);
  });
  it("an existing report refuses before any data is read and is never overwritten; a free name passes", () => {
    const dir = mkdtempSync(join(tmpdir(), "vault-23aa-"));
    const taken = join(dir, vaultReportName([CAND], "2026-12-14"));
    writeFileSync(taken, "old report");
    expect(() => assertReportFree(taken)).toThrow(/already exists.*never overwritten.*Nothing was read/);
    expect(() => assertReportFree(join(dir, vaultReportName([E30, CAND], "2026-12-14")))).not.toThrow();
    expect(readFileSync(taken, "utf8")).toBe("old report");
  });
  it("the row carries the new report name", () => {
    const path = vaultReportPath("scripts/output", [E30, CAND], "2026-12-14");
    const row = vaultExperimentRow(CAND, { number: 34, date: "2026-12-14", commit: "abc1234", reportPath: path });
    expect(row).toContain("Report: scripts/output/vault-2026-12-14-E3-0+E3-5.md. Result: result pending.");
  });
});
