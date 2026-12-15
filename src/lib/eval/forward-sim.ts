/**
 * 22z: forward tests F1 and F2 (docs/PHASE3-PREREG.md "Forward tests F1 and F2", Chris 2026-11-30).
 * Defined after the 5-year backfill was read, so they're judged only on triggers dated from
 * FORWARD_FROM on, from the live harvest's bar store. Pure.
 *
 * F1 `fwd:butn:vs-control:long`: every butn long (v2058), no Finviz / alignment / move / R/R /
 *   optimal-entry gate; excluded: earnings within 5 sessions (and the one-position-open skip).
 * F2 `fwd:stop05:paired`: the same trades as `p3k3_all` (every P3-0k3 STP trigger, both
 *   directions, the F1 rules otherwise) with the initial stop 0.5 × ATR14(D) further from the entry;
 *   shares follow from the fixed dollar risk, so the dollar risk is unchanged. Paired by trade.
 *
 * F3 `fwd:butn-e15b:vs-control:long` (23ac, pre-registered 2026-12-14): F1's trades kept only when the
 *   E15b regime (`dispersionRegime`) is true at D, from F3_FROM on; each kept trade keeps F1's matched control,
 *   with no regime test on the control's date (E15's definition). A trigger with a null regime is counted and excluded. Verdict rules as F1.
 *
 * No held-out split: every forward trade is out of sample. A verdict needs ≥ 150 trades (F1) or
 * pairs (F2) and ≥ 3 calendar months since FORWARD_FROM; before that the look is INTERIM and can't
 * KEEP. KEEP also needs the metric positive in each half of the forward trades split by trigger date.
 */
import { atrSeries, EXIT_B_CAP, groupMetrics, type Dir } from "./stp-sim";
import { pairKey, simulateFunnelSymbol, type Candidate, type FunnelContext, type FunnelTrade, type Population, type SymbolInput } from "./funnel-sim";
import type { Regime } from "./explore-e15";
import { changeOfCharacterAt, E9_PERF_1M, E9_PERF_1W, perfAt, perfPass } from "./explore-e9";
import { zigzag } from "@/lib/harvester/universe/swings";

export const FORWARD_FROM = "2026-12-01";
/** 23ac: F3 triggers count from here (pre-registered 2026-12-14, before any F3 data existed). */
export const F3_FROM = "2026-12-15";
export const FORWARD_MIN_N = 150;
export const FORWARD_MIN_MONTHS = 3;
export const STOP05_ATR = 0.5;

export const FWD_POPS = ["fwd_butn_long", "fwd_all", "fwd_stop05", "fwd_butn_e15b"] as const satisfies readonly Population[];
export type FwdPopulation = (typeof FWD_POPS)[number];

/** F1 rules: no gates; earnings within 5 sessions excluded (unknown earnings is not excluded). */
const f1Rules = (c: Candidate) => c.earnings5 !== true;

export const fwdMember: Record<FwdPopulation, (c: Candidate) => boolean> = {
  fwd_butn_long: (c) => f1Rules(c) && c.setup.type === "butn" && c.dir === 1,
  fwd_all: (c) => f1Rules(c),
  fwd_stop05: (c) => f1Rules(c),
  fwd_butn_e15b: (c) => f1Rules(c) && c.setup.type === "butn" && c.dir === 1,
};

/** F2 variant candidates carry exit B's original per-share risk, which sets the 3R trail trigger. */
export type Stop05Candidate<C extends Candidate = Candidate> = C & { trailRisk: number };

/**
 * simulateFunnelSymbol options: membership and a fixed size 1.0 (R is the measure; one dollar risk
 * for every trade and both F2 arms). F2's variant keeps exit B's trail trigger price: 3 × the
 * original (narrower) risk from the entry (PHASE3-PREREG clarification, 2026-11-30).
 */
export function fwdSimOptions(p: FwdPopulation) {
  // F1 / F2 are pre-registered: they keep the frozen b835d8b event rule (v1) on the trades and their
  // controls, whatever exit B's default becomes (23p)
  return {
    member: fwdMember[p],
    size: () => 1,
    exit: (c: Candidate) => ({ eventRule: "v1" as const, ...(p === "fwd_stop05" ? { trailRisk: (c as Stop05Candidate).trailRisk } : {}) }),
    controlExit: { eventRule: "v1" as const },
  };
}

