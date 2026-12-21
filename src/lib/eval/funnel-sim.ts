/**
 * P3-0j funnel simulation on the backfill (docs/PHASE3-PREP.md §P3-0j). Pure: the script
 * loads the bars, ETF states, earnings and macro calendar and calls these.
 *
 * Per symbol, every calendar STP trigger becomes a candidate with its gates and R/R. Each
 * day's passing candidates are ranked by R/R across the universe. Then each population is
 * simulated per symbol with one position per ticker: `all` (every trigger, no gates, the
 * P3-0i baseline under the same management), `funnel` (all passing the gates), `top5` and
 * `top3`; arms `stop` and `pullback` (and `pullback_low` on top5, descriptive). Management:
 * exit B (adds every 2 × ATR, max 3, breakeven, trail after 3R) plus the event stop rule and
 * the earnings rule; size × 0.5 with an out-of-hours event within 5 sessions.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import type { SqueezeCols } from "./squeeze";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { pyramidLayers, type PyramidInputs } from "@/lib/harvester/universe/pyramid";
import { swingEntry, type Pivot } from "@/lib/harvester/universe/swings";
import { baseScreenOn, researchScreensOn, type ScreenBase } from "@/lib/harvester/universe/finviz-screens";
import { eventBeforeIndices, outOfHoursWithin, type MacroEvent } from "@/lib/harvester/macro-calendar";
import { timeSplit, walkForwardFolds, FOLDS_REQUIRED, MIN_FOLD_ROWS, MIN_HELDOUT_ROWS, WALK_FORWARD_FOLDS } from "./rules";
import {
  BASE_RISK_DOLLARS,
  tradePath,
  CONTROL_SEED,
  CONTROL_TRIES,
  atrSeries,
  controlPoolRange,
  passesWindow,
  PROVISIONAL_AFTER_ONLY,
  type ControlMode,
  controlSeed,
  entryOnNextBar,
  groupMetrics,
  initialShares,
  quarterOf,
  rng,
  simulateExit,
  stockFactor,
  type Dir,
  type EntryOutcome,
  type EventTier,
  type ExitExtras,
  type ExitReason,
  type GroupMetrics,
  type GroupResult,
  type Scanned,
  type Setup,
  type SimVerdict,
  type Trade,
} from "./stp-sim";
import {
  FUNNEL_TOP,
  FUNNEL_TOP3,
  LEVEL_SWING_K,
  earningsWithin,
  funnelGates,
  funnelSize,
  limitEntryOnNextBar,
  nextEarnings,
  pullbackLimit,
  rankDay,
  riskReward,
  type EntryArm,
  type Gates,
  type RiskReward,
} from "./funnel";

/** P3-0j3: top5_noair is the descriptive ranking with open_air candidates left out. P3-0k populations start with "p3k". */
export type Population = "all" | "funnel" | "top5" | "top3" | "top5_noair" | "p3k" | "p3k_all" | "p3k_noopt" | "p3k_opens" | "p3k_mas" | "watch_volume" | "watch_volume_any"
  | "p3k3" | "p3k3_all" | "p3k3_uturn_removed" | "p3k3_uturn_removed_all" | "p3k3_base" | "p3k3_slope" | "p3k3_noroom" | "p3k3_room75" | "p3k3_build" | "p3k3_cal_iu" | "p3k4"
  | "p3k4_exitD" | "p3k4_exitD_nosat" | "p3k4_rs20_fail" | "p3k4_leaders_blocked"
  | "p3k4_brk" | "p3k4_brk_exitD" | "p3k4_brk_novol" | "p3k4_brk_noclear" | "p3k4_brk_noclose"
  | "p3k4_wyk" | "p3k4_wyk_exitD"
  | "watch_insider" | "watch_congress" | "watch_volspike" | "watch_pooled"
  | "watch_insider_exitD" | "watch_congress_exitD" | "watch_volspike_exitD"
  | "fwd_butn_long" | "fwd_all" | "fwd_stop05" | "fwd_butn_e15b"
  | "e16_base" | "e16_E16c" | "e16_E16d"
  | "e17_base" | "e17_mech"
  | "e19_current" | "e19_E19a" | "e19_E19b" | "e19_E19c"
  | "e1_exitB" | "e1_BE1" | "e1_BE2" | "e1_BE3" | "e1_BE1R" | "e1_BE2R" | "e1_BE3R"
  | `e2_${"primary" | "E2a" | "E2b" | "E2c"}_${"p3k4" | "move"}`
  | "e4_p3k3_all"
  | "e5_exitB" | "e5_E5a" | "e5_E5b" | "e5_E5c"
  | "e6_exitB" | "e6_E6" | "e6_E6R"
  | "e10_be1atr" | "e10_v1" | "e10_off" | "e10_beany"
  | "e11_exitB" | "e11_E11a" | "e11_E11b" | "e11_E11c" | "e11_E11d"
  | "e12_exitB" | "e12_E12a" | "e12_E12b"
  | "e13_exitB" | "e13_E13a" | "e13_E13b"
  | "e14_exitB" | "e14_E14a" | "e14_E14b"
  | "e3_base"
  | "e7_formation" | "e7_retest"
  | "e8_squeeze"
  | "e9_base";

