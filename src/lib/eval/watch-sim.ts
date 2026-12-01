/**
 * P3-0l watch-entry simulation glue (docs/PHASE3-PREP.md §P3-0l, Chris 2026-11-29; provisional):
 * per-source populations, the entry cap, controls outside any window, tags, the 6 provisional
 * comparisons, and the descriptive report (incl. the VCP / extension splits on chop breakouts).
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { researchScreensOn, screensOn } from "@/lib/harvester/universe/finviz-screens";
import type { Pivot } from "@/lib/harvester/universe/swings";
import { WATCH_SESSIONS } from "@/lib/harvester/watchlist";
import { p3kLayerSize } from "./aligned";
import { exitDFor, type P3k4Candidate } from "./moves-sim";
import type { SymbolMoves } from "./moves-sim";
import type { MoveInputs } from "./moves";
import { timeSplit } from "./rules";
import { groupMetrics, type Dir, type GroupMetrics } from "./stp-sim";
import type { Candidate, Comparison, ComparisonResult, FunnelTrade, Population } from "./funnel-sim";
import {
  CHOP_BRK,
  CONVICTION_HI,
  convictionAt,
  convictionSize,
  EXTENSION_BANDS,
  extensionBand,
  rrOk,
  usualMoveRR,
  vcpAt,
  WATCH_SIZE,
  WATCH_TRIGGERS,
  windowAt,
  windowId,
  windowMask,
  type Conviction,
  type UsualRR,
  type WatchSrc,
  type WatchWindow,
} from "./watch-entries";

export const WATCH_POPS: Record<WatchSrc | "pooled", Population> = { insider: "watch_insider", congress: "watch_congress", volspike: "watch_volspike", pooled: "watch_pooled" };
export const WATCH_EXITD_POPS: Record<WatchSrc, Population> = { insider: "watch_insider_exitD", congress: "watch_congress_exitD", volspike: "watch_volspike_exitD" };
export const WATCH_SOURCES_BACKFILLED: readonly WatchSrc[] = ["insider", "congress", "volspike"];
const STOP_OUTS = new Set(["stop", "stop_gap", "be_stop"]);

export interface WatchCtx {
  bars: readonly DailyBar[];
  inp: MoveInputs;
  det: SymbolMoves;
  windows: Record<WatchSrc, WatchWindow[]>;
  /** The sector ETF's HTF state at a date (null: no ETF or data). */
  sectorHtf: (date: string) => 1 | -1 | 0 | null;
  /** Conviction point 2 at a date and direction (null: no data). */
  sectorRs: (date: string, dir: Dir) => boolean | null;
  /** zigzag k = 1 pivots (VCP contractions). */
  pivotsK1: readonly Pivot[];
}

/** The four STP-trigger candidates plus chop breakouts; a chop breakout wins a same-bar, same-direction tie. */
export function watchCandidates(stp: readonly P3k4Candidate[], chop: readonly P3k4Candidate[]): P3k4Candidate[] {
  const taken = new Set(chop.map((c) => `${c.setup.i}|${c.dir}`));
  return [...chop, ...stp.filter((c) => !taken.has(`${c.setup.i}|${c.dir}`))].sort((a, b) => a.setup.i - b.setup.i);
}

/** Per-symbol caches shared by every watch run. */
export function watchCache(ctx: WatchCtx) {
  const scr = new Map<number, ReturnType<typeof screensOn>["screens"]>();
  const screens = (k: number) => scr.get(k) ?? scr.set(k, researchScreensOn(ctx.bars, k, ctx.inp.atr).screens).get(k)!;
  const rr = new Map<P3k4Candidate, UsualRR>();
  const usual = (c: P3k4Candidate) => rr.get(c) ?? rr.set(c, usualMoveRR(ctx.inp, ctx.det, c.setup.i, c.dir, c.setup.entry, c.setup.stop)).get(c)!;
  const all = [...ctx.windows.insider, ...ctx.windows.congress, ...ctx.windows.volspike];
  const mask = windowMask(ctx.bars.length, all);
  return { screens, usual, all, mask };
}

