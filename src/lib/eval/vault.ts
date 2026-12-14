/**
 * 23v: the vault runner's rules (PHASE3-PREREG "Research protocol"; docs/WORKFLOW.md 23b, 23v). Pure functions:
 * the candidates file, the population registry, the one-run-per-candidate guard on the experiment log, the
 * coverage preflight, the KEEP verdict and the report. The runner (`vault-run.ts`, `scripts/vault-run.ts`)
 * does the reading. Nothing here reads vault data.
 */
import { existsSync } from "node:fs";
import { isHeadline } from "./stp-sim";
import type { FunnelTrade } from "./funnel-sim";
import { E3_TESTS } from "./explore-e3";

/** The locked vault window (PHASE3-PREREG "Research protocol"); `--vault` runs only this. */
export const VAULT_FROM = "2016-12-01";
export const VAULT_TO = "2021-11-30";
/** The preflight stops when a vault coverage share is below this fraction of the 5-year run's. */
export const PREFLIGHT_MIN = 0.95;
/** The refusal for --from / --to (or --candidates) without --vault: nothing is read. */
export const VAULT_REFUSAL =
  '--from / --to select the locked vault (2016-12 to 2021-11). PHASE3-PREREG "Research protocol": no report, chart or summary of it is opened except in a vault run, `--vault --candidates <file>`, which prints only the candidates in its file. Nothing was read.';
/**
 * simulate-aligned's vault gate, before anything is read: true for a vault run (`--vault`); throws VAULT_REFUSAL for
 * a vault window (`--from` / `--to`) or a candidates file without `--vault`; false otherwise. The window itself is
 * checked by vaultWindowArg.
 */
export function vaultMode(argv: readonly string[], hasWindow: boolean): boolean {
  if (argv.includes("--vault")) return true;
  if (hasWindow || argv.includes("--candidates")) throw new Error(VAULT_REFUSAL);
  return false;
}
/** Vault KEEP: at least this many trades over the whole vault. */
export const VAULT_KEEP_MIN_TRADES = 200;

export interface VaultCandidate {
  id: string;
  population: string;
  explore_commit: string;
  explore_report: string;
  tries: number;
  logged: string;
}

/** The candidates file: `{ "candidates": [ … ] }` or a bare array. Throws on a missing or mistyped field or a repeated id. */
export function parseCandidates(json: unknown): VaultCandidate[] {
  const list = Array.isArray(json) ? json : (json as { candidates?: unknown } | null)?.candidates;
  if (!Array.isArray(list) || list.length === 0) throw new Error("candidates file: no candidates");
  const seen = new Set<string>();
  return list.map((x, k) => {
    const c = x as Record<string, unknown>;
    for (const f of ["id", "population", "explore_commit", "explore_report", "logged"] as const)
      if (typeof c[f] !== "string" || !(c[f] as string).trim()) throw new Error(`candidates file: entry ${k + 1} has no ${f}`);
    if (typeof c.tries !== "number" || !Number.isInteger(c.tries) || c.tries < 1) throw new Error(`candidates file: entry ${k + 1} has no tries (a positive integer)`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.logged as string)) throw new Error(`candidates file: entry ${k + 1} logged must be YYYY-MM-DD`);
    if (!/^[A-Za-z0-9-]+$/.test(c.id as string)) throw new Error(`candidates file: entry ${k + 1} id ${c.id}: letters, digits and hyphens only`);
    if (seen.has(c.id as string)) throw new Error(`candidates file: ${c.id} appears twice`);
    seen.add(c.id as string);
    return { id: c.id, population: c.population, explore_commit: c.explore_commit, explore_report: c.explore_report, tries: c.tries, logged: c.logged } as VaultCandidate;
  });
}

/** One population the vault can run: which base it simulates and which of the base's trades it keeps. */
export interface VaultPopulation {
  name: string;
  /** The base simulation (only E3's for now). */
  base: "e3";
  label: string;
  /** Kept trades: the base's headline trades (stop arm, ATR14 at D ≥ $1.50) passing the test. */
  keep: (t: FunnelTrade) => boolean;
  /** 23ac: a date regime on top of `keep`, tested on the trigger date only; each kept trade keeps its E3 control, as in E15. */
  regime?: "E15b";
}

