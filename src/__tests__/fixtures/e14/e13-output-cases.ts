/**
 * 23y proof that E13 is unchanged: all three E13 runs (default, E13a, E13b) on the 23t fixture walk, with
 * their controls, plus the report text. e13-output-main.json was written by this file run on main @ 6c2777f.
 */
import { simulateFunnelSymbol, symbolCandidates, type FunnelTrade } from "@/lib/eval/funnel-sim";
import { annotatePostStop, E13_RUNS, e13Lines, e13SimOptions } from "@/lib/eval/explore-e13";
import { insideInput, insideWalk } from "../e13/inside-default-cases";

export function e13OutputCases(): string {
  const bars = insideWalk();
  const { input, ctx } = insideInput(bars);
  const cands = symbolCandidates(input, ctx);
  const trades: FunnelTrade[] = [];
  const counts = E13_RUNS.map(([p, v]) => {
    const r = simulateFunnelSymbol(input, cands, p, "stop", ctx, e13SimOptions({ member: () => true, size: () => 1 }, v, bars));
    annotatePostStop(r.trades, bars);
    trades.push(...r.trades);
    return r.counts;
  });
  const report = e13Lines(trades, { date: "2026-12-14", commit: "fixture", from: "2024-01-01", to: "2025-11-30", symbols: 1, cuts: { mid: "2024-12-01", heldFrom: "2025-05-01" }, skipped: { E13a: 0, E13b: 0 } });
  return JSON.stringify({ counts, trades, report });
}
