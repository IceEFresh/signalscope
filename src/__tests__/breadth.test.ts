import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { breadthLines, breadthSeries, breadthToday } from "@/lib/eval/breadth";
import { liveStpKeys, LIVE_BREADTH_KEYS } from "@/lib/harvester/universe/stp-live";
import { isLiveStpKey } from "@/lib/health/harvest-health";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";

/** Weekday bars from Mon 2026-01-05 with the given closes. */
function bars(closes: number[]): DailyBar[] {
  let t = Date.UTC(2026, 0, 5, 14, 30) / 1000;
  return closes.map((c) => {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86_400;
    const b = { open: c, high: c + 0.5, low: c - 0.5, close: c, volume: 1e6, time: t };
    t += 86_400;
    return b;
  });
}
const dateOf = (b: DailyBar) => new Date(b.time! * 1000).toISOString().slice(0, 10);
const spy = bars(Array(40).fill(100));
/** RSP closes so that ratio = rsp / 100 follows `ratio`. */
const rspFor = (ratio: number[]) => bars(ratio.map((r) => r * 100));

describe("22x RSP/SPY breadth flag", () => {
  it("narrow: ratio below its 20-session SMA, and the SMA below its value 5 sessions earlier; broad mirrors; mixed otherwise", () => {
    const falling = Array.from({ length: 40 }, (_, j) => 1 - 0.001 * j);
    const rising = Array.from({ length: 40 }, (_, j) => 1 + 0.001 * j);
    expect(breadthSeries(spy, rspFor(falling)).get(dateOf(spy[39]))).toMatchObject({ breadth: "narrow" });
    expect(breadthSeries(spy, rspFor(rising)).get(dateOf(spy[39]))).toMatchObject({ breadth: "broad" });
    // Falling SMA but today's ratio jumps above it: mixed
    const bounce = [...falling.slice(0, 39), 0.974]; // above its SMA (≈ 0.9712), the SMA still below 5 sessions earlier (≈ 0.9755)
    expect(breadthSeries(spy, rspFor(bounce)).get(dateOf(spy[39]))!.breadth).toBe("mixed");
    // Flat: ratio = SMA and SMA = SMA 5 earlier → mixed (strict inequalities)
    expect(breadthSeries(spy, rspFor(Array(40).fill(1))).get(dateOf(spy[39]))!.breadth).toBe("mixed");
  });

  it("needs 25 sessions (20-session SMA and its value 5 earlier): null before, defined from the 25th", () => {
    const s = breadthSeries(spy, rspFor(Array.from({ length: 40 }, (_, j) => 1 - 0.001 * j)));
    expect(s.get(dateOf(spy[23]))!.breadth).toBeNull();
    expect(s.get(dateOf(spy[24]))!.breadth).toBe("narrow");
  });

  it("RSP missing on D, or inside the 25 sessions → null, not mixed; the ratio itself is null only on the missing date", () => {
    const rsp = rspFor(Array.from({ length: 40 }, (_, j) => 1 - 0.001 * j));
    const gapD = rsp.filter((_, j) => j !== 39);
    expect(breadthSeries(spy, gapD).get(dateOf(spy[39]))).toEqual({ breadth: null, ratio: null });
    const gapIn = rsp.filter((_, j) => j !== 30);
    const at = breadthSeries(spy, gapIn).get(dateOf(spy[39]))!;
    expect(at.breadth).toBeNull();
    expect(at.ratio).toBeCloseTo(1 - 0.039, 10);
  });

  it("no look-ahead: bars after D don't change D's flag", () => {
    const r = Array.from({ length: 40 }, (_, j) => 1 - 0.001 * j);
    const full = breadthSeries(spy, rspFor(r)).get(dateOf(spy[30]));
    const cut = breadthSeries(spy.slice(0, 31), rspFor(r).slice(0, 31)).get(dateOf(spy[30]));
    const changedLater = breadthSeries(spy, rspFor([...r.slice(0, 31), ...Array(9).fill(5)])).get(dateOf(spy[30]));
    expect(cut).toEqual(full);
    expect(changedLater).toEqual(full);
    expect(breadthToday(spy.slice(0, 31), rspFor(r).slice(0, 31))).toEqual(full);
  });

  it("live: breadth_rsp_spy and its ratio come from the run's context on stock rows, null without it; registered log-only", () => {
    const b = bars(Array.from({ length: 80 }, (_, j) => 100 + j));
    expect(liveStpKeys(b, undefined, { assetClass: "stock", events: [], breadth: { breadth: "narrow", ratio: 0.31 } })).toMatchObject({ breadth_rsp_spy: "narrow", breadth_rsp_spy_ratio: 0.31 });
    expect(liveStpKeys(b, undefined, { assetClass: "stock", events: [] })).toMatchObject({ breadth_rsp_spy: null, breadth_rsp_spy_ratio: null });
    for (const k of LIVE_BREADTH_KEYS) expect(isLiveStpKey(k)).toBe(true);
  });

  it("report: each population split by breadth, long and short, full and held out", () => {
    const t = (breadth: FunnelTrade["breadth"], dir: 1 | -1, scanId: string) =>
      ({ arm: "stop", population: "p3k3", dir, breadth, scanId, scanStart: new Date(`${scanId}T21:00:00Z`), symbol: "X", fillDate: scanId, exitDate: scanId, dollarNet: 10, netR: 1, grossR: 1, controlNetR: null, reached3R: false }) as unknown as FunnelTrade;
    const lines = breadthLines([t("narrow", 1, "2026-01-05"), t("broad", 1, "2026-02-05"), t(null, -1, "2026-03-05")], [["P3-0k3", ["p3k3"]]], { narrow: 1, mixed: 0, broad: 1, none: 1 }).join("\n");
    expect(lines).toContain("## RSP/SPY breadth split (descriptive)");
    expect(lines).toContain("| p3k3 | long | narrow | 1 |");
    expect(lines).toContain("| p3k3 | long | broad | 1 |");
    expect(lines).toContain("| p3k3 | short | n/a | 1 |");
  });
});
