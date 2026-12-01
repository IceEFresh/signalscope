/**
 * P3-0k4 simulation glue (docs/PHASE3-PREP.md §P3-0k4): U-turn triggers over a symbol's whole
 * history, the move inputs, the p3k4 population (the P3-0k3 gates with the move gate in place of
 * the room gate), the 4 provisional comparisons, and the descriptive report section.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf, windowStart } from "@/lib/harvester/universe/backfill";
import { computeStp, uturnShapeAt } from "@/lib/harvester/universe/stp";
import { computeStpRolling, ROLLING_WINDOWS, type RollingWindows } from "@/lib/harvester/universe/stp-rolling";
import { LIVE_SCREEN_BASE, screensOn, type ScreenBase } from "@/lib/harvester/universe/finviz-screens";
import type { Pivot } from "@/lib/harvester/universe/swings";
import { barFudge, groupMetrics, MIN_SIZE, stoppedEarly, type Dir, type GroupMetrics, type Setup } from "./stp-sim";
import {
  avgVolume,
  detectMoves,
  GATE_MOVE_USED,
  movePosition,
  MOVE_PRIMARY,
  MOVE_VARIANTS,
  summarizeMoves,
  type Move,
  type MoveInputs,
  type MoveOptions,
  type MovePosition,
  type MoveSummary,
  type MoveStartType,
  type MoveEndType,
  MOVE_START_TYPES,
  MOVE_END_TYPES,
  htfStateSeries,
  emptyEndMix,
  emptyFailedByStart,
  emptyStartMix,
  type MoveTrigger,
} from "./moves";
import { gateTable, p3k3SimOptions, type P3k3Candidate, type gateCountsByVariant } from "./aligned-v2-sim";
import { BRK_CLEARANCE_ATR, BRK_CLOSE_TOP, BRK_VOLUME, confirmBreakout, rs20Ok, type BreakoutConfirm, type LeadersAt } from "./livermore";
import { accumulationEpisodes, wyckoffSeries, type WyckoffRange } from "./wyckoff";
import type { Candidate, Comparison, ComparisonResult, FunnelTrade } from "./funnel-sim";

/**
 * butn / brutn triggers on every bar of the history (not only the scanned window), each from STP on
 * the bar's live-window slice. Since v2058 (22w) the U-turn trend 3 bars back is the rolling 5/20
 * opens in both computeStp and computeStpRolling, so the two agree for stocks; a bar counts when
 * either fires (crypto rolling windows differ). STP runs only on bars with the v2055 candle shape
 * (volume above the prior-20 average included).
 */
export function uturnTriggers(bars: readonly DailyBar[], windows: RollingWindows = ROLLING_WINDOWS.stock): MoveTrigger[] {
  const dates = bars.map((b) => barDateOf(b) ?? "");
  const out: MoveTrigger[] = [];
  let start = 0;
  for (let i = 1; i < bars.length; i++) {
    const shape = uturnShapeAt(bars, i);
    if (!shape || !dates[i]) continue;
    const ws = windowStart(dates[i]);
    while (start < i && dates[start] <= ws) start++;
    const slice = bars.slice(start, i + 1);
    const rule = shape === 1 ? "butn+" : "brutn-";
    if (computeStp(slice).firedRules.includes(rule) || computeStpRolling(slice, windows).firedRules.includes(rule)) out.push({ i, dir: shape, type: shape === 1 ? "butn" : "brutn" });
  }
  return out;
}

/** Move inputs for one symbol; F25/F22 (shorts F08/F13) evaluated on demand and cached. */
export function moveInputs(
  bars: readonly DailyBar[],
  pivots: readonly Pivot[],
  atr: ReadonlyArray<number | null>,
  triggers: readonly MoveTrigger[] = uturnTriggers(bars),
  /** The screens' base filter: live by default; research datasets (23e) pass RESEARCH_SCREEN_BASE. */
  base: ScreenBase = LIVE_SCREEN_BASE,
): MoveInputs {
  const cache = new Map<number, ReturnType<typeof screensOn>>();
  const screen = (i: number) => cache.get(i) ?? cache.set(i, screensOn(bars, i, atr, {}, base)).get(i)!;
  return {
    bars,
    pivots,
    atr,
    triggers,
    wyckoff: wyckoffSeries(bars, atr, pivots),
    htfState: htfStateSeries(bars),
    breakoutScreen: (i, dir) => {
      const s = screen(i).screens;
      return dir === 1 ? s.F25 === true || s.F22 === true : s.F08 === true || s.F13 === true;
    },
  };
}

export type SymbolMoves = Record<Dir, ReturnType<typeof detectMoves>>;

export const symbolMoves = (inp: MoveInputs, opts: MoveOptions = MOVE_PRIMARY): SymbolMoves => ({ 1: detectMoves(inp, 1, opts), [-1]: detectMoves(inp, -1, opts) }) as SymbolMoves;

export interface P3k4Candidate extends P3k3Candidate {
  move: MovePosition;
  /** Livermore: RS20 vs the sector ETF at D (null = no ETF or data: neutral). */
  rs20: number | null;
  leaders: LeadersAt;
  /** Exit D with saturation off (descriptive): the move's end under that variant. */
  endBarNoSat: number | null;
  /** The no-saturation detector's exhaustion bar-stop level, when that move ends on one. */
  endStopNoSat?: number | null;
  /** p3k4_brk candidates: the confirmation filters. */
  brk?: BreakoutConfirm;
  /** p3k4_wyk candidates: the range broken and the sign-of-strength filters. */
  wyk?: WykSignal;
}

export interface WykSignal {
  range: WyckoffRange;
  volume: boolean;
  clearance: boolean;
  closeTop: boolean;
  all: boolean;
  /** Descriptive: the sector ETF's RS20 vs SPY > 0 and rising over 5 sessions; null without data. */
  sectorMoving: boolean | null;
}

