/**
 * P3-0i2: live, log-only keys from the P3-0i work, added to the universe snapshot rows and
 * the ticker features JSON on every harvest. Pure; nothing here feeds a score, stage or
 * label, and none of these keys is a pre-registered candidate (they're excluded in
 * src/lib/eval/features.ts until a pre-registration update adds them).
 *
 * - §1c rolling opens: stp_htf_opens_rolling, stp_trigger_rolling, stp_trigger_type_rolling
 *   (inside and U-turn only); 5/20 sessions for stocks, 7/30 bars for crypto.
 * - §1j sizing: stp_size_factor_long / _short (the fixed rule; the live stp_size_factor keeps
 *   Pine's abs() for parity) and size_combined_long / _short (stock × pyramid, floor 0.25).
 * - §1g Power Pyramid: pyramid_market_{spy,qqq,dia}_htf and the market vote per direction,
 *   pyramid_sector_* and pyramid_industry_* (ETF, htf, state per direction), and
 *   pyramid_size_long / _short.
 * - §1i Finviz: finviz_base and finviz_screens (space-joined IDs). Earnings and short-float
 *   screens are null until those inputs exist.
 * - §1f swings: swing_k{1.5,2,3}_{rally_used,rally_age,room_3r_at_entry,pullback_ratio} and
 *   the profile medians. With an STP trigger, the trade's direction, entry and stop are used
 *   (room_3r from entry − stop); without one, the long side at the close, and room_3r is null.
 *
 * The StpSignal table and the calendar trigger are unchanged.
 */
import type { DailyBar } from "./bar-metrics";
import { etParts } from "./bar-metrics";
import type { StpResult } from "./stp";
import { computeStpRolling, rollingWindowsFor } from "./stp-rolling";
import { layerState, marketVote, MARKET_ETFS, sizeMult, type EtfState } from "./pyramid";
import { passingScreens, screensOn } from "./finviz-screens";
import { SWING_KS, swingEntry, swingProfile, zigzag } from "./swings";
import { combinedSize, stockFactor } from "@/lib/eval/stp-sim";
import { wilderAtr } from "./bar-features";
import { swingHistory } from "./bar-store";
import { pyramidLayers } from "./pyramid";
import { inHoursOn, macroCalendar, nextEvent, outOfHoursWithin, type MacroEvent } from "../macro-calendar";
import { funnelGates, LEVEL_SWING_K, riskReward, RR_MIN } from "@/lib/eval/funnel";
import { alignmentAt, marketAlignment, optimalEntry, p3kSize, type Alignment } from "@/lib/eval/aligned";
import { layerStates, P3K_TYPES, type LayerSeries } from "@/lib/eval/aligned-sim";
import type { WatchKeys } from "../watchlist";
import { maOrderAt, monthlyAndRolling20Green, opensV2, p3k3Size, passingNamedScreens, roomEarly } from "@/lib/eval/aligned-v2";
import { closeInRange, GATE_MOVE_USED, htfStateSeries, moveProfile, movePosition } from "@/lib/eval/moves";
import { sectorMoving } from "@/lib/eval/wyckoff";
import { confirmBreakout, datedCloses, etfVsSma20, retN, LEADERS, LEADERS_FAILING_MIN, LEADERS_MIN_MEMBERS, LEADERS_WINDOW, RS_LONG, RS_SHORT, rs20Ok, rsVsEtf } from "@/lib/eval/livermore";
import { barFudge } from "@/lib/eval/stp-sim";
import { moveInputs, symbolMoves, wykSignalAt } from "@/lib/eval/moves-sim";
import type { SymbolMoves } from "@/lib/eval/moves-sim";
import type { MoveInputs } from "@/lib/eval/moves";
import { chopBreakoutAt, CHOP_BRK, convictionAt, convictionSize, rrOk, sectorRsPoint, usualMoveRR, vcpAt } from "@/lib/eval/watch-entries";
import { WATCH_SESSIONS } from "../watchlist";
import { barDateOf } from "./backfill";
import type { BreadthAt } from "@/lib/eval/breadth";

export type LiveValue = number | string | boolean | null;

