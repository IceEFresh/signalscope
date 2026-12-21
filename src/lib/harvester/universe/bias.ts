/**
 * Market and sector bias scores (23aj E18 on history, 23an live). One definition: `src/lib/eval/explore-e18.ts` imports and
 * re-exports everything here, and the live harvest calls `liveBiasRow`. Pure functions on daily bars; no I/O. LOG ONLY.
 *
 * Bias score at bar i, for one series (SPY or a sector SPDR), three parts (docs/PHASE3-PREP.md "23aj"):
 *   MA score     = the 6 pairwise signs among close, SMA20, SMA50 and SMA200 (daily), each weighted by the longer period of
 *                  its pair (20, 50, 200, 50, 200, 200; total 720), / 720; -1 to +1; null under 200 sessions.
 *   HTF MA score = 2/3 monthly + 1/3 weekly, each the same weighted pairwise score on close, SMA10, SMA20 and SMA50 of the
 *                  completed calendar months / weeks (weights 10, 20, 50, 20, 50, 50; total 200). With fewer than 50 completed
 *                  periods the part falls back to its 10/20 pair (weights 10, 20, 20; total 50); fewer than 20 is null.
 *   Opens score  = 2/3 sign(close - calendar month open) + 1/3 sign(close - calendar week open), Monday to Friday weeks.
 *   Bias score = (MA + HTF MA + opens) / 3; UP >= +0.5, DOWN <= -0.5, CHOP otherwise. A missing part makes the score null, never 0.
 */
import type { DailyBar } from "./bar-metrics";
import { barDateOf } from "./backfill";
import { sma } from "./bar-features";
import { periodOpenAt } from "./stp";
import { buildTf, completedAt, periodKey, type TfSeries } from "@/lib/eval/htf-features";

export type Bias = "UP" | "CHOP" | "DOWN";
export const BIASES: readonly Bias[] = ["UP", "CHOP", "DOWN"];
/** The bias threshold (the reviewer's assumption, 2026-12-21). */
export const BIAS_THRESHOLD = 0.5;

/** Daily SMA windows of the MA score. */
export const MA_WINDOWS = [20, 50, 200] as const;
/** Weights of the 6 pairs, in the order close>20, close>50, close>200, 20>50, 20>200, 50>200: the longer period of each pair. */
export const MA_WEIGHTS = [20, 50, 200, 50, 200, 200] as const;
export const MA_WEIGHT_TOTAL = 720;

/** HTF MA stack (weekly and monthly, completed calendar periods): close, SMA10, SMA20, SMA50. Pair order: close>10, close>20, close>50, 10>20, 10>50, 20>50; weight = the longer period of the pair. */
export const HTF_MA_WEIGHTS = [10, 20, 50, 20, 50, 50] as const;
export const HTF_MA_TOTAL = 200;
/** Fallback with fewer than 50 completed periods (20 to 49): the 10/20 pair only, close>10, close>20, 10>20. */
export const HTF_MA_FB_WEIGHTS = [10, 20, 20] as const;
export const HTF_MA_FB_TOTAL = 50;

/** The weights of the three parts (they sum to 1). The tries and the live log use 1/3 each. */
export interface BiasWeights {
  wMa: number;
  wHtfMa: number;
  wOpens: number;
}
export const BIAS_WEIGHTS: BiasWeights = { wMa: 1 / 3, wHtfMa: 1 / 3, wOpens: 1 / 3 };

export const sign = (x: number): number => (x > 0 ? 1 : x < 0 ? -1 : 0);

/** The 6 pairwise signs at bar i, in `MA_WEIGHTS` order (close>20, close>50, close>200, 20>50, 20>200, 50>200); null without 200 closes. */
export function maSignsAt(closes: readonly number[], i: number): number[] | null {
  const [s20, s50, s200] = MA_WINDOWS.map((w) => sma(closes, w, i));
  if (s20 == null || s50 == null || s200 == null) return null;
  const c = closes[i];
  return [sign(c - s20), sign(c - s50), sign(c - s200), sign(s20 - s50), sign(s20 - s200), sign(s50 - s200)];
}