export const WYK_SIZE = 0.25;

/**
 * Sign of strength on bar d: a close beyond the accumulation range high (shorts: below a distribution
 * range low) with the confirmed-breakout filters measured against that range edge.
 */
export function wykSignalAt(inp: MoveInputs, d: number, dir: Dir): Omit<WykSignal, "sectorMoving"> | null {
  const r = dir === 1 ? inp.wyckoff?.[d]?.acc : inp.wyckoff?.[d]?.dist;
  const a = inp.atr[d];
  if (!r || a == null) return null;
  const b = inp.bars[d];
  const edge = dir === 1 ? r.high : r.low;
  if (!(dir * (b.close - edge) > 0)) return null;
  const av = avgVolume(inp.bars, d);
  const volume = av != null && b.volume != null && b.volume >= BRK_VOLUME * av;
  const clearance = dir * (b.close - edge) >= BRK_CLEARANCE_ATR * a - 1e-12;
  const span = b.high - b.low;
  const pos = span > 0 ? (b.close - b.low) / span : null;
  const closeTop = pos != null && (dir === 1 ? pos >= BRK_CLOSE_TOP : pos <= 1 - BRK_CLOSE_TOP);
  return { range: r, volume, clearance, closeTop, all: volume && clearance && closeTop };
}

/** Sign-of-strength bars as STP-style setups (type wyk_sos): entry high + fudge, stop low − fudge. */
export function wyckoffSetups(symbol: string, inp: MoveInputs, sessions?: ReadonlySet<string>): Setup[] {
  const out: Setup[] = [];
  for (let d = 0; d < inp.bars.length; d++)
    for (const dir of [1, -1] as const) {
      if (!wykSignalAt(inp, d, dir)) continue;
      const date = barDateOf(inp.bars[d]) ?? "";
      const fudge = barFudge(inp.atr[d]);
      if (!date || fudge == null || (sessions && !sessions.has(date))) continue;
      const b = inp.bars[d];
      out.push({ variant: "calendar", htf: null, maState: null, sizeFactorAbs: null, symbol, date, i: d, dir, type: "wyk_sos", firedRules: [], entry: dir === 1 ? b.high + fudge : b.low - fudge, stop: dir === 1 ? b.low - fudge : b.high + fudge, fudge });
    }
  return out;
}

export interface Livermore {
  /** RS20 vs the sector ETF at bar i. */
  rs20?: (i: number) => number | null;
  /** The failing-leaders rule at a date and direction. */
  leaders?: (date: string, dir: Dir) => LeadersAt;
  /** The detector with saturation off (exit D descriptive). */
  detNoSat?: SymbolMoves;
  /** Wyckoff descriptive split: the sector starting to move at a date. */
  sectorMoving?: (date: string) => boolean | null;
}

const NEUTRAL_LEADERS: LeadersAt = { count: null, block: false, neutral: true };

/** The P3-0k3 candidates with their move position at D and the Livermore inputs. */
export function withMoves(cands: readonly P3k3Candidate[], inp: MoveInputs, det: SymbolMoves, lv: Livermore = {}): P3k4Candidate[] {
  return cands.map((c) => {
    const i = c.setup.i;
    const alt = lv.detNoSat?.[c.dir].activeAt[i] ?? null;
    return {
      ...c,
      move: movePosition(inp, det[c.dir], i, c.dir, c.setup.entry, c.setup.type),
      rs20: lv.rs20?.(i) ?? null,
      leaders: lv.leaders?.(c.date, c.dir) ?? NEUTRAL_LEADERS,
      endBarNoSat: alt?.endBar ?? null,
      endStopNoSat: alt?.endStop ?? null,
      ...(c.setup.type === "breakout" ? { brk: confirmBreakout(inp.bars, inp.atr, i, c.dir) } : {}),
      ...(c.setup.type === "wyk_sos" ? (() => {
        const w = wykSignalAt(inp, i, c.dir);
        return w ? { wyk: { ...w, sectorMoving: lv.sectorMoving?.(c.date) ?? null } } : {};
      })() : {}),
    };
  });
}

/** Breakout move starts (primary rules) as STP-style setups: entry high + fudge, stop low − fudge (shorts mirrored). */
export function breakoutSetups(symbol: string, bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, det: SymbolMoves, sessions?: ReadonlySet<string>): Setup[] {
  const out: Setup[] = [];
  for (const dir of [1, -1] as const)
    det[dir].activeAt.forEach((m, t) => {
      if (!m || m.startType !== "breakout" || m.knownAt !== t || m.startBar !== t) return;
      const date = barDateOf(bars[t]) ?? "";
      const fudge = barFudge(atr[t]);
      if (!date || fudge == null || (sessions && !sessions.has(date))) return;
      const entry = dir === 1 ? bars[t].high + fudge : bars[t].low - fudge;
      const stop = dir === 1 ? bars[t].low - fudge : bars[t].high + fudge;
      out.push({ variant: "calendar", htf: null, maState: null, sizeFactorAbs: null, symbol, date, i: t, dir, type: "breakout", firedRules: [], entry, stop, fudge });
    });
  return out.sort((a, b) => a.i - b.i);
}

const core = (c: P3k3Candidate) => c.v2.ma && c.v2.opens && c.v2.earnings && c.v2.rr && c.v2.optimal && c.v2.screens;
const livermore = (c: P3k4Candidate) => rs20Ok(c.rs20, c.dir) && !c.leaders.block;
/** P3-0k3 gates, the move gate and the Livermore RS20 and leaders gates (trigger volume is in the v2055 definition). */
export const p3k4Member = (c: P3k4Candidate) => core(c) && !c.move.inRange && c.move.pass && livermore(c);

