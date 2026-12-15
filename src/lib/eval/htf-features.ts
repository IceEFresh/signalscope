/**
 * 23j HTF assessment features (log only; docs/WORKFLOW.md 23j, Chris 2026-12-01). Our timeframes are
 * the course's shifted up one level: 1 D (entry) / 1 W (trend) / 1 M (order flow). The stock tools are
 * applied on each timeframe to the stock, its industry ETF, its sector ETF and SPY / QQQ / DIA / IWM.
 *
 * Causal at D: the daily series uses bars ≤ D; weekly and monthly use only completed periods (those
 * that ended before D's period began) plus the current period's open. Weeks are calendar weeks, and a
 * month that starts midweek starts a new week (the course's rule).
 *
 * No population, gate or score uses these: they're trades-CSV columns.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { sma, weekStart } from "@/lib/harvester/universe/bar-features";
import { atrSeries } from "./stp-sim";
import { insideAt, uturnAt } from "@/lib/harvester/universe/stp";
import { zigzag } from "@/lib/harvester/universe/swings";
import { classifyRange, tradingRangeAt } from "./wyckoff";
import { exhaustionAt, saturationAt } from "./moves";

export type Tf = "d" | "w" | "m";
export const TFS: readonly Tf[] = ["d", "w", "m"];
export type Cell = number | string | boolean | null;
export type Features = Record<string, Cell>;

/** Rolling-open windows per timeframe: daily 5 / 20 (week / month), weekly 4 / 13 (month / quarter), monthly 3 / 12 (quarter / year). */
export const ROLLING: Record<Tf, { week: number; month: number }> = { d: { week: 5, month: 20 }, w: { week: 4, month: 13 }, m: { week: 3, month: 12 } };
/** Lookback for the price / RS new-high flags: a year of bars. */
export const NEW_HIGH_BARS: Record<Tf, number> = { d: 252, w: 52, m: 12 };
export const SINCE_MAX = 20;
export const FVG_MIN_ATR = 0.25;
export const FVG_MAX_AGE = 60;

const dateOf = (b: DailyBar) => barDateOf(b) ?? "";
/**
 * The period key of a date: the day, the calendar week cut at month starts, or the month. 23ai: with
 * `calendarWeeks` the week is the true Monday-to-Friday calendar week (not cut at month starts). The default is the 23j week.
 */
export function periodKey(date: string, tf: Tf, calendarWeeks = false): string {
  return tf === "d" ? date : tf === "w" ? (calendarWeeks ? weekStart(date) : `${date.slice(0, 7)}|${weekStart(date)}`) : date.slice(0, 7);
}

export interface TfSeries {
  tf: Tf;
  bars: DailyBar[];
  keys: string[];
  /** Daily index of each period's first and last bar. */
  first: number[];
  last: number[];
  /** The period index of each daily bar. */
  of: number[];
}

/**
 * Weekly / monthly bars from daily bars (open = first open, high / low = extremes, close = last close, volume = sum).
 * 23ai: `opts.calendarWeeks` builds true calendar weeks (E17c / E17d); unset keeps the 23j weeks, cut at month starts.
 */
export function buildTf(daily: readonly DailyBar[], tf: Tf, opts: { calendarWeeks?: boolean } = {}): TfSeries {
  const s: TfSeries = { tf, bars: [], keys: [], first: [], last: [], of: [] };
  for (let i = 0; i < daily.length; i++) {
    const b = daily[i];
    const k = periodKey(dateOf(b), tf, opts.calendarWeeks === true);
    const n = s.bars.length;
    if (n === 0 || s.keys[n - 1] !== k) {
      s.bars.push({ ...b });
      s.keys.push(k);
      s.first.push(i);
      s.last.push(i);
    } else {
      const p = s.bars[n - 1];
      p.high = Math.max(p.high, b.high);
      p.low = Math.min(p.low, b.low);
      p.close = b.close;
      // null stays null when every daily volume in the period is null; a partly null period sums what exists
      p.volume = p.volume == null && b.volume == null ? (null as unknown as number) : (p.volume ?? 0) + (b.volume ?? 0);
      s.last[n - 1] = i;
    }
    s.of.push(s.bars.length - 1);
  }
  return s;
}

/** How many of the series' bars are known at daily bar D: daily through D; weekly / monthly the periods before D's. */
export const completedAt = (s: TfSeries, d: number): number => (s.tf === "d" ? d + 1 : s.of[d]);