const e3Headline = (t: FunnelTrade) => t.arm === "stop" && isHeadline(t);

/**
 * The registry: the E3 tests (23k) and, since 23x, the bare E3 base. Base: `e3Base` (BUTN long, 23e base screen,
 * earnings ≤ 5 excluded, size 1.0, exit B), the headline ATR14 ≥ $1.50 cut, each trade's own matched control, as E3 ran.
 */
export const VAULT_POPULATIONS: ReadonlyMap<string, VaultPopulation> = new Map(
  [
    ...E3_TESTS.map((x) => ({ name: `e3:${x.id}`, base: "e3" as const, label: x.label, keep: (t: FunnelTrade) => e3Headline(t) && x.pass(t) })),
    { name: "e3:base", base: "e3" as const, label: "the bare base, no E3 test", keep: e3Headline },
    { name: "e15:E15b", base: "e3" as const, label: "the bare base when sector dispersion is above its own median (E15b)", keep: e3Headline, regime: "E15b" as const },
  ].map((p): [string, VaultPopulation] => [p.name, p]),
);

/** The base trades a population keeps. A regime population needs its regime and throws without it. */
export function populationTrades(p: VaultPopulation, trades: readonly FunnelTrade[], regime?: ReadonlyMap<string, boolean | null>): FunnelTrade[] {
  if (p.regime && !regime) throw new Error(`${p.name}: needs the ${p.regime} regime`);
  return trades.filter((t) => p.keep(t) && (!p.regime || regime!.get(t.scanId) === true));
}

/** Resolves a population name, or throws before any data is read. */
export function resolvePopulation(name: string): VaultPopulation {
  const p = VAULT_POPULATIONS.get(name);
  if (!p) throw new Error(`unknown vault population "${name}" (known: ${[...VAULT_POPULATIONS.keys()].join(", ")}). Nothing was read.`);
  return p;
}

const VAULT_MODEL = "vault run";
const cell = (s: string) => s.replace(/\|/g, "/");
const cellsOf = (line: string) => line.split("|").slice(1, -1).map((c) => c.trim());
const isVaultRowFor = (line: string, id: string) => {
  const c = cellsOf(line);
  return c.length >= 14 && c[7] === VAULT_MODEL && c[13].includes(`candidate ${id} (`);
};

/** The experiment-log row numbers that already hold a vault run of `id` (pending ones included: a candidate is never retried). */
export function vaultRowsFor(md: string, id: string): number[] {
  return md
    .split("\n")
    .filter((l) => /^\|\s*\d+\s*\|/.test(l) && isVaultRowFor(l, id))
    .map((l) => Number(cellsOf(l)[0]));
}

/**
 * 23x: the append-only ledger of vault and bar runs, outside git (`scripts/output/vault/ledger.jsonl`), so a reset
 * of the tracked experiment log (`git checkout -- scripts/backtesting-experiments.md` before a NAS pull) can't
 * reopen a run. One JSON line per run, written before it starts: `{"kind":"vault","id":…}` or
 * `{"kind":"bar","population":…,"report":…}`, with its date and commit. Both guards read the ledger and the log.
 */
export const LEDGER_PATH = "scripts/output/vault/ledger.jsonl";
export type LedgerEntry =
  | { kind: "vault"; id: string; date: string; commit: string }
  | { kind: "bar"; population: string; date: string; commit: string; report: string };
/** The run already done before the ledger existed (23v, row 33); the NAS scripts add it if it's missing. */
export const LEDGER_SEED: LedgerEntry = { kind: "vault", id: "E3-5", date: "2026-12-14", commit: "6c2777f" };

/** The ledger's entries. A missing file is an empty ledger; a line that isn't a vault or bar entry throws (refuse, never skip). */
export function parseLedger(text: string | null): LedgerEntry[] {
  if (text == null) return [];
  return text
    .split("\n")
    .map((l, k) => [l.trim(), k + 1] as const)
    .filter(([l]) => l)
    .map(([l, k]) => {
      let e: Record<string, unknown>;
      try {
        e = JSON.parse(l);
      } catch {
        throw new Error(`vault ledger line ${k} is not JSON. Nothing was read.`);
      }
      const key = e?.kind === "vault" ? "id" : e?.kind === "bar" ? "population" : null;
      if (!key || typeof e[key] !== "string" || !e[key]) throw new Error(`vault ledger line ${k} is not a vault or bar entry. Nothing was read.`);
      return e as unknown as LedgerEntry;
    });
}