/** Exit D for a trade: hold to the move end with no 3R trail; no active move → exit B (null). */
export const exitDFor = (c: P3k4Candidate, noSaturation = false) =>
  c.move.active ? { moveEndAt: noSaturation ? c.endBarNoSat : c.move.endBar, moveEndStop: (noSaturation ? c.endStopNoSat : c.move.endStop) ?? null, noTrail: true } : null;

/** Confirmed breakout (p3k4_brk): MAs, opens, no earnings ≤ 5, R/R ≥ 3, RS20, leaders, the three filters, move used ≤ 0.5. */
const brkBase = (c: P3k4Candidate) =>
  c.setup.type === "breakout" && c.v2.ma && c.v2.opens && c.v2.earnings && c.v2.rr && livermore(c) && c.move.active && c.move.moveUsed != null && c.move.moveUsed <= GATE_MOVE_USED + 1e-12;
export const p3k4BrkMember = (c: P3k4Candidate) => brkBase(c) && c.brk?.all === true;

/** Sign of strength (p3k4_wyk): the filters, RS20, leaders, no earnings ≤ 5, R/R ≥ 3; not the MA/opens/screen/optimal/pauses gates. */
export const p3k4WykMember = (c: P3k4Candidate) => c.setup.type === "wyk_sos" && c.wyk?.all === true && c.v2.earnings && c.v2.rr && livermore(c);
/** Wyckoff size: fixed 0.25 of the base (Chris), × 0.5 for an out-of-hours event, floored at 0.25. */
/** Fixed 0.25. 23p (Chris, 2026-12-01): no out-of-hours event half size; `event_half` stays a descriptive flag. */
export const wykSize = () => Math.max(MIN_SIZE, WYK_SIZE);

export function p3k4WykSimOptions(exitD = false) {
  const base = p3k4SimOptions();
  return {
    ...base,
    member: (c: Candidate) => p3k4WykMember(c as P3k4Candidate),
    size: wykSize,
    tag: (c: Candidate) => {
      const w = (c as P3k4Candidate).wyk;
      return { ...base.tag(c), wykShakeout: w?.range.shakeout ?? null, wykSectorMoving: w?.sectorMoving ?? null, wykRangeSessions: w?.range.n ?? null };
    },
    ...(exitD ? { exit: (c: Candidate) => exitDFor(c as P3k4Candidate) } : {}),
  };
}

export const P3K4_WYK_COMPARISONS: readonly Comparison[] = ([1, -1] as const).map((d): Comparison => ({
  id: `p3k4_wyk:vs-control:${side(d)}`,
  label: `Wyckoff sign of strength (size 0.25) vs its after-trigger matched control, ${side(d)}`,
  kind: "control",
  sel: (t) => t.arm === "stop" && t.population === "p3k4_wyk" && t.dir === d,
  provisional: true,
}));

export const P3K4_WYK_GATE_STEPS: ReadonlyArray<[string, (c: P3k4Candidate) => boolean]> = [
  ["no earnings ≤ 5 sessions", (c) => c.v2.earnings],
  ["R/R ≥ 3", (c) => c.v2.rr],
  ["RS20 vs sector ETF", (c) => rs20Ok(c.rs20, c.dir)],
  ["no failing-leaders block", (c) => !c.leaders.block],
  ["volume ≥ 1.5 × average", (c) => !!c.wyk?.volume],
  ["close ≥ range edge + 0.25 ATR", (c) => !!c.wyk?.clearance],
  ["close in the top 25% of the bar", (c) => !!c.wyk?.closeTop],
];

/** p3k4 runs: membership and the exit (null = exit B). */
export const P3K4_EXTRA_RUNS: Record<
  "p3k4_exitD" | "p3k4_exitD_nosat" | "p3k4_rs20_fail" | "p3k4_leaders_blocked" | "p3k4_brk" | "p3k4_brk_exitD" | "p3k4_brk_novol" | "p3k4_brk_noclear" | "p3k4_brk_noclose",
  { member: (c: P3k4Candidate) => boolean; exit?: (c: P3k4Candidate) => ReturnType<typeof exitDFor> }
> = {
  p3k4_exitD: { member: p3k4Member, exit: (c) => exitDFor(c) },
  p3k4_exitD_nosat: { member: p3k4Member, exit: (c) => exitDFor(c, true) },
  p3k4_rs20_fail: { member: (c) => core(c) && !c.move.inRange && c.move.pass && !rs20Ok(c.rs20, c.dir) && !c.leaders.block },
  p3k4_leaders_blocked: { member: (c) => core(c) && !c.move.inRange && c.move.pass && rs20Ok(c.rs20, c.dir) && c.leaders.block },
  p3k4_brk: { member: p3k4BrkMember },
  p3k4_brk_exitD: { member: p3k4BrkMember, exit: (c) => exitDFor(c) },
  p3k4_brk_novol: { member: (c) => brkBase(c) && !!c.brk?.clearance && !!c.brk?.closeTop },
  p3k4_brk_noclear: { member: (c) => brkBase(c) && !!c.brk?.volume && !!c.brk?.closeTop },
  p3k4_brk_noclose: { member: (c) => brkBase(c) && !!c.brk?.volume && !!c.brk?.clearance },
};

export function p3k4ExtraSimOptions(p: keyof typeof P3K4_EXTRA_RUNS) {
  const base = p3k4SimOptions();
  const run = P3K4_EXTRA_RUNS[p];
  return { ...base, member: (c: Candidate) => run.member(c as P3k4Candidate), ...(run.exit ? { exit: (c: Candidate) => run.exit!(c as P3k4Candidate) } : {}) };
}

