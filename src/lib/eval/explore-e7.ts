/**
 * 23l Exploration E7: well-bid FVG entry (docs/WORKFLOW.md 23l; Chris, 2026-12-01; needs 23e and 23j).
 * The course's well-bid entry, when it completes a fair value gap, enters on candle 3 of the gap: the
 * displacement continuation (E3-11 is the pullback retest of the same gaps).
 * - Trigger at D: D is well-bid (a higher high, a higher low, a close above the prior bar's high, close >
 *   open) and completes a bullish FVG (low[D] > high[D−2] by ≥ 0.25 ATR14(D)). Shorts mirrored.
 * - Order: a buy-stop at D's high + fudge; the initial stop is the gap's far side, high[D−2] − fudge.
 * - Base: the 23e base screen, earnings ≤ 5 excluded, exit B with adds, matched control, size 1.0.
 * - Beside it, descriptive: the retest of the same gaps, the first BUTN long (BRUTN short) trigger within
 *   60 bars whose low (high) entered the still-active gap in the last 3 bars, as E3-11.
 * One try, judged against the promotion bar.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { FVG_MAX_AGE, FVG_MIN_ATR } from "./htf-features";
import { barFudge, isHeadline, type Dir, type Setup } from "./stp-sim";
import type { Candidate, FunnelTrade } from "./funnel-sim";
import { promotionBar, slice, type E1Cuts, type Scored } from "./explore-e1";

export const E7_TYPE = "fvg_wb";
export const E7_TRIES = 1;

export interface E7Gap {
  dir: Dir;
  /** The bar that completed the gap (D). */
  t: number;
  bottom: number;
  top: number;
}

/** Well-bid (long) / well-offered (short) on bar d, as the spec words it. */
export function wellBidOn(bars: readonly DailyBar[], d: number, dir: Dir): boolean {
  if (d < 1) return false;
  const b = bars[d];
  const p = bars[d - 1];
  if (b.open == null) return false;
  return dir === 1 ? b.high > p.high && b.low > p.low && b.close > p.high && b.close > b.open : b.low < p.low && b.high < p.high && b.close < p.low && b.close < b.open;
}

/** E7 setups (trigger bars in the session window) and their gaps. */
export function wellBidFvgSetups(symbol: string, bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, sessions?: ReadonlySet<string>): { setups: Setup[]; gaps: E7Gap[] } {
  const setups: Setup[] = [];
  const gaps: E7Gap[] = [];
  for (let d = 2; d < bars.length; d++) {
    const a = atr[d];
    const fudge = barFudge(a);
    const date = barDateOf(bars[d]) ?? "";
    if (a == null || !(a > 0) || fudge == null || !date || (sessions && !sessions.has(date))) continue;
    for (const dir of [1, -1] as const) {
      const gap = dir === 1 ? bars[d].low - bars[d - 2].high : bars[d - 2].low - bars[d].high;
      if (gap < FVG_MIN_ATR * a || !wellBidOn(bars, d, dir)) continue;
      const bottom = dir === 1 ? bars[d - 2].high : bars[d].high;
      const top = dir === 1 ? bars[d].low : bars[d - 2].low;
      gaps.push({ dir, t: d, bottom, top });
      const entry = dir === 1 ? bars[d].high + fudge : bars[d].low - fudge;
      const stop = dir === 1 ? bars[d - 2].high - fudge : bars[d - 2].low + fudge;
      setups.push({ variant: "calendar", htf: null, maState: null, sizeFactorAbs: null, symbol, date, i: d, dir, type: E7_TYPE, firedRules: [], entry, stop, fudge });
    }
  }
  return { setups, gaps };
}

/**
 * The retest of each gap: the first BUTN long (BRUTN short) candidate after the gap formed, within 60
 * bars, while the gap is still active (no close beyond its far side), whose low (high) entered the zone
 * in the last 3 bars. Returns candidate index → the gap's formation bar.
 */
