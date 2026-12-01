import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import { atrSeries } from "@/lib/eval/stp-sim";
import { E7_TRIES, E7_TYPE, e7ExperimentRow, e7Lines, retestOf, wellBidFvgSetups, wellBidOn } from "@/lib/eval/explore-e7";

function days(rows: Array<[number, number, number, number]>): DailyBar[] {
  let t = Date.parse("2025-01-06T14:30:00Z") / 1000;
  return rows.map(([open, high, low, close]) => {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86_400;
    const b = { open, high, low, close, volume: 1e6, time: t };
    t += 86_400;
    return b;
  });
}
const flat: Array<[number, number, number, number]> = Array.from({ length: 16 }, () => [100, 101, 99, 100]);

describe("23l E7 trigger", () => {
  it("well-bid: higher high and low, close above the prior high and above the open; mirrored", () => {
    const b = days([[100, 101, 99, 100], [100.5, 103, 100, 102.5], [102, 102.2, 98, 98.5]]);
    expect(wellBidOn(b, 1, 1)).toBe(true);
    expect(wellBidOn(b, 2, 1)).toBe(false);
    expect(wellBidOn(b, 2, -1)).toBe(true); // well-offered: lower high and low, close below the prior low and the open
  });

  it("a well-bid bar completing a bullish FVG ≥ 0.25 ATR: buy-stop at D's high + fudge, stop at high[D−2] − fudge", () => {
    const b = days([...flat, [100, 101, 99.5, 100.8], [101, 103.5, 100.6, 103.2], [103.3, 105.5, 102.5, 105.2]]);
    const { setups, gaps } = wellBidFvgSetups("X", b, atrSeries(b));
    expect(gaps).toEqual([{ dir: 1, t: 18, bottom: 101, top: 102.5 }]);
    expect(setups).toHaveLength(1);
    const s = setups[0];
    expect(s).toMatchObject({ type: E7_TYPE, i: 18, dir: 1 });
    expect(s.entry).toBeCloseTo(105.5 + s.fudge, 9);
    expect(s.stop).toBeCloseTo(101 - s.fudge, 9);
  });

  it("no setup when the gap is under 0.25 ATR or D isn't well-bid", () => {
    const small = days([...flat, [100, 101, 99.5, 100.8], [101, 101.8, 100.6, 101.5], [101.6, 102.5, 101.05, 102.3]]);
    expect(wellBidFvgSetups("X", small, atrSeries(small)).setups).toHaveLength(0);
    const notBid = days([...flat, [100, 101, 99.5, 100.8], [101, 103.5, 100.6, 103.2], [105, 105.5, 102.5, 103]]); // close < open
    expect(wellBidFvgSetups("X", notBid, atrSeries(notBid)).setups).toHaveLength(0);
  });
});

describe("23l E7 retest and report", () => {
  it("the retest: the first BUTN after formation whose low entered the still-active gap within the last 3 bars", () => {
    const rows: Array<[number, number, number, number]> = [...flat, [100, 101, 99.5, 100.8], [101, 103.5, 100.6, 103.2], [103.3, 105.5, 102.5, 105.2], [105, 105.4, 103, 104], [104, 104.2, 102.2, 102.6], [102.6, 103.8, 102, 103.5]];
    const b = days(rows);
    const gaps = [{ dir: 1 as const, t: 18, bottom: 101, top: 102.5 }];
    const cand = (i: number, type = "butn") => ({ setup: { i, type }, dir: 1 }) as never;
    const c21 = cand(21);
    const m = retestOf([cand(19), c21, cand(21, "inside")], b, gaps);
    expect([...m.values()]).toEqual([18]);
    expect(m.has(c21)).toBe(true); // bar 19 is a BUTN but its low (103) never reached the gap
    // a close below the gap's far side first kills it
    const dead = days([...rows.slice(0, 19), [105, 105.4, 100, 100.5], ...rows.slice(20)]);
    expect(retestOf([cand(21)], dead, gaps).size).toBe(0);
  });

  it("report rows and the log row", () => {
    const t = (population: string, gap: string, netR: number, dir: 1 | -1 = 1, scanId = "2025-03-03") =>
      ({ population, arm: "stop", e7Gap: gap, netR, controlNetR: 0, dir, scanId, path: { atrEntry: 2 } }) as unknown as FunnelTrade & { e7Gap: string };
    const md = e7Lines([t("e7_formation", "X|1", 1), t("e7_formation", "X|2", -0.5, -1), t("e7_retest", "X|1", 2)], { date: "d", commit: "c", from: "2025-01-01", to: "2025-12-31", symbols: 1, cuts: { mid: "2025-06-01", heldFrom: null } }).join("\n");
    expect(md).toContain("| E7 at formation, all | 2 | 0.250 | 0.000 | 0.250 |");
    expect(md).toContain("| formation, gaps with a retest (1) | 1 | 1.000 |");
    expect(md).toContain("| retest, the same gaps | 1 | 2.000 |");
    expect(E7_TRIES).toBe(1);
    expect(e7ExperimentRow({ number: 1, date: "d", commit: "c", reportPath: "r" }).split(" | ")).toHaveLength(14);
  });
});
