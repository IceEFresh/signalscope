/**
 * P3-0l watch entries (docs/PHASE3-PREP.md §P3-0l, Chris 2026-11-29; provisional). Pure.
 *
 * A dated source hit opens a watch window: the hit's session is 0 and session 10 is the last
 * (as the live watchlist, WATCH_SESSIONS). Inside a window, an entry is one of the four STP
 * triggers (rolling inside / U-turn, calendar mech1 / mech2) or a chop breakout in the window's
 * direction, with R/R ≥ 3 from the stock's usual move and no earnings ≤ 5 sessions. No other
 * gates. Fixed 0.25 start; one entry per window and direction, plus one re-entry after a
 * stop-out inside the window.
 *
 * Backfilled sources: insider buys (Form 4 code P; signal session = the session after the
 * acceptance time), congressional buys (PTR purchases; the session after the filing date) and
 * volume spikes (bars).
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { htfOpensAt } from "@/lib/harvester/universe/stp";
import { rollingHtfOpensAt } from "@/lib/harvester/universe/stp-rolling";
import { screensOn } from "@/lib/harvester/universe/finviz-screens";
import type { Pivot } from "@/lib/harvester/universe/swings";
import { WATCH_SESSIONS } from "@/lib/harvester/watchlist";
import type { InsiderEvent } from "@/lib/harvester/form4-history";
import type { CongressEvent } from "@/lib/harvester/house-ptr";
import { avgVolumePrior } from "@/lib/harvester/universe/stp";
import { moveProfile, type MoveInputs } from "./moves";
import type { SymbolMoves } from "./moves-sim";
import { BRK_CLEARANCE_ATR, BRK_CLOSE_TOP, BRK_VOLUME } from "./livermore";
import { barFudge, type Dir, type Setup } from "./stp-sim";
import type { TradingRange } from "./wyckoff";
import type { Spike } from "./watch-backfill";
import { OPEN_AIR_ATR, RR_MIN } from "./funnel";

export const WATCH_SIZE = 0.25;
export const WATCH_TRIGGERS = new Set(["inside", "butn", "brutn", "mech1", "mech2", "chop_brk"]);
export const CHOP_BRK = "chop_brk";
export const RR_FALLBACK_SESSIONS = 60;
export const MOVE_LOW_SESSIONS = 20;
export const CONVICTION_HI = 3;

export type WatchSrc = "insider" | "congress" | "volspike";

export interface WatchWindow {
  source: WatchSrc;
  dir: Dir;
  /** Bar index of the signal session (session 0). */
  start: number;
  /** Descriptive tags. */
  cluster?: boolean;
  officer?: boolean;
  director?: boolean;
  tenPct?: boolean;
  /** Congress: calendar days from the transaction to the filing. */
  filingLagDays?: number | null;
}

const indexByDate = (bars: readonly DailyBar[]) => {
  const m = new Map<string, number>();
  bars.forEach((b, i) => {
    const d = barDateOf(b);
    if (d) m.set(d, i);
  });
  return m;
};

/**
 * Insider windows: open-market purchases (code P) only; grants, option exercises and sales never
 * open a long window. Cluster = ≥ 2 distinct insiders buying within the 10 sessions up to the signal.
 */
export function insiderWindows(bars: readonly DailyBar[], events: readonly InsiderEvent[]): WatchWindow[] {
  const at = indexByDate(bars);
  const buys = events.filter((e) => e.code === "P" && at.has(e.session)).map((e) => ({ e, i: at.get(e.session)! }));
  return buys.map(({ e, i }) => {
    const owners = new Set(buys.filter((b) => b.i <= i && b.i >= i - WATCH_SESSIONS).map((b) => b.e.ownerCik));
    return { source: "insider", dir: 1, start: i, cluster: owners.size >= 2, officer: e.officer, director: e.director, tenPct: e.tenPct };
  });
}

const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

