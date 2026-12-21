/**
 * 23ai Exploration E17: U-turn quality and the course's Mechanical (docs/WORKFLOW.md 23ai; Chris, 2026-12-14,
 * Opus reviewer spec; Order Flow Masterclass MOD3 pp. 20-21, 32-34, 70-71, MOD2 p. 35, MOD4 p. 64).
 * Exploration only, longs only: no default rule, score, stage, label or Pine change. Five tries, each logged
 * as a row in scripts/backtesting-experiments.md before the run.
 *
 * To run it alone on the NAS (from the repo root):
 *   docker compose --profile harvest build harvester && docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$(git rev-parse --short HEAD)" harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e17
 *
 * Every input uses bars ≤ D only. Headline: ATR14 at D ≥ $1.50, 23e screen, earnings ≤ 5 excluded, size 1.0,
 * exit B, E3's matched control and its halves and newest-30% rule.
 *
 * - E17a / E17b / E17c / E17e are flags on the E3 base (BUTN long), as E3's tests are.
 * - E17d is a flag on a run of the Mechanical I / II longs (the existing triggers; stop and sizing rules as the
 *   trigger candle gives them, R-size 1.0 as in every E17 population).
 * - E17c and E17d use true calendar weeks (htf-features `calendarWeeks`); the 23j weeks, cut at month starts,
 *   skipped 24,704 stub inside weeks in E16. E17e keeps E3-9's 23j weeks so it stays comparable to E3-9.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { sma, weekStart } from "@/lib/harvester/universe/bar-features";
import { p3k3Candidates, p3k3SimOptions } from "./aligned-v2-sim";
import { e3SymbolRun, type E3SymbolArgs } from "./e3-symbol";
import { promotionBar, slice, type E1Cuts, type Scored } from "./explore-e1";
import { median } from "./explore-e13";
import { insideContext, lastInsideAt } from "./explore-e16";
import { weeklyTriggerAt } from "./explore-e3";
import { simulateFunnelSymbol, type Candidate, type FunnelTrade, type Population } from "./funnel-sim";
import { buildTf, completedAt, type TfSeries } from "./htf-features";
import { atrSeries, isHeadline, isMechanical } from "./stp-sim";

export const E17_VARIANTS = ["E17a", "E17b", "E17c", "E17d", "E17e"] as const;
export type E17Variant = (typeof E17_VARIANTS)[number];
export const E17_TRIES = E17_VARIANTS.length;
export const E17_BASE: Population = "e17_base";
export const E17_MECH: Population = "e17_mech";

/** E17a: the run of successive lower lows ending at D−1 must be at least this long. */
export const E17_LOWER_LOWS = 4;
/** E17b: D's low undercuts D−1's low by at least this many ATR14(D−1). */
export const E17_UNDERCUT_ATR = 0.5;
/** E17c: the close is in the top third of the period's range so far. */
export const E17_TOP_THIRD = 2 / 3;
/** E17d: the daily 20 and 50 SMA must have risen over this many sessions. */
export const E17_SLOPE_SESSIONS = 5;
/** E17e: E3-9's HTF trigger window, widened from 2 completed weeks to 4. */
export const E17_WEEKS = 4;
/** Descriptive table 1: marked at the close of this many sessions after the fill session. */
export const E17_MARK_DAYS = [1, 3, 5, 10] as const;
const EPS = 1e-9;

/** The flags (null: the input can't be computed) and marks of a trade, set at D from bars ≤ D. */
export interface E17Tags {
  E17a: boolean | null;
  E17b: boolean | null;
  E17c: boolean | null;
  E17d: boolean | null;
  E17e: boolean | null;
  /** The lower-low run ending at D−1 (descriptive). */
  run: number | null;
  /** Descriptive overlap: E16a's flag at D (the last completed 23j week is an inside week with the trend context). */
  e16a: boolean | null;
  /** Table 1: R marked at the close of E17_MARK_DAYS sessions after the fill session (see markedR); null: not reached yet. */
  marks: Array<number | null>;
}

/** The run of successive lower lows ending at bar d−1 (low[d−1] < low[d−2], low[d−2] < low[d−3], …); null when d < 2. */
export function lowerLowRunAt(bars: readonly DailyBar[], d: number): number | null {
  if (d < 2 || d >= bars.length) return null;
  let n = 0;
  for (let k = d - 1; k >= 1 && bars[k].low < bars[k - 1].low; k--) n++;
  return n;
}