export const ledgerLine = (e: LedgerEntry) => JSON.stringify(e) + "\n";

/** Refuses every candidate that already has a vault row in the experiment log or a vault line in the ledger. */
export function assertNotRun(md: string, candidates: readonly VaultCandidate[], ledger: readonly LedgerEntry[] = []): void {
  const done = candidates
    .map((c) => {
      const rows = vaultRowsFor(md, c.id).map((r) => `row ${r}`);
      const led = ledger.filter((e) => e.kind === "vault" && e.id === c.id).map((e) => `ledger ${e.date}`);
      return [c.id, [...rows, ...led]] as const;
    })
    .filter(([, where]) => where.length);
  if (done.length)
    throw new Error(`already run in the vault (one run per candidate, never retried): ${done.map(([id, where]) => `${id} (${where.join(", ")})`).join("; ")}. Nothing was read.`);
}

/** 23x: one bar run per population, never re-run on a later window. Refuses when the log has its bar row or the ledger its bar line. */
export function assertBarNotRun(md: string, population: string, ledger: readonly LedgerEntry[]): void {
  const rows = md
    .split("\n")
    .filter((l) => /^\|\s*\d+\s*\|/.test(l) && cellsOf(l)[7] === `Promotion bar ${population}`)
    .map((l) => `row ${cellsOf(l)[0]}`);
  const led = ledger.filter((e) => e.kind === "bar" && e.population === population).map((e) => `ledger ${e.date}`);
  if (rows.length || led.length)
    throw new Error(`--bar ${population} already ran (${[...rows, ...led].join(", ")}): one bar run per population, never re-run on a later window. Nothing was read.`);
}

export const RESULT_PENDING = "result pending";

/** 23aa: a vault report's file name, `vault-<date>-<ids>.md`, the candidate ids joined by "+" in file order (e.g. `vault-2026-12-14-E3-0.md`). */
export function vaultReportName(candidates: readonly VaultCandidate[], date: string): string {
  if (!candidates.length) throw new Error("a vault report needs at least one candidate");
  return `vault-${date}-${candidates.map((c) => c.id).join("+")}.md`;
}

/** 23aa: the report's path under `root`. */
export function vaultReportPath(root: string, candidates: readonly VaultCandidate[], date: string): string {
  return `${root}/${vaultReportName(candidates, date)}`;
}

/** 23aa: refuses an existing report. Called before any data is read; a report is never overwritten. */
export function assertReportFree(path: string): void {
  if (existsSync(path)) throw new Error(`${path} already exists: a vault report is never overwritten (23aa). Nothing was read.`);
}