/** Congressional windows: PTR purchases, signal = the session after the filing date (never the transaction date). */
export function congressWindows(bars: readonly DailyBar[], events: readonly CongressEvent[], ticker: string): WatchWindow[] {
  const at = indexByDate(bars);
  return events
    .filter((e) => e.ticker === ticker && e.type === "purchase" && at.has(e.session))
    .map((e) => ({ source: "congress", dir: 1, start: at.get(e.session)!, filingLagDays: e.transactionDate ? dayDiff(e.filingDate, e.transactionDate) : null }));
}

/** Volume-spike windows (direction from the spike day's close). */
export function volspikeWindows(spikes: readonly Spike[]): WatchWindow[] {
  return spikes.filter((s): s is Spike & { dir: Dir } => s.dir != null).map((s) => ({ source: "volspike", dir: s.dir, start: s.i }));
}

/** The latest window in `dir` whose sessions 0–10 contain bar i. */
export function windowAt(windows: readonly WatchWindow[], i: number, dir: Dir): WatchWindow | null {
  let best: WatchWindow | null = null;
  for (const w of windows) if (w.dir === dir && i >= w.start && i - w.start <= WATCH_SESSIONS && (!best || w.start > best.start)) best = w;
  return best;
}

export const windowId = (w: WatchWindow) => `${w.source}|${w.dir}|${w.start}`;

/** Bars inside any window (controls are drawn outside them). */
export function windowMask(n: number, windows: readonly WatchWindow[]): boolean[] {
  const m = new Array<boolean>(n).fill(false);
  for (const w of windows) for (let k = w.start; k <= Math.min(n - 1, w.start + WATCH_SESSIONS); k++) m[k] = true;
  return m;
}

// ── Chop breakout (the fifth trigger) ────────────────────────────────────────────

export interface ChopBreakout {
  range: TradingRange;
  volume: boolean;
  clearance: boolean;
  closeTop: boolean;
  all: boolean;
  /** (close − range edge) ÷ ATR14(D), in the direction. */
  extensionAtr: number;
}

/** A close beyond the trading range active at D (ends D − 1), with the confirmed-breakout filters vs that edge. */
export function chopBreakoutAt(inp: Pick<MoveInputs, "bars" | "atr" | "wyckoff">, d: number, dir: Dir): ChopBreakout | null {
  const r = inp.wyckoff?.[d]?.range;
  const a = inp.atr[d];
  if (!r || a == null || !(a > 0)) return null;
  const b = inp.bars[d];
  const edge = dir === 1 ? r.high : r.low;
  if (!(dir * (b.close - edge) > 0)) return null;
  const av = avgVolumePrior(inp.bars, d);
  const volume = av != null && b.volume != null && b.volume >= BRK_VOLUME * av;
  const clearance = dir * (b.close - edge) >= BRK_CLEARANCE_ATR * a - 1e-12;
  const span = b.high - b.low;
  const pos = span > 0 ? (b.close - b.low) / span : null;
  const closeTop = pos != null && (dir === 1 ? pos >= BRK_CLOSE_TOP : pos <= 1 - BRK_CLOSE_TOP);
  return { range: r, volume, clearance, closeTop, all: volume && clearance && closeTop, extensionAtr: (dir * (b.close - edge)) / a };
}

/** Confirmed chop breakouts as STP-style setups (type chop_brk): entry high + fudge, stop low − fudge. */
export function chopBreakoutSetups(symbol: string, inp: Pick<MoveInputs, "bars" | "atr" | "wyckoff">, sessions?: ReadonlySet<string>): Setup[] {
  const out: Setup[] = [];
  for (let d = 0; d < inp.bars.length; d++)
    for (const dir of [1, -1] as const) {
      if (!chopBreakoutAt(inp, d, dir)?.all) continue;
      const date = barDateOf(inp.bars[d]) ?? "";
      const fudge = barFudge(inp.atr[d]);
      if (!date || fudge == null || (sessions && !sessions.has(date))) continue;
      const b = inp.bars[d];
      out.push({ variant: "calendar", htf: null, maState: null, sizeFactorAbs: null, symbol, date, i: d, dir, type: CHOP_BRK, firedRules: [], entry: dir === 1 ? b.high + fudge : b.low - fudge, stop: dir === 1 ? b.low - fudge : b.high + fudge, fudge });
    }
  return out;
}