/** E17b: D's low is at least 0.5 × ATR14(D−1) below D−1's low; null without ATR14 at D−1. */
export function undercutAt(bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, d: number): boolean | null {
  const a = d >= 1 ? atr[d - 1] : null;
  if (a == null || !(a > 0)) return null;
  return bars[d].low <= bars[d - 1].low - E17_UNDERCUT_ATR * a + EPS;
}

/**
 * E17c: at D the current calendar week (or month), sessions so far, is well-bid: the close is above the period's
 * open and in the top third of the period's range so far. Null when the period's first session is the first bar
 * (it may have started before the data) or has no open.
 */
export function wellBidPeriodAt(bars: readonly DailyBar[], d: number, kind: "week" | "month"): boolean | null {
  const key = (x: DailyBar) => ((kind === "week" ? weekStart(barDateOf(x) ?? "") : (barDateOf(x) ?? "").slice(0, 7)));
  const k = key(bars[d]);
  let s = d;
  while (s > 0 && key(bars[s - 1]) === k) s--;
  if (s === 0) return null;
  const open = bars[s].open;
  if (open == null) return null;
  let hi = -Infinity;
  let lo = Infinity;
  for (let i = s; i <= d; i++) {
    hi = Math.max(hi, bars[i].high);
    lo = Math.min(lo, bars[i].low);
  }
  const c = bars[d].close;
  return c > open && c - lo >= E17_TOP_THIRD * (hi - lo) - EPS;
}

/** E17c: the week and the month both well-bid; false if either is false, null if neither is false and one is null. */
export function wellBidBothAt(bars: readonly DailyBar[], d: number): boolean | null {
  const w = wellBidPeriodAt(bars, d, "week");
  const m = wellBidPeriodAt(bars, d, "month");
  return w === false || m === false ? false : w === null || m === null ? null : true;
}

/** The daily 20 and 50 SMA are both rising: each above its value 5 sessions earlier. `closes` may extend past d (only ≤ d is read). */
export function dailySmasRisingAt(closes: readonly number[], d: number): boolean | null {
  const v = [20, 50].map((p) => [sma(closes, p, d), sma(closes, p, d - E17_SLOPE_SESSIONS)] as const);
  if (v.some(([a, b]) => a == null || b == null)) return null;
  return v.every(([a, b]) => a! > b!);
}

/** The last completed calendar week's close is above a rising weekly SMA20 (the 1-week change > 0). `cal` is a calendar-week series. */
export function weeklyUptrendAt(cal: TfSeries, d: number): boolean | null {
  const k = completedAt(cal, d) - 1;
  if (k < 1) return null;
  const closes = cal.bars.slice(0, k + 1).map((b) => b.close);
  const now = sma(closes, 20, k);
  const prev = sma(closes, 20, k - 1);
  if (now == null || prev == null) return null;
  return closes[k] > now && now > prev;
}

/** E17d: both parts; false if either is false, null if neither is false and one is null. */
export function mechanicalTrendAt(closes: readonly number[], cal: TfSeries, d: number): boolean | null {
  const a = dailySmasRisingAt(closes, d);
  const b = weeklyUptrendAt(cal, d);
  return a === false || b === false ? false : a === null || b === null ? null : true;
}

/**
 * Table 1: the trade marked at the close of the Nth session after the fill session, in R of the initial risk
 * ((close − fill) ÷ risk, long). A trade that exited on or before that session is marked at its final R (with
 * adds, as exit B ended it); null when the session isn't in the data yet.
 */
export function markedR(bars: readonly DailyBar[], f: number, exitIndex: number, fill: number, risk: number, netR: number, n: number): number | null {
  if (f < 0 || !(risk > 0)) return null;
  const k = f + n;
  if (exitIndex >= 0 && exitIndex <= k) return netR;
  return k < bars.length ? (bars[k].close - fill) / risk : null;
}