export type WatchCache = ReturnType<typeof watchCache>;

/** VCP and extension tags for a breakout candidate (chop breakout, p3k4_brk, p3k4_wyk). */
export function breakoutSplitTags(c: P3k4Candidate, inp: MoveInputs, pivotsK1: readonly Pivot[]): Partial<FunnelTrade> {
  const i = c.setup.i;
  const range = inp.wyckoff?.[i]?.range ?? null;
  const v = vcpAt(inp.bars, inp.atr, i, range, pivotsK1);
  const a = inp.atr[i];
  let edge: number | null = null;
  if (c.setup.type === CHOP_BRK) edge = range ? (c.dir === 1 ? range.high : range.low) : null;
  else if (c.setup.type === "breakout") edge = c.brk?.rangeEdge ?? null;
  else if (c.setup.type === "wyk_sos") edge = c.wyk ? (c.dir === 1 ? c.wyk.range.high : c.wyk.range.low) : null;
  const ext = edge != null && a != null && a > 0 ? (c.dir * (inp.bars[i].close - edge)) / a : null;
  return { vcp: v?.vcp ?? null, vcpTight: v?.tight ?? null, vcpDryup: v?.dryup ?? null, vcpContractions: v?.contractions ?? null, brkExtensionAtr: ext };
}

/** simulateFunnelSymbol options for one watch source (or all three pooled), exit B or exit D. */
export function watchSimOptions(source: WatchSrc | "pooled", ctx: WatchCtx, cache: WatchCache, exitD = false) {
  const wins = source === "pooled" ? cache.all : ctx.windows[source];
  const reentry = new Map<Candidate, boolean>();
  const win = (c: Candidate) => windowAt(wins, c.setup.i, c.dir);
  const conv = new Map<Candidate, Conviction>();
  const conviction = (c: Candidate, w: WatchWindow) =>
    conv.get(c) ??
    conv
      .set(
        c,
        convictionAt({
          bars: ctx.bars,
          atr: ctx.inp.atr,
          d: c.setup.i,
          dir: c.dir,
          windowStart: w.start,
          chop: c.setup.type === CHOP_BRK,
          sectorHtf: ctx.sectorHtf(c.date),
          sectorRs: ctx.sectorRs(c.date, c.dir),
          screens: cache.screens,
        }),
      )
      .get(c)!;
  return {
    member: (c: Candidate) => {
      if (!WATCH_TRIGGERS.has(c.setup.type) || c.earnings5 === true) return false;
      return win(c) != null && rrOk(cache.usual(c as P3k4Candidate));
    },
    /** One entry per window and direction, plus one re-entry after a stop-out inside the window. */
    gate: (c: Candidate, prior: readonly FunnelTrade[]) => {
      const w = win(c)!;
      const id = windowId(w);
      const done = prior.filter((t) => t.watchWindow === id);
      if (done.length === 0) return true;
      if (done.length > 1) return false;
      const last = ctx.bars[Math.min(ctx.bars.length - 1, w.start + WATCH_SESSIONS)];
      const lastDate = last ? barDateOf(last) ?? "" : "";
      const ok = STOP_OUTS.has(done[0].reason) && done[0].exitDate !== "" && done[0].exitDate <= lastDate;
      if (ok) reentry.set(c, true);
      return ok;
    },
    controlExclude: (k: number) => cache.mask[k] === true,
    size: (c: Candidate) => Math.max(WATCH_SIZE, WATCH_SIZE * (c.eventHalf ? 0.5 : 1)),
    tag: (c: Candidate): Partial<FunnelTrade> => {
      const p = c as P3k4Candidate;
      const w = win(c)!;
      const cv = conviction(c, w);
      const u = cache.usual(p);
      return {
        watchSource: w.source,
        watchWindow: windowId(w),
        watchSession: c.setup.i - w.start,
        watchReentry: reentry.get(c) === true,
        watchConviction: cv.score,
        watchConvSectorHtf: cv.sectorHtf,
        watchConvSectorRs: cv.sectorRs,
        watchConvOpens: cv.opens,
        watchConvVolHigh: cv.volHigh,
        watchConvChop: cv.chop,
        watchConvSize: convictionSize(cv.score, c.eventHalf),
        watchSizeLayer: p3kLayerSize([p.industry, p.sector, p.market]),
        rrBasis: u.basis,
        watchRr: u.rr,
        watchRr3: c.rr.rr != null && c.rr.rr >= 3,
        watchP3k3: p.v2 ? p.v2.ma && p.v2.opens && p.v2.screens && p.v2.earnings && p.v2.rr && p.v2.optimal && p.v2.room : false,
        insCluster: w.cluster,
        insOfficer: w.officer,
        insDirector: w.director,
        insTenPct: w.tenPct,
        congLagDays: w.filingLagDays ?? null,
        ...(c.setup.type === CHOP_BRK ? breakoutSplitTags(p, ctx.inp, ctx.pivotsK1) : {}),
      };
    },
    ...(exitD ? { exit: (c: Candidate) => exitDFor(c as P3k4Candidate) } : {}),
  };
}

