/**
 * 23ab Exploration E15: market-regime filters on the BUTN-long base (docs/WORKFLOW.md 23ab; Chris,
 * 2026-12-14). Is the market regime why the base lost in some periods? Three tries, logged before the run,
 * each a filter on the base. Log only: no default rule, score, stage, label or Pine change.
 *
 * To run it alone on the NAS (from the repo root):
 *   docker compose --profile harvest build harvester && docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$(git rev-parse --short HEAD)" harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e15
 *
 * Base: the E3 base via `e3SymbolTrades` (BUTN long, 23e base screen, earnings ≤ 5 excluded, size 1.0,
 * stop entry, exit B), headline ATR14 at D ≥ $1.50, matched control as in E3. Every regime input is
 * computed at D from bars ≤ D only.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { sma } from "@/lib/harvester/universe/bar-features";
import { atrSeries, isHeadline } from "./stp-sim";
import type { FunnelTrade } from "./funnel-sim";
import { promotionBar, slice, type E1Cuts, type Scored } from "./explore-e1";

export const E15_VARIANTS = ["E15a", "E15b", "E15c"] as const;
export type E15Variant = (typeof E15_VARIANTS)[number];
export const E15_TRIES = E15_VARIANTS.length;

export const E15_MEDIAN_SESSIONS = 252;
/** PR #187 review: with fewer than 252 sessions to D the median runs over those available, down to this many. */
export const E15_MEDIAN_MIN = 126;
export const E15_RETURN_SESSIONS = 21;
export const E15_LATE_ETF = "XLC";
export const E15_BREADTH_SMA = 50;
export const E15_BREADTH_MIN_SYMBOLS = 200;
export const E15_BREADTH_LO = 0.4;
export const E15_BREADTH_HI = 0.8;

export const E15_SENTENCE =
  "These filters were proposed after seeing the vault halves, so any PASS is a weak candidate: forward test first, vault only with a new quarter's slot and Chris's OK.";

const DESC: Record<E15Variant, string> = {
  E15a: "volatility: SPY ATR14 / close at D above its own median over the 252 sessions to D",
  E15b: "sector dispersion: the cross-sectional standard deviation of the sector ETFs' 21-session returns at D (XLC excluded before it has 21 sessions) above its own median over the 252 sessions to D",
  E15c: "breadth: the share of the 23e universe with close > SMA50 at D between 40% and 80% inclusive (at least 200 symbols with 50 bars, else null; membership is the window-wide 23e list, not point-in-time)",
};

/** A regime by session date: true = the trade is kept, false = not, null = the input can't be computed. */
export type Regime = ReadonlyMap<string, boolean | null>;
export type E15Regimes = Record<E15Variant, Regime>;

const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Whether each value is above the median of the values in the `n` sessions ending at it (itself included).
 * PR #187 review: when fewer than n values exist (the window start, or gaps), the median runs over the
 * values that do exist in those n sessions, with at least `min` of them; below that, null. The inputs
 * (ATR14, the 21-session returns) keep their own minimums before they produce a value.
 */
export function aboveOwnMedian(values: ReadonlyArray<number | null>, n = E15_MEDIAN_SESSIONS, min = E15_MEDIAN_MIN): Array<boolean | null> {
  return values.map((v, i) => {
    if (v == null) return null;
    const w = values.slice(Math.max(0, i - n + 1), i + 1).filter((x): x is number => x != null);
    return w.length >= min ? v > median(w) : null;
  });
}

const byDate = (bars: readonly DailyBar[], xs: ReadonlyArray<boolean | null>): Regime => new Map(bars.map((b, i) => [barDateOf(b) ?? "", xs[i]]));

/** E15a on SPY's bars. */
export function volatilityRegime(spy: readonly DailyBar[]): Regime {
  const atr = atrSeries(spy);
  return byDate(spy, aboveOwnMedian(spy.map((b, i) => (atr[i] != null && b.close > 0 ? atr[i]! / b.close : null))));
}

