/**
 * P3-0k4: moves, not legs (docs/PHASE3-PREP.md §P3-0k4). Replaces the P3-0k3 room gate.
 * Provisional: set after the second P3-0k3 run (#100). Pure; every decision at bar t uses bars ≤ t.
 *
 * A move is a run of pushes and pauses in one direction. One move per direction is active at a
 * time; start signals during an active move are ignored. Long (shorts mirrored):
 * - start, the first of: (1) a confirmed k = 2 swing low above the previous confirmed swing low
 *   (start = the low's bar, known from its confirmation bar); (2) a butn trigger, rolling or
 *   calendar (start = the trigger bar); (3) a range breakout: close > the prior 20 sessions' high,
 *   that range (max high − min low) ≤ 3 × ATR14, and F25 or F22 passing that day.
 * - move low: the lowest low from the start bar back to the last confirmed swing high (a
 *   breakout: the range low).
 * - end, the first of (the bar it's known): (1) a brutn trigger (v2055: volume above its
 *   prior-20 average is part of the definition); (2) a close below a level armed by mX or pmX (low − fudge on the bar the rule fired;
 *   a newer signal replaces it, a close at a new move high disarms it); (3) a lower confirmed swing
 *   high, then a close below the last confirmed swing low; (4) for a breakout start, a close back
 *   below the range low.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { etParts } from "@/lib/harvester/universe/bar-metrics";
import { sma, weekStart } from "@/lib/harvester/universe/bar-features";
import { avgVolumePrior, htfOpensAt, periodOpenAt, volumeVsPrior } from "@/lib/harvester/universe/stp";
import type { Pivot } from "@/lib/harvester/universe/swings";
import { barFudge, type Dir } from "./stp-sim";
import { tradingRangeAt, type WyckoffBar } from "./wyckoff";

export type MoveStartType = "htf" | "swing" | "uturn" | "breakout";
export type MoveEndType = "weekly" | "uturn_volume" | "saturation" | "mx_break" | "structure" | "failed_breakout" | "distribution" | "exhaustion";
export const MOVE_START_TYPES: readonly MoveStartType[] = ["htf", "swing", "uturn", "breakout"];
export const MOVE_END_TYPES: readonly MoveEndType[] = ["weekly", "uturn_volume", "saturation", "mx_break", "structure", "failed_breakout", "distribution", "exhaustion"];

export const RANGE_SESSIONS = 20;
export const RANGE_ATR = 3;
export const VOLUME_SESSIONS = 20;
export const PROFILE_MOVE_SESSIONS = 750;
export const MIN_PROFILE_MOVES = 3;
/** A completed move under this many ATR is a failed start: counted, never in the profile. */
export const FAILED_START_ATR = 1;
export const GATE_PAUSES = [1, 2] as const;
export const GATE_MOVE_USED = 0.5;
/** HTF amendment (Chris, 2026-11-29): the 20-week SMA, rising vs 4 weeks earlier. */
export const HTF_SMA_WEEKS = 20;
export const HTF_RISING_WEEKS = 4;
export const ROLLING_MONTH = 20;
/** A move needs ≥ 3 sessions from start to extreme (both counted). */
export const MIN_MOVE_SESSIONS = 3;
/** Exhaustion (MOD2 volume rule 7): close beyond sma20 ± 3 × ATR14 with volume > 1.5 × average. */
export const EXHAUSTION_ATR = 3;
export const EXHAUSTION_VOLUME = 1.5;

