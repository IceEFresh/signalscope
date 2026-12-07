/**
 * 23t proof of no change: the default inside-day path (long and short setups, stop entry, size, exit B and
 * the matched controls) through simulateFunnelSymbol on a fixed random walk. Uses only main's API (1aa171a),
 * so this same file run on main produced inside-default-main.json; the test reruns it on this branch with
 * E13 unset and compares the JSON byte for byte. The setups are every bar insideAt() flags, alternating long
 * and short (the direction doesn't matter to the stop path under test).
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { insideAt } from "@/lib/harvester/universe/stp";
import { atrSeries, barFudge, type BarInfo, type Setup } from "@/lib/eval/stp-sim";
import { simulateFunnelSymbol, symbolCandidates, type FunnelContext, type SymbolInput } from "@/lib/eval/funnel-sim";

export function insideWalk(n = 700, seed = 13): DailyBar[] {
  let s = seed;
  const r = () => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const out: DailyBar[] = [];
  let c = 50;
  for (let k = 0; k < n; k++) {
    // every third bar is a quiet, narrow bar inside the one before it (low volume), the rest move
    const quiet = k % 3 === 2 && k > 0;
    const p = out[k - 1];
    if (quiet) {
      const mid = (p.high + p.low) / 2;
      const half = (p.high - p.low) / 2;
      const hi = mid + half * (0.2 + r() * 0.6);
      const lo = mid - half * (0.2 + r() * 0.6);
      c = lo + (hi - lo) * r();
      out.push({ open: lo + (hi - lo) * r(), high: hi, low: lo, close: c, volume: Math.round(1e5 + r() * 2e5), time: Date.UTC(2024, 0, 1, 15) / 1000 + k * 86_400 });
      continue;
    }
    const o = c + (r() - 0.5) * 0.8;
    c = Math.max(5, o + (r() - 0.48) * 3);
    out.push({ open: o, high: Math.max(o, c) + r() * 1.2, low: Math.min(o, c) - r() * 1.2, close: c, volume: Math.round(1e6 + r() * 2e6), time: Date.UTC(2024, 0, 1, 15) / 1000 + k * 86_400 });
  }
  return out;
}

export function insideInput(bars: DailyBar[]): { input: SymbolInput; ctx: FunnelContext; count: number } {
  const atr = atrSeries(bars);
  const dates = bars.map((b) => barDateOf(b) ?? "");
  const setups: Setup[] = [];
  const info: BarInfo[] = bars.map((b, i) => {
    const fudge = barFudge(atr[i]);
    const inside = i >= 60 && i < bars.length - 30 && fudge != null && insideAt(bars, i);
    const dir = (setups.length % 2 === 0 ? 1 : -1) as 1 | -1;
    if (inside && fudge != null) {
      setups.push({
        variant: "calendar", htf: dir, maState: dir, sizeFactorAbs: 1, symbol: "WALK", date: dates[i], i, dir, type: "inside", firedRules: [dir === 1 ? "inside+" : "inside-"],
        entry: dir === 1 ? b.high + fudge : b.low - fudge, stop: dir === 1 ? b.low - fudge : b.high + fudge, fudge,
      });
    }
    return { date: dates[i], trigger: inside ? dir : 0, triggerRolling: 0, fudge };
  });
  const input: SymbolInput = { symbol: "WALK", bars, scanned: { setups, rollingSetups: [], info }, pivots: [], pyramid: { market: [null, null, null], sector: null, industry: null } };
  return { input, ctx: { sessions: dates, events: [] }, count: setups.length };
}

/** The default inside-day trades, as JSON. `opts` is spread into the simulateFunnelSymbol options (the test passes E13 unset). */
export function insideDefaultCases(opts: object = {}): string {
  const { input, ctx } = insideInput(insideWalk());
  const cands = symbolCandidates(input, ctx);
  const { trades, counts } = simulateFunnelSymbol(input, cands, "all", "stop", ctx, { member: (c) => c.setup.type === "inside", size: () => 1, ...opts });
  return JSON.stringify({ counts, trades });
}