/** Move tags for any P3-0k3/0k4 trade whose candidate carries a move position. */
export const moveTags = (c: Candidate): Partial<FunnelTrade> => {
  const m = (c as Partial<P3k4Candidate>).move;
  const k = c as Partial<P3k4Candidate>;
  return m
    ? { moveActive: m.active, moveStart: m.startType, movePauses: m.pausesSoFar, moveUsed: m.moveUsed, moveProfile: m.profile != null, rs20: k.rs20 ?? null, leadersFailing: k.leaders?.count ?? null, brkRelvol: k.brk?.relvol ?? null }
    : {};
};

/** simulateFunnelSymbol options for p3k4: the P3-0k3 size, tags and management, the move gate as membership. */
export function p3k4SimOptions() {
  const base = p3k3SimOptions("p3k3");
  return { ...base, member: (c: Candidate) => p3k4Member(c as P3k4Candidate), tag: (c: Candidate) => ({ ...base.tag(c), ...moveTags(c) }) };
}

/** P3-0k3 run options with the move tags added (membership unchanged). */
export function p3k3SimOptionsWithMoves(p: Parameters<typeof p3k3SimOptions>[0]) {
  const base = p3k3SimOptions(p);
  return { ...base, tag: (c: Candidate) => ({ ...base.tag(c), ...moveTags(c) }) };
}

function side(d: Dir): "long" | "short" {
  return d === 1 ? "long" : "short";
}
/** The 4 P3-0k3 comparisons with the move gate in place of the room gate (provisional). */
export const P3K4_COMPARISONS: readonly Comparison[] = ([1, -1] as const).flatMap((d): Comparison[] => [
  {
    id: `p3k4:vs-all:${side(d)}`,
    label: `aligned v2 + move gate vs all STP trades, ${side(d)}`,
    kind: "bench",
    sel: (t) => t.arm === "stop" && t.population === "p3k4" && t.dir === d,
    bench: (t) => t.arm === "stop" && t.population === "p3k3_all" && t.dir === d,
    provisional: true,
  },
  {
    id: `p3k4:vs-control:${side(d)}`,
    label: `aligned v2 + move gate vs its after-trigger matched control, ${side(d)}`,
    kind: "control",
    sel: (t) => t.arm === "stop" && t.population === "p3k4" && t.dir === d,
    provisional: true,
  },
]);

/** Livermore additions (provisional): exit D vs exit B on the same p3k4 trades (paired), and confirmed breakouts vs control. */
export const P3K4_LIVERMORE_COMPARISONS: readonly Comparison[] = ([1, -1] as const).flatMap((d): Comparison[] => [
  {
    id: `p3k4:exitD-vs-exitB:${side(d)}`,
    label: `p3k4 exit D (hold to the move end) vs exit B, paired by trade, ${side(d)}`,
    kind: "paired",
    sel: (t) => t.arm === "stop" && t.population === "p3k4_exitD" && t.dir === d,
    bench: (t) => t.arm === "stop" && t.population === "p3k4" && t.dir === d,
    provisional: true,
  },
  {
    id: `p3k4_brk:vs-control:${side(d)}`,
    label: `confirmed breakouts vs their after-trigger matched control, ${side(d)}`,
    kind: "control",
    sel: (t) => t.arm === "stop" && t.population === "p3k4_brk" && t.dir === d,
    provisional: true,
  },
]);

export const P3K4_GATE_STEPS: ReadonlyArray<[string, (c: P3k4Candidate) => boolean]> = [
  ["MAs (either order)", (c) => c.v2.ma],
  ["weekly or rolling-5 open", (c) => c.v2.opens],
  ["a named screen", (c) => c.v2.screens],
  ["no earnings ≤ 5 sessions", (c) => c.v2.earnings],
  ["R/R ≥ 3", (c) => c.v2.rr],
  ["optimal entry", (c) => c.v2.optimal],
  ["an active move at D", (c) => c.move.active],
  ["close outside an active trading range", (c) => !c.move.inRange],
  ["a move profile (≥ 3 completed moves)", (c) => c.move.profile != null],
  ["pauses so far 1 or 2", (c) => c.move.pausesSoFar === 1 || c.move.pausesSoFar === 2],
  ["move used ≤ 0.5", (c) => c.move.pass],
  ["RS20 vs sector ETF (longs ≥ 0, shorts ≤ 0; no data neutral)", (c) => rs20Ok(c.rs20, c.dir)],
  ["no failing-leaders block", (c) => !c.leaders.block],
];

/** The confirmed-breakout gate steps (p3k4_brk). */
export const P3K4_BRK_GATE_STEPS: ReadonlyArray<[string, (c: P3k4Candidate) => boolean]> = [
  ["MAs (either order)", (c) => c.v2.ma],
  ["weekly or rolling-5 open", (c) => c.v2.opens],
  ["no earnings ≤ 5 sessions", (c) => c.v2.earnings],
  ["R/R ≥ 3", (c) => c.v2.rr],
  ["RS20 vs sector ETF", (c) => rs20Ok(c.rs20, c.dir)],
  ["no failing-leaders block", (c) => !c.leaders.block],
  ["move used ≤ 0.5", (c) => c.move.moveUsed != null && c.move.moveUsed <= GATE_MOVE_USED + 1e-12],
  ["volume ≥ 1.5 × average", (c) => !!c.brk?.volume],
  ["close ≥ range edge + 0.25 ATR", (c) => !!c.brk?.clearance],
  ["close in the top 25% of the bar", (c) => !!c.brk?.closeTop],
];

