/**
 * P3-0k4 Livermore amendment (docs/PHASE3-PREP.md §P3-0k4, Chris 2026-11-26, before any P3-0k4
 * run; provisional). Pure; every value at D uses bars ≤ D.
 * - RS20 vs the sector ETF ("follows its group"): longs need ≥ 0, shorts ≤ 0; no ETF or no data passes.
 * - Failing leaders: a sector's 5 RS60 leaders (≥ 8 members with data, else neutral); new longs are
 *   blocked when ≥ 3 of them had a long move end in the last 10 sessions and haven't started a new
 *   long move by D, while the sector ETF closes above its sma20. Shorts mirrored. Two-pass: every
 *   symbol's moves first (leaderSummary), then candidates (SectorLeaders.at).
 * - Confirmed breakout: volume ≥ 1.5 × average, close ≥ the 20-session range high + 0.25 ATR14, close
 *   in the top 25% of the bar (shorts mirrored).
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { avgVolume, RANGE_SESSIONS, type Move } from "./moves";
import type { Dir } from "./stp-sim";

export const RS_SHORT = 20;
export const RS_LONG = 60;
export const LEADERS = 5;
export const LEADERS_MIN_MEMBERS = 8;
export const LEADERS_FAILING_MIN = 3;
export const LEADERS_WINDOW = 10;
export const BRK_VOLUME = 1.5;
export const BRK_CLEARANCE_ATR = 0.25;
export const BRK_CLOSE_TOP = 0.75;

export interface DatedCloses {
  dates: string[];
  closes: number[];
  index: Map<string, number>;
}

export function datedCloses(bars: readonly DailyBar[]): DatedCloses {
  const dates: string[] = [];
  const closes: number[] = [];
  for (const b of bars) {
    const d = barDateOf(b);
    if (!d) continue;
    dates.push(d);
    closes.push(b.close);
  }
  return { dates, closes, index: new Map(dates.map((d, k) => [d, k])) };
}

/** n-session return ending on `date` (null when the date or the start bar is missing). */
export function retN(dc: DatedCloses | null | undefined, date: string, n: number): number | null {
  const k = dc?.index.get(date);
  if (dc == null || k == null || k < n || !(dc.closes[k - n] > 0)) return null;
  return dc.closes[k] / dc.closes[k - n] - 1;
}

/** The stock's n-session return at bar i minus the ETF's over the same n sessions ending that date. */
export function rsVsEtf(bars: readonly DailyBar[], i: number, etf: DatedCloses | null | undefined, n: number): number | null {
  if (i < n || !(bars[i - n].close > 0)) return null;
  const d = barDateOf(bars[i]);
  const e = d ? retN(etf, d, n) : null;
  if (e == null) return null;
  return bars[i].close / bars[i - n].close - 1 - e;
}

/** RS20 gate: longs ≥ 0, shorts ≤ 0; no data passes (neutral). */
export const rs20Ok = (rs: number | null, dir: Dir) => rs == null || dir * rs >= 0;

/** The ETF's close vs its sma20 on `date`: 1 above, −1 below, 0 equal, null without data. */
export function etfVsSma20(etf: DatedCloses | null | undefined, date: string): 1 | -1 | 0 | null {
  const k = etf?.index.get(date);
  if (etf == null || k == null || k < 19) return null;
  let s = 0;
  for (let j = k - 19; j <= k; j++) s += etf.closes[j];
  const sma = s / 20;
  const c = etf.closes[k];
  return c > sma ? 1 : c < sma ? -1 : 0;
}

// ── Failing leaders (two-pass) ─────────────────────────────────────────────────

export interface MoveEnd {
  /** Date the move's end is known. */
  endDate: string;
  /** Date the next move in the same direction is known to start; null if none. */
  nextKnownDate: string | null;
}

export interface LeaderMember {
  symbol: string;
  sector: string;
  /** RS60 vs the sector ETF by date. */
  rs60: Map<string, number>;
  ends: Record<Dir, MoveEnd[]>;
}

/** Pass 1 summary for one symbol: RS60 by date, and each completed move's end and the next start. */
export function leaderSummary(symbol: string, sector: string, bars: readonly DailyBar[], moves: Record<Dir, readonly Move[]>, etf: DatedCloses | null | undefined, keepDates?: ReadonlySet<string>): LeaderMember {
  const rs60 = new Map<string, number>();
  for (let i = RS_LONG; i < bars.length; i++) {
    const d = barDateOf(bars[i]);
    if (!d || (keepDates && !keepDates.has(d))) continue;
    const r = rsVsEtf(bars, i, etf, RS_LONG);
    if (r != null) rs60.set(d, r);
  }
  const dateOf = (k: number) => barDateOf(bars[k]) ?? "";
  const ends = (ms: readonly Move[]): MoveEnd[] => {
    const done = ms.filter((m) => m.endBar != null);
    return done.map((m) => {
      const next = ms.find((n) => n.knownAt > m.endBar!);
      return { endDate: dateOf(m.endBar!), nextKnownDate: next ? dateOf(next.knownAt) : null };
    });
  };
  return { symbol, sector, rs60, ends: { 1: ends(moves[1]), [-1]: ends(moves[-1]) } as Record<Dir, MoveEnd[]> };
}