export interface SymbolInput {
  symbol: string;
  bars: readonly DailyBar[];
  scanned: Scanned;
  /** Zigzag pivots at k = 2 (levels and rally_used). */
  pivots: readonly Pivot[];
  pyramid: PyramidInputs;
  /** EDGAR earnings sessions; undefined = no dates for this symbol. */
  earnings?: ReadonlySet<string>;
  /** P3-0k5: the earnings data's first covered date (the backfill file's `from`); before it the earnings gate is unknown. */
  earningsFrom?: string;
}

export interface FunnelContext {
  /** All SPY sessions, sorted (calendar for "sessions after D"). */
  sessions: readonly string[];
  events: readonly MacroEvent[];
  regime?: ReadonlyMap<string, Trade["regime"]>;
  /**
   * 23e research datasets: the base screen every trade and every matched control must pass on its
   * trigger bar (bars ≤ D). Absent (live-store forward runs, F1 / F2): no gate.
   */
  researchBase?: ScreenBase;
}

export interface Candidate {
  symbol: string;
  setup: Setup;
  date: string;
  dir: Dir;
  rr: RiskReward;
  gates: Gates;
  rallyUsed: number | null;
  eventHalf: boolean;
  /** null: no EDGAR dates for the symbol (not blocked). */
  earnings5: boolean | null;
  rank: number | null;
  /** P3-0j3 descriptive: rank among the day's passing candidates that aren't open_air. */
  rankNoAir: number | null;
  /** P3-0j3: entry − stop over ATR14 on D. */
  stopAtr: number | null;
}

/** Step 1 + 3 for one symbol: every calendar trigger with its gates and R/R. */
export function symbolCandidates(input: SymbolInput, ctx: FunnelContext): Candidate[] {
  const { bars, scanned, pivots, pyramid, earnings, symbol } = input;
  const closes = bars.map((b) => b.close);
  const atr = atrSeries(bars);
  const out: Candidate[] = [];
  for (const s of scanned.setups) {
    const rr = riskReward(bars, closes, s.i, s.dir, s.entry, s.stop, atr[s.i], pivots);
    const marketLong = pyramidLayers(pyramid, s.date, 1).market;
    const earnings5 = earningsWithin(s.date, earnings, ctx.sessions, undefined, input.earningsFrom);
    const gates = funnelGates({ dir: s.dir, finvizBase: researchScreensOn(bars, s.i, atr).base, earnings5, rr: rr.rr, marketLong });
    const risk = s.dir * (s.entry - s.stop);
    const rallyUsed = risk > 0 ? swingEntry(bars, s.i, s.entry, risk, s.dir, LEVEL_SWING_K, pivots).rallyUsed : null;
    const a = atr[s.i];
    out.push({
      symbol, setup: s, date: s.date, dir: s.dir, rr, gates, rallyUsed, eventHalf: !!outOfHoursWithin(s.date, ctx.events, ctx.sessions), earnings5,
      rank: null, rankNoAir: null, stopAtr: a != null && a > 0 && risk > 0 ? risk / a : null,
    });
  }
  return out;
}

/** Step 3: rank each day's passing candidates across the universe (sets `rank`). */
export function rankCandidates(cands: readonly Candidate[]): void {
  const byDate = new Map<string, Array<Candidate & { rr: RiskReward }>>();
  for (const c of cands) if (c.gates.pass && c.rr.rr != null) (byDate.get(c.date) ?? byDate.set(c.date, []).get(c.date)!).push(c);
  for (const day of byDate.values()) {
    const ranks = rankDay(day.map((c) => ({ c, rr: c.rr.rr!, rallyUsed: c.rallyUsed, symbol: c.symbol })));
    for (const [k, r] of ranks) k.c.rank = r;
    const noAir = rankDay(day.filter((c) => !c.rr.openAir).map((c) => ({ c, rr: c.rr.rr!, rallyUsed: c.rallyUsed, symbol: c.symbol })));
    for (const [k, r] of noAir) k.c.rankNoAir = r;
  }
}

export const inPopulation = (c: Candidate, p: Population) =>
  p === "all"
    ? true
    : p === "funnel"
      ? c.gates.pass
      : p === "top5"
        ? c.rank != null && c.rank <= FUNNEL_TOP
        : p === "top3"
          ? c.rank != null && c.rank <= FUNNEL_TOP3
          : c.rankNoAir != null && c.rankNoAir <= FUNNEL_TOP;