export interface LiveContext {
  assetClass: "stock" | "crypto";
  /** ETF state maps by date for SPY, QQQ, DIA (in MARKET_ETFS order); stocks only. */
  market?: ReadonlyArray<ReadonlyMap<string, EtfState> | null>;
  sectorEtf?: string | null;
  sectorStates?: ReadonlyMap<string, EtfState> | null;
  industryEtf?: string | null;
  industryStates?: ReadonlyMap<string, EtfState> | null;
  /** P3-0i2b: the symbol's stored bar history; the swing keys use it plus this run's chart (≤ D). */
  history?: readonly DailyBar[];
  /** P3-0j: the macro calendar (default: the checked-in one). */
  events?: readonly MacroEvent[];
  /** P3-0j: whether the stock reports earnings within 5 sessions (Yahoo); null/undefined = unknown, not blocking. */
  earnings5?: boolean | null;
  /** P3-0k: long-direction alignment by date for the stock's industry, sector and market ETFs (store + chart). */
  alignLayers?: LayerSeries;
  /** P3-0l: the ticker's watchlist keys (all null when not watched). */
  watch?: WatchKeys;
  /** P3-0k4 Livermore: the stock's sector ETF history (store + chart), for RS20 / RS60. */
  sectorBars?: readonly DailyBar[];
  /** P3-0k4 Wyckoff: SPY's history, for "sector starting to move" (sector ETF RS20 vs SPY). */
  marketBars?: readonly DailyBar[];
  /** 22x: today's RSP/SPY breadth flag (market-wide; computed once per run). */
  breadth?: BreadthAt;
}

/** P3-0i2 keys, all logged for every row (null when not computable), so the health report sees each family. */
export const LIVE_STP_KEY_PREFIXES = ["stp_htf_opens_rolling", "stp_trigger_rolling", "stp_trigger_type_rolling", "stp_size_factor_long", "stp_size_factor_short", "size_combined_", "pyramid_", "finviz_", "swing_k"] as const;
/** P3-0j funnel keys (stock rows; log only). funnel_rank is set across the run's rows by applyFunnelRanks. */
/** P3-0k aligned-trend keys (stock rows; log only). */
/** P3-0k3 aligned trend v2 keys (stock rows; log only). */
export const LIVE_P3K3_KEYS = ["p3k3_candidate", "p3k3_size_long", "p3k3_size_short", "p3k3_ma_order"] as const;
/** P3-0k4 move keys (stock rows; log only, provisional). */
export const LIVE_P3K4_KEYS = ["move_active", "move_start_type", "move_pauses", "move_used", "move_profile_median_atr", "move_htf_state", "move_in_range", "move_pause_warnings", "p3k4_candidate"] as const;
/**
 * P3-0k4 Livermore keys (stock rows; log only). sector_leaders_failing is set by applySectorLeaders
 * after every row is built (it needs the whole sector); rs60_sector and move_failed_recent_* feed it.
 */
export const LIVE_LIVERMORE_KEYS = [
  "rs20_sector",
  "rs60_sector",
  "move_end_type",
  "move_failed_recent_long",
  "move_failed_recent_short",
  "sector_leaders_failing",
  "p3k4_brk_candidate",
] as const;
/** P3-0k4 Wyckoff keys (stock rows; log only). wyk_range = "acc" also joins the watchlist as source wyckoff. */
export const LIVE_WYCKOFF_KEYS = ["wyk_range", "wyk_range_sessions", "wyk_spring", "wyk_upthrust", "wyk_breakout", "sector_moving"] as const;
/** P3-0l watchlist keys (stock rows; log only). */
export const LIVE_WATCH_KEYS = [
  "watch_sources", "watch_first_seen", "watch_direction", "watch_direction_source", "watch_entry_ready", "watch_size", "watch_only",
  "watch_trigger", "watch_rr", "rr_basis", "watch_conviction", "watch_size_layer", "vcp", "vcp_contractions", "brk_extension_atr",
] as const;
/** 22x RSP/SPY breadth keys (stock rows; log only, descriptive). */
export const LIVE_BREADTH_KEYS = ["breadth_rsp_spy", "breadth_rsp_spy_ratio"] as const;
export const LIVE_P3K_KEYS = ["align_stock", "align_industry", "align_sector", "align_market", "optimal_entry", "p3k_candidate", "p3k_size_long", "p3k_size_short"] as const;
export const LIVE_FUNNEL_KEYS = [
  "funnel_pass", "gate_finviz", "gate_earnings5", "gate_rr", "event_half", "event_today_inhours", "rr", "rr_level", "open_air", "funnel_rank", "countertrend", "next_event", "next_event_days",
] as const;