/** The row written before the run. */
export function vaultExperimentRow(c: VaultCandidate, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `VAULT RUN (23v), candidate ${c.id} (population ${c.population}; exploration ${c.explore_report} at ${c.explore_commit}; count of tries ${c.tries}; logged ${c.logged}), window ${VAULT_FROM} to ${VAULT_TO}, logged before the run. One run, never retried. Judged by the vault KEEP: at least ${VAULT_KEEP_MIN_TRADES} trades, net expectancy > 0 and above control in both halves. Report: ${meta.reportPath}. Result: ${RESULT_PENDING}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | ${VAULT_MODEL} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}

/** Fills in the result of `id`'s pending vault row: the status and the result text. */
export function fillVaultRow(md: string, id: string, status: "keep" | "drop", result: string): string {
  let hits = 0;
  const out = md.split("\n").map((l) => {
    if (!/^\|\s*\d+\s*\|/.test(l) || !isVaultRowFor(l, id) || !l.includes(`Result: ${RESULT_PENDING}.`)) return l;
    hits++;
    const c = cellsOf(l);
    c[8] = status;
    c[13] = c[13].replace(`Result: ${RESULT_PENDING}.`, `Result: ${cell(result)}`);
    return `| ${c.join(" | ")} |`;
  });
  if (hits !== 1) throw new Error(`experiment log: expected one pending vault row for ${id}, found ${hits}`);
  return out.join("\n");
}

export interface VaultSlice {
  n: number;
  exp: number | null;
  control: number | null;
  nControl: number;
  winRate: number | null;
  share3R: number | null;
  totalR: number;
}

export type VaultScored = Pick<FunnelTrade, "scanId" | "netR" | "controlNetR">;

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function vaultSlice(ts: readonly VaultScored[]): VaultSlice {
  const c = ts.filter((t) => t.controlNetR != null).map((t) => t.controlNetR!);
  return {
    n: ts.length,
    exp: mean(ts.map((t) => t.netR)),
    control: mean(c),
    nControl: c.length,
    winRate: ts.length ? ts.filter((t) => t.netR > 0).length / ts.length : null,
    share3R: ts.length ? ts.filter((t) => t.netR >= 3).length / ts.length : null,
    totalR: ts.reduce((a, t) => a + t.netR, 0),
  };
}

export interface VaultVerdict {
  whole: VaultSlice;
  half1: VaultSlice;
  half2: VaultSlice;
  keep: boolean;
  checks: Array<{ label: string; ok: boolean }>;
}

const posAbove = (s: VaultSlice) => s.exp != null && s.exp > 0 && s.control != null && s.exp > s.control;

/**
 * PHASE3-PREREG vault KEEP: at least 200 trades (over the whole vault), and net expectancy > 0 and above its
 * matched control in each half (split at the vault's midpoint session `mid`: half 2 starts on it).
 */
export function vaultVerdict(ts: readonly VaultScored[], mid: string): VaultVerdict {
  const whole = vaultSlice(ts);
  const half1 = vaultSlice(ts.filter((t) => t.scanId < mid));
  const half2 = vaultSlice(ts.filter((t) => t.scanId >= mid));
  const checks = [
    { label: `≥ ${VAULT_KEEP_MIN_TRADES} trades`, ok: whole.n >= VAULT_KEEP_MIN_TRADES },
    { label: "half 1: net > 0 and above control", ok: posAbove(half1) },
    { label: "half 2: net > 0 and above control", ok: posAbove(half2) },
  ];
  return { whole, half1, half2, keep: checks.every((c) => c.ok), checks };
}

const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (x: number | null) => (x == null ? "–" : `${(100 * x).toFixed(1)}%`);
const row = (name: string, s: VaultSlice) => `| ${name} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${pct(s.winRate)} | ${pct(s.share3R)} | ${f(s.totalR, 1)} |`;

/** The vault report: per candidate only the whole and the two halves, the verdict, the count of tries and a survivorship line. */
export function vaultReportLines(
  results: ReadonlyArray<{ candidate: VaultCandidate; verdict: VaultVerdict }>,
  meta: { date: string; commit: string; from: string; to: string; mid: string; survivorship: string },
): string[] {
  const out = [
    `# Vault run (${meta.date}, ${meta.commit})`,
    "",
    `Triggers ${meta.from} to ${meta.to}; half 2 starts ${meta.mid}. Vault KEEP (PHASE3-PREREG "Research protocol"): at least ${VAULT_KEEP_MIN_TRADES} trades, net expectancy > 0 and above control in both halves. One run per candidate, never retried.`,
    "",
  ];
  for (const { candidate: c, verdict: v } of results) {
    out.push(
      `## Candidate ${c.id} (${c.population})`,
      "",
      "| slice | trades | net exp R | control exp R | win rate | ≥ 3R share | total R |",
      "|---|---|---|---|---|---|---|",
      row("whole vault", v.whole),
      row("half 1", v.half1),
      row("half 2", v.half2),
      "",
      `**Verdict: ${v.keep ? "KEEP" : "DROP"}** (${v.checks.map((k) => `${k.label}: ${k.ok ? "yes" : "no"}`).join("; ")}).`,
      "",
      `Count of tries: ${c.tries} (exploration ${c.explore_report} at ${c.explore_commit}).`,
      "",
      `Survivorship: ${meta.survivorship}`,
      "",
    );
  }
  return out;
}

/** 23ac: the SPY and sector ETF bars a regime population needs, from here on (252-session median plus 21-session returns before 2016-12). */
export const REGIME_WARMUP_FROM = "2015-11-01";
/** Slack for the first bar on or after REGIME_WARMUP_FROM (weekend, holiday). */
export const REGIME_FIRST_BY = "2015-11-06";
/** XLC lists in mid-2018; the regime leaves it out until it has a 21-session return. */
export const REGIME_LATE_ETF = "XLC";

