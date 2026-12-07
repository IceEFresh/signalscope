import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import type { Pivot } from "@/lib/harvester/universe/swings";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import { bucketOf, E4_ESTIMATORS, E4_TRIES, e4ExperimentRow, e4Lines, e4Rooms, e4TradesCsv, spearman } from "@/lib/eval/explore-e4";

const bar = (high: number, low: number): DailyBar => ({ open: (high + low) / 2, high, low, close: (high + low) / 2, volume: 1e6, time: 0 });
const piv = (kind: "high" | "low", i: number, price: number, confirmedAt: number): Pivot => ({ kind, i, price, confirmedAt, atr: 1 });

describe("23g E4 room estimators (bars ≤ D)", () => {
  // 300 bars: highs 101 except a 120 high 200 sessions back and a 110 high 40 sessions back; D = 299
  const bars = Array.from({ length: 300 }, (_, k) => bar(k === 99 ? 120 : k === 259 ? 110 : 101, 99));
  const args = { bars, d: 299, dir: 1 as const, entry: 102, stop: 100, usualRoom: 5 };

  it("(a) the nearest confirmed swing high above the entry; unconfirmed or below don't count; none → open air", () => {
    const pivots = [piv("high", 259, 110, 261), piv("high", 99, 120, 101), piv("high", 290, 101.5, 292), piv("high", 295, 104, 300)];
    expect(e4Rooms({ ...args, pivots }).swing).toBe(4); // 110: (110 − 102) / 2
    expect(e4Rooms({ ...args, pivots: [piv("high", 295, 104, 300)] }).swing).toBe("open_air"); // confirmed after D
  });

  it("(b) 60-session and (d) 252-session highs; (c) the usual move's price room in R; nothing above → open air", () => {
    const r = e4Rooms({ ...args, pivots: [] });
    expect(r.high60).toBe(4); // 110 is 40 sessions back
    expect(r.high252).toBe(9); // 120, 200 sessions back: (120 − 102) / 2
    expect(r.usual).toBe(2.5);
  });

  it("(e) the nearest opposing fair value gap above the entry, in R; none → open air; not computed → n/a", () => {
    const z = (near: number, far: number) => ({ near, far });
    expect(e4Rooms({ ...args, pivots: [], fvgZones: [z(101, 101.5), z(108, 110), z(106, 107)] }).fvg).toBe(2); // 106: (106 − 102) / 2; the zone at 101–101.5 is below the entry
    expect(e4Rooms({ ...args, pivots: [], fvgZones: [z(101, 101.5)] }).fvg).toBe("open_air");
    expect(e4Rooms({ ...args, pivots: [] }).fvg).toBeNull();
  });

  it("(e) an entry inside an active opposing gap has room 0, not open air and not the next gap's room", () => {
    // long entry 102 inside the bearish gap [101, 103]: near side (bottom) 101 is behind the entry, far side 103 beyond it
    expect(e4Rooms({ ...args, pivots: [], fvgZones: [{ near: 101, far: 103 }] }).fvg).toBe(0);
    expect(e4Rooms({ ...args, pivots: [], fvgZones: [{ near: 101, far: 103 }, { near: 106, far: 107 }] }).fvg).toBe(0);
    expect(bucketOf(0)).toBe("< 1R");
    // short entry 98 inside the bullish gap [97, 99] (near = top 99, far = bottom 97)
    expect(e4Rooms({ ...args, pivots: [], dir: -1, entry: 98, stop: 100, fvgZones: [{ near: 99, far: 97 }] }).fvg).toBe(0);
    // a gap fully behind the short entry is not resistance
    expect(e4Rooms({ ...args, pivots: [], dir: -1, entry: 98, stop: 100, fvgZones: [{ near: 99.5, far: 99 }] }).fvg).toBe("open_air");
  });

  it("shorts mirrored; no usual-move profile → n/a; zero risk → nulls", () => {
    const lows = Array.from({ length: 70 }, (_, k) => bar(101, k === 50 ? 90 : 99));
    const s = e4Rooms({ bars: lows, pivots: [piv("low", 50, 90, 52)], d: 69, dir: -1, entry: 98, stop: 100, usualRoom: null });
    expect(s).toEqual({ swing: 4, high60: 4, usual: null, high252: 4, fvg: null });
    expect(e4Rooms({ ...args, pivots: [], stop: 102 })).toEqual({ swing: null, high60: null, usual: null, high252: null, fvg: null });
    expect(e4Rooms({ ...args, pivots: [], entry: 130, stop: 128 }).high252).toBe("open_air");
  });
});

describe("23g E4 buckets, Spearman and report", () => {
  it("buckets", () => {
    expect([0.5, -1, 1, 2.99, 3, 5, "open_air", null].map((r) => bucketOf(r as never))).toEqual(["< 1R", "< 1R", "1–2R", "2–3R", "3–5R", "≥ 5R", "open air", "n/a"]);
  });

  it("Spearman: monotone = 1, reversed = −1, ties averaged, too few = null", () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 25, 100])).toBeCloseTo(1, 12);
    expect(spearman([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1, 12);
    expect(spearman([1, 1, 2, 3], [1, 2, 3, 4])).toBeCloseTo(0.9487, 3);
    expect(spearman([1, 2], [1, 2])).toBeNull();
    expect(spearman([1, 1, 1], [1, 2, 3])).toBeNull();
  });

  it("report rows per bucket (reached 3R, median mfe_r, net exp) and the log row / CSV columns", () => {
    const t = (room: number | "open_air", mfeR: number, netR: number) =>
      ({ population: "e4_p3k3_all", arm: "stop", netR, eventTiers: [], path: { atrEntry: 2, riskAtr: 1, mfeR, maeR: -1, barsToMfe: 1, postStopMfeR10: null }, e4Room: { swing: room, high60: room, usual: room, high252: room, fvg: room } }) as unknown as FunnelTrade;
    const lines = e4Lines([t(0.5, 4, 1), t(0.6, 1, -1), t(6, 3, 2), t("open_air", 0.5, -1)], { date: "d", commit: "c", from: "a", to: "b", symbols: 1 }).join("\n");
    expect(lines).toContain("| < 1R | 2 | 50.0% | 2.50 | 0.000 |");
    expect(lines).toContain("| ≥ 5R | 1 | 100.0% | 3.00 | 2.000 |");
    expect(lines).toContain("| open air | 1 | 0.0% | 0.50 | -1.000 |");
    expect(E4_TRIES).toBe(5);
    expect(e4ExperimentRow("swing", { number: 1, date: "d", commit: "c", reportPath: "r" }).split(" | ")).toHaveLength(14);
    const csv = e4TradesCsv([t(0.5, 4, 1)]).trim().split("\n");
    expect(csv[0].endsWith(E4_ESTIMATORS.map((e) => `room_${e}`).join(","))).toBe(true);
    expect(csv[1].endsWith(",0.5,0.5,0.5,0.5,0.5")).toBe(true);
  });
});
