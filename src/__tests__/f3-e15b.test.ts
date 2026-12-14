import { describe, it, expect, beforeAll } from "vitest";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import type { Regime } from "@/lib/eval/explore-e15";
import { p3kCandidates } from "@/lib/eval/aligned-sim";
import { p3k3Trigger } from "@/lib/eval/aligned-v2-sim";
import { simulateFunnelSymbol, type FunnelContext, type FunnelTrade, type SymbolInput } from "@/lib/eval/funnel-sim";
import { symbolInputFor } from "@/lib/eval/e3-symbol";
import { e3BaseTrades, regimeDates, rootDispersionRegime, windowSessions } from "@/lib/eval/vault-run";
import { parseCandidates, populationTrades, regimeCoverage, resolvePopulation, VAULT_FROM, VAULT_TO } from "@/lib/eval/vault";
import { evaluateF3, f3SymbolTrades, F3_FROM, FORWARD_FROM, forwardLines, fwdMember, fwdSimOptions } from "@/lib/eval/forward-sim";
import { FIXTURE_PROFILES, FIXTURE_SYMBOLS, SECTOR_ETFS_11, walk, writeRoot } from "./fixtures/vault/vault-root";

const NOW = new Date("2027-06-01T21:00:00Z");
const trade = (population: string, scanId: string, netR: number, controlNetR = 0) =>
  ({ population, arm: "stop", scanId, scanStart: new Date(`${scanId}T21:00:00Z`), symbol: "X", dir: 1, type: "butn", netR, grossR: netR, controlNetR, reached3R: false, fillDate: scanId, exitDate: scanId, dollarNet: netR * 200 }) as unknown as FunnelTrade;

// ── F3 on a synthetic symbol ─────────────────────────────────────────────────

const dates = walk(1200, 1, "2025-01-06").map((b) => barDateOf(b)!);
const ctx: FunnelContext = { sessions: dates, events: [], regime: new Map() };
const noLayers = { industry: null, sector: null, market: [null, null, null] };
// BUTN longs are rare on a random walk: 40 synthetic symbols on the same sessions
const stocks = Array.from({ length: 40 }, (_, k) => {
  const bars = walk(1200, 31 + 17 * k, "2025-01-06");
  const input: SymbolInput = symbolInputFor(`S${k}`, bars, new Set(dates.filter((d) => d >= "2026-01-02")), null);
  return { input, cands: p3kCandidates(input, noLayers, ctx, undefined, p3k3Trigger) };
});
// in regime in alternating 40-session blocks, unknown in a third block
const regime: Regime = new Map(dates.map((d, i) => [d, [true, false, null][Math.floor(i / 40) % 3]]));
const runF3 = (reg: Regime) => {
  const rs = stocks.map((s) => f3SymbolTrades(s.input, s.cands, ctx, reg));
  return { trades: rs.flatMap((r) => r.trades), nullRegime: rs.reduce((n, r) => n + r.nullRegime, 0), outRegime: rs.reduce((n, r) => n + r.outRegime, 0) };
};

describe("23ac F3 population", () => {
  const r = runF3(regime);
  const f1 = stocks.flatMap((s) => simulateFunnelSymbol(s.input, s.cands, "fwd_butn_long", "stop", ctx, fwdSimOptions("fwd_butn_long")).trades).filter((t) => t.scanId >= F3_FROM);

  it("is F1's butn longs from 2026-12-15 whose regime is true on D", () => {
    expect(F3_FROM).toBe("2026-12-15");
    expect(fwdMember.fwd_butn_e15b).toBeDefined();
    expect(r.trades.length).toBeGreaterThan(0);
    for (const t of r.trades) {
      expect(t).toMatchObject({ population: "fwd_butn_e15b", type: "butn", dir: 1 });
      expect(t.scanId >= F3_FROM).toBe(true);
      expect(regime.get(t.scanId)).toBe(true);
    }
    // the trades themselves are F1's (same fill, stop and result); only the control differs
    const key = (t: FunnelTrade) => [t.scanId, t.fill, t.stop, t.netR];
    expect(r.trades.map(key)).toEqual(f1.filter((t) => regime.get(t.scanId) === true).map(key));
  });

  it("excludes and counts null-regime and out-of-regime triggers", () => {
    expect(r.nullRegime).toBe(f1.filter((t) => regime.get(t.scanId) === null).length);
    expect(r.outRegime).toBe(f1.filter((t) => regime.get(t.scanId) === false).length);
    expect(r.nullRegime).toBeGreaterThan(0);
    const none = runF3(new Map());
    expect(none.trades).toEqual([]);
    expect(none.nullRegime).toBe(f1.length);
  });

  it("draws controls only from in-regime days: no control when the regime holds only trigger days", () => {
    for (const s of stocks) {
      // this symbol's regime holds only its own trigger days, so it has no eligible control day
      const triggerOnly: Regime = new Map(dates.map((d, i) => [d, s.input.scanned.info[i]?.trigger !== 0]));
      for (const t of f3SymbolTrades(s.input, s.cands, ctx, triggerOnly).trades) expect(t.controlNetR).toBeNull();
    }
    expect(r.trades.some((t) => t.controlNetR !== null)).toBe(true);
  });

  it("evaluates like F1, with the months counted from 2026-12-15", () => {
    const pass = Array.from({ length: 200 }, (_, k) => trade("fwd_butn_e15b", `2027-01-${String(1 + (k % 28)).padStart(2, "0")}`, 0.5, -0.1));
    expect(evaluateF3(pass, "2027-03-14").verdict).toBe("INTERIM");
    expect(evaluateF3(pass, "2027-03-16").verdict).toBe("KEEP");
    expect(evaluateF3(pass.slice(0, 149), "2027-06-01").verdict).toBe("INTERIM");
  });
});