const side = (d: Dir) => (d === 1 ? "long" : "short");
const isWatch = (t: FunnelTrade, p: Population) => t.arm === "stop" && t.population === p;

/** The 6 provisional P3-0l comparisons (spec §P3-0l, PREREG "Watch entries"). */
export const WATCH_COMPARISONS: readonly Comparison[] = [
  { id: "watch:insider:vs-control:long", label: "Insider buy (Form 4 code P) watch entries vs the after-trigger matched control outside any window, long", kind: "control", sel: (t) => isWatch(t, "watch_insider") && t.dir === 1, provisional: true },
  { id: "watch:congress:vs-control:long", label: "Congressional buy (PTR, filing date) watch entries vs the matched control, long", kind: "control", sel: (t) => isWatch(t, "watch_congress") && t.dir === 1, provisional: true },
  ...([1, -1] as const).map(
    (d): Comparison => ({ id: `watch:volspike:vs-control:${side(d)}`, label: `Volume-spike watch entries vs the matched control, ${side(d)}`, kind: "control", sel: (t) => isWatch(t, "watch_volspike") && t.dir === d, provisional: true }),
  ),
  {
    id: "watch:conviction-hi-vs-lo",
    label: `Watch entries (insider, congress, volume spike pooled) with conviction ≥ ${CONVICTION_HI} vs ≤ ${CONVICTION_HI - 1}, in R; every fold`,
    kind: "bench",
    sel: (t) => isWatch(t, "watch_pooled") && (t.watchConviction ?? 0) >= CONVICTION_HI,
    bench: (t) => isWatch(t, "watch_pooled") && (t.watchConviction ?? 0) < CONVICTION_HI,
    provisional: true,
    foldsRequired: 3,
  },
  {
    id: "watch:chopbreak-vs-other",
    label: "Chop-breakout watch entries vs the four STP triggers inside watch windows (pooled), in R",
    kind: "bench",
    sel: (t) => isWatch(t, "watch_pooled") && t.type === CHOP_BRK,
    bench: (t) => isWatch(t, "watch_pooled") && t.type !== CHOP_BRK,
    provisional: true,
  },
];

// ── Report ───────────────────────────────────────────────────────────────────────

const r3 = (v: number | null | undefined) => (v == null ? "n/a" : v.toFixed(3));
const pct = (v: number | null) => (v == null ? "n/a" : `${(v * 100).toFixed(1)}%`);
const cell = (s: string) => s.replace(/\|/g, "/").replace(/\n/g, " ");
function row(label: string, ts: readonly FunnelTrade[]): string {
  const m: GroupMetrics = groupMetrics(ts);
  return `| ${label} | ${m.trades} | ${r3(m.expectancy)} | ${pct(m.winRate)} | ${pct(m.reached3RRate)} | ${m.controls} | ${r3(m.controlExpectancy)} |`;
}
const HEAD = ["| group | trades | net exp R | win | reached 3R | controls | control exp R |", "|---|---|---|---|---|---|---|"];