// ── R/R from usual moves ─────────────────────────────────────────────────────────

export interface UsualRR {
  rr: number | null;
  /** usual: from the move profile; fallback: to the 60-session high; open_air: no 60-session high above the entry. */
  basis: "usual" | "fallback" | "open_air";
  moveLow: number | null;
}

/**
 * reward = median completed-move size × ATR14(D) − (entry − move low); R/R = reward ÷ (entry − stop).
 * Move low: the active move's low, else the trading range low, else the 20-session low (shorts
 * mirrored). No profile (< 3 completed moves known by D) → fallback: (the 60-session high − entry) ÷ risk;
 * with no 60-session high above the entry (a breakout to new highs), open air: 10 × ATR14(D) ÷ risk
 * (Chris, 2026-11-30, the nearest-level check's open-air reading).
 */
export function usualMoveRR(inp: Pick<MoveInputs, "bars" | "atr" | "wyckoff">, det: SymbolMoves, d: number, dir: Dir, entry: number, stop: number): UsualRR {
  const risk = dir * (entry - stop);
  const { bars } = inp;
  if (!(risk > 0)) return { rr: null, basis: "usual", moveLow: null };
  const profile = moveProfile(det[dir].moves, d);
  const a = inp.atr[d];
  if (profile && a != null) {
    const m = det[dir].activeAt[d];
    const r = inp.wyckoff?.[d]?.range;
    let low: number;
    if (m) low = m.anchor;
    else if (r) low = dir === 1 ? r.low : r.high;
    else {
      low = dir === 1 ? Infinity : -Infinity;
      for (let k = Math.max(0, d - MOVE_LOW_SESSIONS + 1); k <= d; k++) low = dir === 1 ? Math.min(low, bars[k].low) : Math.max(low, bars[k].high);
    }
    const reward = profile.medianSize * a - dir * (entry - low);
    return { rr: reward / risk, basis: "usual", moveLow: low };
  }
  let ext = dir === 1 ? -Infinity : Infinity;
  for (let k = Math.max(0, d - RR_FALLBACK_SESSIONS + 1); k <= d; k++) ext = dir === 1 ? Math.max(ext, bars[k].high) : Math.min(ext, bars[k].low);
  if (!(dir * (ext - entry) > 0)) return { rr: a != null && a > 0 ? (OPEN_AIR_ATR * a) / risk : null, basis: "open_air", moveLow: null };
  return { rr: (dir * (ext - entry)) / risk, basis: "fallback", moveLow: null };
}

export const rrOk = (r: UsualRR) => r.rr != null && r.rr >= RR_MIN - 1e-12;

// ── Conviction score ─────────────────────────────────────────────────────────────

export interface Conviction {
  /** 1. the sector ETF's HTF state agrees (null: no ETF data). */
  sectorHtf: boolean | null;
  /** 2. the sector ETF's RS20 vs SPY beyond 0 in the direction and moving that way over 5 sessions. */
  sectorRs: boolean | null;
  /** 3. the weekly and monthly opens agree (rolling 5 / 20 when the calendar opens are unknown). */
  opens: boolean | null;
  /** 4. Double Volume (F28) or a 20-day high (F25 / F22; shorts F08 / F13) on a session of the window up to D. */
  volHigh: boolean;
  /** 5. the trigger is a chop breakout. */
  chop: boolean;
  score: number;
}

export function sectorRsPoint(rsNow: number | null, rs5Ago: number | null, dir: Dir): boolean | null {
  if (rsNow == null || rs5Ago == null) return null;
  return dir * rsNow > 0 && dir * (rsNow - rs5Ago) > 0;
}