/** The open of the first daily bar at or before D whose key matches D's (the current calendar period's open). */
function calendarOpen(daily: readonly DailyBar[], d: number, key: (date: string) => string): number | null {
  const k = key(dateOf(daily[d]));
  let i = d;
  while (i > 0 && key(dateOf(daily[i - 1])) === k) i--;
  return daily[i].open ?? null;
}
const CAL_KEYS: Record<Tf, Array<(date: string) => string>> = {
  d: [(x) => periodKey(x, "w"), (x) => x.slice(0, 7)],
  w: [(x) => x.slice(0, 7), (x) => `${x.slice(0, 4)}Q${Math.floor((Number(x.slice(5, 7)) - 1) / 3)}`],
  m: [(x) => `${x.slice(0, 4)}Q${Math.floor((Number(x.slice(5, 7)) - 1) / 3)}`, (x) => x.slice(0, 4)],
};
const opensState = (close: number, a: number | null, b: number | null): string | null => (a == null || b == null ? null : close > a && close > b ? "up" : close < a && close < b ? "down" : "mixed");

/** Bars since the last bar k ≤ last where `hit(k)`, within SINCE_MAX; null otherwise. */
function since(last: number, hit: (k: number) => boolean): number | null {
  for (let k = last; k >= Math.max(0, last - SINCE_MAX); k--) if (hit(k)) return last - k;
  return null;
}

/** mech1 / mech2 (stp.ts's rules) on bar k of any series: the 20 / 50 SMA state with a close or 10 SMA crossing the 20. */
export function mechAt(closes: readonly number[], bars: readonly DailyBar[], k: number, kind: 1 | 2, dir: 1 | -1): boolean {
  if (k < 1) return false;
  const ma = (p: number, i: number) => sma(closes, p, i);
  const s10 = ma(10, k), s20 = ma(20, k), s50 = ma(50, k), s10p = ma(10, k - 1), s20p = ma(20, k - 1);
  if (s10 == null || s20 == null || s50 == null || s10p == null || s20p == null) return false;
  const b = bars[k], p = bars[k - 1];
  if (kind === 1) return dir === 1 ? s20 >= s50 && s10 <= s20 && p.close <= s20p && b.close > s20 : s20 <= s50 && s10 >= s20 && p.close >= s20p && b.close < s20;
  return dir === 1 ? s20 >= s50 && b.close > s20 && s10p <= s20p && s10 > s20 : s20 <= s50 && b.close < s20 && s10p >= s20p && s10 < s20;
}