export interface MoveOptions {
  /** HTF amendment (primary): moves from the weekly / monthly state. false = the daily-only detector (descriptive). */
  htf: boolean;
  /** HTF state needs close beyond the monthly or the rolling-20 open. */
  htfMonthly: boolean;
  /** End on a weekly close with the HTF state no longer in the move's direction. */
  endWeekly: boolean;
  /** Daily end rules end a move only on a close beyond the daily 20 SMA (else a pause warning), always, or never. */
  dailyEnds: "below_sma20" | "any" | "off";
  /**
   * Exhaustion. "bar_stop" (primary, Chris 2026-11-30): the exhaustion bar arms a bar stop (its low − fudge;
   * shorts high + fudge) and a later bar trading through it ends the move, regardless of the 20 SMA.
   * "daily": a daily end rule (a pause warning above the 20 SMA); "any": ends on the bar; "off".
   */
  endExhaustion: "bar_stop" | "daily" | "any" | "off";
  /** Max 20-session range for a breakout, in ATR14. */
  rangeAtr: number;
  /** Require F25/F22 (shorts F08/F13) on the breakout bar. */
  breakoutFilter: boolean;
  /** End on an opposite U-turn (v2055: the U-turn itself needs volume above the prior-20 average). */
  endUturn: boolean;
  /** mX/pmX: arm a level and end on its break (primary), end when the rule fires, or never. */
  endMx: "arm" | "fire" | "off";
  endStructure: boolean;
  endFailedBreakout: boolean;
  /** Livermore saturation: volume > 2 × average, a high within 0.5 ATR of the move high, a close in the lower half. */
  endSaturation: boolean;
  /** Wyckoff: a distribution range within 1 ATR of the move high, then a close below its low (shorts: accumulation). */
  endDistribution: boolean;
  /**
   * 23d E2a (exploration): pullbacks are pauses. The U-turn, saturation, mX/pmX (fire or an armed level
   * broken), failed-breakout, distribution and exhaustion rules never end a move; a bar on which any
   * of them fires logs one pause warning (an armed level is used up when it logs). The move ends only
   * on structure (a lower swing high, then a close beyond the last confirmed swing low, whatever the
   * 20 SMA) or the weekly HTF close. Absent / false: primary.
   */
  pullbackPauses?: boolean;
  /** 23d E2b (exploration): false = an HTF flip alone doesn't start a move; the first daily start while the HTF state holds does. Absent / true: primary. */
  htfStart?: boolean;
}

export const MOVE_PRIMARY: MoveOptions = { htf: true, htfMonthly: true, endWeekly: true, dailyEnds: "below_sma20", endExhaustion: "bar_stop", rangeAtr: RANGE_ATR, breakoutFilter: true, endUturn: true, endMx: "arm", endStructure: true, endFailedBreakout: true, endSaturation: true, endDistribution: true };

/** Descriptive variants (§P3-0k4 items 3 and 4). */
export const MOVE_VARIANTS: Record<string, MoveOptions> = {
  primary: MOVE_PRIMARY,
  "daily-only (before the HTF amendment)": { ...MOVE_PRIMARY, htf: false, endWeekly: false, dailyEnds: "any", endExhaustion: "off" },
  "weekly close only": { ...MOVE_PRIMARY, dailyEnds: "off", endExhaustion: "off" },
  "daily end rules regardless of the 20 SMA": { ...MOVE_PRIMARY, dailyEnds: "any" },
  "no monthly condition": { ...MOVE_PRIMARY, htfMonthly: false },
  "exhaustion ends regardless of the 20 SMA": { ...MOVE_PRIMARY, endExhaustion: "any" },
  "exhaustion as a daily end rule (warning above the 20 SMA)": { ...MOVE_PRIMARY, endExhaustion: "daily" },
  "mX/pmX firing ends": { ...MOVE_PRIMARY, endMx: "fire" },
  "structure only": { ...MOVE_PRIMARY, endUturn: false, endMx: "off", endFailedBreakout: false, endSaturation: false, endDistribution: false },
  "range 2 ATR": { ...MOVE_PRIMARY, rangeAtr: 2 },
  "range 4 ATR": { ...MOVE_PRIMARY, rangeAtr: 4 },
  "breakout without Finviz": { ...MOVE_PRIMARY, breakoutFilter: false },
  "saturation off": { ...MOVE_PRIMARY, endSaturation: false },
  "distribution off": { ...MOVE_PRIMARY, endDistribution: false },
};

export interface MoveTrigger {
  i: number;
  dir: Dir;
  type: string;
}

export interface MoveInputs {
  bars: readonly DailyBar[];
  /** k = 2 zigzag pivots. */
  pivots: readonly Pivot[];
  atr: ReadonlyArray<number | null>;
  /** STP triggers, calendar and rolling (butn/brutn used here). */
  triggers: readonly MoveTrigger[];
  /** F25 or F22 (long) / F08 or F13 (short) passing on bar i. */
  breakoutScreen: (i: number, dir: Dir) => boolean;
  /** Wyckoff: the range / accumulation / distribution at each bar (the distribution end rule); absent → rule off. */
  wyckoff?: ReadonlyArray<WyckoffBar>;
  /** HTF state per bar (htfStateSeries with the monthly condition), computed once per symbol; absent → computed here. */
  htfState?: ReadonlyArray<1 | -1 | 0 | null>;
}