export interface FunnelTrade extends Trade {
  population: Population;
  arm: EntryArm;
  rank: number | null;
  rr: number | null;
  rrLevel: string | null;
  openAir: boolean;
  countertrend: boolean;
  eventHalf: boolean;
  eventTiers: EventTier[];
  /** The next earnings session after entry, and whether it fell < 10 sessions after the fill (look-ahead count). */
  earningsSession: string | null;
  earningsSoon: boolean;
  earningsUnknown: boolean;
  /** P3-0j3: the same trade with the event stop rule off (top5 only; null elsewhere). */
  netRNoEvent: number | null;
  stopAtr: number | null;
  /** P3-0k: size from the layers before the event halving (1, 0.5, 0.25), and the layer states. */
  p3kLayerSize?: number;
  alignIndustry?: string | null;
  alignSector?: string | null;
  alignMarket?: string | null;
  setupVariant?: "calendar" | "rolling";
  /** P3-0k3 descriptive tags. */
  p3k3Screens?: string;
  maOrder?: string | null;
  monthlyR20Green?: boolean;
  roomPass?: boolean;
  roomLeft?: number | null;
  rallyUsedV2?: number | null;
  p3k3LayerSize?: number;
  industryV2?: string | null;
  /** P3-0k4 descriptive tags: the move active at D and the entry's position in it. */
  moveActive?: boolean;
  moveStart?: string | null;
  movePauses?: number | null;
  moveUsed?: number | null;
  moveProfile?: boolean;
  /** P3-0k4 Livermore tags. */
  rs20?: number | null;
  leadersFailing?: number | null;
  brkRelvol?: number | null;
  /** P3-0k4 Wyckoff tags. */
  wykShakeout?: boolean | null;
  wykSectorMoving?: boolean | null;
  wykRangeSessions?: number | null;
  /** 23l E7: the gap a trade belongs to (symbol | formation bar), for formation vs retest. */
  e7Gap?: string;
  /** 23m E8: the short-squeeze columns at D (squeeze.ts), and every E8 trigger type that fired on D. */
  squeeze?: SqueezeCols;
  e8Triggers?: string;
  /** 23ag: the matched control's fill and exit dates (the "after" control), for the portfolio simulation only; null without a control. */
  controlFillDate?: string | null;
  controlExitDate?: string | null;
  /** 23ag2: the first session from which the trade's (and its control's) stop is at or beyond the weighted cost; null if never (portfolio simulation only). */
  beDate?: string | null;
  controlBeDate?: string | null;
  /** 23ae E16: the flags at D of a base trade (E16 runs only). */
  e16?: { E16a: boolean | null; E16b: boolean | null; E16e: boolean | null };
  /** 23ai E17: the flags at D, the lower-low run, E16a's flag and the day 1 / 3 / 5 / 10 marks (E17 runs only; see explore-e17.ts). */
  e17?: { E17a: boolean | null; E17b: boolean | null; E17c: boolean | null; E17d: boolean | null; E17e: boolean | null; run: number | null; e16a: boolean | null; marks: Array<number | null> };
  /** 23j HTF assessment features (log only): column → value, see htf-features.ts HTF_COLS. */
  htf?: Record<string, number | string | boolean | null>;
  /** 23ad forward trades only (log only): E9-2 and E9-7 at D, from explore-e9.ts with bars ≤ D. */
  fwdE9?: { e9_2: boolean | null; e9_7: boolean | null };
  /** 23ah forward trades only (log only): OPTIONS_FLOW signals in the 5 sessions to D, stored by 21:00 UTC on D (see forward-options.ts). */
  fwdOpt?: { opt_flow_5d: number | null; opt_flow_bull_5d: number | null };
  /** 23o group context (log only): column → value, see group-context.ts GROUP_COLS. */
  groups?: Record<string, number | string | boolean | null>;
  /** 23h: Σ shares × fill over every leg (the position's dollar cost at its peak). */
  peakCost?: number;
  /** 23h E5 descriptive (hindsight): best excursion from the fill in the 10 sessions after the exit, any exit reason. */
  postExitMfeR10?: number | null;
  /** 23g E4 (measurement only): room to resistance in R at D under each estimator ("open_air": no level). */
  e4Room?: Record<"swing" | "high60" | "usual" | "high252" | "fvg", number | "open_air" | null>;
  /** 23q E11 / 23r E12: reversal-stop moves on this trade and the signals of the last one (E11 and E12 runs only). */
  e11?: { moves: number; last: string[] | null };
  /** 23t E13: after the stop, did price reach 3R from the fill within 10 sessions (null: not stopped, or fewer than 10 bars left). E13 runs only. */
  e13?: { post3R: boolean | null };
  /** 23c E1: this trade is the one re-entry of the setup with this key (pairKey of its first trade). */
  reentryOf?: string;
  /** 22x descriptive: the RSP/SPY breadth flag at the trigger (null: RSP or SPY data missing). */
  breadth?: "narrow" | "mixed" | "broad" | null;
  /** 22w descriptive: a removed U-turn whose trend bar (3 back) is the 1st or 2nd session of its calendar week or month. */
  uturnFirstSessions?: boolean;
  /** P3-0l watch-entry tags. */
  watchSource?: string;
  watchWindow?: string;
  /** Sessions after the signal (the signal session is 0). */
  watchSession?: number;
  watchReentry?: boolean;
  watchConviction?: number;
  watchConvSectorHtf?: boolean | null;
  watchConvSectorRs?: boolean | null;
  watchConvOpens?: boolean | null;
  watchConvVolHigh?: boolean;
  watchConvChop?: boolean;
  watchConvSize?: number;
  watchSizeLayer?: number;
  rrBasis?: "usual" | "fallback" | "open_air";
  watchRr?: number | null;
  watchRr3?: boolean;
  watchP3k3?: boolean;
  insCluster?: boolean;
  insOfficer?: boolean;
  insDirector?: boolean;
  insTenPct?: boolean;
  congLagDays?: number | null;
  /** Chop-breakout splits (descriptive): VCP and extension. */
  vcp?: boolean | null;
  vcpTight?: boolean | null;
  vcpDryup?: boolean | null;
  vcpContractions?: number | null;
  brkExtensionAtr?: number | null;
}