describe("23ac F1 / F2 report unchanged", () => {
  const ts = [trade("fwd_all", "2026-12-02", -1), trade("fwd_stop05", "2026-12-02", -0.5), trade("fwd_butn_long", "2026-12-02", 0.4)];
  const meta = { mode: "forward" as const, date: "2026-12-05", commit: "abc", asOf: "2026-12-04", from: FORWARD_FROM, symbols: 1, sessions: 3, maturedThrough: "2026-12-02" };
  // written by forwardLines on main @ cc3afbf, before F3
  const gold = readFileSync("src/__tests__/fixtures/forward/f1-f2-report.md", "utf8");

  it("is byte-identical to main without F3, and F3 only adds lines", () => {
    expect(forwardLines(ts, meta).join("\n")).toBe(gold);
    const withF3 = forwardLines([...ts, trade("fwd_butn_e15b", "2026-12-02", 1)], { ...meta, f3: { nullRegime: 2, outRegime: 3 } });
    const left = [...withF3];
    for (const line of gold.split("\n")) {
      const i = left.indexOf(line);
      expect(i, line).toBeGreaterThanOrEqual(0);
      left.splice(0, i + 1);
    }
    const text = withF3.join("\n");
    expect(text).toContain("| F3 population: F1 in the E15b regime (fwd_butn_e15b) | 1 | 1.000 |");
    expect(text).toContain("fwd:butn-e15b:vs-control:long INTERIM");
    expect(text).toContain("2 with a null regime, 3 out of the regime");
  });
});

// ── the vault population ─────────────────────────────────────────────────────

describe("23ac e15:E15b in the vault", () => {
  let root = "";
  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "vault-23ac-")), "vault");
    writeRoot(root, { from: VAULT_FROM, to: VAULT_TO });
  });

  it("resolves, and its candidates file names it", () => {
    expect(resolvePopulation("e15:E15b")).toMatchObject({ base: "e3", regime: "E15b" });
    const cs = parseCandidates(JSON.parse(readFileSync("scripts/vault/candidates-2027-01-02.json", "utf8")));
    expect(cs).toEqual([{ id: "E15-B", population: "e15:E15b", explore_commit: "cc3afbf", explore_report: "explore-e15-2026-12-14.md", tries: 3, logged: "2026-12-14" }]);
    expect(() => populationTrades(resolvePopulation("e15:E15b"), [])).toThrow(/needs the E15b regime/);
  });

  it("uses the exploration's regime, keeps the base's trades in it and draws controls inside it", () => {
    const sessionList = windowSessions(root, VAULT_FROM, VAULT_TO, NOW);
    const opts = { root, sessionList, profiles: FIXTURE_PROFILES, events: [], now: NOW };
    const reg = rootDispersionRegime(root, NOW);
    expect([...reg.values()].filter((v) => v === true).length).toBeGreaterThan(0);
    const base = e3BaseTrades(opts).trades;
    const inside = e3BaseTrades({ ...opts, controlRegime: reg }).trades;
    const key = (t: FunnelTrade) => [t.symbol, t.scanId, t.netR];
    expect(inside.map(key)).toEqual(base.map(key));
    const kept = populationTrades(resolvePopulation("e15:E15b"), inside, reg);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every((t) => reg.get(t.scanId) === true)).toBe(true);
    expect(kept.length).toBeLessThan(populationTrades(resolvePopulation("e3:base"), inside).length);
    // controls change when out-of-regime days are removed
    expect(JSON.stringify(inside.map((t) => t.controlNetR))).not.toBe(JSON.stringify(base.map((t) => t.controlNetR)));
    // with no day in the regime there's no control at all
    const none = new Map([...reg.keys()].map((d) => [d, false]));
    expect(e3BaseTrades({ ...opts, controlRegime: none }).trades.every((t) => t.controlNetR === null)).toBe(true);
  });

  it("an SPY file in the ETF cache feeds the regime but leaves the base trades as they were", () => {
    const sessionList = windowSessions(root, VAULT_FROM, VAULT_TO, NOW);
    const opts = { root, sessionList, profiles: FIXTURE_PROFILES, events: [], now: NOW };
    const before = JSON.stringify(e3BaseTrades(opts).trades);
    copyFileSync(join(root, "backfill-bars", "SPY.json"), join(root, "backfill-etf-bars", "SPY.json"));
    expect(JSON.stringify(e3BaseTrades(opts).trades)).toBe(before);
    expect([...regimeDates(root, NOW).keys()].sort()).toEqual(["SPY", ...SECTOR_ETFS_11].sort());
    rmSync(join(root, "backfill-etf-bars", "SPY.json"));
  });
});