/** Sets the E17 tags on trades of one symbol (daily index of a trade's trigger date D, from its scanId). */
function tagTrades(trades: FunnelTrade[], bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, weekly23: TfSeries, cal: TfSeries): void {
  const index = new Map(bars.map((b, i) => [barDateOf(b) ?? "", i]));
  const closes = bars.map((b) => b.close);
  const inside = insideContext(bars, weekly23);
  for (const t of trades) {
    const d = index.get(t.scanId)!;
    const f = index.get(t.fillDate) ?? -1;
    const x = index.get(t.exitDate) ?? -1;
    const run = lowerLowRunAt(bars, d);
    t.e17 = {
      E17a: run == null ? null : run >= E17_LOWER_LOWS,
      E17b: undercutAt(bars, atr, d),
      E17c: wellBidBothAt(bars, d),
      E17d: mechanicalTrendAt(closes, cal, d),
      E17e: weeklyTriggerAt(weekly23, d, E17_WEEKS),
      run,
      e16a: lastInsideAt(weekly23, inside, d),
      marks: E17_MARK_DAYS.map((n) => markedR(bars, f, x, t.fill, t.risk, t.netR, n)),
    };
  }
}

/** One symbol: the E3 base (BUTN long, `E17_BASE`) tagged with the E17 flags and marks, and nothing else (E20 reads `e17.E17e` from it). */
export function e17BaseTrades(a: Omit<E3SymbolArgs, "run" | "htf" | "secBars">): FunnelTrade[] {
  const bars = a.input.bars;
  const base = e3SymbolRun({ ...a, secBars: null, htf: null, run: { population: E17_BASE } }).trades;
  tagTrades(base, bars, atrSeries(bars), buildTf(bars, "w"), buildTf(bars, "w", { calendarWeeks: true }));
  return base;
}

/**
 * One symbol: the E3 base (BUTN long) and the Mechanical I / II longs, each tagged with the E17 flags and marks,
 * and p3k3_all for descriptive table 2. Earnings ≤ 5 excluded, size 1.0 on the first two.
 */
export function e17SymbolTrades(a: Omit<E3SymbolArgs, "run" | "htf" | "secBars">): FunnelTrade[] {
  const { input, layers, ctx } = a;
  const bars = input.bars;
  const atr = atrSeries(bars);
  const weekly23 = buildTf(bars, "w");
  const cal = buildTf(bars, "w", { calendarWeeks: true });
  const base = e17BaseTrades(a);
  const c3 = p3k3Candidates(input, layers, ctx);
  const mech = simulateFunnelSymbol(input, c3, E17_MECH, "stop", ctx, { member: (c: Candidate) => c.dir === 1 && isMechanical(c.setup.type) && c.earnings5 !== true, size: () => 1 }).trades;
  tagTrades(mech, bars, atr, weekly23, cal);
  const all = simulateFunnelSymbol(input, c3, "p3k3_all", "stop", ctx, p3k3SimOptions("p3k3_all")).trades;
  return [...base, ...mech, ...all];
}

// ── Report ──────────────────────────────────────────────────────────────────────────────────────

const DESC: Record<E17Variant, string> = {
  E17a: `the BUTN-long base, kept when the run of successive lower lows ending at D−1 is at least ${E17_LOWER_LOWS}`,
  E17b: `the BUTN-long base, kept when D's low undercuts D−1's low by at least ${E17_UNDERCUT_ATR} × ATR14(D−1)`,
  E17c: "the BUTN-long base, kept when the current calendar week (sessions so far) and the current month are both well-bid: the close above the period's open and in the top third of its range so far",
  E17d: `the course's Mechanical: Mechanical I or II long (existing triggers), kept when the daily SMA20 and SMA50 are both rising over ${E17_SLOPE_SESSIONS} sessions and the last completed calendar week closed above a rising weekly SMA20 (1-week change > 0)`,
  E17e: `E3-9's HTF trigger (a weekly BUTN, an inside-week breakout or a weekly mech1 / mech2 on the 23j weeks) widened from the last 2 to the last ${E17_WEEKS} completed weeks, on the BUTN base`,
};

/** Each try's headline trades (ATR14 at D ≥ $1.50), the bare BUTN-long base and the bare Mechanical long run. */
export function e17Sets(all: readonly FunnelTrade[]): { base: FunnelTrade[]; mech: FunnelTrade[]; sets: Record<E17Variant, FunnelTrade[]> } {
  const trades = all.filter((t) => t.arm === "stop" && isHeadline(t));
  const base = trades.filter((t) => t.population === E17_BASE);
  const mech = trades.filter((t) => t.population === E17_MECH);
  const flag = (ts: readonly FunnelTrade[], k: E17Variant) => ts.filter((t) => t.e17?.[k] === true);
  return { base, mech, sets: { E17a: flag(base, "E17a"), E17b: flag(base, "E17b"), E17c: flag(base, "E17c"), E17d: flag(mech, "E17d"), E17e: flag(base, "E17e") } };
}