function entryFor(arm: EntryArm, bars: readonly DailyBar[], i: number, dir: Dir, entry: number, stop: number, fudge: number): EntryOutcome {
  if (arm === "stop") return entryOnNextBar(bars[i + 1], dir, entry, stop);
  return limitEntryOnNextBar(bars[i + 1], dir, pullbackLimit(bars[i], dir, fudge, arm), stop);
}

export function extrasFor(f: number, dates: readonly string[], eventBefore: ReadonlySet<number>, earnings: ReadonlySet<string> | undefined): { extra: ExitExtras; e: string | null } {
  const e = nextEarnings(dates[f - 1], earnings);
  const eIdx = e ? dates.findIndex((d, k) => k >= f && d >= e) : -1;
  return { extra: { eventBefore, earningsAt: eIdx >= 0 ? eIdx : null }, e };
}

/**
 * Matched random-day control (as P3-0i's): a non-trigger session within ±20 of the trigger,
 * same direction, the same arm's entry from that bar (stop: high + fudge; pullback: that
 * bar's midpoint or low + fudge), stop low − fudge, the same size and management.
 */
/**
 * 23t E13: a replacement for the initial stop (and so the risk, the shares and the R unit) of a trade and of
 * its matched controls. A null stop (no ATR, a stop on the wrong side of the entry) skips the trade or the
 * control bar. Unset: every stop is the trigger bar's own low (high) ∓ fudge, as before.
 */
export interface StopRule {
  trade: (c: Candidate) => number | null;
  control: (k: number, dir: Dir, entry: number, fudge: number) => number | null;
}

export function funnelControl(
  c: Candidate,
  bars: readonly DailyBar[],
  closes: readonly number[],
  atr: ReadonlyArray<number | null>,
  dates: readonly string[],
  info: Scanned["info"],
  arm: EntryArm,
  baseRisk: number,
  eventBefore: ReadonlySet<number>,
  earnings: ReadonlySet<string> | undefined,
  mode: ControlMode = "after",
  exclude?: (k: number) => boolean,
  /** 23c: the trade's exit variant (an earlier breakeven), applied to the control too. */
  controlExtra?: Pick<ExitExtras, "be" | E5Keys>,
  /** 23t E13: the initial stop of the control on bar k (null skips that bar); unset keeps the bar's own low (high) ∓ fudge. */
  controlStop?: StopRule["control"],
  /** 23ag2: also return the bar index from which the control's stop is at or beyond its weighted cost (`beIndex`, null if never). Unset: the result is unchanged. */
  trackBe?: boolean,
): { i: number; netR: number; exitIndex: number; beIndex?: number | null } | null {
  const pool: number[] = [];
  const range = controlPoolRange(c.setup.i, c.setup.type, bars.length, mode);
  for (let k = range.lo; k <= range.hi; k++) {
    if (k === c.setup.i) continue;
    if (info[k]?.trigger === 0 && info[k].fudge != null && !exclude?.(k)) pool.push(k);
  }
  const r = rng(controlSeed(c.symbol, `${c.date}|${arm}`, CONTROL_SEED));
  for (let t = 0; t < CONTROL_TRIES && pool.length > 0; t++) {
    const k = pool.splice(Math.floor(r() * pool.length), 1)[0];
    const fudge = info[k].fudge!;
    const entry = c.dir === 1 ? bars[k].high + fudge : bars[k].low - fudge;
    const stop = controlStop ? controlStop(k, c.dir, entry, fudge) : c.dir === 1 ? bars[k].low - fudge : bars[k].high + fudge;
    if (stop == null) continue;
    const e = entryFor(arm, bars, k, c.dir, entry, stop, fudge);
    if (e.status !== "filled" || initialShares(baseRisk, e.risk) < 1) continue;
    const { extra } = extrasFor(k + 1, dates, eventBefore, earnings);
    const beLog = trackBe ? { index: null as number | null } : undefined;
    const x = simulateExit(bars, closes, atr, k + 1, c.dir, e.fill, e.risk, stop, fudge, c.setup.type, "B", baseRisk, controlExtra ? { ...extra, ...controlExtra } : extra, beLog);
    return { i: k, netR: x.netR, exitIndex: x.exitIndex, ...(beLog ? { beIndex: beLog.index } : {}) };
  }
  return null;
}