/** Sum of the 6 signs (-6 to +6), the unweighted MA score x 6. */
export const maSumAt = (closes: readonly number[], i: number): number | null => maSignsAt(closes, i)?.reduce((a, x) => a + x, 0) ?? null;

/** Weighted sum (-720 to +720): each sign times the longer period of its pair. */
export const maWeightedAt = (closes: readonly number[], i: number): number | null => {
  const g = maSignsAt(closes, i);
  return g == null ? null : g.reduce((a, x, k) => a + x * MA_WEIGHTS[k], 0);
};

/** The weighted MA score, -1 to +1 (sum / 720). */
export const maScore = (weighted: number | null): number | null => (weighted == null ? null : weighted / MA_WEIGHT_TOTAL);

/**
 * The opens score in thirds (-3 to +3): 2 x sign(close - current calendar month open) + sign(close - current
 * calendar week open), weeks Monday to Friday. Null when either open may start before the window.
 */
export function htfThirdsAt(bars: readonly DailyBar[], i: number): number | null {
  const m = periodOpenAt(bars, i, "month");
  const w = periodOpenAt(bars, i, "week");
  if (m == null || w == null || i < 0 || i >= bars.length) return null;
  const c = bars[i].close;
  return 2 * sign(c - m) + sign(c - w);
}

/** The opens score, -1 to +1: 2/3 monthly + 1/3 weekly. */
export const htfScore = (thirds: number | null): number | null => (thirds == null ? null : thirds / 3);

/**
 * The bias score: wMa x daily MA score + wHtfMa x HTF MA score + wOpens x opens score. `ma` and `htfMa` are -1 to +1, `opensThirds`
 * is the opens score in thirds. A part with weight 0 is not needed; a missing part with weight > 0 makes the score null, never 0.
 */
export function biasScore(ma: number | null, htfMa: number | null, opensThirds: number | null, cfg: BiasWeights = BIAS_WEIGHTS): number | null {
  const parts: Array<[number, number | null]> = [[cfg.wMa, ma], [cfg.wHtfMa, htfMa], [cfg.wOpens, opensThirds == null ? null : opensThirds / 3]];
  let sum = 0;
  for (const [w, x] of parts) {
    if (w === 0) continue;
    if (x == null) return null;
    sum += w * x;
  }
  return sum;
}

/** UP at or above +th, DOWN at or below -th, CHOP between; null without a score. */
export function biasOf(score: number | null, th: number = BIAS_THRESHOLD): Bias | null {
  if (score == null) return null;
  if (score >= th - 1e-9) return "UP";
  if (score <= -th + 1e-9) return "DOWN";
  return "CHOP";
}

/** The weighted pairwise score of the HTF MA stack at one completed period: `w` is the weighted sum of signs, `tot` its maximum, `fb` true when the 10/20 fallback was used. */
export interface HtfMa {
  w: number;
  tot: number;
  fb: boolean;
}
/** HTF MA part on the closes of completed periods, ending at index k (the last completed period); null under 20 completed periods. */
export function htfMaOf(closes: readonly number[], k: number): HtfMa | null {
  if (k < 0) return null;
  const c = closes[k];
  const s10 = sma(closes, 10, k);
  const s20 = sma(closes, 20, k);
  const s50 = sma(closes, 50, k);
  if (s10 == null || s20 == null) return null;
  if (s50 == null) return { w: sign(c - s10) * HTF_MA_FB_WEIGHTS[0] + sign(c - s20) * HTF_MA_FB_WEIGHTS[1] + sign(s10 - s20) * HTF_MA_FB_WEIGHTS[2], tot: HTF_MA_FB_TOTAL, fb: true };
  const g = [sign(c - s10), sign(c - s20), sign(c - s50), sign(s10 - s20), sign(s10 - s50), sign(s20 - s50)];
  return { w: g.reduce((a, x, j) => a + x * HTF_MA_WEIGHTS[j], 0), tot: HTF_MA_TOTAL, fb: false };
}
/** The HTF MA part at daily bar d from a weekly or monthly series (completed periods only, before d's own period). */
export function htfMaAt(s: TfSeries, closes: readonly number[], d: number): HtfMa | null {
  return htfMaOf(closes, completedAt(s, d) - 1);
}
/** -1 to +1. */
export const htfMaPart = (m: HtfMa | null | undefined): number | null => (m == null ? null : m.w / m.tot);
/** The HTF MA score: 2/3 monthly + 1/3 weekly; null when either part is null. */
export const htfMaScore = (mo: HtfMa | null | undefined, wk: HtfMa | null | undefined): number | null => (mo == null || wk == null ? null : (2 / 3) * (mo.w / mo.tot) + (1 / 3) * (wk.w / wk.tot));