/**
 * The E15b dispersion by SPY session: the (population) standard deviation of the sector ETFs' 21-session
 * returns. XLC is left out until it has a return; any other ETF without one at D makes the value null.
 */
export function sectorDispersion(spy: readonly DailyBar[], etfs: ReadonlyMap<string, readonly DailyBar[]>): Array<number | null> {
  const series = [...etfs].map(([sym, bars]) => ({ sym, bars, index: new Map(bars.map((b, i) => [barDateOf(b) ?? "", i])) }));
  return spy.map((b) => {
    const d = barDateOf(b) ?? "";
    const rets: number[] = [];
    for (const s of series) {
      const i = s.index.get(d);
      if (i != null && i >= E15_RETURN_SESSIONS) rets.push(s.bars[i].close / s.bars[i - E15_RETURN_SESSIONS].close - 1);
      else if (s.sym !== E15_LATE_ETF) return null;
    }
    if (rets.length < 2) return null;
    const mean = rets.reduce((a, r) => a + r, 0) / rets.length;
    return Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / rets.length);
  });
}

export const dispersionRegime = (spy: readonly DailyBar[], etfs: ReadonlyMap<string, readonly DailyBar[]>): Regime => byDate(spy, aboveOwnMedian(sectorDispersion(spy, etfs)));

/** E15c, fed one symbol at a time so the bars need not stay in memory. */
export class BreadthCounter {
  private readonly counts = new Map<string, { n: number; above: number }>();

  add(bars: readonly DailyBar[]): void {
    const closes = bars.map((b) => b.close);
    for (let i = E15_BREADTH_SMA - 1; i < bars.length; i++) {
      const d = barDateOf(bars[i]);
      const m = sma(closes, E15_BREADTH_SMA, i);
      if (!d || m == null) continue;
      const c = this.counts.get(d) ?? this.counts.set(d, { n: 0, above: 0 }).get(d)!;
      c.n++;
      if (closes[i] > m) c.above++;
    }
  }

  /** The share above SMA50 at a session, or null with fewer than 200 symbols. */
  share(date: string): number | null {
    const c = this.counts.get(date);
    return c && c.n >= E15_BREADTH_MIN_SYMBOLS ? c.above / c.n : null;
  }

  regime(dates: readonly string[]): Regime {
    return new Map(dates.map((d) => {
      const s = this.share(d);
      return [d, s == null ? null : s >= E15_BREADTH_LO && s <= E15_BREADTH_HI];
    }));
  }
}

/** The base split by one regime: `out` is the complement, so it holds the null trades too (counted in `nulls`). */
export function e15Split<T extends Pick<FunnelTrade, "scanId">>(base: readonly T[], regime: Regime): { in: T[]; out: T[]; nulls: T[] } {
  const at = (t: T) => regime.get(t.scanId) ?? null;
  return { in: base.filter((t) => at(t) === true), out: base.filter((t) => at(t) !== true), nulls: base.filter((t) => at(t) === null) };
}

const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "–");
const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const vs = (s: ReturnType<typeof slice>) => (s.exp != null && s.control != null ? s.exp - s.control : null);