export interface FunnelCounts {
  candidates: number;
  filled: number;
  notFilled: number;
  skippedOverlap: number;
  sizeSkip: number;
  noControl: number;
  /** 23e: candidates whose trigger bar failed the research base screen (never simulated). */
  baseSkip?: number;
  /** 23t E13: triggers whose replacement stop was unusable (no ATR, wrong side of the entry). */
  stopSkip?: number;
}

/**
 * Steps 4–6 for one symbol, one population and one arm, one position per ticker.
 * P3-0k reuses it with its own membership and size (`opts`).
 */
/** 23h E5 exit options a variant may set on a trade and its controls. */
type E5Keys = "maxAdds" | "holdThroughEvents" | "structuralBe" | "eventRule" | "reversal";

/** 23c: the exits after which a setup may be re-entered once. */
export const REENTRY_EXITS: ReadonlySet<ExitReason> = new Set<ExitReason>(["be_stop", "stop", "stop_gap"]);

export function simulateFunnelSymbol(
  input: SymbolInput,
  cands: readonly Candidate[],
  population: Population,
  arm: EntryArm,
  ctx: FunnelContext,
  opts: {
    member?: (c: Candidate) => boolean;
    size?: (c: Candidate) => number;
    tag?: (c: Candidate) => Partial<FunnelTrade>;
    /** P3-0k3: a per-trade add-quantity rule (the "build to layer size" variant), given the initial shares and the R unit. */
    addQty?: (c: Candidate, initialShares: number, risk: number) => ExitExtras["addQty"];
    /** P3-0k4 exit D: extra exit settings per trade (the move end and no 3R trail); null keeps exit B. */
    exit?: (c: Candidate) => Pick<ExitExtras, "moveEndAt" | "moveEndStop" | "noTrail" | "trailRisk" | "be" | E5Keys> | null;
    /** 23c / 23h: the exit variant the matched controls use too. */
    controlExit?: Pick<ExitExtras, "be" | E5Keys>;
    /**
     * 23c E1: one re-entry per setup after a `be_stop`, `stop` or `stop_gap` exit: the first trigger
     * in the same direction within `within` sessions of the exit bar that `ok` accepts (given the
     * first trade's direction and original initial stop). The re-entry is tagged `reentryOf` (the
     * setup's key) and can't itself be re-entered.
     */
    reentry?: { within: number; ok: (c: Candidate, first: { dir: Dir; stop: number }) => boolean };
    /** P3-0l: a final admission check given the trades so far (the per-window entry cap). */
    gate?: (c: Candidate, prior: readonly FunnelTrade[]) => boolean;
    /** P3-0l: bars the matched controls may not use (inside any watch window). */
    controlExclude?: (k: number) => boolean;
    /** 23ag: also record the "after" control's fill and exit dates on each trade (the portfolio simulation); unset: the trade object is unchanged. */
    controlDates?: boolean;
    /** 23ag2: also record the breakeven-release dates of the trade and its "after" control (the portfolio simulation); unset: the trade object is unchanged. */
    beDates?: boolean;
    /** 23t E13: the initial stop of the trade and of its matched controls. */
    stopRule?: StopRule;
  } = {},
): { trades: FunnelTrade[]; counts: FunnelCounts; /** P3-0l: triggers refused by the per-window entry cap. */ capped: number } {
  const { bars, scanned, pyramid, earnings, symbol } = input;
  const closes = bars.map((b) => b.close);
  const atr = atrSeries(bars);
  const dates = bars.map((b) => barDateOf(b) ?? "");
  const eventBefore = eventBeforeIndices(dates, ctx.events);
  const counts: FunnelCounts = { candidates: 0, filled: 0, notFilled: 0, skippedOverlap: 0, sizeSkip: 0, noControl: 0 };
  const trades: FunnelTrade[] = [];
  let openUntil = -1;
  let capped = 0;
  let last: { key: string; exitIndex: number; reason: ExitReason; dir: Dir; stop: number } | null = null;
  // 23e: on research datasets the base screen gates every trigger and every control day
  const baseOk = ctx.researchBase ? (k: number) => baseScreenOn(bars, k, atr, ctx.researchBase) === true : null;
  const controlExclude = baseOk ? (k: number) => !baseOk(k) || (opts.controlExclude?.(k) ?? false) : opts.controlExclude;
  for (const c of cands) {
    if (!(opts.member ? opts.member(c) : inPopulation(c, population))) continue;
    if (baseOk && !baseOk(c.setup.i)) {
      counts.baseSkip = (counts.baseSkip ?? 0) + 1;
      continue;
    }
    counts.candidates++;
    const s = c.setup;
    if (s.i < openUntil) {
      counts.skippedOverlap++;
      continue;
    }
    if (opts.gate && !opts.gate(c, trades)) {
      capped++;
      continue;
    }
    // 23c: is this trigger the setup's one re-entry?
    const reentryOf: string | null =
      opts.reentry && last && REENTRY_EXITS.has(last.reason) && s.dir === last.dir && s.i - last.exitIndex <= opts.reentry.within && opts.reentry.ok(c, last) ? last.key : null;
    const stop = opts.stopRule ? opts.stopRule.trade(c) : s.stop;
    if (stop == null) {
      counts.stopSkip = (counts.stopSkip ?? 0) + 1;
      continue;
    }
    const e = entryFor(arm, bars, s.i, s.dir, s.entry, stop, s.fudge);
    if (e.status !== "filled") {
      counts.notFilled++;
      continue;
    }
    const layers = pyramidLayers(pyramid, s.date, s.dir);
    const stock = stockFactor(s.htf, s.maState, s.dir);
    const size = opts.size ? opts.size(c) : funnelSize(stock, layers.sizeMult);
    const baseRisk = BASE_RISK_DOLLARS * size;
    if (initialShares(baseRisk, e.risk) < 1) {
      counts.sizeSkip++;
      continue;
    }
    counts.filled++;
    const f = s.i + 1;
    const { extra: extra0, e: earnSession } = extrasFor(f, dates, eventBefore, earnings);
    const addQty = opts.addQty?.(c, initialShares(baseRisk, e.risk), e.risk);
    const exitD = opts.exit?.(c) ?? null;
    const extra = { ...extra0, ...(addQty ? { addQty } : {}), ...(exitD ?? {}) };
    const beLog = opts.beDates ? { index: null as number | null } : undefined;
    const x = simulateExit(bars, closes, atr, f, s.dir, e.fill, e.risk, stop, s.fudge, s.type, "B", baseRisk, extra, beLog);
    openUntil = x.exitIndex;
    const control = funnelControl(c, bars, closes, atr, dates, scanned.info, arm, baseRisk, eventBefore, earnings, "after", controlExclude, opts.controlExit, opts.stopRule?.control, opts.beDates);
    const controlW = funnelControl(c, bars, closes, atr, dates, scanned.info, arm, baseRisk, eventBefore, earnings, "window", controlExclude, opts.controlExit, opts.stopRule?.control);
    // 23c: a setup's first trade can be re-entered once; a re-entry can't
    last = opts.reentry && !reentryOf ? { key: pairKey({ symbol, scanId: s.date, dir: s.dir, type: s.type }), exitIndex: x.exitIndex, reason: x.reason, dir: s.dir, stop } : null;
    if (control == null) counts.noControl++;
    // P3-0j3 counterfactual: the same top-5 trade with the event stop rule off
    const noEvent = population === "top5" ? simulateExit(bars, closes, atr, f, s.dir, e.fill, e.risk, stop, s.fudge, s.type, "B", baseRisk, { ...extra, eventBefore: new Set() }).netR : null;
    const fillDate = dates[f] ?? "";
    const soonIdx = earnSession ? dates.findIndex((d, k) => k >= f && d >= earnSession) : -1;
    trades.push({
      population, arm, rank: c.rank, rr: c.rr.rr, rrLevel: c.rr.level, openAir: c.rr.openAir, countertrend: c.gates.countertrend, eventHalf: c.eventHalf,
      eventTiers: x.eventTiers ?? [], earningsSession: earnSession, earningsSoon: soonIdx >= 0 && soonIdx - f < 10, earningsUnknown: !earnings,
      variant: "calendar", swing: {}, layerMarket: layers.market, layerSector: layers.sector, layerIndustry: layers.industry,
      sizeMult: layers.sizeMult, sizeMultIndustry: layers.sizeMultIndustry, sizeMultOpens: layers.sizeMultOpens, sizeMultTrend: layers.sizeMultTrend,
      stockFactor: stock, sizeCombined: size, floorHit: stock * layers.sizeMult < 0.25, absFullFixedHalf: false,
      finvizBase: c.gates.gateFinviz, finvizScreens: [], baseRisk, shares: x.shares, sharesAtExit: x.sharesAtExit, peakCost: x.peakCost, dollarGross: x.dollarGross, dollarNet: x.dollarNet,
      alignment: null, weekUsed: null, monthUsed: null, roomW: null, symbol, scanId: s.date, scanStart: new Date(`${s.date}T21:00:00Z`),
      fillDate, exitDate: dates[x.exitIndex] ?? "", dir: s.dir, type: s.type, firedRules: s.firedRules, entry: s.entry, fill: e.fill, stop,
      exit: x.exit, risk: e.risk, grossR: x.grossR, netR: x.netR, reason: x.reason, holding: x.holding, adds: x.adds, addGapSkips: x.addGapSkips,
      addCapReached: x.addCapReached, reached3R: x.reached3R, size: x.size, initialUnitR: x.initialUnitR, controlNetR: control?.netR ?? null,
      controlPost: control ? control.i > s.i : null,
      controlWindowNetR: controlW?.netR ?? null,
      controlWindowPost: controlW ? controlW.i > s.i : null,
      netRNoEvent: noEvent,
      stopAtr: opts.stopRule ? (atr[s.i] != null && atr[s.i]! > 0 ? Math.abs(s.entry - stop) / atr[s.i]! : null) : c.stopAtr,
      regime: ctx.regime?.get(s.date) ?? null, quarter: quarterOf(s.date),
      path: tradePath(bars, f, x.exitIndex, s.dir, e.fill, e.risk, atr[s.i], x.reason),
      ...(opts.tag ? opts.tag(c) : {}),
      ...(opts.controlDates ? { controlFillDate: control ? dates[control.i + 1] ?? null : null, controlExitDate: control ? dates[control.exitIndex] ?? null : null } : {}),
      ...(opts.beDates ? { beDate: beLog?.index != null ? dates[beLog.index] ?? null : null, controlBeDate: control?.beIndex != null ? dates[control.beIndex] ?? null : null } : {}),
      ...(reentryOf ? { reentryOf } : {}),
      ...(x.reversal ? { e11: x.reversal } : {}),
    });
  }
  return { trades, counts, capped };
}