const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "–");
const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const vs = (s: ReturnType<typeof slice>) => (s.exp != null && s.control != null ? s.exp - s.control : null);
const head = (cols: readonly string[]) => [`| ${cols.join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`];
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : null);

/** Descriptive table 1: mean marked R at day 1 / 3 / 5 / 10 against exit B's final R, per set. */
export function markLines(rows: ReadonlyArray<readonly [string, readonly FunnelTrade[]]>): string[] {
  return [
    ...head(["set", "trades", ...E17_MARK_DAYS.map((n) => `day ${n}`), "exit B final R"]),
    ...rows.map(([name, ts]) => {
      const cells = E17_MARK_DAYS.map((_, k) => f(mean(ts.map((t) => t.e17?.marks[k]).filter((x): x is number => x != null))));
      return `| ${name} | ${ts.length} | ${cells.join(" | ")} | ${f(mean(ts.map((t) => t.netR)))} |`;
    }),
  ];
}

/** Descriptive table 2: p3k3_all (headline) by trigger type and direction. */
export function typeLines(all: readonly FunnelTrade[]): string[] {
  const ts = all.filter((t) => t.arm === "stop" && t.population === "p3k3_all" && isHeadline(t));
  const out = head(["type", "direction", "trades", "net R", "control R", "vs control", "win rate", "≥ 3R"]);
  for (const type of ["inside", "butn", "brutn", "mech1", "mech2"]) {
    for (const dir of [1, -1] as const) {
      const g = ts.filter((t) => t.type === type && t.dir === dir);
      if (!g.length) continue;
      const s = slice(scored(g));
      out.push(`| ${type} | ${dir === 1 ? "long" : "short"} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${f(vs(s))} | ${pct(g.filter((t) => t.netR > 0).length, g.length)} | ${pct(g.filter((t) => t.netR >= 3).length, g.length)} |`);
    }
  }
  return out;
}

/** Descriptive table 3: the overlap of E17e with E16a on the base. */
export function overlapLines(base: readonly FunnelTrade[]): string[] {
  const e = base.filter((t) => t.e17?.E17e === true);
  const a = base.filter((t) => t.e17?.e16a === true);
  const both = e.filter((t) => t.e17?.e16a === true);
  return [
    ...head(["E17e", "E16a", "in both", "share of E17e also in E16a", "share of E16a also in E17e"]),
    `| ${e.length} | ${a.length} | ${both.length} | ${pct(both.length, e.length)} | ${pct(both.length, a.length)} |`,
  ];
}