/**
 * 23ad: the descriptive E9 tags of a forward trade at its trigger date D (log only, no test, no verdict):
 * E9-2 (change of character) and E9-7 (Perf 1W / 1M) from explore-e9.ts, on the same k = 2 zigzag with
 * ATR14 that the E9 exploration uses. Each reads bars ≤ D only; null where the history is too short.
 */
export function fwdE9Tag(input: SymbolInput): (c: Candidate) => Partial<FunnelTrade> {
  const pivots = zigzag(input.bars, 2, atrSeries(input.bars));
  return (c) => {
    const d = c.setup.i;
    const p1w = perfAt(input.bars, d, E9_PERF_1W.sessions);
    const p1m = perfAt(input.bars, d, E9_PERF_1M.sessions);
    return { fwdE9: { e9_2: changeOfCharacterAt(input.bars, pivots, d), e9_7: perfPass(p1w, p1m) } };
  };
}

/**
 * 23ac F3 for one symbol: F1's simulation (same candidates, fill, fudge, size 1.0, v1 event rule, one position
 * per ticker), then the trades dated ≥ F3_FROM kept when the regime is true on D. The trades and their matched
 * controls are F1's: as in E15, the control's own date has no regime test. Null-regime and out-of-regime
 * triggers are counted and excluded.
 */
export function f3SymbolTrades(input: SymbolInput, cands: readonly Candidate[], ctx: FunnelContext, regime: Regime, extraTag?: (c: Candidate) => Partial<FunnelTrade>): { trades: FunnelTrade[]; nullRegime: number; outRegime: number } {
  const e9 = fwdE9Tag(input);
  const all = simulateFunnelSymbol(input, cands, "fwd_butn_e15b", "stop", ctx, { ...fwdSimOptions("fwd_butn_e15b"), tag: extraTag ? (c) => ({ ...e9(c), ...extraTag(c) }) : e9 }).trades; // 23ah: extraTag adds the options-flow tags
  const window = all.filter((t) => t.scanId >= F3_FROM);
  return {
    trades: window.filter((t) => regime.get(t.scanId) === true),
    nullRegime: window.filter((t) => regime.get(t.scanId) == null).length,
    outRegime: window.filter((t) => regime.get(t.scanId) === false).length,
  };
}

/**
 * F2's variant: each candidate's initial stop moved 0.5 × ATR14(D) further from the entry (entry,
 * fudge and everything else unchanged), with the original per-share risk kept for the trail trigger.
 */
export function stop05Candidates<C extends Candidate>(cands: readonly C[], atr: ReadonlyArray<number | null>): Array<Stop05Candidate<C>> {
  const out: Array<Stop05Candidate<C>> = [];
  for (const c of cands) {
    const a = atr[c.setup.i];
    if (a == null || !(a > 0)) continue; // no ATR at D: no variant (and no pair)
    out.push({ ...c, trailRisk: c.dir * (c.setup.entry - c.setup.stop), setup: { ...c.setup, stop: c.setup.stop - c.dir * STOP05_ATR * a } });
  }
  return out;
}

/** Exit B's time cap (EXIT_B_CAP, 60 sessions): a forward trigger counts once this many sessions have passed (PHASE3-PREREG, matured trades only). */
export const MATURE_SESSIONS = EXIT_B_CAP;

/**
 * The last trigger date that has matured on a look whose last bar is `asOf`: the session
 * MATURE_SESSIONS before it in `sessions` (sorted). null when the look has fewer sessions than that.
 */
export function maturedThrough(sessions: readonly string[], asOf: string): string | null {
  let k = sessions.length - 1;
  while (k >= 0 && sessions[k] > asOf) k--;
  return k - MATURE_SESSIONS >= 0 ? sessions[k - MATURE_SESSIONS] : null;
}