// ── Evaluation: the 10 pre-registered comparisons ─────────────────────────────

export type Comparison = {
  id: string;
  label: string;
  kind: "control" | "bench" | "arm" | "paired";
  sel: (t: FunnelTrade) => boolean;
  bench?: (t: FunnelTrade) => boolean;
  provisional: boolean;
  /** Walk-forward folds that must pass (default FOLDS_REQUIRED); P3-0l conviction needs every fold. */
  foldsRequired?: number;
};

/** P3-0k4 paired comparisons: the same trade under two exits, matched by symbol, trigger date, direction and type. */
export const pairKey = (t: Pick<FunnelTrade, "symbol" | "scanId" | "dir" | "type">) => `${t.symbol}|${t.scanId}|${t.dir}|${t.type}`;

/**
 * Paired mean difference (sel − bench net R) over the trades in `ids`; null with no pairs.
 * KEEP needs it > 0 held out (≥ the minimum pairs) and in every walk-forward fold.
 */
export function pairedMean(sel: readonly FunnelTrade[], bench: readonly FunnelTrade[], ids?: ReadonlySet<string>): { pairs: number; mean: number | null } {
  const b = new Map(bench.map((t) => [pairKey(t), t]));
  const diffs: number[] = [];
  for (const t of sel) {
    if (ids && !ids.has(t.scanId)) continue;
    const o = b.get(pairKey(t));
    if (o) diffs.push(t.netR - o.netR);
  }
  return { pairs: diffs.length, mean: diffs.length ? diffs.reduce((x, y) => x + y, 0) / diffs.length : null };
}