const atrOf = (bars: readonly DailyBar[]) => {
  const s = wilderAtr(bars);
  return bars.map((_, i) => (i >= 14 ? s[i - 14] ?? null : null));
};

/** Live keys for the last bar of `bars`; `stp` is computeStp on the same bars (calendar). */
export function liveStpKeys(bars: readonly DailyBar[], stp: StpResult | undefined, ctx: LiveContext): Record<string, LiveValue> {
  const out: Record<string, LiveValue> = {};
  const t = bars.length - 1;
  const last = bars[t];
  const date = last?.time != null ? etParts(new Date(last.time * 1000)).date : null;
  const sameBar = !!stp && stp.barDate === date;

  // §1c rolling opens
  const r = bars.length ? computeStpRolling(bars, rollingWindowsFor(ctx.assetClass)) : null;
  out.stp_htf_opens_rolling = r?.htfOpensRolling ?? null;
  out.stp_trigger_rolling = r?.trigger ?? null;
  out.stp_trigger_type_rolling = r?.triggerType ?? null;

  // §1j stock factor per direction (fixed rule)
  const htf = sameBar ? stp!.htfOpens : null;
  const ma = sameBar ? stp!.maState : null;
  const stockLong = sameBar ? stockFactor(htf, ma, 1) : null;
  const stockShort = sameBar ? stockFactor(htf, ma, -1) : null;
  out.stp_size_factor_long = stockLong;
  out.stp_size_factor_short = stockShort;

  if (ctx.assetClass === "stock") {
    // §1g Power Pyramid
    const at = (m: ReadonlyMap<string, EtfState> | null | undefined) => (date && m ? m.get(date) ?? null : null);
    const market = ctx.market ?? [null, null, null];
    MARKET_ETFS.forEach((etf, i) => {
      out[`pyramid_market_${etf.toLowerCase()}_htf`] = at(market[i])?.opens ?? null;
    });
    const sec = at(ctx.sectorStates);
    const ind = at(ctx.industryStates);
    out.pyramid_sector_etf = ctx.sectorEtf ?? null;
    out.pyramid_sector_htf = sec?.opens ?? null;
    out.pyramid_industry_etf = ctx.industryEtf ?? null;
    out.pyramid_industry_htf = ind?.opens ?? null;
    for (const [dir, name] of [[1, "long"], [-1, "short"]] as const) {
      const m = marketVote(market.map((x) => layerState(at(x), dir)));
      const s = layerState(sec, dir);
      out[`pyramid_market_${name}`] = m;
      out[`pyramid_sector_${name}`] = s;
      out[`pyramid_industry_${name}`] = layerState(ind, dir);
      const pyr = sizeMult(m, s);
      out[`pyramid_size_${name}`] = pyr;
      const stock = name === "long" ? stockLong : stockShort;
      out[`size_combined_${name}`] = stock == null ? null : combinedSize(stock, pyr);
    }

    // §1i Finviz screens (earnings and short float unknown live for now → those screens null)
    const atr = atrOf(bars);
    const sc = bars.length ? screensOn(bars, t, atr) : null;
    out.finviz_base = sc?.base ?? null;
    out.finviz_screens = sc ? passingScreens(sc).join(" ") : null;
  }
  const marketLong = ctx.assetClass === "stock" ? pyramidLayers({ market: ctx.market ?? [null, null, null], sector: null, industry: null }, date ?? "", 1).market : null;

  // §1f swing scores and profile medians
  const trig = sameBar && (stp!.trigger === 1 || stp!.trigger === -1) && stp!.entry != null && stp!.stop != null ? stp! : null;
  const dir: 1 | -1 = trig ? (trig.trigger as 1 | -1) : 1;
  const price = trig ? trig.entry! : last?.close ?? null;
  const risk = trig ? Math.abs(trig.entry! - trig.stop!) : null;
  // Swings alone read the longer stored history (P3-0i2b); every other key keeps the chart, matching the backfill.
  const sb = ctx.history ? swingHistory(ctx.history, bars) : bars;
  const st = sb.length - 1;
  for (const k of SWING_KS) {
    const pref = `swing_k${k}`;
    const piv = sb.length ? zigzag(sb, k) : [];
    const e = price != null && sb.length ? swingEntry(sb, st, price, risk ?? 1, dir, k, piv) : null;
    const p = sb.length ? swingProfile(sb, st, k, piv) : { rally: null, pullback: null };
    out[`${pref}_rally_used`] = e?.rallyUsed ?? null;
    out[`${pref}_rally_age`] = e?.rallyAge ?? null;
    out[`${pref}_room_3r_at_entry`] = risk != null ? e?.room3R ?? null : null;
    out[`${pref}_pullback_ratio`] = e?.pullbackRatio ?? null;
    out[`${pref}_rally_median_atr`] = p.rally?.medianAtr ?? null;
    out[`${pref}_pullback_median_atr`] = p.pullback?.medianAtr ?? null;
    out[`${pref}_rally_median_bars`] = p.rally?.medianBars ?? null;
    out[`${pref}_pullback_median_bars`] = p.pullback?.medianBars ?? null;
  }

  // P3-0j funnel (stocks): gates and R/R on an STP trigger today; the event keys on every stock row
  if (ctx.assetClass === "stock") {
    const events = ctx.events ?? macroCalendar();
    const half = date ? outOfHoursWithin(date, events) : null;
    const next = date ? nextEvent(date, events) : null;
    // An empty or expired calendar is unknown, not "no event"
    const known = !!date && events.length > 0 && events[events.length - 1].date > date;
    out.event_half = known ? !!half : null;
    out.event_today_inhours = known ? !!inHoursOn(date!, events) : null;
    out.next_event = next ? `${next.event.event} ${next.event.date}` : null;
    out.next_event_days = next?.sessions ?? null;
    out.gate_finviz = out.finviz_base ?? null;
    out.gate_earnings5 = ctx.earnings5 == null ? null : !ctx.earnings5;
    for (const k of ["rr", "rr_level", "open_air", "countertrend", "gate_rr", "funnel_pass", "funnel_rank"] as const) out[k] = null;
    if (trig && sb.length) {
      const sbAtr = atrOf(sb);
      const rr = riskReward(sb, sb.map((b) => b.close), st, dir, trig.entry!, trig.stop!, sbAtr[st], zigzag(sb, LEVEL_SWING_K));
      const g = funnelGates({ dir, finvizBase: (out.finviz_base as boolean | null) ?? null, earnings5: ctx.earnings5 ?? null, rr: rr.rr, marketLong });
      out.rr = rr.rr;
      out.rr_level = rr.level;
      out.open_air = rr.openAir;
      out.countertrend = g.countertrend;
      out.gate_rr = rr.rr == null ? null : rr.rr >= (g.countertrend ? g.rrMin : RR_MIN);
      out.funnel_pass = g.pass;
    }

    // P3-0k aligned-trend keys. align_*: "long" (aligned for a long), "short" (aligned for a short),
    // "mixed", or null when not computable (sma200 + slope need ~205 bars).
    const L: LayerSeries = ctx.alignLayers ?? { industry: null, sector: null, market: [null, null, null] };
    const code = (a: Alignment | null | undefined) => (!a || !a.complete ? null : a.state === "aligned" ? "long" : a.state === "against" ? "short" : "mixed");
    const at = (m: ReadonlyMap<string, Alignment> | null) => (date && m ? m.get(date) : undefined);
    const sbCloses = sb.map((b) => b.close);
    out.align_stock = sb.length ? code(alignmentAt(sb, sbCloses, st, 1)) : null;
    out.align_industry = code(at(L.industry));
    out.align_sector = code(at(L.sector));
    const mkt = marketAlignment(L.market.map((m) => (at(m)?.complete ? at(m)!.state : null)));
    out.align_market = mkt == null ? null : mkt === "aligned" ? "long" : mkt === "against" ? "short" : "mixed";
    const halfP3k = out.event_half === true;
    const sizeFor = (d: 1 | -1) => {
      const l = layerStates(L, date ?? "", d);
      return date ? p3kSize([l.industry, l.sector, l.market], halfP3k) : null;
    };
    out.p3k_size_long = sizeFor(1);
    out.p3k_size_short = sizeFor(-1);
    out.optimal_entry = null;
    out.p3k_candidate = null;
    // The calendar trigger first, else the rolling one (P3-0k takes both)
    const cal = trig && trig.triggerType && P3K_TYPES.has(trig.triggerType) ? { d: trig.trigger as 1 | -1, entry: trig.entry!, stop: trig.stop! } : null;
    const rol = r && (r.trigger === 1 || r.trigger === -1) && r.entry != null && r.stop != null ? { d: r.trigger as 1 | -1, entry: r.entry, stop: r.stop } : null;
    const p = cal ?? rol;
    // P3-0k3 and the watchlist (Chris): entry triggers are rolling inside, rolling U-turn, mech1 and mech2
    // only. Calendar inside / U-turn and EGOP never count. computeStpRolling only yields inside / butn / brutn.
    const calMech = trig && (trig.triggerType === "mech1" || trig.triggerType === "mech2") ? { d: trig.trigger as 1 | -1, entry: trig.entry!, stop: trig.stop! } : null;
    const entryTrig = calMech ?? rol;
    if (p && sb.length) {
      const sbAtr = atrOf(sb);
      const piv = zigzag(sb, LEVEL_SWING_K);
      const opt = optimalEntry(sb, sbCloses, st, p.d, p.entry, p.stop, sbAtr[st], piv);
      const rr = riskReward(sb, sbCloses, st, p.d, p.entry, p.stop, sbAtr[st], piv);
      out.optimal_entry = opt.optimal;
      out.p3k_candidate =
        out.finviz_base === true && alignmentAt(sb, sbCloses, st, p.d).state === "aligned" && ctx.earnings5 !== true && rr.rr != null && rr.rr >= RR_MIN && opt.optimal;
    }

    // The move inputs and detector, shared with the P3-0l watch entries below
    let watchInp: MoveInputs | null = null;
    let watchDet: SymbolMoves | null = null;
    // P3-0k3 aligned trend v2 (provisional): candidate, size per direction, and the MA order
    {
      const indAt = (d: 1 | -1) => {
        const a = date && L.industry ? L.industry.get(date) : undefined;
        return a && a.complete ? (d === 1 ? a.state : a.state === "aligned" ? "against" : a.state === "against" ? "aligned" : "mixed") : null;
      };
      const size3 = (d: 1 | -1) => {
        if (!date || !sb.length) return null;
        const l = layerStates(L, date, d);
        return p3k3Size({ monthlyR20Green: monthlyAndRolling20Green(sb, st, d), sector: l.sector, market: l.market, industry: indAt(d) }, halfP3k);
      };
      out.p3k3_size_long = size3(1);
      out.p3k3_size_short = size3(-1);
      const mL = sb.length ? maOrderAt(sbCloses, st, 1) : { pass: false, order: null };
      const mS = sb.length ? maOrderAt(sbCloses, st, -1) : { pass: false, order: null };
      out.p3k3_ma_order = mL.pass ? mL.order : mS.pass ? mS.order : null;
      out.p3k3_candidate = null;
      const p3 = entryTrig;
      // P3-0k4 (provisional): the move active at D (the trigger's direction, else long then short)
      for (const k of LIVE_P3K4_KEYS) out[k] = null;
      for (const k of LIVE_LIVERMORE_KEYS) out[k] = null;
      for (const k of LIVE_WYCKOFF_KEYS) out[k] = null;
      let moveGate: boolean | null = null;
      watchInp = null;
      watchDet = null;
      const etf = ctx.sectorBars?.length ? datedCloses(ctx.sectorBars) : null;
      const rs20 = sb.length ? rsVsEtf(sb, st, etf, RS_SHORT) : null;
      out.rs20_sector = rs20;
      out.rs60_sector = sb.length ? rsVsEtf(sb, st, etf, RS_LONG) : null;
      if (sb.length >= 60) {
        const inp4 = moveInputs(sb, zigzag(sb, LEVEL_SWING_K), atrOf(sb));
        const det = symbolMoves(inp4);
        watchInp = inp4;
        watchDet = det;
        // Wyckoff: the range at D (ending D−1), its shakeouts, a sign-of-strength bar, the sector moving vs SPY
        const w = inp4.wyckoff?.[st];
        out.wyk_range = w?.acc ? "acc" : w?.dist ? "dist" : null;
        out.wyk_range_sessions = w?.acc?.n ?? w?.dist?.n ?? null;
        out.wyk_spring = w?.acc ? w.acc.shakeout : null;
        out.wyk_upthrust = w?.dist ? w.dist.shakeout : null;
        out.wyk_breakout = wykSignalAt(inp4, st, 1)?.all === true || wykSignalAt(inp4, st, -1)?.all === true;
        if (etf && ctx.marketBars?.length) {
          const spy = datedCloses(ctx.marketBars);
          const k = etf.dates.length - 1;
          const rsAt = (d: string) => {
            const e = retN(etf, d, RS_SHORT);
            const m = retN(spy, d, RS_SHORT);
            return e == null || m == null ? null : e - m;
          };
          out.sector_moving = k >= 5 ? sectorMoving(rsAt(etf.dates[k]), rsAt(etf.dates[k - 5])) : null;
        }
        // Livermore: the end type on the bar a move ends; a move ended in the last 10 sessions and not restarted
        const ended = ([1, -1] as const).map((x) => det[x].moves.find((mv) => mv.endBar === st)).find((mv) => mv != null);
        out.move_end_type = ended?.endType ?? null;
        const failedRecent = (x: 1 | -1) => {
          const last = det[x].moves.filter((mv) => mv.endBar != null && mv.endBar <= st).at(-1);
          return last != null && st - last.endBar! < LEADERS_WINDOW && det[x].activeAt[st] == null;
        };
        out.move_failed_recent_long = failedRecent(1);
        out.move_failed_recent_short = failedRecent(-1);
        // Confirmed breakout today (p3k4_brk), before the cross-sectional leaders block
        for (const x of [1, -1] as const) {
          const mv = det[x].activeAt[st];
          if (!mv || mv.startType !== "breakout" || mv.knownAt !== st || mv.startBar !== st) continue;
          const cf = confirmBreakout(sb, inp4.atr, st, x);
          const fudge = barFudge(inp4.atr[st]);
          if (fudge == null) continue;
          const entry = x === 1 ? sb[st].high + fudge : sb[st].low - fudge;
          const stop = x === 1 ? sb[st].low - fudge : sb[st].high + fudge;
          const rrB = riskReward(sb, sbCloses, st, x, entry, stop, inp4.atr[st], inp4.pivots);
          const pos = movePosition(inp4, det[x], st, x, entry, "breakout");
          out.p3k4_brk_candidate =
            cf.all && maOrderAt(sbCloses, st, x).pass && opensV2(sb, st, x) && ctx.earnings5 !== true && rrB.rr != null && rrB.rr >= RR_MIN &&
            rs20Ok(rs20, x) && pos.moveUsed != null && pos.moveUsed <= GATE_MOVE_USED + 1e-12;
          break;
        }
        const dirs: Array<1 | -1> = p3 ? [p3.d] : [1, -1];
        const d = dirs.find((x) => det[x].activeAt[st] != null) ?? dirs[0];
        const m = det[d].activeAt[st];
        const prof = moveProfile(det[d].moves, st);
        out.move_active = m != null;
        out.move_start_type = m?.startType ?? null;
        out.move_profile_median_atr = prof?.medianSize ?? null;
        out.move_htf_state = inp4.htfState?.[st] ?? htfStateSeries(sb)[st] ?? null;
        out.move_in_range = closeInRange(inp4, st);
        out.move_pause_warnings = m?.pauseWarnings ?? null;
        if (p3) {
          const pos = movePosition(inp4, det[p3.d], st, p3.d, p3.entry, calMech ? (trig!.triggerType as string) : r?.triggerType ?? "");
          out.move_pauses = pos.pausesSoFar;
          out.move_used = pos.moveUsed;
          moveGate = !pos.inRange && pos.pass && rs20Ok(rs20, p3.d); // HTF: no candidate inside an active range; trigger volume is in the v2055 definition; Livermore RS20 (leaders: applySectorLeaders)
        }
      }
      if (p3 && sb.length) {
        const p = p3;
        const sbAtr = atrOf(sb);
        const piv = zigzag(sb, LEVEL_SWING_K);
        const ma = maOrderAt(sbCloses, st, p.d);
        const screens = bars.length ? passingNamedScreens(screensOn(bars, t, atrOf(bars)), p.d) : [];
        const rr = riskReward(sb, sbCloses, st, p.d, p.entry, p.stop, sbAtr[st], piv);
        const opt = optimalEntry(sb, sbCloses, st, p.d, p.entry, p.stop, sbAtr[st], piv);
        const room = roomEarly(sb, st, p.d, p.entry, p.stop, sbAtr[st], piv, (x) => swingProfile(sb, x, LEVEL_SWING_K, piv));
        const base3 = ma.pass && opensV2(sb, st, p.d) && screens.length > 0 && ctx.earnings5 !== true && rr.rr != null && rr.rr >= RR_MIN && opt.optimal;
        out.p3k3_candidate = base3 && room.pass;
        out.p3k4_candidate = moveGate == null ? null : base3 && moveGate;
      }
    }

    // P3-0l watch entries (Chris 2026-11-29, provisional): rolling inside / U-turn (v2055), calendar mech1 /
    // mech2, or a confirmed chop breakout in the watch direction; R/R ≥ 3 from the usual move (fallback 3R to the
    // 60-session high); no earnings ≤ 5; no alignment, opens, screen, move or chop gates. watch_size: the
    // conviction tier (0–1 → 0.25, 2–3 → 0.5, 4–5 → 1.0; the sim's verdicts use a fixed 0.25 start);
    // watch_size_layer: the P3-0k layer rule. The per-window entry cap and re-entry are sim-only.
    const w = ctx.watch;
    out.breadth_rsp_spy = ctx.breadth?.breadth ?? null;
    out.breadth_rsp_spy_ratio = ctx.breadth?.ratio ?? null;
    out.watch_sources = w?.watch_sources ?? null;
    out.watch_first_seen = w?.watch_first_seen ?? null;
    out.watch_direction = w?.watch_direction ?? null;
    out.watch_direction_source = w?.watch_direction ? "source" : null;
    for (const k of ["watch_entry_ready", "watch_size", "watch_trigger", "watch_rr", "rr_basis", "watch_conviction", "watch_size_layer", "vcp", "vcp_contractions", "brk_extension_atr"] as const) out[k] = null;
    const inpW = watchInp as MoveInputs | null;
    const detW = watchDet as SymbolMoves | null;
    if (inpW?.wyckoff) {
      // Descriptive VCP at D (the range ending D − 1) and, on a chop-breakout bar, its extension
      const range = inpW.wyckoff[st]?.range ?? null;
      const v = vcpAt(sb, inpW.atr, st, range, zigzag(sb, 1));
      out.vcp = v?.vcp ?? null;
      out.vcp_contractions = v?.contractions ?? null;
      const cb = chopBreakoutAt(inpW, st, 1) ?? chopBreakoutAt(inpW, st, -1);
      out.brk_extension_atr = cb?.all ? cb.extensionAtr : null;
    }
    const watchEntry = (wd: 1 | -1) => {
      const fudge = inpW ? barFudge(inpW.atr[st]) : null;
      if (inpW && fudge != null && chopBreakoutAt(inpW, st, wd)?.all)
        return { type: CHOP_BRK, entry: wd === 1 ? sb[st].high + fudge : sb[st].low - fudge, stop: wd === 1 ? sb[st].low - fudge : sb[st].high + fudge };
      if (calMech && calMech.d === wd) return { type: trig!.triggerType as string, entry: calMech.entry, stop: calMech.stop };
      if (rol && rol.d === wd) return { type: r!.triggerType as string, entry: rol.entry, stop: rol.stop };
      return null;
    };
    const judge = (wd: 1 | -1) => {
      const e = watchEntry(wd);
      if (!e || !inpW || !detW) return { ready: false, e: null };
      const u = usualMoveRR(inpW, detW, st, wd, e.entry, e.stop);
      out.watch_trigger = e.type;
      out.watch_rr = u.rr;
      out.rr_basis = u.basis;
      const hitAt = w?.watch_last_hit ? sb.findIndex((b) => (barDateOf(b) ?? "") >= w.watch_last_hit!) : -1;
      const sectorH = ctx.sectorBars?.length ? htfStateSeries(ctx.sectorBars).at(-1) ?? null : null;
      let sRs: boolean | null = null;
      if (ctx.sectorBars?.length && ctx.marketBars?.length) {
        const etfC = datedCloses(ctx.sectorBars);
        const spyC = datedCloses(ctx.marketBars);
        const k = etfC.dates.length - 1;
        const rsAt = (d: string) => {
          const a = retN(etfC, d, RS_SHORT);
          const m = retN(spyC, d, RS_SHORT);
          return a == null || m == null ? null : a - m;
        };
        sRs = k >= 5 ? sectorRsPoint(rsAt(etfC.dates[k]), rsAt(etfC.dates[k - 5]), wd) : null;
      }
      const cv = convictionAt({ bars: sb, atr: inpW.atr, d: st, dir: wd, windowStart: hitAt >= 0 ? hitAt : st - WATCH_SESSIONS, chop: e.type === CHOP_BRK, sectorHtf: sectorH, sectorRs: sRs });
      out.watch_conviction = cv.score;
      out.watch_size = convictionSize(cv.score, out.event_half === true);
      out.watch_size_layer = sizeFor(wd);
      return { ready: rrOk(u) && ctx.earnings5 !== true, e };
    };
    if (w?.watch_sources && !w.directional) {
      // P3-0l2 (Chris): only directionless sources (social, Polymarket): an entry in either direction counts,
      // and its direction becomes the watch direction (flagged watch_direction_source = trigger)
      out.watch_entry_ready = false;
      for (const wd of [1, -1] as const) {
        if (!watchEntry(wd)) continue;
        const j = judge(wd);
        if (j.ready) {
          out.watch_entry_ready = true;
          out.watch_direction = wd === 1 ? "bullish" : "bearish";
          out.watch_direction_source = "trigger";
        } else for (const k of ["watch_size", "watch_conviction", "watch_size_layer"] as const) out[k] = null; // no direction yet
        break;
      }
    } else if (w?.watch_sources && w.watch_direction) {
      const wd: 1 | -1 = w.watch_direction === "bullish" ? 1 : -1;
      out.watch_size_layer = sizeFor(wd);
      out.watch_entry_ready = judge(wd).ready;
    }
  }
  return out;
}