/** Universe-wide move statistics without keeping every move (per variant and direction). */
export class MoveStats {
  private sizes: number[] = [];
  private legs: number[] = [];
  private durations: number[] = [];
  private pauseDepths: number[] = [];
  moves = 0;
  failed = 0;
  open = 0;
  chop = 0;
  pauseWarnings = 0;
  /** Completed (not failed, not chop) moves per calendar year of the start bar. */
  perYear = new Map<string, number>();
  startMix: MoveSummary["startMix"] = emptyStartMix();
  endMix: MoveSummary["endMix"] = emptyEndMix();
  failedByStart: MoveSummary["failedByStart"] = emptyFailedByStart();

  add(moves: readonly Move[], bars?: readonly DailyBar[]): void {
    const s = summarizeMoves(moves);
    this.moves += s.moves;
    this.failed += s.failed;
    this.chop += s.chop;
    this.pauseWarnings += s.pauseWarnings;
    this.open += s.open;
    for (const k of Object.keys(s.startMix) as Array<keyof MoveSummary["startMix"]>) {
      this.startMix[k] += s.startMix[k];
      this.failedByStart[k].n += s.failedByStart[k].n;
      this.failedByStart[k].failed += s.failedByStart[k].failed;
    }
    for (const k of Object.keys(s.endMix) as Array<keyof MoveSummary["endMix"]>) this.endMix[k] += s.endMix[k];
    for (const m of moves)
      if (m.endBar != null && !m.failed && !m.chop) {
        if (bars) {
          const y = (barDateOf(bars[m.startBar]) ?? "????").slice(0, 4);
          this.perYear.set(y, (this.perYear.get(y) ?? 0) + 1);
        }
        this.sizes.push(m.size);
        this.legs.push(m.legs);
        this.durations.push(m.duration);
        this.pauseDepths.push(...m.pauses);
      }
  }

  private static q(xs: number[], q: number): number | null {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    const pos = (s.length - 1) * q;
    const lo = Math.floor(pos);
    return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (pos - lo);
  }

  summary() {
    const mean = this.legs.length ? this.legs.reduce((a, b) => a + b, 0) / this.legs.length : null;
    return {
      moves: this.moves,
      failed: this.failed,
      chop: this.chop,
      pauseWarnings: this.pauseWarnings,
      open: this.open,
      medianSize: MoveStats.q(this.sizes, 0.5),
      p75Size: MoveStats.q(this.sizes, 0.75),
      medianLegs: MoveStats.q(this.legs, 0.5),
      meanLegs: mean,
      medianDuration: MoveStats.q(this.durations, 0.5),
      medianPauseDepth: MoveStats.q(this.pauseDepths, 0.5),
      startMix: this.startMix,
      endMix: this.endMix,
      failedByStart: this.failedByStart,
    };
  }
}

/** Per variant name, per direction. */
export type MoveStatsTable = Record<string, Record<"long" | "short", MoveStats>>;
export const newMoveStatsTable = (): MoveStatsTable =>
  Object.fromEntries(Object.keys(MOVE_VARIANTS).map((k) => [k, { long: new MoveStats(), short: new MoveStats() }]));

const r2 = (v: number | null | undefined) => (v == null ? "n/a" : v.toFixed(2));
const r3 = (v: number | null | undefined) => (v == null ? "n/a" : v.toFixed(3));
const pct = (v: number | null) => (v == null ? "n/a" : `${(v * 100).toFixed(1)}%`);
const cell = (s: string) => s.replace(/\|/g, "/").replace(/\n/g, " ");

function row(label: string, ts: readonly FunnelTrade[]): string {
  const m: GroupMetrics = groupMetrics(ts);
  const early = ts.filter(stoppedEarly).length;
  return `| ${label} | ${m.trades} | ${r3(m.expectancy)} | ${pct(m.winRate)} | ${pct(m.reached3RRate)} | ${pct(ts.length ? early / ts.length : null)} | ${m.controls} | ${r3(m.controlExpectancy)} |`;
}
const HEAD = ["| group | trades | net exp R | win | reached 3R | stopped ≤ 3 sessions | controls | control exp R |", "|---|---|---|---|---|---|---|---|"];

export const START_LABEL: Record<MoveStartType, string> = { htf: "HTF flip", swing: "swing", uturn: "U-turn", breakout: "breakout" };
export const END_LABEL: Record<MoveEndType, string> = {
  weekly: "weekly close",
  uturn_volume: "U-turn",
  saturation: "saturation",
  mx_break: "mX/pmX break",
  structure: "structure",
  failed_breakout: "failed breakout",
  distribution: "distribution",
  exhaustion: "exhaustion",
};

export interface SpyMoveRow {
  dir: Dir;
  startType: MoveStartType;
  start: string;
  extreme: string;
  end: string | null;
  endType: MoveEndType | null;
  size: number;
  failed: boolean;
  chop: boolean;
  pauseWarnings: number;
}

export const SPY_LIST_FROM = "2025-11-01";

/** SPY's moves (primary rules) with an extreme on or after `from`, for Chris's visual check. */
export function spyMoveRows(bars: readonly DailyBar[], det: SymbolMoves, from = SPY_LIST_FROM): SpyMoveRow[] {
  const date = (i: number | null) => (i == null ? null : barDateOf(bars[i]) ?? null);
  const rows: SpyMoveRow[] = [];
  for (const dir of [1, -1] as const) {
    const all = [...det[dir].moves, ...(det[dir].activeAt.at(-1) ? [det[dir].activeAt.at(-1)!] : [])];
    for (const m of all) {
      const ex = date(m.extremeBar);
      if (!ex || ex < from) continue;
      const size = m.endBar != null ? m.size : (dir * (m.extreme - m.anchor)) / m.atrStart;
      rows.push({ dir, startType: m.startType, start: date(m.startBar)!, extreme: ex, end: date(m.endBar), endType: m.endType, size, failed: m.failed, chop: m.chop, pauseWarnings: m.pauseWarnings });
    }
  }
  return rows.sort((a, b) => a.start.localeCompare(b.start));
}

