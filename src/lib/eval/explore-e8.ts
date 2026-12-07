/**
 * 23m Exploration E8: short-squeeze longs (docs/WORKFLOW.md 23m; Chris, 2026-12-01; needs 23e).
 * Bullish setups in heavily shorted stocks at ¼ size.
 * - Candidate: si_pct_out ≥ 20% (squeeze.ts; Chris's F16 threshold, with shares outstanding as the float
 *   proxy) on the 23e base screen, earnings ≤ 5 excluded.
 * - Entry, long only: a BUTN, an F19 day (a new 20-day high: buy-stop at the high + fudge, stop at the low
 *   − fudge), or a confirmed chop breakout (P3-0l). Size fixed 0.25, then exit B adds. The matched control
 *   is drawn from candidate days with no E8 trigger.
 * One try, judged against the promotion bar on the headline subset (ATR14 at D ≥ $1.50).
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { barFudge, isHeadline, type Setup } from "./stp-sim";
import type { FunnelTrade } from "./funnel-sim";
import { promotionBar, slice, type E1Cuts, type Scored } from "./explore-e1";

export const E8_F19 = "f19_nh";
export const E8_SIZE = 0.25;
export const E8_TRIES = 1;
/** The trigger types E8 takes (long only). */
export const E8_TYPES: ReadonlySet<string> = new Set(["butn", "chop_brk", E8_F19]);

/** F19's price half on bar d: a new 20-day high (the high ≥ every high of the 20 bars ending at d). */
export function newHigh20(bars: readonly DailyBar[], d: number): boolean {
  if (d < 19) return false;
  let m = -Infinity;
  for (let k = d - 19; k <= d; k++) m = Math.max(m, bars[k].high);
  return bars[d].high >= m;
}

/** F19-day setups (long): buy-stop at the high + fudge, stop at the low − fudge. */
export function f19Setups(symbol: string, bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, sessions?: ReadonlySet<string>): Setup[] {
  const out: Setup[] = [];
  for (let d = 19; d < bars.length; d++) {
    if (!newHigh20(bars, d)) continue;
    const fudge = barFudge(atr[d]);
    const date = barDateOf(bars[d]) ?? "";
    if (fudge == null || !date || (sessions && !sessions.has(date))) continue;
    const b = bars[d];
    out.push({ variant: "calendar", htf: null, maState: null, sizeFactorAbs: null, symbol, date, i: d, dir: 1, type: E8_F19, firedRules: [], entry: b.high + fudge, stop: b.low - fudge, fudge });
  }
  return out;
}

const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const row = (label: string, ts: readonly FunnelTrade[]) => {
  const s = slice(scored(ts));
  return `| ${label} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${s.exp != null && s.control != null ? f(s.exp - s.control) : "–"} |`;
};

/** Quintile cuts of the values (4 cut points), or null with fewer than 5 values. */
export function quintileCuts(xs: readonly number[]): number[] | null {
  if (xs.length < 5) return null;
  const s = [...xs].sort((a, b) => a - b);
  return [1, 2, 3, 4].map((q) => s[Math.floor((q * s.length) / 5)]);
}
const quintileOf = (x: number, cuts: readonly number[]) => cuts.filter((c) => x >= c).length;

const LABEL_TRIGGER: Record<string, string> = { butn: "BUTN", chop_brk: "confirmed chop breakout", [E8_F19]: "F19 day (new 20-day high)" };