export function e17Lines(
  all: readonly FunnelTrade[],
  meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string },
): string[] {
  const { base, mech, sets } = e17Sets(all);
  const { mid, heldFrom } = meta.cuts;
  const rows: Array<[string, readonly FunnelTrade[]]> = [["base (BUTN long)", base], ...E17_VARIANTS.map((v) => [v, sets[v]] as [string, FunnelTrade[]]), ["mech base (Mechanical I / II long)", mech]];
  const years = [...new Set(rows.flatMap(([, ts]) => ts.map((t) => t.scanId.slice(0, 4))))].sort();
  const part = (ts: readonly FunnelTrade[]) => {
    const s = slice(scored(ts));
    return `${f(s.exp)} (${f(vs(s))})`;
  };
  const stop = (ts: readonly FunnelTrade[]) => f(median(ts.map((t) => t.stopAtr).filter((x): x is number => x != null)), 2);
  const out: string[] = [
    `# Exploration E17: U-turn quality and the course Mechanical (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23ai). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Longs only, 23e base screen, earnings ≤ 5 excluded, size 1.0, exit B; headline ATR14 at D ≥ $1.50. The ${E17_TRIES} tries were logged before this run. Count of tries: ${E17_TRIES}. Halves split at ${mid}; the newest 30% starts ${heldFrom ?? "–"} (the base's cuts, as E3). "base" is the bare BUTN-long base and "mech base" the bare Mechanical long run, for reference; neither is a try.`,
    "",
    ...E17_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
    "",
    "E17c and E17d use true calendar weeks (Monday to Friday sessions), not the 23j weeks cut at month starts. E17e keeps E3-9's 23j weeks, so it stays comparable to E3-9. The widening of E17e from 2 to 4 weeks was chosen after seeing E3-9, so a PASS is weak.",
    "",
    "E17d's stop and sizing rules are the existing STP rules for the Mechanical trigger candle and the trade runs exit B with the mX rule; R is in units of the initial risk, so the size 1.0 reading matters only to the share-count skip.",
    "",
    "Half and newest-30% cells are net exp R (vs control R).",
    "",
    ...head(["try", "trades", "net exp R", "control exp R", "vs control R", "win rate", "≥ 3R", "total R", "half 1", "half 2", "newest 30%", "median stop (ATR14)"]),
    ...rows.map(([name, ts]) => {
      const s = slice(scored(ts));
      return `| ${name} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${f(vs(s))} | ${pct(ts.filter((t) => t.netR > 0).length, ts.length)} | ${pct(ts.filter((t) => t.netR >= 3).length, ts.length)} | ${f(ts.reduce((a, t) => a + t.netR, 0), 1)} | ${part(ts.filter((t) => t.scanId < mid))} | ${part(ts.filter((t) => t.scanId >= mid))} | ${part(heldFrom ? ts.filter((t) => t.scanId >= heldFrom) : [])} | ${stop(ts)} |`;
    }),
    "",
    "**R by year (total net R):**",
    "",
    ...head(["try", ...years]),
    ...rows.map(([name, ts]) => `| ${name} | ${years.map((y) => f(ts.filter((t) => t.scanId.startsWith(y)).reduce((a, t) => a + t.netR, 0), 1)).join(" | ")} |`),
    "",
  ];
  const bars = E17_VARIANTS.map((v) => [v, promotionBar(scored(sets[v]), meta.cuts)] as const);
  out.push("**Promotion bar:**", "", ...head(["try", ...bars[0][1].checks.map((c) => c.label), "verdict"]));
  for (const [v, bar] of bars) out.push(`| ${v} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} | ${bar.pass ? "PASS" : "fail"} |`);
  // null inputs by year: a null trade is not in the try
  const nullYears = [...new Set([...base, ...mech].map((t) => t.scanId.slice(0, 4)))].sort();
  const nullRow = (v: E17Variant, ts: readonly FunnelTrade[]) => {
    const by = (y: string) => ts.filter((t) => t.scanId.startsWith(y) && (t.e17?.[v] ?? null) === null).length;
    return `| ${v} | ${nullYears.map(by).join(" | ")} | ${ts.filter((t) => (t.e17?.[v] ?? null) === null).length} | ${ts.length} |`;
  };
  out.push("", "**Null inputs by year (a null trade is not in the try):**", "", ...head(["try", ...nullYears, "total null", "of"]));
  for (const v of E17_VARIANTS) out.push(nullRow(v, v === "E17d" ? mech : base));
  out.push("", "**Descriptive table 1: marked to market (R of the initial risk) at the close of day N after the fill session, against exit B's final R.** A trade that exited on or before day N is marked at its final R; trades with fewer than N sessions left are left out of that day's mean; the final R is over every trade in the set.", "", ...markLines(rows));
  out.push("", "**Descriptive table 2: p3k3_all (headline) by trigger type and direction.** No tries.", "", ...typeLines(all));
  out.push("", "**Descriptive table 3: overlap of E17e with E16a** (E16a: the last completed 23j week is an inside week with the trend context; E3-9 overlaps it through the inside-week breakout).", "", ...overlapLines(base));
  out.push("", `A PASS is a candidate for one vault run (23b), not a result. Count of tries: ${E17_TRIES}.`, "");
  return out;
}

/** The pre-run experiment-log row for one try. */
export function e17ExperimentRow(v: E17Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E17 (23ai), 5-year backfill, long only (23e base screen, earnings ≤ 5 excluded, size 1.0, exit B), logged before the run: ${v}: ${DESC[v]}. Judged against the PHASE3-PREREG promotion bar. Tries: ${E17_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration ${v} | pending | n/a | n/a | n/a | n/a | ${desc.replace(/\|/g, "/")} |`;
}