function spyMoveLines(rows: readonly SpyMoveRow[] | undefined): string[] {
  if (!rows) return ["SPY move list: no SPY bars in this run.", ""];
  return [
    `**SPY moves (primary rules) with an extreme from ${SPY_LIST_FROM}: start, extreme and end dates for a visual check (the April 2026 move).**`,
    "",
    "| dir | start | start type | extreme | end known | end type | size ATR | pause warnings | note |",
    "|---|---|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.dir === 1 ? "long" : "short"} | ${r.start} | ${START_LABEL[r.startType]} | ${r.extreme} | ${r.end ?? "open"} | ${r.endType ? END_LABEL[r.endType] : "–"} | ${r2(r.size)} | ${r.pauseWarnings} | ${r.failed ? "failed start" : r.chop ? "chop" : ""} |`,
    ),
    "",
  ];
}

/** The P3-0k4 report section: descriptive first (as the spec orders it), then the pre-registered verdicts. */
export function p3k4Lines(
  results: readonly ComparisonResult[],
  trades: readonly FunnelTrade[],
  gates: { long: ReturnType<typeof gateCountsByVariant>; short: ReturnType<typeof gateCountsByVariant> },
  stats: MoveStatsTable,
  livermore?: { results: readonly ComparisonResult[]; brkGates: { long: ReturnType<typeof gateCountsByVariant>; short: ReturnType<typeof gateCountsByVariant> } },
  spyMoves?: readonly SpyMoveRow[],
): string[] {
  const pick = (p: string) => trades.filter((t) => t.population === p && t.arm === "stop");
  const noroom = pick("p3k3_noroom");
  const n = (v: string) => results.filter((r) => r.verdict === v).length;
  const prim = stats.primary;
  const profileRows = (["long", "short"] as const).map((d) => {
    const s = prim[d].summary();
    return `| ${d} | ${s.moves} | ${s.failed} (${pct(s.moves ? s.failed / s.moves : null)}) | ${s.chop} | ${s.pauseWarnings} | ${s.open} | ${r2(s.medianSize)} | ${r2(s.p75Size)} | ${r2(s.medianLegs)} | ${r2(s.meanLegs)} | ${r2(s.medianDuration)} | ${r2(s.medianPauseDepth)} |`;
  });
  const mixRows = (["long", "short"] as const).flatMap((d) => {
    const s = prim[d].summary();
    const fr = (k: keyof typeof s.failedByStart) => pct(s.failedByStart[k].n ? s.failedByStart[k].failed / s.failedByStart[k].n : null);
    return [
      `| ${d} | ${MOVE_START_TYPES.map((k) => `${START_LABEL[k]} ${s.startMix[k]}`).join(", ")} | ${MOVE_END_TYPES.map((k) => `${END_LABEL[k]} ${s.endMix[k]}`).join(", ")} | ${MOVE_START_TYPES.map((k) => `${START_LABEL[k]} ${fr(k)}`).join(", ")} |`,
    ];
  });
  const variantRows = Object.entries(stats).flatMap(([name, byDir]) =>
    (["long", "short"] as const).map((d) => {
      const s = byDir[d].summary();
      return `| ${name} | ${d} | ${s.moves} | ${pct(s.moves ? s.failed / s.moves : null)} | ${s.chop} | ${s.pauseWarnings} | ${r2(s.medianSize)} | ${r2(s.medianDuration)} | ${r2(s.medianLegs)} | ${r2(s.meanLegs)} | ${MOVE_START_TYPES.map((k) => `${START_LABEL[k]} ${s.startMix[k]}`).join(" / ")} |`;
    }),
  );
  const daily = stats["daily-only (before the HTF amendment)"];
  const years = [...new Set([...(["long", "short"] as const).flatMap((d) => [...prim[d].perYear.keys(), ...(daily ? [...daily[d].perYear.keys()] : [])])])].sort();
  const yearRows = years.map((y) => `| ${y} | ${prim.long.perYear.get(y) ?? 0} | ${prim.short.perYear.get(y) ?? 0} | ${daily?.long.perYear.get(y) ?? 0} | ${daily?.short.perYear.get(y) ?? 0} |`);
  const bucket = (t: FunnelTrade) => (!t.moveActive ? "no active move" : t.movePauses == null ? "n/a" : t.movePauses >= 4 ? "4+" : String(t.movePauses));
  const withUsed = noroom.filter((t) => t.moveUsed != null).sort((a, b) => a.moveUsed! - b.moveUsed!);
  return [
    "## P3-0k4: moves, not legs (provisional; replaces the P3-0k3 room gate)",
    "",
    "HTF moves (Chris, 2026-11-29): htf_long = close > a 20-week SMA (19 completed weekly closes plus today's) that is higher than 4 weeks earlier, and close > the monthly or the rolling-20 open (shorts mirrored; otherwise indecisive). " +
      "A move starts when htf_long turns true, or on a daily start (higher confirmed k = 2 swing low, butn, a close above a ≤ 3 ATR 20-session range passing F25/F22) on a session where htf_long holds; the move low is the lowest low of the 20 sessions up to the start. " +
      "It ends on a weekly close with htf_long false, or on a daily end rule (brutn, saturation, armed mX/pmX broken, structure, failed breakout, distribution, exhaustion) on a close below the daily 20 SMA; above it the rule is a pause warning. " +
      "Profile: completed moves whose end was known by D, in the last 750 sessions (≥ 3), excluding failed starts (< 3 sessions start → extreme or < 1 ATR) and chop (high and low inside the trading range active at the start). " +
      "Gate: an active move, the close outside an active trading range, pauses so far 1 or 2, move used ≤ 0.5 of the median move. Everything else as P3-0k3.",
    "",
    "**1. Universe move profile (primary rules; completed moves, failed starts excluded from the sizes):**",
    "",
    "| dir | completed moves | failed starts (< 3 sessions or < 1 ATR) | chop | pause warnings | open at the end | median size ATR | 75th size ATR | median legs | mean legs | median duration to the extreme (sessions) | median pause depth ATR |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...profileRows,
    "",
    "| dir | start types | end types | failed-start rate by start |",
    "|---|---|---|---|",
    ...mixRows,
    "",
    "Moves per year (completed, not failed or chop, by start year), HTF against the daily-only detector:",
    "",
    "| year | HTF long | HTF short | daily-only long | daily-only short |",
    "|---|---|---|---|---|",
    ...yearRows,
    "",
    ...spyMoveLines(spyMoves),
    "**2. P3-0k3 trades with the room gate off, by position in the move:**",
    "",
    ...HEAD,
    ...["no active move", "0", "1", "2", "3", "4+"].map((b) => row(`pauses so far ${b}`, noroom.filter((t) => bucket(t) === b))),
    ...[0, 1, 2, 3, 4].map((q) => {
      const g = withUsed.slice(Math.floor((q * withUsed.length) / 5), Math.floor(((q + 1) * withUsed.length) / 5));
      return row(`move used Q${q + 1}${g.length ? ` (${g[0].moveUsed!.toFixed(2)}–${g[g.length - 1].moveUsed!.toFixed(2)})` : ""}`, g);
    }),
    "",
    "**3–4. Rule variants (legs per move near 1 means the end rule is too tight):**",
    "",
    "| variant | dir | completed moves | failed-start rate | chop | pause warnings | median size ATR | median duration | median legs | mean legs | start mix |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...variantRows,
    "",
    "**5. Old room gate side by side (stop entry):**",
    "",
    ...HEAD,
    row("P3-0k3 with the room gate (p3k3)", pick("p3k3")),
    row("P3-0k3 with the move gate (p3k4)", pick("p3k4")),
    row("P3-0k3 with neither (p3k3_noroom)", noroom),
    "",
    ...(livermore ? livermoreLines(trades, livermore.results, livermore.brkGates) : []),
    ...gateTable("P3-0k4 long", gates.long),
    ...gateTable("P3-0k4 short", gates.short),
    `**Pre-registered (${results.length} comparisons, provisional): ${n("KEEP")} KEEP, ${n("DROP")} DROP, ${n("INSUFFICIENT")} INSUFFICIENT.**`,
    "",
    "| comparison | verdict | held-out trades | held-out net exp R | baseline held-out exp R | folds passed | reason |",
    "|---|---|---|---|---|---|---|",
    ...results.map(
      (r) => `| ${r.group} | ${r.verdict}${r.verdict === "KEEP" ? " (provisional)" : ""} | ${r.heldOut.trades} | ${r3(r.heldOut.expectancy)} | ${r3(r.kind === "control" ? r.heldOut.controlExpectancy : r.benchHeldOut?.expectancy)} | ${r.foldsPassed} | ${cell(r.reason)} |`,
    ),
    "",
  ];
}