/**
 * 23ac: the warm-up coverage a regime population needs, counts only. SPY must start by REGIME_FIRST_BY and cover
 * 95% of weekdays less holidays (≥ 0.93 of weekdays) from REGIME_WARMUP_FROM to `to`; each sector ETF must start
 * by REGIME_FIRST_BY and have 95% of SPY's sessions since. XLC is counted from its own first bar.
 */
export function regimeCoverage(dates: ReadonlyMap<string, readonly string[]>, to: string): { ok: boolean; lines: string[]; missing: string[] } {
  const spy = (dates.get("SPY") ?? []).filter((d) => d >= REGIME_WARMUP_FROM && d <= to);
  const lines = ["| regime warm-up | first bar | share since 2015-11 |", "|---|---|---|"];
  const missing: string[] = [];
  for (const [sym, all] of dates) {
    const own = all.filter((d) => d >= REGIME_WARMUP_FROM && d <= to);
    const first = all.length ? [...all].sort()[0] : null;
    let of: number;
    if (sym === "SPY") {
      let weekdays = 0;
      for (let t = Date.parse(`${REGIME_WARMUP_FROM}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`); t += 86_400_000) if (new Date(t).getUTCDay() % 6 !== 0) weekdays++;
      of = weekdays;
    } else of = spy.filter((d) => sym !== REGIME_LATE_ETF || (first != null && d >= first)).length;
    const have = sym === "SPY" ? own.length : new Set(own).size;
    const share = of ? have / of : 0;
    lines.push(`| ${sym} | ${first ?? "none"} | ${pct(share)} |`);
    const late = sym !== REGIME_LATE_ETF && (first == null || first > REGIME_FIRST_BY);
    const need = sym === "SPY" ? 0.93 : PREFLIGHT_MIN;
    if (late) missing.push(`${sym}: bars start ${first ?? "never"}, need ${REGIME_FIRST_BY} or earlier`);
    else if (share < need) missing.push(`${sym}: ${pct(share)} of sessions since 2015-11 (need ${pct(need)})`);
  }
  return { ok: missing.length === 0, lines, missing };
}

/** The share of a coverage count: `have` of `of`, or null when there is nothing to cover. */
export interface CoverageShares {
  /** Research-universe symbols with a chart bar file. */
  bars: number | null;
  /** Window sessions with a bar, averaged over the 11 sector ETFs (sec_rank_*). */
  sectorEtfs: number | null;
  /** Symbols with bars whose EDGAR earnings file covers the window start (F1 excludes earnings ≤ 5). */
  earnings: number | null;
  /** Symbols with bars that have a sector (live universe, then the 23o profile cache). */
  profiles: number | null;
}

export const COVERAGE_LABELS: Record<keyof CoverageShares, string> = {
  bars: "research symbols with chart bars",
  sectorEtfs: "sector ETF sessions with bars (11 ETFs)",
  earnings: "symbols with EDGAR earnings from the window start",
  profiles: "symbols with a sector profile",
};

/** The preflight: counts only. Stops (ok false) when any vault share is below 95% of the 5-year run's, or is missing. */
export function preflightCheck(vault: CoverageShares, five: CoverageShares): { ok: boolean; lines: string[]; missing: string[] } {
  const lines = ["| coverage | vault | 5-year | vault ÷ 5-year |", "|---|---|---|---|"];
  const missing: string[] = [];
  for (const k of Object.keys(COVERAGE_LABELS) as Array<keyof CoverageShares>) {
    const v = vault[k];
    const r = five[k];
    const ratio = v != null && r != null && r > 0 ? v / r : null;
    lines.push(`| ${COVERAGE_LABELS[k]} | ${pct(v)} | ${pct(r)} | ${ratio == null ? "–" : ratio.toFixed(3)} |`);
    if (v == null || r == null) missing.push(`${COVERAGE_LABELS[k]}: ${v == null ? "no vault data" : "no 5-year reference"}`);
    else if (r > 0 && v < PREFLIGHT_MIN * r) missing.push(`${COVERAGE_LABELS[k]}: vault ${pct(v)} < 95% of the 5-year ${pct(r)}`);
  }
  return { ok: missing.length === 0, lines, missing };
}