/**
 * P3-0j: rank today's passing candidates across the run's rows by R/R (ties: k = 2
 * rally_used, then symbol) and set funnel_rank; other rows keep null.
 */
export function applyFunnelRanks(rows: ReadonlyArray<{ symbol: string; features: Record<string, unknown> }>): number {
  const c = rows.filter((r) => r.features.funnel_pass === true && typeof r.features.rr === "number");
  const num = (v: unknown) => (typeof v === "number" ? v : Infinity);
  c.sort((a, b) => (b.features.rr as number) - (a.features.rr as number) || num(a.features.swing_k2_rally_used) - num(b.features.swing_k2_rally_used) || a.symbol.localeCompare(b.symbol));
  c.forEach((r, k) => (r.features.funnel_rank = k + 1));
  return c.length;
}

/**
 * P3-0k4 Livermore, live: the failing-leaders rule across today's rows. Per sector (≥ 8 rows with
 * rs60_sector), the 5 highest RS60 (longs) whose last long move ended in the last 10 sessions and
 * hasn't restarted are counted; with ≥ 3 and the sector ETF above its sma20, the sector's
 * p3k4_candidate / p3k4_brk_candidate longs become false. Shorts mirrored. Writes
 * sector_leaders_failing (the count for the row's long side; null when neutral). Returns rows blocked.
 */