/** Split forward trades into matured (trigger ≤ maturedThrough) and maturing. */
export function splitMatured<T extends { scanId: string }>(trades: readonly T[], through: string | null): { matured: T[]; maturing: T[] } {
  const matured: T[] = [];
  const maturing: T[] = [];
  for (const t of trades) (through != null && t.scanId <= through ? matured : maturing).push(t);
  return { matured, maturing };
}

export const EARNINGS_MIN_COVERAGE = 0.8;

/**
 * Earnings coverage for a forward look: EDGAR dates come from 8-K filings, so a release appears only
 * once it's filed. Files built before the look's last session can miss a release near its end (the
 * trade isn't excluded and doesn't get the earnings exit). Warn on stale files or low coverage.
 */
/**
 * An earnings file's coverage end: when its filings were actually fetched (`filingsFetchedAt`,
 * YYYY-MM-DD), not `builtAt`, which a rerun served from the raw cache stamps with the run time.
 * A file without the field (written before this) is unknown: null.
 */
export function earningsFileCoverageEnd(json: unknown): string | null {
  const v = (json as { filingsFetchedAt?: unknown } | null)?.filingsFetchedAt;
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
}

export function earningsCoverageNote(c: { symbols: number; withFile: number; oldestFetched: string | null; unknownFetched?: number }, asOf: string): { line: string; warn: boolean; coverageEnd: string | null } {
  const share = c.symbols ? c.withFile / c.symbols : 0;
  // The coverage end: the oldest filings fetch among the files (no release filed after it is known for that symbol);
  // any file with an unknown fetch time makes it unknown
  const coverageEnd = c.unknownFetched ? null : c.oldestFetched;
  const stale = coverageEnd == null || coverageEnd < asOf;
  const low = share < EARNINGS_MIN_COVERAGE;
  const line =
    `Earnings coverage end: ${coverageEnd ?? "unknown"} (the oldest time the EDGAR filings were fetched${c.unknownFetched ? `; ${c.unknownFetched} files have no fetch time: rebuilt before 22z` : ""}); last bar ${asOf}. ${c.withFile}/${c.symbols} forward symbols (${(share * 100).toFixed(0)}%) have an earnings file.` +
    (stale ? ` WARNING: the coverage end is older than the last bar (or unknown), so earnings filed since are missing: those triggers aren't excluded and lack the earnings exit. Rerun backfill-earnings --refresh first.` : "") +
    (low ? ` WARNING: under ${(EARNINGS_MIN_COVERAGE * 100).toFixed(0)}% coverage: symbols without a file are never excluded for earnings (unknown is kept).` : "");
  return { line, warn: stale || low, coverageEnd };
}

/** Calendar months from FORWARD_FROM to `asOf` (YYYY-MM-DD), as a fraction. */
export function forwardMonths(asOf: string, from = FORWARD_FROM): number {
  const a = new Date(`${from}T12:00:00Z`);
  const b = new Date(`${asOf}T12:00:00Z`);
  const whole = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  return Math.max(0, whole + (b.getUTCDate() - a.getUTCDate()) / 31);
}

/** Split by trigger date (scanId), the older half first; an odd middle trade goes to the first half. */
export function halves<T extends { scanId: string }>(xs: readonly T[]): [T[], T[]] {
  const s = [...xs].sort((a, b) => a.scanId.localeCompare(b.scanId));
  const cut = Math.ceil(s.length / 2);
  return [s.slice(0, cut), s.slice(cut)];
}

export type ForwardVerdict = "KEEP" | "DROP" | "INTERIM";

export interface ForwardResult {
  id: string;
  label: string;
  n: number;
  months: number;
  verdict: ForwardVerdict;
  reason: string;
  /** F1: net exp R and control exp R; F2: mean paired difference. Whole window, then each half. */
  whole: { value: number | null; control: number | null };
  half1: { value: number | null; control: number | null; n: number };
  half2: { value: number | null; control: number | null; n: number };
  /** F2 only: mean paired difference for longs and shorts. */
  long?: { value: number | null; n: number };
  short?: { value: number | null; n: number };
}

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const pos = (v: number | null) => v != null && v > 0;
const beats = (v: number | null, c: number | null) => v != null && c != null && v > 0 && v > c;