export interface Move {
  dir: Dir;
  startType: MoveStartType;
  startBar: number;
  /** The bar the start is known (a swing low's confirmation bar; else the start bar). */
  knownAt: number;
  /** The move low (long) / high (short) gains are measured from. */
  anchor: number;
  /** Breakout starts: the range low (long) / high (short). */
  rangeEdge: number | null;
  atrStart: number;
  /** The move's extreme so far (high for longs). */
  extreme: number;
  /** Hindsight: the bar of the extreme before the end (size, duration and drawing use it). */
  extremeBar: number;
  endType: MoveEndType | null;
  /** end_known_bar: the bar the end rule fired; null while open. Anything used at D needs endBar ≤ D. */
  endBar: number | null;
  /** An exhaustion bar-stop end: the stop level that was traded through (exit D fills there); else null. */
  endStop?: number | null;
  /** (extreme − anchor) ÷ ATR14 at the start. */
  size: number;
  /** Pushes: confirmed pauses inside the move + 1. */
  legs: number;
  /** Depth of each pause (confirmed swing high → next confirmed swing low inside the move), ATR. */
  pauses: number[];
  /** Sessions start → extreme_bar (HTF), else start → end. */
  duration: number;
  failed: boolean;
  /** HTF: the move's high and low both stayed inside the trading range active at its start (excluded from the profile). */
  chop: boolean;
  /** HTF: daily end rules that fired while the close held beyond the 20 SMA. */
  pauseWarnings: number;
}

const dateKey = (b: DailyBar) => (b.time != null ? etParts(new Date(b.time * 1000)).date : null);

/**
 * HTF state per bar (+1 htf_long, −1 htf_short, 0 htf_none, null without data). Long: close > the
 * 20-week SMA (the last 19 completed weekly closes plus this close as the current week), that SMA
 * higher than the 20-week SMA at the weekly close 4 weeks earlier, and (with `monthly`) close > the
 * monthly open or the rolling-20 open. Short mirrored. Bar i uses bars ≤ i only.
 */
export function htfStateSeries(bars: readonly DailyBar[], monthly = true): Array<1 | -1 | 0 | null> {
  const out: Array<1 | -1 | 0 | null> = [];
  const wc: number[] = []; // completed weekly closes
  let wk: string | null = null;
  for (let i = 0; i < bars.length; i++) {
    const d = dateKey(bars[i]);
    const k = d ? weekStart(d) : null;
    if (wk != null && k !== wk) wc.push(bars[i - 1].close);
    wk = k;
    const w = wc.length;
    if (w < HTF_SMA_WEEKS - 1 + HTF_RISING_WEEKS || k == null) {
      out.push(null);
      continue;
    }
    const c = bars[i].close;
    let s = c;
    for (let j = w - (HTF_SMA_WEEKS - 1); j < w; j++) s += wc[j];
    const smaNow = s / HTF_SMA_WEEKS;
    let s4 = 0;
    for (let j = w - HTF_RISING_WEEKS - (HTF_SMA_WEEKS - 1); j <= w - HTF_RISING_WEEKS; j++) s4 += wc[j];
    const sma4 = s4 / HTF_SMA_WEEKS;
    const mOpen = periodOpenAt(bars, i, "month");
    const rOpen = i >= ROLLING_MONTH - 1 ? (bars[i - (ROLLING_MONTH - 1)].open ?? null) : null;
    const opensOk = (dir: 1 | -1) => !monthly || (mOpen != null && dir * (c - mOpen) > 0) || (rOpen != null && dir * (c - rOpen) > 0);
    if (c > smaNow && smaNow > sma4 && opensOk(1)) out.push(1);
    else if (c < smaNow && smaNow < sma4 && opensOk(-1)) out.push(-1);
    else out.push(0);
  }
  return out;
}

/** Bar t is the last session of its calendar week (the next bar starts a new week; the last bar: a Friday). */
export function isWeekEnd(bars: readonly DailyBar[], t: number): boolean {
  const d = dateKey(bars[t]);
  if (!d) return false;
  if (t + 1 < bars.length) {
    const n = dateKey(bars[t + 1]);
    return n != null && weekStart(n) !== weekStart(d);
  }
  return new Date(`${d}T12:00:00Z`).getUTCDay() === 5;
}

/** Exhaustion on bar t against a move in `dir`: close beyond sma20 ± 3 × ATR14 and volume > 1.5 × the prior-20 average. */
export function exhaustionAt(bars: readonly DailyBar[], closes: readonly number[], atr: ReadonlyArray<number | null>, t: number, dir: Dir): boolean {
  const s20 = sma(closes, 20, t);
  const a = atr[t];
  const av = avgVolumePrior(bars, t);
  const v = bars[t].volume;
  if (s20 == null || a == null || av == null || v == null) return false;
  return dir * (closes[t] - (s20 + dir * EXHAUSTION_ATR * a)) > 0 && v > EXHAUSTION_VOLUME * av;
}

const crossesBelow = (p: number | null, pl: number | null, c: number | null, cl: number | null) => p != null && pl != null && c != null && cl != null && p >= pl && c < cl;
const crossesAbove = (p: number | null, pl: number | null, c: number | null, cl: number | null) => p != null && pl != null && c != null && cl != null && p <= pl && c > cl;