export function p3k4ExperimentRow(results: readonly ComparisonResult[], meta: { number: number; date: string; commit: string; reportPath: string; trades: number }): string {
  const keep = results.filter((r) => r.verdict === "KEEP");
  const n = (v: string) => results.filter((r) => r.verdict === v).length;
  const desc =
    `P3-0k4 MOVES (provisional, set after the second P3-0k3 run): P3-0k3 with the move gate (active move, pauses 1–2, move used ≤ 0.5) in place of the room gate, backfill, exit B + event and earnings rules: ${results.length} pre-registered comparisons. ` +
    `${keep.length} KEEP (provisional), ${n("DROP")} DROP, ${n("INSUFFICIENT")} INSUFFICIENT. Survivorship-biased (current members only). Report: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | ${results.length} | Moves gate (prereg, provisional) | ${keep.length ? "keep (provisional)" : "discard"} | ${cell(keep.map((r) => r.id).join(" ") || "none")} | n/a | n/a | n/a | ${cell(desc)} |`;
}


const verdictRows = (results: readonly ComparisonResult[]) => [
  "| comparison | verdict | held-out trades | held-out net exp R | baseline held-out exp R | folds passed | reason |",
  "|---|---|---|---|---|---|---|",
  ...results.map(
    (r) => `| ${r.group} | ${r.verdict}${r.verdict === "KEEP" ? " (provisional)" : ""} | ${r.heldOut.trades} | ${r3(r.heldOut.expectancy)} | ${r3(r.kind === "control" ? r.heldOut.controlExpectancy : r.benchHeldOut?.expectancy)} | ${r.foldsPassed} | ${cell(r.reason)} |`,
  ),
];