/** The E8 report. The table and the bar are on the headline subset; the ATR split shows both bands. */
export function e8Lines(all: readonly FunnelTrade[], meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string; coverage?: string }): string[] {
  const stop = all.filter((t) => t.arm === "stop" && t.population === "e8_squeeze");
  const trades = stop.filter(isHeadline);
  const bar = promotionBar(scored(trades), meta.cuts);
  const half = (ts: readonly FunnelTrade[], first: boolean) => ts.filter((t) => (first ? t.scanId < meta.cuts.mid : t.scanId >= meta.cuts.mid));
  const held = (ts: readonly FunnelTrade[]) => (meta.cuts.heldFrom ? ts.filter((t) => t.scanId >= meta.cuts.heldFrom!) : []);
  const dtc = trades.map((t) => t.squeeze?.days_to_cover).filter((x): x is number => x != null);
  const cuts = quintileCuts(dtc);
  const out = [
    `# Exploration E8: short-squeeze longs (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23m). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Candidate: si_pct_out ≥ 20% (FINRA short interest from its publication session ÷ EDGAR shares outstanding from the session after filing: a short-float proxy that runs a little low; FINRA is usable from the close of its publication session, which is fine because entries are next-session stops and FINRA publishes after the close; shares from the session after the filing date, conservative and free of look-ahead; both put on the bars' split basis, and a symbol without a split list has its squeeze columns left null) on the 23e base screen, earnings ≤ 5 excluded. Entry, long only: a BUTN, an F19 day (new 20-day high; buy-stop at the high + fudge, stop at the low − fudge) or a confirmed chop breakout (P3-0l). Size fixed 0.25, then exit B adds. Matched controls from candidate days with no E8 trigger. Headline ATR14 at D ≥ $1.50. One try, logged before this run. Halves split at ${meta.cuts.mid}; the newest 30% starts ${meta.cuts.heldFrom ?? "–"}.`,
    "",
    ...(meta.coverage ? [meta.coverage, ""] : []),
    "| group | trades | net exp R | control exp R | vs control R |",
    "|---|---|---|---|---|",
    row("E8, all (headline)", trades),
    row("half 1", half(trades, true)),
    row("half 2", half(trades, false)),
    row("newest 30%", held(trades)),
    "",
    `**Promotion bar:** ${bar.pass ? "PASS" : "fail"} (${bar.checks.map((c) => `${c.label}: ${c.ok ? "yes" : "no"}`).join("; ")}).`,
    "",
    "**Descriptive splits** (headline unless stated):",
    "",
    "| split | trades | net exp R | control exp R | vs control R |",
    "|---|---|---|---|---|",
  ];
  if (cuts) for (let q = 0; q < 5; q++) out.push(row(`days_to_cover Q${q + 1}${q === 0 ? ` (< ${f(cuts[0], 2)})` : q === 4 ? ` (≥ ${f(cuts[3], 2)})` : ""}`, trades.filter((t) => t.squeeze?.days_to_cover != null && quintileOf(t.squeeze.days_to_cover, cuts) === q)));
  else out.push(row("days_to_cover (too few for quintiles)", trades.filter((t) => t.squeeze?.days_to_cover != null)));
  out.push(
    row("si_change rising (> 0)", trades.filter((t) => t.squeeze?.si_change != null && t.squeeze.si_change > 0)),
    row("si_change falling (≤ 0)", trades.filter((t) => t.squeeze?.si_change != null && t.squeeze.si_change <= 0)),
    ...[...E8_TYPES].map((ty) => row(`trigger: ${LABEL_TRIGGER[ty] ?? ty}`, trades.filter((t) => t.type === ty))),
    row("F17 proxy true (1-wk and 4-wk perf > 0)", trades.filter((t) => t.squeeze?.f17_proxy === true)),
    row("F17 proxy false", trades.filter((t) => t.squeeze?.f17_proxy === false)),
    row("F18 proxy true (close > sma20 and sma50)", trades.filter((t) => t.squeeze?.f18_proxy === true)),
    row("F18 proxy false", trades.filter((t) => t.squeeze?.f18_proxy === false)),
    row("atr_ge_1_50 true (the headline)", trades),
    row("atr_ge_1_50 false ($1.00–$1.50, all bands view)", stop.filter((t) => !isHeadline(t))),
    "",
    "**Top 20 trades by net R** (headline):",
    "",
    "| symbol | trigger date | trigger | si_pct_out | days_to_cover | net R |",
    "|---|---|---|---|---|---|",
    ...[...trades]
      .sort((a, b) => b.netR - a.netR)
      .slice(0, 20)
      .map((t) => `| ${t.symbol} | ${t.scanId} | ${LABEL_TRIGGER[t.type] ?? t.type} | ${f(t.squeeze?.si_pct_out ?? null, 1)} | ${f(t.squeeze?.days_to_cover ?? null, 1)} | ${f(t.netR, 2)} |`),
    "",
    "Social-sentiment history (the \"dumb money\" crowd signal) doesn't exist on the backfill: it's live only and not in this run. The January 2021 (GME) and June 2021 (AMC) squeezes fall in the vault window: nobody opens vault rows for them before a vault run.",
    "",
    "A PASS is a candidate for one vault run (23b), not a result. Count of tries: 1.",
    "",
  );
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row. */
export function e8ExperimentRow(meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E8 (23m), 5-year backfill, logged before the run: short-squeeze longs. Candidate si_pct_out ≥ 20% (FINRA short interest by publication date ÷ EDGAR shares outstanding, a short-float proxy) on the 23e base screen, earnings ≤ 5 excluded; entry on a BUTN, an F19 day (new 20-day high) or a confirmed chop breakout, long only, size 0.25 then exit B adds, against a matched control from candidate days with no trigger. Judged against the PHASE3-PREREG promotion bar on the headline subset. Tries: 1. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration E8 short-squeeze longs | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}