const side = (d: Dir) => (d === 1 ? "long" : "short");

/** The 10 comparisons: per arm (stop, pullback) top5 vs all and top5 vs control, long and short; plus pullback vs stop on top5. */
export const FUNNEL_COMPARISONS: readonly Comparison[] = [
  ...(["stop", "pullback"] as const).flatMap((arm) =>
    ([1, -1] as const).flatMap((d): Comparison[] => [
      {
        id: `${arm}:top5-vs-all:${side(d)}`,
        label: `${arm} entry: funnel top-5 vs all trades, ${side(d)}`,
        kind: "bench",
        sel: (t) => t.arm === arm && t.population === "top5" && t.dir === d,
        bench: (t) => t.arm === arm && t.population === "all" && t.dir === d,
        provisional: arm === "pullback",
      },
      {
        id: `${arm}:top5-vs-control:${side(d)}`,
        label: `${arm} entry: funnel top-5 vs its matched random-day control, ${side(d)}`,
        kind: "control",
        sel: (t) => t.arm === arm && t.population === "top5" && t.dir === d,
        provisional: arm === "pullback",
      },
    ]),
  ),
  ...([1, -1] as const).map((d): Comparison => ({
    id: `arm:pullback-vs-stop:${side(d)}`,
    label: `funnel top-5: pullback vs stop entry, ${side(d)}`,
    kind: "arm",
    sel: (t) => t.arm === "pullback" && t.population === "top5" && t.dir === d,
    bench: (t) => t.arm === "stop" && t.population === "top5" && t.dir === d,
    provisional: true,
  })),
];

export interface ComparisonResult extends GroupResult {
  id: string;
  kind: Comparison["kind"];
  provisional: boolean;
  benchHeldOut: GroupMetrics | null;
}

/**
 * KEEP rule (as P3-0i): held-out net expectancy > 0 and above the baseline, with ≥ the
 * minimum held-out trades, and the same in ≥ 2 of 3 walk-forward folds. The baseline is the
 * matched control (`control`), all trades of the arm and direction (`bench`), or the stop
 * entry on the same top-5 (`arm`). The split is by trigger date over every simulated trade.
 */