/** mX (close × sma20, or sma10 × sma20) or pmX (trend[t−1] ≥ 1 and close × sma10) against the move on bar t. */
export function mxPmxFires(bars: readonly DailyBar[], closes: readonly number[], t: number, dir: Dir): boolean {
  if (t < 1) return false;
  const below = dir === 1 ? crossesBelow : crossesAbove;
  const s10 = sma(closes, 10, t);
  const s20 = sma(closes, 20, t);
  const s10p = sma(closes, 10, t - 1);
  const s20p = sma(closes, 20, t - 1);
  if (below(closes[t - 1], s20p, closes[t], s20) || below(s10p, s20p, s10, s20)) return true;
  const td = htfOpensAt(bars, t - 1);
  return td != null && dir * td >= 1 && below(closes[t - 1], s10p, closes[t], s10);
}

/** Mean volume of the n sessions before t (v2055's average; one definition in stp.ts). */
export const avgVolume = (bars: readonly DailyBar[], t: number, n = VOLUME_SESSIONS): number | null => avgVolumePrior(bars, t, n);

/** Bar t's volume against its prior-20-session average; null when either is missing. Equal is neither. */
export const volumeVsAverage = volumeVsPrior;

export const SATURATION_VOLUME = 2;
/** Wyckoff distribution end: the range's high within this many ATR of the move high. */
export const DIST_NEAR_ATR = 1;
export const SATURATION_NEAR_ATR = 0.5;

/**
 * Livermore saturation on bar t against a move whose extreme before t is `prevExtreme` (long:
 * the move high): volume > 2 × the prior-20 average, a high within 0.5 × ATR14 of the move high
 * (or a new high), and a close in the lower half of the bar's range (strictly below the midpoint).
 * Shorts mirrored. Missing volume or ATR → no.
 */
export function saturationAt(bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, t: number, dir: Dir, prevExtreme: number): boolean {
  const b = bars[t];
  const a = atr[t];
  const av = avgVolume(bars, t);
  if (b.volume == null || av == null || a == null) return false;
  if (!(b.volume > SATURATION_VOLUME * av)) return false;
  const near = dir === 1 ? b.high >= prevExtreme - SATURATION_NEAR_ATR * a : b.low <= prevExtreme + SATURATION_NEAR_ATR * a;
  const mid = (b.high + b.low) / 2;
  return near && (dir === 1 ? b.close < mid : b.close > mid);
}