export function applySectorLeaders(
  rows: ReadonlyArray<{ symbol: string; sessionDate: string; features: Record<string, unknown> }>,
  sectorOf: (symbol: string) => string | null | undefined,
  sectorEtfBars: (sector: string) => readonly DailyBar[] | null | undefined,
): number {
  const bySector = new Map<string, typeof rows[number][]>();
  for (const r of rows) {
    const sec = sectorOf(r.symbol);
    if (sec) (bySector.get(sec) ?? bySector.set(sec, []).get(sec)!).push(r);
  }
  let blocked = 0;
  for (const [sector, members] of bySector) {
    const withData = members.filter((r) => typeof r.features.rs60_sector === "number");
    if (withData.length < LEADERS_MIN_MEMBERS) continue;
    const etfBars = sectorEtfBars(sector);
    for (const dir of [1, -1] as const) {
      const ranked = [...withData].sort((a, b) => dir * ((b.features.rs60_sector as number) - (a.features.rs60_sector as number)) || a.symbol.localeCompare(b.symbol));
      const key = dir === 1 ? "move_failed_recent_long" : "move_failed_recent_short";
      const failing = ranked.slice(0, LEADERS).filter((r) => r.features[key] === true).length;
      const date = members[0].sessionDate;
      const etf = etfBars?.length ? etfVsSma20(datedCloses(etfBars), date) : null;
      const block = failing >= LEADERS_FAILING_MIN && etf === dir;
      for (const r of members) {
        if (dir === 1) r.features.sector_leaders_failing = failing;
        if (!block) continue;
        const brkDir = r.features.p3k4_brk_candidate === true;
        if (r.features.p3k4_candidate === true || brkDir) blocked++;
        if (r.features.p3k4_candidate === true) r.features.p3k4_candidate = false;
        if (brkDir) r.features.p3k4_brk_candidate = false;
      }
    }
  }
  return blocked;
}