/** F1 / F3: a population vs its after-trigger matched control, with the window's months counted from `from`. */
function evaluateVsControl(trades: readonly FunnelTrade[], asOf: string, population: FwdPopulation, id: string, label: string, from: string): ForwardResult {
  const ts = trades.filter((t) => t.population === population && t.arm === "stop");
  const m = (xs: readonly FunnelTrade[]) => {
    const g = groupMetrics(xs);
    return { value: g.expectancy, control: g.controlExpectancy, n: g.trades };
  };
  const [h1, h2] = halves(ts);
  const whole = m(ts);
  const a = m(h1);
  const b = m(h2);
  const months = forwardMonths(asOf, from);
  const base = { id, label, n: whole.n, months, whole, half1: a, half2: b };
  if (whole.n < FORWARD_MIN_N || months < FORWARD_MIN_MONTHS)
    return { ...base, verdict: "INTERIM", reason: `interim: ${whole.n} trades (need ${FORWARD_MIN_N}) over ${months.toFixed(1)} months (need ${FORWARD_MIN_MONTHS}); can't KEEP` };
  const ok = beats(whole.value, whole.control) && beats(a.value, a.control) && beats(b.value, b.control);
  return { ...base, verdict: ok ? "KEEP" : "DROP", reason: ok ? "net exp > 0 and above its control in the whole window and both halves" : "net exp not > 0 and above its control in the whole window and both halves" };
}

/** F1: fwd_butn_long vs its after-trigger matched control. */
export function evaluateF1(trades: readonly FunnelTrade[], asOf: string): ForwardResult {
  return evaluateVsControl(trades, asOf, "fwd_butn_long", "fwd:butn:vs-control:long", "F1: butn long (no gates; earnings ≤ 5 excluded) vs its after-trigger matched control", FORWARD_FROM);
}

/** F3: F1 inside the E15b regime vs F1's after-trigger matched control, months from F3_FROM. */
export function evaluateF3(trades: readonly FunnelTrade[], asOf: string): ForwardResult {
  return evaluateVsControl(trades, asOf, "fwd_butn_e15b", "fwd:butn-e15b:vs-control:long", "F3: F1 when sector dispersion is above its own median (E15b) vs its after-trigger matched control", F3_FROM);
}

/** F2 pairs: R of the stop-0.5-ATR variant minus R of the same trade under exit B as run. */
export function stop05Pairs(trades: readonly FunnelTrade[]): Array<{ scanId: string; dir: Dir; diff: number }> {
  const base = new Map<string, FunnelTrade>();
  for (const t of trades) if (t.population === "fwd_all" && t.arm === "stop") base.set(pairKey(t), t);
  const out: Array<{ scanId: string; dir: Dir; diff: number }> = [];
  for (const t of trades) {
    if (t.population !== "fwd_stop05" || t.arm !== "stop") continue;
    const b = base.get(pairKey(t));
    if (b) out.push({ scanId: t.scanId, dir: t.dir, diff: t.netR - b.netR });
  }
  return out;
}

/** F2: the paired mean in the whole window, both halves, and longs and shorts separately. */
export function evaluateF2(trades: readonly FunnelTrade[], asOf: string): ForwardResult {
  const pairs = stop05Pairs(trades);
  const [h1, h2] = halves(pairs);
  const L = pairs.filter((p) => p.dir === 1);
  const S = pairs.filter((p) => p.dir === -1);
  const v = (xs: readonly { diff: number }[]) => mean(xs.map((x) => x.diff));
  const months = forwardMonths(asOf);
  const base = {
    id: "fwd:stop05:paired",
    label: "F2: stop 0.5 × ATR14 further out (same dollar risk) minus exit B as run, paired by trade",
    n: pairs.length,
    months,
    whole: { value: v(pairs), control: null },
    half1: { value: v(h1), control: null, n: h1.length },
    half2: { value: v(h2), control: null, n: h2.length },
    long: { value: v(L), n: L.length },
    short: { value: v(S), n: S.length },
  };
  if (pairs.length < FORWARD_MIN_N || months < FORWARD_MIN_MONTHS)
    return { ...base, verdict: "INTERIM", reason: `interim: ${pairs.length} pairs (need ${FORWARD_MIN_N}) over ${months.toFixed(1)} months (need ${FORWARD_MIN_MONTHS}); can't KEEP` };
  const ok = pos(base.whole.value) && pos(base.half1.value) && pos(base.half2.value) && pos(base.long.value) && pos(base.short.value);
  return { ...base, verdict: ok ? "KEEP" : "DROP", reason: ok ? "paired mean > 0 in the whole window, both halves, longs and shorts" : "paired mean not > 0 in all of: whole window, both halves, longs, shorts" };
}

