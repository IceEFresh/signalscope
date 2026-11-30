/**
 * P3-0k4 Wyckoff amendment (docs/PHASE3-PREP.md §P3-0k4, Chris 2026-11-26, before any P3-0k4 run;
 * provisional). Pure; the range at D ends at D−1 and uses bars ≤ D−1 plus ATR14(D).
 *
 * - Trading range at D: the longest N in 20–60 sessions ending at D−1 with max high − min low ≤ 4 × ATR14(D).
 * - Accumulation: a range after a decline (a confirmed k = 2 swing high before the range start, ≥ 4 ATR
 *   above the range low), up-day ÷ down-day volume ≥ 1.2 over the range, and a rising A/D line
 *   (least-squares slope > 0) with a flat close (|slope| ≤ 0.05 ATR per session). A spring (a low below
 *   the range-so-far low, closed back inside within 3 sessions) is recorded, not required.
 * - Distribution: the mirror (a rally ≥ 4 ATR from a confirmed swing low, down ÷ up volume ≥ 1.2, A/D
 *   slope < 0, flat close); an upthrust is recorded.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import type { Pivot } from "@/lib/harvester/universe/swings";

export const RANGE_MIN = 20;
export const RANGE_MAX = 60;
export const RANGE_WIDTH_ATR = 4;
export const PRIOR_TREND_ATR = 4;
export const VOLUME_RATIO = 1.2;
export const FLAT_CLOSE_ATR = 0.05;
export const SPRING_SESSIONS = 3;

export interface TradingRange {
  /** Sessions in the range (20–60). */
  n: number;
  start: number;
  /** D − 1. */
  end: number;
  high: number;
  low: number;
}

export interface WyckoffRange extends TradingRange {
  kind: "acc" | "dist";
  /** Accumulation: a spring inside the range. Distribution: an upthrust. */
  shakeout: boolean;
  volumeRatio: number;
  adSlope: number;
  closeSlopeAtr: number;
}

export interface WyckoffBar {
  range: TradingRange | null;
  acc: WyckoffRange | null;
  dist: WyckoffRange | null;
}

/** The longest qualifying range ending at D − 1, or null. */
export function tradingRangeAt(bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, d: number): TradingRange | null {
  const a = atr[d];
  const end = d - 1;
  if (a == null || !(a > 0) || end - RANGE_MIN + 1 < 0) return null;
  let hi = -Infinity;
  let lo = Infinity;
  let best: TradingRange | null = null;
  for (let n = 1; n <= RANGE_MAX && end - n + 1 >= 0; n++) {
    const k = end - n + 1;
    hi = Math.max(hi, bars[k].high);
    lo = Math.min(lo, bars[k].low);
    if (hi - lo > RANGE_WIDTH_ATR * a + 1e-12) break; // width only grows with N
    if (n >= RANGE_MIN) best = { n, start: k, end, high: hi, low: lo };
  }
  return best;
}

/** Least-squares slope of ys against 0..n−1. */
export function lsSlope(ys: readonly number[]): number {
  const n = ys.length;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  const my = ys.reduce((s, y) => s + y, 0) / n;
  let num = 0;
  let den = 0;
  for (let k = 0; k < n; k++) {
    num += (k - mx) * (ys[k] - my);
    den += (k - mx) ** 2;
  }
  return den > 0 ? num / den : 0;
}

/** Chaikin A/D, cumulative over the bars: volume × ((close − low) − (high − close)) ÷ (high − low). */
export function adLine(bars: readonly DailyBar[]): number[] {
  let cum = 0;
  return bars.map((b) => {
    const span = b.high - b.low;
    cum += span > 0 ? (b.volume ?? 0) * ((b.close - b.low - (b.high - b.close)) / span) : 0;
    return cum;
  });
}

/** Up-day and down-day volume inside bars [start, end]: each bar's close vs the prior close within the range. */
export function upDownVolume(bars: readonly DailyBar[], start: number, end: number): { up: number; down: number } {
  let up = 0;
  let down = 0;
  for (let k = start + 1; k <= end; k++) {
    if (bars[k].close > bars[k - 1].close) up += bars[k].volume ?? 0;
    else if (bars[k].close < bars[k - 1].close) down += bars[k].volume ?? 0;
  }
  return { up, down };
}