/** Every move in one direction, plus the move active after each bar (null = none). */
export function detectMoves(inp: MoveInputs, dir: Dir, opts: MoveOptions = MOVE_PRIMARY): { moves: Move[]; activeAt: Array<Move | null> } {
  const { bars, pivots, atr } = inp;
  const n = bars.length;
  const closes = bars.map((b) => b.close);
  const hi = (k: number) => (dir === 1 ? bars[k].high : bars[k].low); // the move's direction
  const lo = (k: number) => (dir === 1 ? bars[k].low : bars[k].high); // against it
  const better = (a: number, b: number) => dir * (a - b) > 0;
  const startKind = dir === 1 ? "low" : "high";
  const endKind = dir === 1 ? "high" : "low";
  const confirmedOn = new Map<number, Pivot[]>();
  for (const p of pivots) (confirmedOn.get(p.confirmedAt) ?? confirmedOn.set(p.confirmedAt, []).get(p.confirmedAt)!).push(p);
  const triggersOn = new Map<number, MoveTrigger[]>();
  for (const s of inp.triggers) (triggersOn.get(s.i) ?? triggersOn.set(s.i, []).get(s.i)!).push(s);
  const startUturn = dir === 1 ? "butn" : "brutn";
  const endUturn = dir === 1 ? "brutn" : "butn";
  const htf = !opts.htf ? null : opts.htfMonthly && inp.htfState ? inp.htfState : htfStateSeries(bars, opts.htfMonthly);
  const htfOn = (t: number) => htf != null && t >= 0 && htf[t] === dir;

  const moves: Move[] = [];
  const activeAt: Array<Move | null> = new Array(n).fill(null);
  let lastStartPivot: Pivot | null = null; // last confirmed swing low (long)
  let lastEndPivot: Pivot | null = null; // last confirmed swing high (long)
  let m: Move | null = null;
  let armed: number | null = null;
  let exhStop: number | null = null; // exhaustion bar stop (long: the exhaustion bar's low − fudge)
  let distLevel: number | null = null; // Wyckoff: the low of a distribution range near the move high (long)
  let lowerEnd = false; // a lower confirmed swing high inside the move (long)
  let prevEndPivotInMove: Pivot | null = null;
  let failedLogged = false; // E2a: a failed breakout logs one pause per move

  const finish = (t: number, type: MoveEndType) => {
    const mv = m!;
    mv.endType = type;
    mv.endBar = t;
    mv.endStop = type === "exhaustion" && opts.endExhaustion === "bar_stop" ? exhStop : null;
    mv.duration = opts.htf ? mv.extremeBar - mv.startBar : t - mv.startBar;
    // Pauses: a confirmed swing high, then the next confirmed swing low, both inside the move and known by t
    const inside = pivots.filter((p) => p.i >= mv.startBar && p.confirmedAt <= t).sort((a, b) => a.i - b.i);
    mv.pauses = [];
    for (let k = 0; k < inside.length - 1; k++)
      if (inside[k].kind === endKind && inside[k + 1].kind === startKind) mv.pauses.push(Math.abs(inside[k].price - inside[k + 1].price) / mv.atrStart);
    mv.legs = mv.pauses.length + 1;
    mv.size = (dir * (mv.extreme - mv.anchor)) / mv.atrStart;
    mv.failed = mv.size < FAILED_START_ATR || (opts.htf && mv.extremeBar - mv.startBar + 1 < MIN_MOVE_SESSIONS);
    if (opts.htf) {
      // Chop: the move's high and low both inside the trading range active at its start
      const r = inp.wyckoff ? inp.wyckoff[mv.startBar]?.range ?? null : tradingRangeAt(bars, atr, mv.startBar);
      if (r) {
        let h = -Infinity;
        let l = Infinity;
        for (let k = mv.startBar; k <= t; k++) {
          h = Math.max(h, bars[k].high);
          l = Math.min(l, bars[k].low);
        }
        mv.chop = h <= r.high && l >= r.low;
      }
    }
    moves.push(mv);
    m = null;
    armed = null;
    distLevel = null;
    exhStop = null;
  };

  for (let t = 0; t < n; t++) {
    const newPivots = confirmedOn.get(t) ?? [];
    if (m) {
      const mv = m as Move;
      const prevExtreme = mv.extreme;
      if (better(hi(t), mv.extreme)) {
        mv.extreme = hi(t);
        mv.extremeBar = t;
      }
      // Structure: a lower swing high confirmed inside the move
      for (const p of newPivots)
        if (p.kind === endKind && p.i >= mv.startBar) {
          if (prevEndPivotInMove ? better(prevEndPivotInMove.price, p.price) : lastEndPivot != null && better(lastEndPivot.price, p.price)) lowerEnd = true;
          prevEndPivotInMove = p;
        }
      let end: MoveEndType | null = null;
      // Exhaustion bar stop: a bar trading through the armed level ends the move (a stop, not a close rule)
      const exhHit = opts.endExhaustion === "bar_stop" && exhStop != null && dir * (lo(t) - exhStop) < 0;
      if (opts.pullbackPauses) {
        // 23d E2a: the pullback rules log a pause; only structure and the weekly HTF close end the move
        let pause = false;
        if (opts.endUturn && (triggersOn.get(t) ?? []).some((s) => s.type === endUturn && s.dir === -dir)) pause = true;
        if (opts.endSaturation && saturationAt(bars, atr, t, dir, prevExtreme)) pause = true;
        if (opts.endMx === "arm" && armed != null && dir * (closes[t] - armed) < 0) {
          pause = true;
          armed = null;
        }
        if (opts.endMx === "fire" && mxPmxFires(bars, closes, t, dir)) pause = true;
        if (opts.endFailedBreakout && !failedLogged && mv.startType === "breakout" && mv.rangeEdge != null && dir * (closes[t] - mv.rangeEdge) < 0) {
          pause = true;
          failedLogged = true;
        }
        if (opts.endDistribution && inp.wyckoff) {
          const w = inp.wyckoff[t];
          const opp = dir === 1 ? w?.dist : w?.acc;
          const a = atr[t];
          if (opp && a != null && Math.abs((dir === 1 ? opp.high : opp.low) - prevExtreme) <= DIST_NEAR_ATR * a + 1e-12) distLevel = dir === 1 ? opp.low : opp.high;
          if (distLevel != null && dir * (closes[t] - distLevel) < 0) {
            pause = true;
            distLevel = null;
          }
        }
        if ((opts.endExhaustion === "daily" || opts.endExhaustion === "any") && exhaustionAt(bars, closes, atr, t, dir)) pause = true;
        if (exhHit) {
          pause = true;
          exhStop = null;
        }
        if (pause) mv.pauseWarnings++;
        const lastStartP = newPivots.filter((p) => p.kind === startKind).at(-1) ?? lastStartPivot;
        if (opts.endStructure && lowerEnd && lastStartP && dir * (closes[t] - lastStartP.price) < 0) end = "structure";
        if (!end && opts.htf && opts.endWeekly && isWeekEnd(bars, t) && !htfOn(t)) end = "weekly";
      } else {
        if (opts.endUturn && (triggersOn.get(t) ?? []).some((s) => s.type === endUturn && s.dir === -dir)) end = "uturn_volume";
        if (!end && opts.endSaturation && saturationAt(bars, atr, t, dir, prevExtreme)) end = "saturation";
        if (!end && opts.endMx === "arm" && armed != null && dir * (closes[t] - armed) < 0) end = "mx_break";
        if (!end && opts.endMx === "fire" && mxPmxFires(bars, closes, t, dir)) end = "mx_break";
        const lastStart = newPivots.filter((p) => p.kind === startKind).at(-1) ?? lastStartPivot;
        if (!end && opts.endStructure && lowerEnd && lastStart && dir * (closes[t] - lastStart.price) < 0) end = "structure";
        if (!end && opts.endFailedBreakout && mv.startType === "breakout" && mv.rangeEdge != null && dir * (closes[t] - mv.rangeEdge) < 0) end = "failed_breakout";
        if (opts.endDistribution && inp.wyckoff) {
          // A distribution range (shorts: accumulation) ending at t−1 whose high sits within 1 ATR of the move high arms its low
          const w = inp.wyckoff[t];
          const opp = dir === 1 ? w?.dist : w?.acc;
          const a = atr[t];
          if (opp && a != null && Math.abs((dir === 1 ? opp.high : opp.low) - prevExtreme) <= DIST_NEAR_ATR * a + 1e-12) distLevel = dir === 1 ? opp.low : opp.high;
          if (!end && distLevel != null && dir * (closes[t] - distLevel) < 0) end = "distribution";
        }
        if (!end && (opts.endExhaustion === "daily" || opts.endExhaustion === "any") && exhaustionAt(bars, closes, atr, t, dir)) end = "exhaustion";
        if (end && opts.htf) {
          // HTF: a daily end rule ends the move only on a close beyond the daily 20 SMA; otherwise a pause warning
          const s20 = sma(closes, 20, t);
          const beyond = s20 != null && dir * (closes[t] - s20) < 0;
          const any = opts.dailyEnds === "any" || (end === "exhaustion" && opts.endExhaustion === "any");
          if (opts.dailyEnds === "off" || !(any || beyond)) {
            if (opts.dailyEnds !== "off") mv.pauseWarnings++;
            end = null;
          }
        }
        if (!end && exhHit) end = "exhaustion";
        if (!end && opts.htf && opts.endWeekly && isWeekEnd(bars, t) && !htfOn(t)) end = "weekly";
      }
      if (end) finish(t, end);
      else {
        if (opts.endMx === "arm") {
          if (better(closes[t], prevExtreme)) armed = null; // a close at a new move high disarms
          if (mxPmxFires(bars, closes, t, dir)) armed = lo(t) - dir * (barFudge(atr[t]) ?? 0.02); // applies from t + 1
        }
        // A new exhaustion bar arms (or replaces) the bar stop, from t + 1
        if (opts.endExhaustion === "bar_stop" && exhaustionAt(bars, closes, atr, t, dir)) exhStop = lo(t) - dir * (barFudge(atr[t]) ?? 0.02);
      }
    } else {
      // Starts, in priority order
      let start: { type: MoveStartType; bar: number; rangeEdge: number | null } | null = null;
      if (htf && opts.htfStart !== false && htfOn(t) && !htfOn(t - 1)) start = { type: "htf", bar: t, rangeEdge: null };
      // HTF: the daily start rules count only on a session where the HTF state is in the move's direction
      const dailyOk = !htf || htfOn(t);
      if (!start && dailyOk) for (const p of newPivots)
        if (p.kind === startKind && lastStartPivot && better(p.price, lastStartPivot.price)) start = { type: "swing", bar: p.i, rangeEdge: null };
      if (!start && dailyOk && (triggersOn.get(t) ?? []).some((s) => s.type === startUturn && s.dir === dir))
        start = { type: "uturn", bar: t, rangeEdge: null };
      if (!start && dailyOk && t >= RANGE_SESSIONS && atr[t] != null) {
        let rHi = -Infinity;
        let rLo = Infinity;
        for (let k = t - RANGE_SESSIONS; k < t; k++) {
          rHi = Math.max(rHi, bars[k].high);
          rLo = Math.min(rLo, bars[k].low);
        }
        const edgeBreak = dir === 1 ? closes[t] > rHi : closes[t] < rLo;
        if (edgeBreak && rHi - rLo <= opts.rangeAtr * atr[t]! && (!opts.breakoutFilter || inp.breakoutScreen(t, dir))) start = { type: "breakout", bar: t, rangeEdge: dir === 1 ? rLo : rHi };
      }
      if (start) {
        let anchor: number;
        if (htf) {
          // HTF: the move low = the lowest low of the 20 sessions up to the start
          anchor = lo(start.bar);
          for (let k = Math.max(0, start.bar - RANGE_SESSIONS + 1); k <= start.bar; k++) if (better(anchor, lo(k))) anchor = lo(k);
        } else if (start.rangeEdge != null) anchor = start.rangeEdge;
        else {
          const endP = [...pivots].reverse().find((p) => p.kind === endKind && p.confirmedAt <= t && p.i < start!.bar);
          const from = endP ? endP.i : Math.max(0, start.bar - RANGE_SESSIONS);
          anchor = lo(from);
          for (let k = from; k <= start.bar; k++) if (better(anchor, lo(k))) anchor = lo(k);
        }
        let extreme = hi(start.bar);
        let extremeBar = start.bar;
        for (let k = start.bar; k <= t; k++)
          if (better(hi(k), extreme)) {
            extreme = hi(k);
            extremeBar = k;
          }
        const a = atr[start.bar] ?? atr[t];
        if (a != null && a > 0) {
          m = { dir, startType: start.type, startBar: start.bar, knownAt: t, anchor, rangeEdge: start.rangeEdge, atrStart: a, extreme, extremeBar, endType: null, endBar: null, size: 0, legs: 1, pauses: [], duration: 0, failed: false, chop: false, pauseWarnings: 0 };
          armed = null;
          distLevel = null;
          exhStop = null;
          lowerEnd = false;
          prevEndPivotInMove = null;
          failedLogged = false;
        }
      }
    }
    for (const p of newPivots) {
      if (p.kind === startKind) lastStartPivot = p;
      else lastEndPivot = p;
    }
    activeAt[t] = m;
  }
  return { moves, activeAt };
}