const r3 = (v: number | null | undefined) => (v == null ? "n/a" : v.toFixed(3));
const pct = (v: number | null) => (v == null ? "n/a" : `${(v * 100).toFixed(1)}%`);

/** 23ad: one population's E9 tags, each as true / false / null (descriptive, not a test). */
function e9TagTable(title: string, population: FwdPopulation, trades: readonly FunnelTrade[]): string[] {
  const ts = trades.filter((t) => t.population === population && t.arm === "stop");
  const out = [`${title}, descriptive, not a test; no verdict:`, "", "| tag | value | trades | net exp R | control exp R | win rate |", "|---|---|---|---|---|---|"];
  for (const tag of ["e9_2", "e9_7"] as const)
    for (const v of [true, false, null]) {
      const g = groupMetrics(ts.filter((t) => (t.fwdE9?.[tag] ?? null) === v));
      out.push(`| ${tag} | ${v === null ? "null" : String(v)} | ${g.trades} | ${r3(g.expectancy)} | ${r3(g.controlExpectancy)} | ${pct(g.winRate)} |`);
    }
  out.push("");
  return out;
}

/** 23ah: one population's opt_flow_5d split (0 / >= 1 / null), descriptive, not a test. */
function optFlowTable(title: string, population: FwdPopulation, trades: readonly FunnelTrade[]): string[] {
  const ts = trades.filter((t) => t.population === population && t.arm === "stop");
  const out = [`${title}, descriptive, not a test; no verdict:`, "", "| opt_flow_5d | trades | net exp R | control exp R | win rate |", "|---|---|---|---|---|"];
  const groups: Array<[string, (v: number | null) => boolean]> = [["0", (v) => v === 0], [">= 1", (v) => v != null && v >= 1], ["null", (v) => v == null]];
  for (const [label, test] of groups) {
    const g = groupMetrics(ts.filter((t) => test(t.fwdOpt?.opt_flow_5d ?? null)));
    out.push(`| ${label} | ${g.trades} | ${r3(g.expectancy)} | ${r3(g.controlExpectancy)} | ${pct(g.winRate)} |`);
  }
  out.push("");
  return out;
}