/** A low (high, `dir` −1) breaking the range-so-far extreme, closed back inside within 3 sessions, all ≤ end. */
export function shakeoutIn(bars: readonly DailyBar[], start: number, end: number, dir: 1 | -1): boolean {
  let ext = dir === 1 ? bars[start].low : bars[start].high;
  for (let k = start + 1; k <= end; k++) {
    const broke = dir === 1 ? bars[k].low < ext : bars[k].high > ext;
    if (broke) {
      for (let j = k; j <= Math.min(end, k + SPRING_SESSIONS); j++) if (dir === 1 ? bars[j].close > ext : bars[j].close < ext) return true;
      ext = dir === 1 ? bars[k].low : bars[k].high;
    }
  }
  return false;
}

/** Accumulation and distribution on one trading range at D (null when the conditions fail). */
export function classifyRange(
  bars: readonly DailyBar[],
  atr: ReadonlyArray<number | null>,
  pivots: readonly Pivot[],
  d: number,
  r: TradingRange,
): { acc: WyckoffRange | null; dist: WyckoffRange | null } {
  const a = atr[d]!;
  const slice = bars.slice(r.start, r.end + 1);
  const ad = lsSlope(adLine(slice));
  const closeSlopeAtr = lsSlope(slice.map((b) => b.close)) / a;
  const flat = Math.abs(closeSlopeAtr) <= FLAT_CLOSE_ATR + 1e-12;
  const { up, down } = upDownVolume(bars, r.start, r.end);
  const known = (p: Pivot) => p.confirmedAt <= d - 1 && p.i < r.start;
  const lastOf = (kind: "high" | "low") => [...pivots].reverse().find((p) => p.kind === kind && known(p));
  const priorHigh = lastOf("high");
  const priorLow = lastOf("low");
  const accVol = down > 0 ? up / down : up > 0 ? Infinity : 0;
  const distVol = up > 0 ? down / up : down > 0 ? Infinity : 0;
  const acc =
    priorHigh != null && priorHigh.price - r.low >= PRIOR_TREND_ATR * a - 1e-12 && accVol >= VOLUME_RATIO && ad > 0 && flat
      ? { ...r, kind: "acc" as const, shakeout: shakeoutIn(bars, r.start, r.end, 1), volumeRatio: accVol, adSlope: ad, closeSlopeAtr }
      : null;
  const dist =
    priorLow != null && r.high - priorLow.price >= PRIOR_TREND_ATR * a - 1e-12 && distVol >= VOLUME_RATIO && ad < 0 && flat
      ? { ...r, kind: "dist" as const, shakeout: shakeoutIn(bars, r.start, r.end, -1), volumeRatio: distVol, adSlope: ad, closeSlopeAtr }
      : null;
  return { acc, dist };
}

/** The range, accumulation and distribution at every bar (computed once per symbol). */
export function wyckoffSeries(bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, pivots: readonly Pivot[]): WyckoffBar[] {
  return bars.map((_, d) => {
    const range = tradingRangeAt(bars, atr, d);
    if (!range) return { range: null, acc: null, dist: null };
    return { range, ...classifyRange(bars, atr, pivots, d, range) };
  });
}

/** "Sector starting to move" (descriptive): the sector ETF's RS20 vs SPY > 0 and higher than 5 sessions earlier. */
export function sectorMoving(rsNow: number | null, rs5Ago: number | null): boolean | null {
  if (rsNow == null || rs5Ago == null) return null;
  return rsNow > 0 && rsNow > rs5Ago;
}

/** Accumulation ranges per episode (consecutive bars with a range), and how each resolved: up, down or open. */
export function accumulationEpisodes(bars: readonly DailyBar[], series: readonly WyckoffBar[], kind: "acc" | "dist" = "acc"): Array<{ start: number; end: number; shakeout: boolean; broke: "up" | "down" | "open" }> {
  const out: Array<{ start: number; end: number; shakeout: boolean; broke: "up" | "down" | "open" }> = [];
  type Ep = { start: number; end: number; shakeout: boolean; high: number; low: number };
  let cur = null as Ep | null;
  for (let d = 0; d < series.length; d++) {
    const r = series[d][kind];
    if (cur) {
      const c = bars[d].close;
      if (c > cur.high || c < cur.low) {
        out.push({ start: cur.start, end: cur.end, shakeout: cur.shakeout, broke: c > cur.high ? "up" : "down" });
        cur = null;
        continue;
      }
      if (!r) continue;
      const c0: Ep = cur;
      cur = { start: c0.start, end: r.end, high: Math.max(c0.high, r.high), low: Math.min(c0.low, r.low), shakeout: c0.shakeout || r.shakeout };
    } else if (r) cur = { start: r.start, end: r.end, shakeout: r.shakeout, high: r.high, low: r.low };
  }
  if (cur) out.push({ start: cur.start, end: cur.end, shakeout: cur.shakeout, broke: "open" });
  return out;
}