/** VCP / extension splits for one breakout population, held out and full (descriptive, no verdicts). */
export function breakoutSplitLines(label: string, ts: readonly FunnelTrade[]): string[] {
  const held = new Set(timeSplit(ts).test.map((t) => t.scanId));
  const hRow = (name: string, xs: readonly FunnelTrade[]) => {
    const a = groupMetrics(xs);
    const h = groupMetrics(xs.filter((t) => held.has(t.scanId)));
    return `| ${name} | ${a.trades} | ${r3(a.expectancy)} | ${pct(a.winRate)} | ${pct(a.reached3RRate)} | ${h.trades} | ${r3(h.expectancy)} | ${pct(h.winRate)} | ${pct(h.reached3RRate)} |`;
  };
  const ext = (t: FunnelTrade) => t.brkExtensionAtr;
  return [
    `**${label}: VCP and extension splits (descriptive; no verdicts).**`,
    "",
    "| split | trades | exp R | win | reached 3R | held-out trades | held-out exp R | held-out win | held-out 3R |",
    "|---|---|---|---|---|---|---|---|---|",
    hRow("all", ts),
    hRow("vcp (tight and dry-up)", ts.filter((t) => t.vcp === true)),
    hRow("not vcp", ts.filter((t) => t.vcp === false)),
    hRow("vcp_tight only", ts.filter((t) => t.vcpTight === true && t.vcpDryup !== true)),
    hRow("vcp_dryup only", ts.filter((t) => t.vcpDryup === true && t.vcpTight !== true)),
    hRow("no trading range (VCP n/a)", ts.filter((t) => t.vcp == null)),
    hRow("extension ≤ 1 ATR", ts.filter((t) => ext(t) != null && ext(t)! <= 1)),
    hRow("extension > 1 ATR", ts.filter((t) => ext(t) != null && ext(t)! > 1)),
    ...EXTENSION_BANDS.map((b) => hRow(`extension ${b} ATR`, ts.filter((t) => ext(t) != null && extensionBand(ext(t)!) === b))),
    "",
  ];
}

export interface WatchStats {
  windows: Record<WatchSrc, number>;
  clusters: number;
  /** Candidates in a window that pass the trigger and earnings rules, by which R/R admits them. */
  admitUsual: number;
  admit3R: number;
  admitBoth: number;
  /** Pooled-run triggers refused by the one entry (plus one re-entry) per window rule. */
  capped: number;
}

export const newWatchStats = (): WatchStats => ({ windows: { insider: 0, congress: 0, volspike: 0 }, clusters: 0, admitUsual: 0, admit3R: 0, admitBoth: 0, capped: 0 });

/** R/R admission counts (descriptive): usual-move R/R vs the 3R-to-the-nearest-level check. */
export function addAdmissions(stats: WatchStats, cands: readonly P3k4Candidate[], cache: WatchCache): void {
  for (const c of cands) {
    if (!WATCH_TRIGGERS.has(c.setup.type) || c.earnings5 === true || !windowAt(cache.all, c.setup.i, c.dir)) continue;
    const u = rrOk(cache.usual(c));
    const r = c.rr.rr != null && c.rr.rr >= 3;
    if (u) stats.admitUsual++;
    if (r) stats.admit3R++;
    if (u && r) stats.admitBoth++;
  }
}

