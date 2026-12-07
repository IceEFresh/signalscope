import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import { atrSeries } from "@/lib/eval/stp-sim";
import { FVG_MAX_AGE } from "@/lib/eval/htf-features";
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
type Row = [number, number, number, number];
/** Mirror price rows around 100: the long scenario becomes the short one. */
const mirror = (rows: Row[]): Row[] => rows.map(([o, h, l, c]) => [200 - o, 200 - l, 200 - h, 200 - c]);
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

  it("shorts mirrored: a well-offered bar completing a bearish FVG ≥ 0.25 ATR gives a sell-stop at D's low − fudge and a stop at low[D−2] + fudge", () => {
    const b = days([...flat, ...mirror([[100, 101, 99.5, 100.8], [101, 103.5, 100.6, 103.2], [103.3, 105.5, 102.5, 105.2]])]);
    const { setups, gaps } = wellBidFvgSetups("X", b, atrSeries(b));
    expect(gaps).toEqual([{ dir: -1, t: 18, bottom: 97.5, top: 99 }]);
    expect(setups).toHaveLength(1);
    const s = setups[0];
    expect(s).toMatchObject({ type: E7_TYPE, i: 18, dir: -1 });
    expect(s.entry).toBeCloseTo(94.5 - s.fudge, 9);
    expect(s.stop).toBeCloseTo(99 + s.fudge, 9);
    expect(s.entry).toBeLessThan(b[18].low);
    expect(s.stop).toBeGreaterThan(b[16].low);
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

describe("23l E7 retest edges, long and mirrored short", () => {
  // Formation at bar 18: long gap [101, 102.5]; the short gap is its mirror [97.5, 99].
  const formation: Row[] = [[100, 101, 99.5, 100.8], [101, 103.5, 100.6, 103.2], [103.3, 105.5, 102.5, 105.2]];
  /** Bars after formation; each row is [open, high, low, close] in long terms. */
  const scene = (dir: 1 | -1, after: Row[]) => {
    const rows: Row[] = [...flat, ...formation, ...after];
    const b = days(dir === 1 ? rows : mirror(rows));
    const gap = dir === 1 ? { dir: 1 as const, t: 18, bottom: 101, top: 102.5 } : { dir: -1 as const, t: 18, bottom: 97.5, top: 99 };
    const cand = (i: number, type?: string) => ({ setup: { i, type: type ?? (dir === 1 ? "butn" : "brutn") }, dir }) as never;
    return { b, gap, cand };
  };
  const away = (n: number): Row[] => Array.from({ length: n }, () => [110, 111, 109, 110]);

  for (const dir of [1, -1] as const) {
    const side = dir === 1 ? "long (BUTN)" : "short (BRUTN)";

    it(`${side}: a close beyond the gap's far side before the trigger kills the gap, so no retest`, () => {
      // bar 19 closes at 100.5 (below the long gap's bottom 101; above the short gap's top 99 once mirrored), bar 21 would have entered it
      const { b, gap, cand } = scene(dir, [[105, 105.4, 100, 100.5], [100.5, 104, 100, 103.5], [103.5, 104, 102, 103.8]]);
      expect(retestOf([cand(21)], b, [gap]).size).toBe(0);
    });

    it(`${side}: a trigger whose low/high didn't enter the gap in its last 3 bars is skipped, and a later one that did is taken`, () => {
      // bars 19-23 stay clear of the gap, bar 24 dips to 102 (inside 101 to 102.5)
      const { b, gap, cand } = scene(dir, [[105, 105.4, 103, 104], [104, 106, 103.5, 105.5], [105.5, 107, 104, 106.5], [106.5, 108, 105, 107.5], [107.5, 109, 106, 108.5], [108.5, 109, 102, 108]]);
      const c22 = cand(22);
      const c24 = cand(24);
      const m = retestOf([c22, c24], b, [gap]);
      expect(m.has(c22)).toBe(false);
      expect(m.get(c24)).toBe(18);
      expect(m.size).toBe(1);
    });

    it(`${side}: the 3-bar window is bars k−2..k`, () => {
      // the only dip into the gap is bar 20 (low 102)
      const { b, gap, cand } = scene(dir, [[105, 105.4, 103, 104], [104, 106, 102, 105.5], [105.5, 107, 104, 106.5], [106.5, 108, 105, 107.5], [107.5, 109, 106, 108.5]]);
      expect(retestOf([cand(22)], b, [gap]).size).toBe(1); // bars 20..22 include the dip
      expect(retestOf([cand(23)], b, [gap]).size).toBe(0); // bars 21..23 do not
    });

    it(`${side}: a trigger after FVG_MAX_AGE gives no retest, one on the last allowed bar does`, () => {
      const K = 18 + FVG_MAX_AGE;
      const pad = (dipAt: number): Row[] => away(dipAt - 18 + 2).map((r, n) => (18 + 1 + n === dipAt ? ([110, 111, 102, 110] as Row) : r));
      const ok = scene(dir, pad(K));
      expect(retestOf([ok.cand(K)], ok.b, [ok.gap]).size).toBe(1);
      const late = scene(dir, pad(K + 1));
      expect(retestOf([late.cand(K + 1)], late.b, [late.gap]).size).toBe(0);
    });

    it(`${side}: only the matching type and direction is a retest, and one candidate serves one gap`, () => {
      const { b, gap, cand } = scene(dir, [[105, 105.4, 103, 104], [104, 104.2, 102.2, 102.6], [102.6, 103.8, 102, 103.5]]);
      expect(retestOf([cand(21, "inside")], b, [gap]).size).toBe(0);
      const c = cand(21);
      const twin = { ...gap, t: 17 }; // a second gap formed a bar earlier would otherwise claim the same candidate
      expect(retestOf([c], b, [gap, twin]).size).toBe(1);
    });
  }
});