/** The forward report (mode "forward") or the one descriptive F2 run on the frozen backfill (mode "backfill"). */
export function forwardLines(
  allTrades: readonly FunnelTrade[],
  meta: { mode: "forward" | "backfill"; date: string; commit: string; asOf: string; from: string; symbols: number; sessions: number; maturedThrough?: string | null; earningsLine?: string; f3?: { nullRegime: number; outRegime: number }; optFlowNote?: string },
): string[] {
  // Forward looks count matured trades only; the backfill run (descriptive) counts all
  const fwdMode = meta.mode === "forward";
  const { matured, maturing } = fwdMode ? splitMatured(allTrades, meta.maturedThrough ?? null) : { matured: [...allTrades], maturing: [] as FunnelTrade[] };
  const trades = matured;
  const pick = (p: FwdPopulation) => trades.filter((t) => t.population === p && t.arm === "stop");
  const row = (label: string, ts: readonly FunnelTrade[]) => {
    const g = groupMetrics(ts);
    return `| ${label} | ${g.trades} | ${r3(g.expectancy)} | ${pct(g.winRate)} | ${pct(g.reached3RRate)} | ${g.controls} | ${r3(g.controlExpectancy)} |`;
  };
  const head = ["| group | trades | net exp R | win | reached 3R | controls | control exp R |", "|---|---|---|---|---|---|---|"];
  const pairs = stop05Pairs(trades);
  const pairRow = (label: string, ps: ReadonlyArray<{ diff: number }>) => `| ${label} | ${ps.length} | ${r3(mean(ps.map((p) => p.diff)))} | ${pct(ps.length ? ps.filter((p) => p.diff > 0).length / ps.length : null)} |`;
  const fwd = meta.mode === "forward";
  const out: string[] = [
    fwd
      ? `# Forward tests F1 / F2: triggers from ${meta.from} to ${meta.asOf}, ${meta.date} (${meta.commit})`
      : `# F2 on the frozen 5-year backfill (DESCRIPTIVE, no verdict), ${meta.date} (${meta.commit})`,
    "",
    fwd
      ? "Pre-registered in PHASE3-PREREG \"Forward tests F1 and F2\" (Chris, 2026-11-30). Bars from the live harvest's bar store; every trade is out of sample (no held-out split). Until ≥ 150 trades / pairs and ≥ 3 months since 2026-12-01 every look is INTERIM and can't KEEP."
      : "PHASE3-PREREG allows the F2 variant to be run once on the frozen 5-year backfill as a descriptive check. It was defined after reading that backfill, so this can't produce a KEEP. The verdict comes only from the forward window.",
    "",
    `${meta.symbols} symbols, ${meta.sessions} sessions. Stop entry, exit B with the event and earnings rules, P3-0k3 fill and fudge rules, fixed size 1.0 (R is the measure). Controls: after-trigger matched (seed 20261125). F2's variant keeps exit B's 3R trail trigger price (3 × the original risk).`,
    "",
    ...(fwdMode
      ? [
          `Matured trades only: triggers dated ${meta.maturedThrough ?? "(none yet)"} or earlier, at least ${MATURE_SESSIONS} sessions (the exit-B cap) before the last bar ${meta.asOf}. Maturing, not counted: ${maturing.filter((t) => t.population === "fwd_butn_long").length} F1, ${maturing.filter((t) => t.population === "fwd_all").length} exit-B and ${maturing.filter((t) => t.population === "fwd_stop05").length} variant trades.`,
          "",
        ]
      : []),
    ...(meta.earningsLine ? [meta.earningsLine, ""] : []),
    ...head,
    ...(fwd ? [row("F1 population: butn long (fwd_butn_long)", pick("fwd_butn_long"))] : []),
    row("all P3-0k3 triggers, exit B as run (fwd_all)", pick("fwd_all")),
    row("all P3-0k3 triggers, stop 0.5 ATR wider (fwd_stop05)", pick("fwd_stop05")),
    row("fwd_all, long", pick("fwd_all").filter((t) => t.dir === 1)),
    row("fwd_all, short", pick("fwd_all").filter((t) => t.dir === -1)),
    "",
    "| F2 pairs (variant R − exit B R) | pairs | mean diff R | variant better |",
    "|---|---|---|---|",
    pairRow("all", pairs),
    pairRow("long", pairs.filter((p) => p.dir === 1)),
    pairRow("short", pairs.filter((p) => p.dir === -1)),
    ...halves(pairs).map((h, k) => pairRow(k === 0 ? "first half (older triggers)" : "second half (newer triggers)", h)),
    "",
    `Unpaired: ${pick("fwd_all").length - pairs.length} exit-B trades and ${pick("fwd_stop05").length - pairs.length} variant trades have no partner (the one-position-open skip differs when the wider stop holds a trade longer, a variant share count rounds to 0, or ATR14(D) is missing). Pairs match on symbol, trigger date, direction and trigger type.`,
    "",
  ];
  // 23ac: F3 lines are only added (never rewrite an F1 / F2 line), and only when the run computed F3
  const f3 = fwd ? meta.f3 : undefined;
  if (f3) {
    const f3Row = row("F3 population: F1 in the E15b regime (fwd_butn_e15b)", pick("fwd_butn_e15b"));
    out.splice(out.indexOf(head[1]) + 1, 0, f3Row);
  }
  if (fwd) {
    const res = [evaluateF1(trades, meta.asOf), evaluateF2(trades, meta.asOf)];
    out.push(
      `**Forward verdicts (${res.map((r) => `${r.id} ${r.verdict}`).join(", ")}).**`,
      "",
      "| test | verdict | n | months | whole | whole control | half 1 | half 2 | long | short | reason |",
      "|---|---|---|---|---|---|---|---|---|---|---|",
      ...res.map(
        (r) =>
          `| ${r.label} | ${r.verdict} | ${r.n} | ${r.months.toFixed(1)} | ${r3(r.whole.value)} | ${r3(r.whole.control)} | ${r3(r.half1.value)} (n ${r.half1.n}) | ${r3(r.half2.value)} (n ${r.half2.n}) | ${r.long ? `${r3(r.long.value)} (n ${r.long.n})` : "–"} | ${r.short ? `${r3(r.short.value)} (n ${r.short.n})` : "–"} | ${r.reason} |`,
      ),
      "",
    );
  }
  if (f3) {
    const r = evaluateF3(trades, meta.asOf);
    out.push(
      `**F3 (PHASE3-PREREG "Forward test F3"): ${r.id} ${r.verdict}.** Triggers from ${F3_FROM}; controls are F1's, with no regime test on the control's date. Excluded F1 triggers in that window (matured or not): ${f3.nullRegime} with a null regime, ${f3.outRegime} out of the regime. Maturing, not counted: ${maturing.filter((t) => t.population === "fwd_butn_e15b").length}.`,
      "",
      "| test | verdict | n | months | whole | whole control | half 1 | half 2 | reason |",
      "|---|---|---|---|---|---|---|---|---|",
      `| ${r.label} | ${r.verdict} | ${r.n} | ${r.months.toFixed(1)} | ${r3(r.whole.value)} | ${r3(r.whole.control)} | ${r3(r.half1.value)} (n ${r.half1.n}) | ${r3(r.half2.value)} (n ${r.half2.n}) | ${r.reason} |`,
      "",
    );
  }
  // 23ad: the descriptive E9 tags on F1 and F3 trades, appended last so no line above moves
  if (fwd && trades.some((t) => t.fwdE9 != null)) {
    out.push(
      "**Descriptive E9 tags on forward trades (23ad): descriptive, not a test; no verdict.** E9-2 (change of character) and E9-7 (Perf 1W ≥ +0.25% and Perf 1M ≥ +1%) at the trigger date D, from bars ≤ D. Matured trades only. Nothing here feeds a verdict, a population or a rule.",
      "",
      ...e9TagTable("F1 population (fwd_butn_long)", "fwd_butn_long", trades),
      ...e9TagTable("F3 population (fwd_butn_e15b)", "fwd_butn_e15b", trades),
    );
  }
  // 23ah: the descriptive options-flow tags on F1 and F3 trades, appended after the 23ad tables so no line above moves
  if (fwd && (meta.optFlowNote || trades.some((t) => t.fwdOpt != null))) {
    out.push(
      "**Descriptive options-flow tags on forward trades (23ah): descriptive, not a test; no verdict.** `opt_flow_5d` is the count of OPTIONS_FLOW signals for the symbol in the 5 sessions up to and including D (D and the 4 before it), using only signals stored at or before 21:00 UTC on D (the funnel's scan time). It is null, not 0, when any of those sessions has no completed harvest scan. `opt_flow_bull_5d` is null on every trade: the signal store has no direction field and every OPTIONS_FLOW row is a call. Matured trades only. Nothing here feeds a verdict, a population or a rule.",
      "",
      ...(meta.optFlowNote ? [meta.optFlowNote, ""] : []),
      ...(trades.some((t) => t.fwdOpt != null) ? [...optFlowTable("F1 population (fwd_butn_long)", "fwd_butn_long", trades), ...optFlowTable("F3 population (fwd_butn_e15b)", "fwd_butn_e15b", trades)] : []),
    );
  }
  return out;
}