// ── Profile and position ─────────────────────────────────────────────────────────

const quantile = (xs: readonly number[], q: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (pos - lo);
};

export interface MoveProfile {
  n: number;
  medianSize: number;
  p75Size: number;
  medianLegs: number;
}

/**
 * The stock's completed moves whose end is known by D (end_known_bar ≤ D), ending within the last
 * 750 sessions, failed starts and chop excluded; null with fewer than 3. Open moves never enter (look-ahead).
 */
export function moveProfile(moves: readonly Move[], d: number): MoveProfile | null {
  const done = moves.filter((m) => m.endBar != null && m.endBar <= d && m.endBar > d - PROFILE_MOVE_SESSIONS && !m.failed && !m.chop);
  if (done.length < MIN_PROFILE_MOVES) return null;
  return { n: done.length, medianSize: quantile(done.map((m) => m.size), 0.5)!, p75Size: quantile(done.map((m) => m.size), 0.75)!, medianLegs: quantile(done.map((m) => m.legs), 0.5)! };
}

/** Trigger types counted as a pause (an inside day or a pullback) when below the move high. */
export const pauseTrigger = (type: string, dir: Dir) => type === "inside" || type === "mech1" || type === "mech2" || type === (dir === 1 ? "butn" : "brutn");

export interface MovePosition {
  active: boolean;
  startType: MoveStartType | null;
  /** Confirmed swing highs inside the move before the trigger bar, + 1 for a pause trigger below the move high. */
  pausesSoFar: number | null;
  /** (entry − move low) ÷ ATR14(D) ÷ median move size. */
  moveUsed: number | null;
  /** HTF amendment: D's close inside the trading range active at D (ends D − 1): no p3k4 candidate. */
  inRange: boolean;
  profile: MoveProfile | null;
  pass: boolean;
  /**
   * Exit D only (never a gate input): the bar on which the detector ends this move, or null while
   * it's still open at the end of the data. Known only after the fact.
   */
  endBar: number | null;
  /** Exit D only: the exhaustion bar-stop level when the move ends on it (fill there, not at the next open). */
  endStop: number | null;
}