export function watchEntryLines(trades: readonly FunnelTrade[], results: readonly ComparisonResult[], stats: WatchStats): string[] {
  const pick = (p: Population) => trades.filter((t) => isWatch(t, p));
  const pooled = pick("watch_pooled");
  const n = (v: string) => results.filter((r) => r.verdict === v).length;
  const dollars = (ts: readonly FunnelTrade[], f: (t: FunnelTrade) => number) => ts.reduce((s, t) => s + (t.dollarNet ?? 0) * f(t), 0).toFixed(0);
  const points: Array<[string, (t: FunnelTrade) => boolean | null | undefined]> = [
    ["1. sector ETF HTF state agrees", (t) => t.watchConvSectorHtf],
    ["2. sector RS20 vs SPY in the direction and rising", (t) => t.watchConvSectorRs],
    ["3. weekly and monthly opens agree", (t) => t.watchConvOpens],
    ["4. F28 or a 20-day high in the window", (t) => t.watchConvVolHigh],
    ["5. chop-breakout trigger", (t) => t.watchConvChop],
  ];
  return [
    "## P3-0l watch entries (provisional): insider, congressional and volume-spike windows",
    "",
    `A hit opens a ${WATCH_SESSIONS + 1}-session window (the signal session is 0, session ${WATCH_SESSIONS} the last). Insider: Form 4 code P, signal = the session after the acceptance time. Congress: PTR purchases, signal = the session after the filing date. Volume spike: volume ≥ 2 × the prior-10 average, direction from the close. ` +
      "Entry: rolling inside / U-turn (v2055), calendar mech1 / mech2, or a confirmed chop breakout (a close beyond the 20–60-session ≤ 4 ATR range, volume ≥ 1.5 ×, ≥ 0.25 ATR beyond, close in the top / bottom 25%), in the window's direction; R/R ≥ 3 from the usual move (median completed move × ATR − (entry − move low)), fallback 3R to the 60-session high; no earnings ≤ 5. No other gates. " +
      `Size fixed ${WATCH_SIZE} (× 0.5 event, floor 0.25), then the normal adds; one entry per window and direction plus one re-entry after a stop-out inside it. Exit B; controls drawn outside every window.`,
    "",
    `Windows: insider ${stats.windows.insider} (clusters ${stats.clusters}), congress ${stats.windows.congress}, volume spike ${stats.windows.volspike}. Window candidates admitted by R/R: usual move ${stats.admitUsual}, 3R to the nearest level ${stats.admit3R}, both ${stats.admitBoth}. Pooled triggers refused by the per-window entry cap: ${stats.capped}.`,
    "",
    ...HEAD,
    row("insider, long (exit B)", pick("watch_insider")),
    row("insider, long (exit D)", pick("watch_insider_exitD")),
    row("congress, long (exit B)", pick("watch_congress")),
    row("congress, long (exit D)", pick("watch_congress_exitD")),
    row("volume spike, long (exit B)", pick("watch_volspike").filter((t) => t.dir === 1)),
    row("volume spike, short (exit B)", pick("watch_volspike").filter((t) => t.dir === -1)),
    row("volume spike (exit D)", pick("watch_volspike_exitD")),
    row("pooled (one entry per window across sources)", pooled),
    "",
    "**Descriptive (exit B):**",
    "",
    ...HEAD,
    row("insider cluster (≥ 2 insiders in 10 sessions)", pick("watch_insider").filter((t) => t.insCluster === true)),
    row("insider single buy", pick("watch_insider").filter((t) => t.insCluster === false)),
    row("insider: an officer bought", pick("watch_insider").filter((t) => t.insOfficer === true)),
    row("insider: a director bought", pick("watch_insider").filter((t) => t.insDirector === true)),
    row("insider: a 10% owner bought", pick("watch_insider").filter((t) => t.insTenPct === true)),
    row("congress: filed ≤ 15 days after the trade", pick("watch_congress").filter((t) => t.congLagDays != null && t.congLagDays <= 15)),
    row("congress: filed 16–30 days after", pick("watch_congress").filter((t) => t.congLagDays != null && t.congLagDays > 15 && t.congLagDays <= 30)),
    row("congress: filed > 30 days after", pick("watch_congress").filter((t) => t.congLagDays != null && t.congLagDays > 30)),
    row("pooled: entry in sessions 0–3 of the window", pooled.filter((t) => (t.watchSession ?? 99) <= 3)),
    row("pooled: entry in sessions 4–10", pooled.filter((t) => (t.watchSession ?? -1) >= 4)),
    row("pooled: re-entries", pooled.filter((t) => t.watchReentry === true)),
    row("pooled: also passes the P3-0k3 gates", pooled.filter((t) => t.watchP3k3 === true)),
    row("pooled: R/R basis usual move", pooled.filter((t) => t.rrBasis === "usual")),
    row("pooled: R/R basis fallback (< 3 completed moves)", pooled.filter((t) => t.rrBasis === "fallback")),
    row("pooled: R/R basis open air (< 3 completed moves, no 60-session high above)", pooled.filter((t) => t.rrBasis === "open_air")),
    row("pooled: also ≥ 3R to the nearest level", pooled.filter((t) => t.watchRr3 === true)),
    ...[1, 0.5, 0.25].map((s) => row(`pooled: P3-0k layer-rule size ${s}`, pooled.filter((t) => t.watchSizeLayer === s))),
    ...[0, 1, 2, 3, 4, 5].map((s) => row(`pooled: conviction ${s}`, pooled.filter((t) => t.watchConviction === s))),
    ...points.flatMap(([name, f]) => [row(`${name}: with`, pooled.filter((t) => f(t) === true)), row(`${name}: without`, pooled.filter((t) => f(t) === false))]),
    "",
    `Dollars, pooled (descriptive; R per trade unchanged): fixed 0.25 start $${dollars(pooled, () => 1)}; P3-0k layer-rule size ≈ $${dollars(pooled, (t) => (t.watchSizeLayer ?? WATCH_SIZE) / WATCH_SIZE)}; conviction size ≈ $${dollars(pooled, (t) => (t.watchConvSize ?? WATCH_SIZE) / WATCH_SIZE)} (scaled from the 0.25 run).`,
    "",
    ...breakoutSplitLines("Watch chop breakouts (pooled)", pooled.filter((t) => t.type === CHOP_BRK)),
    `**Pre-registered watch comparisons (${results.length}, provisional): ${n("KEEP")} KEEP, ${n("DROP")} DROP, ${n("INSUFFICIENT")} INSUFFICIENT.**`,
    "",
    "| comparison | verdict | held-out trades | held-out net exp R | baseline held-out exp R | folds passed | reason |",
    "|---|---|---|---|---|---|---|",
    ...results.map(
      (r) =>
        `| ${r.group} | ${r.verdict}${r.verdict === "KEEP" ? " (provisional)" : ""} | ${r.heldOut.trades} | ${r3(r.heldOut.expectancy)} | ${r3(r.kind === "control" ? r.heldOut.controlExpectancy : r.benchHeldOut?.expectancy)} | ${r.foldsPassed} | ${cell(r.reason)} |`,
    ),
    "",
  ];
}

/** The experiment-log row for the watch comparisons (scripts/backtesting-experiments.md). */
export function watchExperimentRow(results: readonly ComparisonResult[], meta: { number: number; date: string; commit: string; reportPath: string; trades: number }): string {
  const keep = results.filter((r) => r.verdict === "KEEP");
  const n = (v: string) => results.filter((r) => r.verdict === v).length;
  const desc =
    `P3-0l WATCH ENTRIES (provisional, Chris 2026-11-29): insider (Form 4 P), congressional (PTR filing) and volume-spike windows of 10 sessions; the four STP triggers or a chop breakout, R/R ≥ 3 from the usual move, no earnings ≤ 5, fixed 0.25 start, exit B: ${results.length} pre-registered comparisons. ` +
    `${keep.length} KEEP (provisional), ${n("DROP")} DROP, ${n("INSUFFICIENT")} INSUFFICIENT. Survivorship-biased (current members only). Report: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | ${results.length} | Watch entries (prereg, provisional) | ${keep.length ? "keep (provisional)" : "discard"} | ${cell(keep.map((r) => r.id).join(" ") || "none")} | n/a | n/a | n/a | ${cell(desc)} |`;
}