export function evaluateFunnel(trades: readonly FunnelTrade[], comparisons: readonly Comparison[] = FUNNEL_COMPARISONS): ComparisonResult[] {
  const { test } = timeSplit(trades);
  const heldIds = new Set(test.map((t) => t.scanId));
  const foldIds = walkForwardFolds(trades).map((f) => new Set(f.test.map((t) => t.scanId)));
  return comparisons.map((c) => {
    const sel = trades.filter(c.sel);
    const bench = c.bench ? trades.filter(c.bench) : null;
    if (c.kind === "paired") return evaluatePaired(c, sel, bench ?? [], heldIds, foldIds);
    const within = (xs: readonly FunnelTrade[], ids: ReadonlySet<string>) => xs.filter((t) => ids.has(t.scanId));
    const ok = (m: GroupMetrics, ids: ReadonlySet<string>, min: number) => {
      if (m.trades < min || m.expectancy == null || m.expectancy <= 0) return false;
      if (c.kind === "control") return m.controlExpectancy != null && m.expectancy > m.controlExpectancy;
      const b = groupMetrics(within(bench!, ids));
      return b.expectancy != null && m.expectancy > b.expectancy;
    };
    const heldOut = groupMetrics(within(sel, heldIds));
    const folds = foldIds.map((ids) => groupMetrics(within(sel, ids)));
    const foldsPassed = folds.filter((f, k) => ok(f, foldIds[k], MIN_FOLD_ROWS)).length;
    let verdict: SimVerdict;
    let reason: string;
    const base = c.kind === "control" ? "its matched control" : c.kind === "bench" ? "all trades of its arm and direction" : "the stop entry on the same top-5";
    if (heldOut.trades < MIN_HELDOUT_ROWS) {
      verdict = "INSUFFICIENT";
      reason = `${heldOut.trades} held-out trades (need ${MIN_HELDOUT_ROWS})`;
    } else if (!ok(heldOut, heldIds, MIN_HELDOUT_ROWS)) {
      verdict = "DROP";
      reason = `held-out net expectancy not > 0 and above ${base}`;
    } else if (foldsPassed < (c.foldsRequired ?? FOLDS_REQUIRED)) {
      verdict = "DROP";
      reason = `passes held out but only ${foldsPassed} of ${WALK_FORWARD_FOLDS} folds (need ${c.foldsRequired ?? FOLDS_REQUIRED})`;
    } else {
      verdict = "KEEP";
      reason = `passes held out and ${foldsPassed} of ${WALK_FORWARD_FOLDS} folds` + (c.provisional ? "; PROVISIONAL until confirmed on ≥ 6 months of live data" : "");
      // P3-0j3: a control-kind KEEP must also hold against the ±20 control, or it's provisional
      if (c.kind === "control") {
        const wHeld = passesWindow(heldOut, MIN_HELDOUT_ROWS);
        const wFolds = folds.filter((f) => passesWindow(f, MIN_FOLD_ROWS)).length;
        if (!(wHeld && wFolds >= FOLDS_REQUIRED)) reason += `; ${PROVISIONAL_AFTER_ONLY}`;
      }
    }
    return {
      id: c.id, group: c.label, kind: c.kind, provisional: c.provisional, primary: true, all: groupMetrics(sel), heldOut, folds, foldsPassed, verdict, reason,
      benchHeldOut: bench ? groupMetrics(within(bench, heldIds)) : null,
    };
  });
}

function evaluatePaired(c: Comparison, sel: readonly FunnelTrade[], bench: readonly FunnelTrade[], heldIds: ReadonlySet<string>, foldIds: ReadonlyArray<ReadonlySet<string>>): ComparisonResult {
  const within = (xs: readonly FunnelTrade[], ids: ReadonlySet<string>) => xs.filter((t) => ids.has(t.scanId));
  const held = pairedMean(sel, bench, heldIds);
  const folds = foldIds.map((ids) => pairedMean(sel, bench, ids));
  const foldsPassed = folds.filter((f) => f.pairs >= MIN_FOLD_ROWS && f.mean != null && f.mean > 0).length;
  const f3 = (v: number | null) => (v == null ? "n/a" : v.toFixed(3));
  let verdict: SimVerdict;
  let reason: string;
  if (held.pairs < MIN_HELDOUT_ROWS) {
    verdict = "INSUFFICIENT";
    reason = `${held.pairs} held-out pairs (need ${MIN_HELDOUT_ROWS})`;
  } else if (!(held.mean != null && held.mean > 0)) {
    verdict = "DROP";
    reason = `held-out paired mean ${f3(held.mean)} R not > 0`;
  } else if (foldsPassed < WALK_FORWARD_FOLDS) {
    verdict = "DROP";
    reason = `held-out paired mean ${f3(held.mean)} R, but positive in only ${foldsPassed} of ${WALK_FORWARD_FOLDS} folds (need every fold)`;
  } else {
    verdict = "KEEP";
    reason = `held-out paired mean ${f3(held.mean)} R over ${held.pairs} pairs and positive in every fold` + (c.provisional ? "; PROVISIONAL until confirmed on ≥ 6 months of live data" : "");
  }
  return {
    id: c.id, group: c.label, kind: c.kind, provisional: c.provisional, primary: true, all: groupMetrics(sel), heldOut: groupMetrics(within(sel, heldIds)),
    folds: foldIds.map((ids) => groupMetrics(within(sel, ids))), foldsPassed, verdict, reason, benchHeldOut: groupMetrics(within(bench, heldIds)),
  };
}