/** The base features on one timeframe from its first n bars (the daily bar D's close for the calendar opens). */
export function tfFeatures(bars: readonly DailyBar[], n: number, tf: Tf, opts: { daily: readonly DailyBar[]; d: number }): Features {
  const out: Features = {};
  const sl = bars.slice(0, n);
  const t = n - 1;
  const keys = ["ma_stack", "c_vs_sma10", "c_vs_sma20", "c_vs_sma50", "c_vs_sma200", "sma10_slope", "sma20_slope", "sma50_slope", "sma200_slope", "opens_cal", "opens_roll", "inside_since", "butn_since", "brutn_since", "mech1_up_since", "mech1_dn_since", "mech2_up_since", "mech2_dn_since", "inside_brk", "sr_res_atr", "sr_sup_atr", "wyckoff", "exh_up", "exh_dn", "sat_up", "sat_dn"];
  for (const k of keys) out[k] = null;
  const dClose = opts.daily[opts.d].close;
  const cal = CAL_KEYS[tf].map((k) => calendarOpen(opts.daily, opts.d, k));
  out.opens_cal = opensState(dClose, cal[0], cal[1]);
  if (t < 1) return out;
  const closes = sl.map((b) => b.close);
  const c = closes[t];
  const ma = (p: number, i = t) => sma(closes, p, i);
  const s = { 10: ma(10), 20: ma(20), 50: ma(50), 200: ma(200) } as Record<number, number | null>;
  for (const p of [10, 20, 50, 200]) {
    const now = s[p];
    const prev = ma(p, t - 1);
    out[`c_vs_sma${p}`] = now == null ? null : c > now ? 1 : c < now ? -1 : 0;
    out[`sma${p}_slope`] = now == null || prev == null ? null : now > prev ? 1 : now < prev ? -1 : 0;
  }
  if (s[10] != null && s[20] != null && s[50] != null && s[200] != null)
    out.ma_stack = s[10]! > s[20]! && s[20]! > s[50]! && s[50]! > s[200]! ? "bull" : s[10]! < s[20]! && s[20]! < s[50]! && s[50]! < s[200]! ? "bear" : "mixed";
  const w = ROLLING[tf];
  const wi = t - (w.week - 1);
  const mi = t - (w.month - 1);
  out.opens_roll = wi < 0 || mi < 0 ? null : opensState(c, sl[wi].open ?? null, sl[mi].open ?? null);
  // STP triggers on this timeframe and the bars since each fired
  const mech = (k: number, kind: 1 | 2, dir: 1 | -1) => mechAt(closes, sl, k, kind, dir);
  out.inside_since = since(t, (k) => insideAt(sl, k));
  out.butn_since = since(t, (k) => uturnAt(sl, k, w) === 1);
  out.brutn_since = since(t, (k) => uturnAt(sl, k, w) === -1);
  out.mech1_up_since = since(t, (k) => mech(k, 1, 1));
  out.mech1_dn_since = since(t, (k) => mech(k, 1, -1));
  out.mech2_up_since = since(t, (k) => mech(k, 2, 1));
  out.mech2_dn_since = since(t, (k) => mech(k, 2, -1));
  // An inside bar broken by the next bar's close
  if (t >= 2 && sl[t - 1].high <= sl[t - 2].high && sl[t - 1].low >= sl[t - 2].low) out.inside_brk = c > sl[t - 1].high ? 1 : c < sl[t - 1].low ? -1 : 0;
  const atr = atrSeries(sl);
  const a = atr[t];
  if (a != null) {
    // Nearest confirmed k = 2 swing resistance above and support below, in ATR of this timeframe
    let res: number | null = null;
    let sup: number | null = null;
    for (const p of zigzag(sl, 2, atr))
      if (p.confirmedAt <= t) {
        if (p.kind === "high" && p.price > c && (res == null || p.price < res)) res = p.price;
        if (p.kind === "low" && p.price < c && (sup == null || p.price > sup)) sup = p.price;
      }
    out.sr_res_atr = res == null ? null : (res - c) / a;
    out.sr_sup_atr = sup == null ? null : (c - sup) / a;
    const r = tradingRangeAt(sl, atr, t);
    if (r) {
      const w2 = classifyRange(sl, atr, zigzag(sl, 2, atr).filter((p) => p.confirmedAt <= t), t, r);
      out.wyckoff = w2.acc ? "accumulation" : w2.dist ? "distribution" : "chop";
    } else out.wyckoff = "none";
    out.exh_up = exhaustionAt(sl, closes, atr, t, 1);
    out.exh_dn = exhaustionAt(sl, closes, atr, t, -1);
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = Math.max(0, t - 20); k < t; k++) {
      hi = Math.max(hi, sl[k].high);
      lo = Math.min(lo, sl[k].low);
    }
    if (Number.isFinite(hi)) {
      out.sat_up = saturationAt(sl, atr, t, 1, hi);
      out.sat_dn = saturationAt(sl, atr, t, -1, lo);
    }
  }
  return out;
}

/** The RS line (close ÷ benchmark close, matched by period key) and price at a new high over a year of bars. */
export function newHighFlags(s: TfSeries, n: number, bench: TfSeries | null, tf: Tf): { price_nh: boolean | null; rs_nh: boolean | null } {
  const t = n - 1;
  const L = NEW_HIGH_BARS[tf];
  if (t < L) return { price_nh: null, rs_nh: null };
  let maxC = -Infinity;
  for (let k = t - L; k < t; k++) maxC = Math.max(maxC, s.bars[k].close);
  const price_nh = s.bars[t].close >= maxC;
  if (!bench) return { price_nh, rs_nh: null };
  const bk = new Map(bench.keys.map((k, i) => [k, bench.bars[i].close]));
  const rs = (k: number) => {
    const b = bk.get(s.keys[k]);
    return b != null && b > 0 ? s.bars[k].close / b : null;
  };
  const now = rs(t);
  if (now == null) return { price_nh, rs_nh: null };
  let maxR = -Infinity;
  for (let k = t - L; k < t; k++) {
    const r = rs(k);
    if (r != null) maxR = Math.max(maxR, r);
  }
  return { price_nh, rs_nh: Number.isFinite(maxR) ? now >= maxR : null };
}

// ── Fair value gaps (Chris, 2026-12-01) ──────────────────────────────────────────────────────────

export interface Fvg {
  dir: 1 | -1;
  /** The bar the gap formed on. */
  t: number;
  bottom: number;
  top: number;
  tested: number;
}