/** One live row of the MarketBias table: every score null when its input history is short. */
export interface LiveBiasRow {
  date: string;
  symbol: string;
  maScore: number | null;
  htfMaScore: number | null;
  opensScore: number | null;
  score: number | null;
  bias: Bias | null;
  /** True when the HTF MA score exists and either part used the 10/20 fallback (20 to 49 completed weeks or months) or the monthly fetch failed. False when the score is null. */
  htfFallback: boolean;
}

/**
 * Closes of the completed calendar months of a monthly chart (Yahoo `interval=1mo`) at the session dated `date`: every month before
 * the month of `date`, so the forming month is dropped, as E18's `completedAt` does. One close per month (the last bar of a month
 * wins), oldest first.
 */
export function completedMonthCloses(monthly: readonly DailyBar[], date: string): number[] {
  const cur = periodKey(date, "m");
  const byKey = new Map<string, number>();
  for (const b of monthly) {
    const d = barDateOf(b);
    if (d == null) continue;
    const k = periodKey(d, "m");
    if (k < cur) byKey.set(k, b.close);
  }
  return [...byKey.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, c]) => c);
}

/**
 * The bias row for one series at its latest completed session: the last bar dated before `today` (ET). Bars after that, such as a
 * partial session, are never read. Null when there is no such bar. Uses only bars <= that session.
 *
 * `monthly` is the series' own monthly chart (the live bar store holds about 28 months, too few for the monthly SMA50):
 *   undefined = build the months from `bars` (the E18 history path);
 *   an array  = its completed months feed the monthly part; with 20 to 49 of them the part uses the 10/20 fallback and `htfFallback` is set;
 *   null, or an array with under 20 completed months = the monthly fetch failed: the months built from `bars` are used (still real
 *               data, never invented) and `htfFallback` is set.
 */
export function liveBiasRow(symbol: string, bars: readonly DailyBar[], today: string, monthly?: readonly DailyBar[] | null): LiveBiasRow | null {
  let end = -1;
  bars.forEach((b, i) => {
    const d = barDateOf(b);
    if (d != null && d < today) end = i;
  });
  if (end < 0) return null;
  const date = barDateOf(bars[end]);
  if (date == null) return null;
  const sub = bars.slice(0, end + 1);
  const closes = sub.map((b) => b.close);
  const wk = buildTf(sub, "w", { calendarWeeks: true });
  const mo = buildTf(sub, "m");
  const wkMa = htfMaAt(wk, wk.bars.map((b) => b.close), end);
  let moMa = htfMaAt(mo, mo.bars.map((b) => b.close), end);
  let monthlyFailed = false;
  if (monthly !== undefined) {
    const mc = monthly == null ? [] : completedMonthCloses(monthly, date);
    if (mc.length >= 20) moMa = htfMaOf(mc, mc.length - 1);
    else monthlyFailed = true;
  }
  const ma = maScore(maWeightedAt(closes, end));
  const htfMa = htfMaScore(moMa, wkMa);
  const thirds = htfThirdsAt(sub, end);
  const score = biasScore(ma, htfMa, thirds);
  return {
    date,
    symbol,
    maScore: ma,
    htfMaScore: htfMa,
    opensScore: htfScore(thirds),
    score,
    bias: biasOf(score),
    htfFallback: htfMa != null && (monthlyFailed || moMa?.fb === true || wkMa?.fb === true),
  };
}