/** D's close inside the trading range (20–60 sessions ≤ 4 ATR, ending D − 1) active at D. */
export function closeInRange(inp: Pick<MoveInputs, "bars" | "atr" | "wyckoff">, d: number): boolean {
  const r = inp.wyckoff ? inp.wyckoff[d]?.range ?? null : tradingRangeAt(inp.bars, inp.atr, d);
  const c = inp.bars[d]?.close;
  return r != null && c != null && c >= r.low && c <= r.high;
}

/** The move active at D and where the entry sits in it, with the P3-0k4 gate. */
export function movePosition(
  inp: Pick<MoveInputs, "bars" | "pivots" | "atr" | "wyckoff">,
  detected: { moves: readonly Move[]; activeAt: ReadonlyArray<Move | null> },
  d: number,
  dir: Dir,
  entry: number,
  triggerType: string,
): MovePosition {
  const profile = moveProfile(detected.moves, d);
  const m = detected.activeAt[d];
  const inRange = closeInRange(inp, d);
  if (!m) return { active: false, startType: null, pausesSoFar: null, moveUsed: null, inRange, profile, pass: false, endBar: null, endStop: null };
  const endKind = dir === 1 ? "high" : "low";
  const confirmed = inp.pivots.filter((p) => p.kind === endKind && p.i >= m.startBar && p.confirmedAt < d).length;
  let belowHigh = false;
  if (pauseTrigger(triggerType, dir) && d > m.startBar) {
    let before = dir === 1 ? -Infinity : Infinity;
    for (let k = m.startBar; k < d; k++) before = dir === 1 ? Math.max(before, inp.bars[k].high) : Math.min(before, inp.bars[k].low);
    belowHigh = dir === 1 ? inp.bars[d].high < before : inp.bars[d].low > before;
  }
  const pauses = confirmed + (belowHigh ? 1 : 0);
  const a = inp.atr[d];
  const moveUsed = profile && a != null && a > 0 && profile.medianSize > 0 ? (dir * (entry - m.anchor)) / a / profile.medianSize : null;
  const gate = (p: number) => profile != null && moveUsed != null && (GATE_PAUSES as readonly number[]).includes(p) && moveUsed <= GATE_MOVE_USED + 1e-12;
  return { active: true, startType: m.startType, pausesSoFar: pauses, moveUsed, inRange, profile, pass: gate(pauses), endBar: m.endBar, endStop: m.endStop ?? null };
}