/** The Livermore amendment's descriptive rows and its 4 provisional comparisons. */
export function livermoreLines(
  trades: readonly FunnelTrade[],
  results: readonly ComparisonResult[],
  brkGates: { long: ReturnType<typeof gateCountsByVariant>; short: ReturnType<typeof gateCountsByVariant> },
): string[] {
  const pick = (p: string) => trades.filter((t) => t.population === p && t.arm === "stop");
  const brk = pick("p3k4_brk");
  const band = (lo: number, hi: number) => brk.filter((t) => t.brkRelvol != null && t.brkRelvol >= lo && t.brkRelvol < hi);
  const n = (v: string) => results.filter((r) => r.verdict === v).length;
  return [
    "**Livermore amendment (provisional): RS20 vs the sector ETF, failing leaders, saturation, exit D, confirmed breakouts.**",
    "",
    ...HEAD,
    row("p3k4, exit B (primary)", pick("p3k4")),
    row("p3k4, exit D (hold to the move end)", pick("p3k4_exitD")),
    row("p3k4, exit D with saturation off", pick("p3k4_exitD_nosat")),
    row("failed RS20 (otherwise p3k4)", pick("p3k4_rs20_fail")),
    row("blocked by failing leaders (otherwise p3k4)", pick("p3k4_leaders_blocked")),
    row("confirmed breakouts (p3k4_brk), exit B", brk),
    row("confirmed breakouts, exit D", pick("p3k4_brk_exitD")),
    row("breakouts without the volume filter", pick("p3k4_brk_novol")),
    row("breakouts without the 0.25 ATR clearance", pick("p3k4_brk_noclear")),
    row("breakouts without the top-25% close", pick("p3k4_brk_noclose")),
    row("confirmed breakouts, relvol 1.5–2", band(1.5, 2)),
    row("confirmed breakouts, relvol 2–3", band(2, 3)),
    row("confirmed breakouts, relvol ≥ 3", band(3, Infinity)),
    "",
    ...gateTable("Confirmed breakout (p3k4_brk) long", brkGates.long),
    ...gateTable("Confirmed breakout (p3k4_brk) short", brkGates.short),
    `**Pre-registered Livermore additions (${results.length}, provisional): ${n("KEEP")} KEEP, ${n("DROP")} DROP, ${n("INSUFFICIENT")} INSUFFICIENT.** Exit D vs B is paired by trade: KEEP needs a positive paired mean held out and in every fold.`,
    "",
    ...verdictRows(results),
    "",
  ];
}

/** Universe-wide Wyckoff range statistics (descriptive). */
export class WyckoffStats {
  perYear = new Map<string, { acc: number; dist: number }>();
  broke: Record<"acc" | "dist", Record<"up" | "down" | "open", { all: number; shakeout: number }>> = {
    acc: { up: { all: 0, shakeout: 0 }, down: { all: 0, shakeout: 0 }, open: { all: 0, shakeout: 0 } },
    dist: { up: { all: 0, shakeout: 0 }, down: { all: 0, shakeout: 0 }, open: { all: 0, shakeout: 0 } },
  };

  add(bars: readonly DailyBar[], series: NonNullable<MoveInputs["wyckoff"]>): void {
    for (const kind of ["acc", "dist"] as const)
      for (const ep of accumulationEpisodes(bars, series, kind)) {
        const y = (barDateOf(bars[ep.start]) ?? "????").slice(0, 4);
        const row = this.perYear.get(y) ?? { acc: 0, dist: 0 };
        row[kind]++;
        this.perYear.set(y, row);
        this.broke[kind][ep.broke].all++;
        if (ep.shakeout) this.broke[kind][ep.broke].shakeout++;
      }
  }
}

/** The Wyckoff amendment's descriptive rows and its 2 provisional comparisons. */
export function wyckoffLines(
  trades: readonly FunnelTrade[],
  results: readonly ComparisonResult[],
  gates: { long: ReturnType<typeof gateCountsByVariant>; short: ReturnType<typeof gateCountsByVariant> },
  stats: WyckoffStats,
): string[] {
  const pick = (p: string) => trades.filter((t) => t.population === p && t.arm === "stop");
  const wyk = pick("p3k4_wyk");
  const n = (v: string) => results.filter((r) => r.verdict === v).length;
  const dollars = (ts: readonly FunnelTrade[], mult: number) => ts.reduce((s, t) => s + (t.dollarNet ?? 0) * mult, 0).toFixed(0);
  const years = [...stats.perYear.entries()].sort(([a], [b]) => a.localeCompare(b));
  const b = stats.broke;
  const brokeRow = (k: "acc" | "dist", label: string, shake: string) =>
    `| ${label} | ${b[k].up.all} (${b[k].up.shakeout} with a ${shake}) | ${b[k].down.all} (${b[k].down.shakeout}) | ${b[k].open.all} (${b[k].open.shakeout}) |`;
  return [
    "**Wyckoff amendment (provisional): accumulation / distribution ranges, the sign-of-strength entry at a fixed 0.25 size, the distribution end rule.**",
    "",
    "| year | accumulation ranges | distribution ranges |",
    "|---|---|---|",
    ...years.map(([y, r]) => `| ${y} | ${r.acc} | ${r.dist} |`),
    "",
    "| range | broke up | broke down | still open |",
    "|---|---|---|---|",
    brokeRow("acc", "accumulation", "spring"),
    brokeRow("dist", "distribution", "upthrust"),
    "",
    ...HEAD,
    row("sign of strength (p3k4_wyk), exit B", wyk),
    row("sign of strength, exit D", pick("p3k4_wyk_exitD")),
    row("with a spring / upthrust in the range", wyk.filter((t) => t.wykShakeout === true)),
    row("without one", wyk.filter((t) => t.wykShakeout === false)),
    row("sector starting to move", wyk.filter((t) => t.wykSectorMoving === true)),
    row("sector not moving", wyk.filter((t) => t.wykSectorMoving === false)),
    row("sector: no data", wyk.filter((t) => t.wykSectorMoving == null)),
    "",
    `Dollars (descriptive; R per trade is the same): net $${dollars(wyk, 1)} at size 0.25, $${dollars(wyk, 4)} at size 1.0.`,
    "",
    ...gateTable("Wyckoff sign of strength (p3k4_wyk) long", gates.long),
    ...gateTable("Wyckoff sign of strength (p3k4_wyk) short", gates.short),
    `**Pre-registered Wyckoff additions (${results.length}, provisional): ${n("KEEP")} KEEP, ${n("DROP")} DROP, ${n("INSUFFICIENT")} INSUFFICIENT.**`,
    "",
    ...verdictRows(results),
    "",
  ];
}