export function retestOf(cands: readonly Candidate[], bars: readonly DailyBar[], gaps: readonly E7Gap[]): Map<Candidate, number> {
  const out = new Map<Candidate, number>();
  const taken = new Set<Candidate>();
  for (const g of gaps) {
    const type = g.dir === 1 ? "butn" : "brutn";
    let alive = true;
    for (let k = g.t + 1; k <= Math.min(bars.length - 1, g.t + FVG_MAX_AGE) && alive; k++) {
      if (g.dir === 1 ? bars[k].close < g.bottom : bars[k].close > g.top) {
        alive = false;
        break;
      }
      const c = cands.find((x) => x.setup.i === k && x.dir === g.dir && x.setup.type === type && !taken.has(x));
      if (!c) continue;
      let entered = false;
      for (let j = Math.max(g.t + 1, k - 2); j <= k; j++) if (g.dir === 1 ? bars[j].low <= g.top : bars[j].high >= g.bottom) entered = true;
      if (entered) {
        out.set(c, g.t);
        taken.add(c);
        break;
      }
    }
  }
  return out;
}

const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const row = (label: string, ts: readonly FunnelTrade[]) => {
  const s = slice(scored(ts));
  return `| ${label} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${s.exp != null && s.control != null ? f(s.exp - s.control) : "–"} |`;
};

/** The E7 report (headline trades). Formation trades carry e7Gap = their own bar; retests carry the gap they retest. */
export function e7Lines(all: readonly (FunnelTrade & { e7Gap?: string })[], meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string }): string[] {
  const trades = all.filter((t) => t.arm === "stop" && isHeadline(t));
  const form = trades.filter((t) => t.population === "e7_formation");
  const retest = trades.filter((t) => t.population === "e7_retest");
  const both = new Set(form.map((t) => t.e7Gap).filter((g) => retest.some((r) => r.e7Gap === g)));
  const bar = promotionBar(scored(form), meta.cuts);
  const half = (ts: readonly FunnelTrade[], first: boolean) => ts.filter((t) => (first ? t.scanId < meta.cuts.mid : t.scanId >= meta.cuts.mid));
  const held = (ts: readonly FunnelTrade[]) => (meta.cuts.heldFrom ? ts.filter((t) => t.scanId >= meta.cuts.heldFrom!) : []);
  return [
    `# Exploration E7: well-bid FVG entry (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23l). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Trigger: a well-bid bar (higher high, higher low, close above the prior high, close > open) that completes a bullish FVG (low[D] > high[D−2] by ≥ 0.25 ATR); shorts mirrored. Buy-stop at D's high + fudge, initial stop at high[D−2] − fudge. 23e base screen, earnings ≤ 5 excluded, size 1.0, exit B with adds, matched controls; headline ATR14 at D ≥ $1.50. One try, logged before this run. Halves split at ${meta.cuts.mid}; the newest 30% starts ${meta.cuts.heldFrom ?? "–"}.`,
    "",
    "| group | trades | net exp R | control exp R | vs control R |",
    "|---|---|---|---|---|",
    row("E7 at formation, all", form),
    row("half 1", half(form, true)),
    row("half 2", half(form, false)),
    row("newest 30%", held(form)),
    row("long", form.filter((t) => t.dir === 1)),
    row("short", form.filter((t) => t.dir === -1)),
    "",
    `**Promotion bar:** ${bar.pass ? "PASS" : "fail"} (${bar.checks.map((c) => `${c.label}: ${c.ok ? "yes" : "no"}`).join("; ")}).`,
    "",
    "**Formation vs the retest of the same gaps** (descriptive; the retest is the first BUTN / BRUTN within 60 bars whose low / high entered the still-active gap, as E3-11):",
    "",
    "| group | trades | net exp R | control exp R | vs control R |",
    "|---|---|---|---|---|",
    row("retest, every E7 gap retested", retest),
    row(`formation, gaps with a retest (${both.size})`, form.filter((t) => both.has(t.e7Gap))),
    row("retest, the same gaps", retest.filter((t) => both.has(t.e7Gap))),
    "",
    "A PASS is a candidate for one vault run (23b), not a result. Count of tries: 1.",
    "",
  ];
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row. */
export function e7ExperimentRow(meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E7 (23l), 5-year backfill, logged before the run: well-bid FVG entry (a well-bid bar completing a bullish FVG ≥ 0.25 ATR; buy-stop at D's high + fudge, stop at high[D−2] − fudge; shorts mirrored), 23e base screen, earnings ≤ 5 excluded, size 1.0, exit B with adds, against its matched control; the same gaps' retest shown beside it. Judged against the PHASE3-PREREG promotion bar. Tries: 1. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration E7 well-bid FVG | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}