/**
 * Active gaps at bar `last` (bars ≤ last only). A bullish gap forms at t when low[t] > high[t−2] by ≥
 * 0.25 ATR(t); its zone is [high[t−2], low[t]]. It's invalidated by a close below its bottom (the far
 * side); a later low inside the zone without that close counts as a test. Bearish mirrors. Gaps older
 * than 60 bars drop off.
 */
export function activeFvgs(bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, last: number): Fvg[] {
  const out: Fvg[] = [];
  for (let t = Math.max(2, last - FVG_MAX_AGE); t <= last; t++) {
    const a = atr[t];
    if (a == null || !(a > 0)) continue;
    const gaps: Fvg[] = [];
    if (bars[t].low - bars[t - 2].high >= FVG_MIN_ATR * a) gaps.push({ dir: 1, t, bottom: bars[t - 2].high, top: bars[t].low, tested: 0 });
    if (bars[t - 2].low - bars[t].high >= FVG_MIN_ATR * a) gaps.push({ dir: -1, t, bottom: bars[t].high, top: bars[t - 2].low, tested: 0 });
    for (const g of gaps) {
      let alive = true;
      for (let k = t + 1; k <= last && alive; k++) {
        const b = bars[k];
        if (g.dir === 1 ? b.close < g.bottom : b.close > g.top) alive = false;
        else if (g.dir === 1 ? b.low <= g.top : b.high >= g.bottom) g.tested++;
      }
      if (alive) out.push(g);
    }
  }
  return out;
}

/** The FVG columns at bar `last`: nearest active bullish gap below the close and bearish above it, and the hold flags. */
export function fvgFeatures(bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, last: number): Features {
  const out: Features = { fvg_bull_dist_atr: null, fvg_bull_height_atr: null, fvg_bull_age: null, fvg_bull_tested: null, fvg_bear_dist_atr: null, fvg_bear_height_atr: null, fvg_bear_age: null, fvg_bear_tested: null, fvg_hold_bull: null, fvg_hold_bear: null };
  const a = atr[last];
  if (last < 2 || a == null || !(a > 0)) return out;
  const c = bars[last].close;
  const gaps = activeFvgs(bars, atr, last);
  const bull = gaps.filter((g) => g.dir === 1 && g.top < c).sort((x, y) => y.top - x.top)[0];
  const bear = gaps.filter((g) => g.dir === -1 && g.bottom > c).sort((x, y) => x.bottom - y.bottom)[0];
  if (bull) Object.assign(out, { fvg_bull_dist_atr: (c - bull.top) / a, fvg_bull_height_atr: (bull.top - bull.bottom) / a, fvg_bull_age: last - bull.t, fvg_bull_tested: bull.tested });
  if (bear) Object.assign(out, { fvg_bear_dist_atr: (bear.bottom - c) / a, fvg_bear_height_atr: (bear.top - bear.bottom) / a, fvg_bear_age: last - bear.t, fvg_bear_tested: bear.tested });
  // Held: within the last 3 bars a low (high) entered a gap that's still active
  const recent = (k: number) => k > last - 3 && k <= last;
  out.fvg_hold_bull = gaps.some((g) => g.dir === 1 && [...Array(3).keys()].map((x) => last - x).some((k) => recent(k) && k > g.t && bars[k].low <= g.top));
  out.fvg_hold_bear = gaps.some((g) => g.dir === -1 && [...Array(3).keys()].map((x) => last - x).some((k) => recent(k) && k > g.t && bars[k].high >= g.bottom));
  return out;
}

// ── Column list ──────────────────────────────────────────────────────────────────────────────────

export const TF_KEYS = ["ma_stack", "c_vs_sma10", "c_vs_sma20", "c_vs_sma50", "c_vs_sma200", "sma10_slope", "sma20_slope", "sma50_slope", "sma200_slope", "opens_cal", "opens_roll", "inside_since", "butn_since", "brutn_since", "mech1_up_since", "mech1_dn_since", "mech2_up_since", "mech2_dn_since", "inside_brk", "sr_res_atr", "sr_sup_atr", "wyckoff", "exh_up", "exh_dn", "sat_up", "sat_dn", "price_nh"] as const;
export const FVG_KEYS = ["fvg_bull_dist_atr", "fvg_bull_height_atr", "fvg_bull_age", "fvg_bull_tested", "fvg_bear_dist_atr", "fvg_bear_height_atr", "fvg_bear_age", "fvg_bear_tested", "fvg_hold_bull", "fvg_hold_bear"] as const;
export const CONTEXT_SERIES = ["sec", "ind", "mkt_spy", "mkt_qqq", "mkt_dia", "mkt_iwm"] as const;
export type ContextSeries = (typeof CONTEXT_SERIES)[number];
export const CONTEXT_SYMBOL: Record<Exclude<ContextSeries, "sec" | "ind">, string> = { mkt_spy: "SPY", mkt_qqq: "QQQ", mkt_dia: "DIA", mkt_iwm: "IWM" };