describe("23ac regime warm-up preflight", () => {
  const days = (from: string) => {
    const out: string[] = [];
    for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${VAULT_TO}T12:00:00Z`); t += 86_400_000) if (new Date(t).getUTCDay() % 6 !== 0) out.push(new Date(t).toISOString().slice(0, 10));
    return out;
  };
  const full = () => new Map([["SPY", days("2015-11-02")], ...SECTOR_ETFS_11.map((e): [string, string[]] => [e, days(e === "XLC" ? "2018-06-19" : "2015-11-02")])]);

  it("passes from 2015-11, with XLC counted from its listing", () => {
    const r = regimeCoverage(full(), VAULT_TO);
    expect(r.missing).toEqual([]);
    expect(r.lines).toHaveLength(2 + 12);
  });

  it("stops on the old 300-day warm-up, a gap or a missing ETF", () => {
    const late = full().set("SPY", days("2016-02-05"));
    expect(regimeCoverage(late, VAULT_TO).missing[0]).toMatch(/^SPY: bars start 2016-02-05/);
    const gap = full().set("XLK", days("2015-11-02").filter((_, i) => i % 5 !== 1));
    expect(regimeCoverage(gap, VAULT_TO).missing).toEqual([expect.stringMatching(/^XLK: 80/)]);
    expect(regimeCoverage(full().set("XLF", []), VAULT_TO).ok).toBe(false);
  });

});

// ── run-vault.sh ─────────────────────────────────────────────────────────────

describe("23ac run-vault.sh takes the candidates file", () => {
  const run = (args: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "run-vault-"));
    const put = (p: string, text = "") => {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), text);
    };
    for (const f of ["scripts/vault-run.ts", "src/lib/eval/vault.ts", "src/lib/eval/vault-run.ts", "src/lib/eval/e3-symbol.ts", "src/lib/eval/explore-e15.ts", "scripts/vault/candidates-2026-12-14.json", "scripts/vault/candidates-2027-01-02.json", "scripts/output/vault/backfill-bars/SPY.json"]) put(f);
    put("scripts/backfill-research-profiles.ts", "vaultWindowArg");
    mkdirSync(join(dir, "scripts/nas"), { recursive: true });
    copyFileSync("scripts/nas/run-vault.sh", join(dir, "scripts/nas/run-vault.sh"));
    for (const [name, body] of [["docker", 'echo "DOCKER $*"'], ["git", "echo abc1234"], ["pgrep", "exit 1"]]) {
      put(`bin/${name}`, `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(join(dir, "bin", name), 0o755);
    }
    try {
      return execFileSync("bash", [join(dir, "scripts/nas/run-vault.sh"), ...args], { env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}` }, encoding: "utf8" });
    } catch (e) {
      return (e as { stdout: string }).stdout;
    }
  };

  it("passes the named file to the vault run, keeps the default, and stops on a missing file", () => {
    expect(run(["scripts/vault/candidates-2027-01-02.json"])).toContain("simulate-aligned.ts --vault --candidates scripts/vault/candidates-2027-01-02.json");
    const def = run([]);
    expect(def).toContain("simulate-aligned.ts --vault --candidates scripts/vault/candidates-2026-12-14.json");
    expect(def).toContain("--warmup-days 400");
    const bad = run(["scripts/vault/nope.json"]);
    expect(bad).toContain("scripts/vault/nope.json missing");
    expect(bad).not.toContain("DOCKER");
  });
});