/** The E15 report (headline trades: ATR14 at D ≥ $1.50). */
export function e15Lines(
  all: readonly FunnelTrade[],
  regimes: E15Regimes,
  meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string },
): string[] {
  const base = all.filter((t) => t.arm === "stop" && isHeadline(t));
  const { mid, heldFrom } = meta.cuts;
  const years = [...new Set(base.map((t) => t.scanId.slice(0, 4)))].sort();
  const inYear = (ts: readonly FunnelTrade[], y: string) => ts.filter((t) => t.scanId.startsWith(y));
  const splits = E15_VARIANTS.map((v) => [v, e15Split(base, regimes[v])] as const);
  const sets: Array<[string, readonly FunnelTrade[]]> = [["base", base], ...splits.flatMap(([v, s]) => [[`${v} in`, s.in], [`${v} out`, s.out]] as Array<[string, FunnelTrade[]]>)];
  const part = (ts: readonly FunnelTrade[]) => {
    const s = slice(scored(ts));
    return `${f(s.exp)} (${f(vs(s))})`;
  };
  const head = (cols: readonly string[]) => [`| ${cols.join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`];
  const out: string[] = [
    `# Exploration E15: market-regime filters on the BUTN-long base (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23ab). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. The E3 base (BUTN long, 23e base screen, earnings ≤ 5 excluded, size 1.0, stop entry, exit B), headline subset ATR14 at D ≥ $1.50, matched control as E3. The ${E15_TRIES} tries were logged before this run. Count of tries: ${E15_TRIES}. Halves split at ${mid}; the newest 30% starts ${heldFrom ?? "–"}.`,
    "",
    E15_SENTENCE,
    "",
    ...E15_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
    "",
    `"out" is the complement of "in", including the trades whose input is null. The E15a and E15b medians run over the ${E15_MEDIAN_SESSIONS} sessions to D, or over the values available in them when fewer exist, with at least ${E15_MEDIAN_MIN}; below that the input is null.`,
    "",
    "Breadth membership (E15c) is the window-wide 23e research-universe list, not point-in-time membership, so breadth carries the same survivorship as every 23e result.",
    "",
    "Half and newest-30% cells are net exp R (vs control R).",
    "",
    ...head(["set", "trades", "net exp R", "control exp R", "vs control R", "win rate", "≥ 3R", "half 1", "half 2", "newest 30%"]),
    ...sets.map(([name, ts]) => {
      const s = slice(scored(ts));
      return `| ${name} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${f(vs(s))} | ${pct(ts.filter((t) => t.netR > 0).length, ts.length)} | ${pct(ts.filter((t) => t.netR >= 3).length, ts.length)} | ${part(ts.filter((t) => t.scanId < mid))} | ${part(ts.filter((t) => t.scanId >= mid))} | ${part(heldFrom ? ts.filter((t) => t.scanId >= heldFrom) : [])} |`;
    }),
    "",
    "**R by year (total net R):**",
    "",
    ...head(["set", ...years]),
    ...sets.map(([name, ts]) => `| ${name} | ${years.map((y) => f(inYear(ts, y).reduce((a, t) => a + t.netR, 0), 1)).join(" | ")} |`),
    "",
    "**Share of base trades each filter keeps, by year:**",
    "",
    ...head(["try", ...years]),
    ...splits.map(([v, s]) => `| ${v} | ${years.map((y) => pct(inYear(s.in, y).length, inYear(base, y).length)).join(" | ")} |`),
    "",
  ];
  const bars = splits.map(([v, s]) => [v, promotionBar(scored(s.in), meta.cuts)] as const);
  out.push("**Promotion bar (\"in\" sets):**", "", ...head(["try", ...bars[0][1].checks.map((c) => c.label), "verdict"]));
  for (const [v, bar] of bars) out.push(`| ${v} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} | ${bar.pass ? "PASS" : "fail"} |`);
  out.push("", "**Trades with a null input (in \"out\"):**", "", ...head(["try", "trades", "in 2022", ...years, "first session with a value"]));
  for (const [v, s] of splits) {
    const first = [...regimes[v]].filter(([, x]) => x != null).map(([d]) => d).sort()[0] ?? "none";
    out.push(`| ${v} | ${s.nulls.length} | ${inYear(s.nulls, "2022").length} | ${years.map((y) => String(inYear(s.nulls, y).length)).join(" | ")} | ${first} |`);
  }
  out.push("", `Count of tries: ${E15_TRIES}.`, "");
  return out;
}

/** The pre-run experiment-log row for one try. */
export function e15ExperimentRow(v: E15Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E15 (23ab), 5-year backfill, a regime filter on the E3 base (BUTN long, 23e base screen, earnings ≤ 5 excluded, size 1.0, exit B), logged before the run: ${v}: ${DESC[v]}. Judged against the PHASE3-PREREG promotion bar; proposed after seeing the vault halves. Tries: ${E15_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration ${v} | pending | n/a | n/a | n/a | n/a | ${desc.replace(/\|/g, "/")} |`;
}