export interface LeadersAt {
  /** Leaders that failed (ended a move in the last 10 sessions, not restarted); null when neutral. */
  count: number | null;
  block: boolean;
  /** Fewer than 8 members with RS60 data, or no sector. */
  neutral: boolean;
}

/** Pass 2: the failing-leaders rule for a sector, date and direction. Memoized. */
export class SectorLeaders {
  private bySector = new Map<string, LeaderMember[]>();
  private sessionIdx: Map<string, number>;
  private memo = new Map<string, LeadersAt>();

  constructor(
    members: readonly LeaderMember[],
    private readonly sessions: readonly string[],
    private readonly etfFor: (sector: string) => DatedCloses | null | undefined,
  ) {
    for (const m of members) (this.bySector.get(m.sector) ?? this.bySector.set(m.sector, []).get(m.sector)!).push(m);
    this.sessionIdx = new Map(sessions.map((d, k) => [d, k]));
  }

  at(sector: string | null | undefined, date: string, dir: Dir): LeadersAt {
    const neutral: LeadersAt = { count: null, block: false, neutral: true };
    if (!sector) return neutral;
    const key = `${sector}|${date}|${dir}`;
    const hit = this.memo.get(key);
    if (hit) return hit;
    const withData = (this.bySector.get(sector) ?? []).filter((m) => m.rs60.has(date));
    let out = neutral;
    const k = this.sessionIdx.get(date);
    if (withData.length >= LEADERS_MIN_MEMBERS && k != null) {
      const ranked = [...withData].sort((a, b) => dir * (b.rs60.get(date)! - a.rs60.get(date)!) || a.symbol.localeCompare(b.symbol));
      const leaders = ranked.slice(0, LEADERS);
      const from = this.sessions[Math.max(0, k - (LEADERS_WINDOW - 1))];
      const failing = leaders.filter((m) => m.ends[dir].some((e) => e.endDate >= from && e.endDate <= date && (e.nextKnownDate == null || e.nextKnownDate > date))).length;
      const etf = etfVsSma20(this.etfFor(sector), date);
      // Money leaving the winners while the group still looks fine: the ETF on the trade's side of its sma20
      const groupFine = etf != null && etf === dir;
      out = { count: failing, block: failing >= LEADERS_FAILING_MIN && groupFine, neutral: false };
    }
    this.memo.set(key, out);
    return out;
  }
}

// ── Confirmed breakout ─────────────────────────────────────────────────────────

export interface BreakoutConfirm {
  volume: boolean;
  clearance: boolean;
  closeTop: boolean;
  all: boolean;
  /** Bar volume ÷ prior-20 average. */
  relvol: number | null;
  /** The prior 20 sessions' high (long) / low (short). */
  rangeEdge: number | null;
}

/** The three confirmation filters on breakout bar i (shorts: a close below the range low, bottom 25%). */
export function confirmBreakout(bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, i: number, dir: Dir): BreakoutConfirm {
  const none: BreakoutConfirm = { volume: false, clearance: false, closeTop: false, all: false, relvol: null, rangeEdge: null };
  const a = atr[i];
  if (i < RANGE_SESSIONS || a == null) return none;
  let edge = dir === 1 ? -Infinity : Infinity;
  for (let k = i - RANGE_SESSIONS; k < i; k++) edge = dir === 1 ? Math.max(edge, bars[k].high) : Math.min(edge, bars[k].low);
  const b = bars[i];
  const av = avgVolume(bars, i);
  const relvol = av != null && av > 0 && b.volume != null ? b.volume / av : null;
  const volume = relvol != null && relvol >= BRK_VOLUME;
  const clearance = dir * (b.close - edge) >= BRK_CLEARANCE_ATR * a - 1e-12;
  const span = b.high - b.low;
  const pos = span > 0 ? (b.close - b.low) / span : null;
  const closeTop = pos != null && (dir === 1 ? pos >= BRK_CLOSE_TOP : pos <= 1 - BRK_CLOSE_TOP);
  return { volume, clearance, closeTop, all: volume && clearance && closeTop, relvol, rangeEdge: edge };
}