export function convictionAt(args: {
  bars: readonly DailyBar[];
  atr: ReadonlyArray<number | null>;
  d: number;
  dir: Dir;
  windowStart: number;
  chop: boolean;
  sectorHtf: 1 | -1 | 0 | null;
  sectorRs: boolean | null;
  screens?: (k: number) => ReturnType<typeof screensOn>["screens"];
}): Conviction {
  const { bars, atr, d, dir } = args;
  const sectorHtf = args.sectorHtf == null ? null : args.sectorHtf === dir;
  const cal = htfOpensAt(bars, d);
  const opensV = cal != null ? cal : rollingHtfOpensAt(bars, d);
  const opens = opensV == null ? null : opensV === dir;
  const scr = args.screens ?? ((k: number) => screensOn(bars, k, atr).screens);
  let volHigh = false;
  for (let k = Math.max(0, args.windowStart); k <= d && !volHigh; k++) {
    const s = scr(k);
    volHigh = s.F28 === true || (dir === 1 ? s.F25 === true || s.F22 === true : s.F08 === true || s.F13 === true);
  }
  const pts = [sectorHtf, args.sectorRs, opens, volHigh, args.chop];
  return { sectorHtf, sectorRs: args.sectorRs, opens, volHigh, chop: args.chop, score: pts.filter((p) => p === true).length };
}

/** 0–1 → 0.25, 2–3 → 0.5, 4–5 → 1.0 of the base; × 0.5 for an out-of-hours event; floor 0.25. */
/** 23p (Chris, 2026-12-01): no out-of-hours event half size; `event_half` stays a descriptive flag. */
export function convictionSize(score: number): number {
  const tier = score <= 1 ? 0.25 : score <= 3 ? 0.5 : 1;
  return Math.max(0.25, tier);
}

// ── VCP and extension (descriptive) ──────────────────────────────────────────────

export const VCP_RATIO = 0.75;
export const VCP_MIN = 2;
export const DRYUP_SESSIONS = 10;

export interface Vcp {
  contractions: number;
  depths: number[];
  tight: boolean;
  dryup: boolean;
  vcp: boolean;
}

/**
 * VCP at D over the trading range ending at D − 1: pullbacks = a confirmed k = 1 swing high then
 * the next swing low, both inside the range and confirmed by D − 1, depth ÷ ATR14(D). Tight: ≥ 2,
 * each ≤ 0.75 × the one before. Dry-up: mean volume of D − 10 … D − 1 < the prior-20 average at D − 10.
 */
export function vcpAt(bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, d: number, range: TradingRange | null | undefined, pivotsK1: readonly Pivot[]): Vcp | null {
  const a = atr[d];
  if (!range || a == null || !(a > 0)) return null;
  const inR = pivotsK1.filter((p) => p.i >= range.start && p.i <= range.end && p.confirmedAt <= d - 1).sort((x, y) => x.i - y.i);
  const depths: number[] = [];
  for (let k = 0; k < inR.length - 1; k++) if (inR[k].kind === "high" && inR[k + 1].kind === "low") depths.push((inR[k].price - inR[k + 1].price) / a);
  const tight = depths.length >= VCP_MIN && depths.every((x, k) => k === 0 || x <= VCP_RATIO * depths[k - 1] + 1e-12);
  let dryup = false;
  const base = avgVolumePrior(bars, d - DRYUP_SESSIONS);
  if (base != null && d - DRYUP_SESSIONS >= 0) {
    let s = 0;
    let ok = true;
    for (let k = d - DRYUP_SESSIONS; k < d; k++) {
      const v = bars[k].volume;
      if (v == null) ok = false;
      else s += v;
    }
    dryup = ok && s / DRYUP_SESSIONS < base;
  }
  return { contractions: depths.length, depths, tight, dryup, vcp: tight && dryup };
}

export const EXTENSION_BANDS = ["< 0.25", "0.25–0.5", "0.5–1", "1–2", "> 2"] as const;
export function extensionBand(x: number): (typeof EXTENSION_BANDS)[number] {
  if (x < 0.25) return "< 0.25";
  if (x <= 0.5) return "0.25–0.5";
  if (x <= 1) return "0.5–1";
  if (x <= 2) return "1–2";
  return "> 2";
}