/** Every 23j column, in CSV order. */
export const HTF_COLS: readonly string[] = [
  ...TFS.flatMap((tf) => [...TF_KEYS.map((k) => `${tf}_${k}`), `${tf}_rs_spy_nh`, `${tf}_rs_sec_nh`]),
  ...(["d", "w"] as const).flatMap((tf) => FVG_KEYS.map((k) => `${tf}_${k}`)),
  "rs26_pct",
  "sec_rank_1w",
  "sec_rank_1m",
  "sec_rank_1q",
  ...CONTEXT_SERIES.flatMap((p) => TFS.flatMap((tf) => [...TF_KEYS.map((k) => `${p}_${tf}_${k}`), ...(p === "sec" || p === "ind" ? [`${p}_${tf}_rs_spy_nh`] : [])])),
];

/**
 * One series' features at daily bar D on every timeframe (prefix applied by the caller). `bench` and
 * `sector` are the SPY and sector-ETF series for the RS new-high flags (stock only).
 */
export function seriesFeaturesAt(
  daily: readonly DailyBar[],
  tfs: Record<Tf, TfSeries>,
  d: number,
  rs: { spy?: Record<Tf, TfSeries> | null; sec?: Record<Tf, TfSeries> | null; fvg?: boolean } = {},
): Features {
  const out: Features = {};
  for (const tf of TFS) {
    const s = tfs[tf];
    const n = completedAt(s, d);
    const f = tfFeatures(s.bars, n, tf, { daily, d });
    for (const k of Object.keys(f)) out[`${tf}_${k}`] = f[k];
    const nh = newHighFlags(s, n, rs.spy?.[tf] ?? null, tf);
    out[`${tf}_price_nh`] = nh.price_nh;
    if (rs.spy !== undefined) out[`${tf}_rs_spy_nh`] = nh.rs_nh;
    if (rs.sec !== undefined) out[`${tf}_rs_sec_nh`] = rs.sec ? newHighFlags(s, n, rs.sec[tf], tf).rs_nh : null;
    if (rs.fvg && tf !== "m" && n >= 3) {
      const sl = s.bars.slice(0, n);
      const atr = atrSeries(sl);
      const g = fvgFeatures(sl, atr, n - 1);
      for (const k of Object.keys(g)) out[`${tf}_${k}`] = g[k];
    }
  }
  return out;
}

/** Percentile (0–100) of `x` within `sorted` (ascending); null for an empty list. */
export function percentileOf(sorted: readonly number[], x: number): number | null {
  if (!sorted.length) return null;
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (sorted[m] < x) lo = m + 1;
    else hi = m;
  }
  let eq = lo;
  while (eq < sorted.length && sorted[eq] === x) eq++;
  return (100 * (lo + eq)) / 2 / sorted.length;
}

/** The sector's rank of 11 (1 = strongest) by return over n sessions at a date; null without data. */
export function sectorRank(returns: ReadonlyMap<string, number | null>, sectorEtf: string | null): number | null {
  if (!sectorEtf) return null;
  const mine = returns.get(sectorEtf);
  if (mine == null) return null;
  return 1 + [...returns.values()].filter((r) => r != null && r > mine).length;
}

/**
 * 23g E4 estimator (e): every active opposing fair value gap at daily bar D, on the daily bars ≤ D and
 * the completed weekly bars, as its near and far side. Longs see bearish gaps (near = bottom, far =
 * top), shorts bullish gaps (near = top, far = bottom). `weekly` is buildTf(daily, "w"), built once per symbol.
 */
export function fvgNearSides(daily: readonly DailyBar[], weekly: TfSeries, d: number, dir: 1 | -1): Array<{ near: number; far: number }> {
  const out: Array<{ near: number; far: number }> = [];
  const take = (bars: readonly DailyBar[]) => {
    if (bars.length < 3) return;
    for (const g of activeFvgs(bars, atrSeries(bars), bars.length - 1)) if (g.dir === -dir) out.push(dir === 1 ? { near: g.bottom, far: g.top } : { near: g.top, far: g.bottom });
  };
  take(daily.slice(0, d + 1));
  take(weekly.bars.slice(0, completedAt(weekly, d)));
  return out;
}