// ── Descriptive summaries ────────────────────────────────────────────────────────

export const emptyStartMix = (): Record<MoveStartType, number> => Object.fromEntries(MOVE_START_TYPES.map((k) => [k, 0])) as Record<MoveStartType, number>;
export const emptyEndMix = (): Record<MoveEndType, number> => Object.fromEntries(MOVE_END_TYPES.map((k) => [k, 0])) as Record<MoveEndType, number>;
export const emptyFailedByStart = (): Record<MoveStartType, { n: number; failed: number }> =>
  Object.fromEntries(MOVE_START_TYPES.map((k) => [k, { n: 0, failed: 0 }])) as Record<MoveStartType, { n: number; failed: number }>;

export interface MoveSummary {
  moves: number;
  failed: number;
  /** HTF: completed, not failed, but chop (excluded from the sizes and the profile). */
  chop: number;
  pauseWarnings: number;
  open: number;
  medianSize: number | null;
  p75Size: number | null;
  medianLegs: number | null;
  meanLegs: number | null;
  medianDuration: number | null;
  medianPauseDepth: number | null;
  startMix: Record<MoveStartType, number>;
  endMix: Record<MoveEndType, number>;
  failedByStart: Record<MoveStartType, { n: number; failed: number }>;
}

export function summarizeMoves(moves: readonly Move[]): MoveSummary {
  const done = moves.filter((m) => m.endBar != null);
  const ok = done.filter((m) => !m.failed && !m.chop);
  const startMix = emptyStartMix();
  const endMix = emptyEndMix();
  const failedByStart = emptyFailedByStart();
  let chop = 0;
  let pauseWarnings = 0;
  for (const m of moves) pauseWarnings += m.pauseWarnings;
  for (const m of done) {
    if (m.chop && !m.failed) chop++;
    startMix[m.startType]++;
    if (m.endType) endMix[m.endType]++;
    failedByStart[m.startType].n++;
    if (m.failed) failedByStart[m.startType].failed++;
  }
  const legs = ok.map((m) => m.legs);
  return {
    moves: done.length,
    failed: done.filter((m) => m.failed).length,
    chop,
    pauseWarnings,
    open: moves.length - done.length,
    medianSize: quantile(ok.map((m) => m.size), 0.5),
    p75Size: quantile(ok.map((m) => m.size), 0.75),
    medianLegs: quantile(legs, 0.5),
    meanLegs: legs.length ? legs.reduce((a, b) => a + b, 0) / legs.length : null,
    medianDuration: quantile(ok.map((m) => m.duration), 0.5),
    medianPauseDepth: quantile(ok.flatMap((m) => m.pauses), 0.5),
    startMix,
    endMix,
    failedByStart,
  };
}
