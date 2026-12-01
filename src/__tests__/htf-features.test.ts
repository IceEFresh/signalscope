import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { activeFvgs, buildTf, completedAt, fvgFeatures, fvgNearSides, HTF_COLS, percentileOf, sectorRank, seriesFeaturesAt, tfFeatures, TFS, type Tf, type TfSeries } from "@/lib/eval/htf-features";
import { atrSeries } from "@/lib/eval/stp-sim";

/** Weekday daily bars from a start date (14:30 UTC, so the ET date is the same day). */
function days(start: string, rows: Array<[number, number, number, number, number?]>): DailyBar[] {
  const out: DailyBar[] = [];
  let t = Date.parse(`${start}T14:30:00Z`) / 1000;
  for (const [open, high, low, close, volume = 1e6] of rows) {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86_400;
    out.push({ open, high, low, close, volume, time: t });
    t += 86_400;
  }
  return out;
}
/** A seeded random walk with ranges and volume. */
function walk(n: number, seed = 7): DailyBar[] {
  let x = seed;
  const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647);
  let c = 50;
  const rows: Array<[number, number, number, number, number]> = [];
  for (let i = 0; i < n; i++) {
    const o = c;
    c = Math.max(5, c * (1 + (rnd() - 0.48) * 0.06));
    const h = Math.max(o, c) * (1 + rnd() * 0.02);
    const l = Math.min(o, c) * (1 - rnd() * 0.02);
    rows.push([o, h, l, c, 5e5 + rnd() * 2e6]);
  }
  return days("2021-01-04", rows);
}
const tfsOf = (b: DailyBar[]) => Object.fromEntries(TFS.map((tf) => [tf, buildTf(b, tf)])) as Record<Tf, TfSeries>;

describe("23j weekly and monthly bars", () => {
  it("calendar weeks and months; a month starting midweek starts a new week; OHLCV aggregated", () => {
    // Mon 2025-03-24 … Fri 2025-04-04: the week of 03-31 is cut at 04-01
    const b = days("2025-03-24", Array.from({ length: 10 }, (_, k): [number, number, number, number, number] => [10 + k, 11 + k, 9 + k, 10.5 + k, 100 + k]));
    const w = buildTf(b, "w");
    expect(w.bars.length).toBe(3);
    expect(w.first).toEqual([0, 5, 6]);
    expect(w.bars[1]).toMatchObject({ open: 15, high: 16, low: 14, close: 15.5, volume: 105 });
    expect(w.bars[2]).toMatchObject({ open: 16, high: 20, low: 15, close: 19.5, volume: 106 + 107 + 108 + 109 });
    const m = buildTf(b, "m");
    expect(m.bars.length).toBe(2);
    expect(m.last).toEqual([5, 9]);
    // Known at D: the daily series through D; weekly / monthly only the periods before D's
    expect(completedAt(buildTf(b, "d"), 7)).toBe(8);
    expect(completedAt(w, 7)).toBe(2);
    expect(completedAt(m, 7)).toBe(1);
  });
});

describe("23j no look-ahead", () => {
  it("changing every bar after D leaves every column at D unchanged", () => {
    const full = walk(700);
    const spy = walk(700, 99);
    for (const d of [300, 455, 610]) {
      const cut = full.slice(0, d + 1);
      const changed = [...cut, ...full.slice(d + 1).map((b) => ({ ...b, high: b.high * 1.5, low: b.low * 0.5, close: b.close * 1.3, volume: (b.volume ?? 0) * 3 }))];
      const a = seriesFeaturesAt(full, tfsOf(full), d, { spy: tfsOf(spy), sec: null, fvg: true });
      const b = seriesFeaturesAt(changed, tfsOf(changed), d, { spy: tfsOf(spy), sec: null, fvg: true });
      const c = seriesFeaturesAt(cut, tfsOf(cut), d, { spy: tfsOf(spy.slice(0, d + 1)), sec: null, fvg: true });
      expect(b).toEqual(a);
      expect(c).toEqual(a);
    }
  });

  it("every stock and context column is in HTF_COLS", () => {
    const b = walk(400);
    const f = seriesFeaturesAt(b, tfsOf(b), 350, { spy: tfsOf(b), sec: null, fvg: true });
    for (const k of Object.keys(f)) expect(HTF_COLS).toContain(k);
    expect(HTF_COLS).toContain("sec_w_ma_stack");
    expect(HTF_COLS).toContain("mkt_iwm_m_opens_roll");
  });
});

describe("23j detectors on the weekly series", () => {
  // Weekly bars given directly (a TfSeries' bars): 25 rising weeks, an inside week on low volume, then a breakout week
  const w: DailyBar[] = days("2024-01-01", Array.from({ length: 25 }, (_, k): [number, number, number, number, number] => [100 + k, 103 + k, 99 + k, 102 + k, 5e6]));
  w.push({ ...w[24], open: 125, high: 126, low: 124, close: 125.5, volume: 1e6, time: w[24].time! + 7 * 86_400 }); // inside week 25
  w.push({ ...w[24], open: 125.5, high: 129, low: 125, close: 128.5, volume: 5e6, time: w[24].time! + 14 * 86_400 }); // breaks out
  const daily = days("2024-07-01", [[128, 129, 127, 128.5]]);
  it("an inside week on below-average volume, then its breakout; the MA stack and slopes; rolling opens", () => {
    const f = tfFeatures(w, w.length, "w", { daily, d: 0 });
    expect(f.inside_since).toBe(1);
    expect(f.inside_brk).toBe(1);
    expect(f.c_vs_sma10).toBe(1);
    expect(f.sma10_slope).toBe(1);
    expect(f.ma_stack).toBeNull(); // no 200-week SMA yet
    expect(f.opens_roll).toBe("up");
    const before = tfFeatures(w, w.length - 1, "w", { daily, d: 0 });
    expect(before.inside_since).toBe(0);
    expect(before.inside_brk).toBeNull();
  });
});

describe("23j fair value gaps", () => {
  // Bars 0–2 form a bullish gap (bar 2's low 103 > bar 0's high 101) with ATR ≈ 1–2
  const base: Array<[number, number, number, number]> = [
    ...Array.from({ length: 16 }, (): [number, number, number, number] => [100, 101, 99, 100]),
    [100, 101, 99, 100.5], [101, 104, 100.5, 103.5], [104, 106, 103, 105.5],
  ];
  it("forms at ≥ 0.25 ATR, is tested by a low inside it, invalidated by a close beyond its far side", () => {
    const b = days("2025-01-06", [...base, [105, 105.5, 102.5, 104]]); // a low into the zone [101, 103]
    const atr = atrSeries(b);
    const g = activeFvgs(b, atr, b.length - 1).filter((x) => x.dir === 1);
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ bottom: 101, top: 103, tested: 1, t: 18 });
    const f = fvgFeatures(b, atr, b.length - 1);
    expect(f.fvg_bull_tested).toBe(1);
    expect(f.fvg_bull_age).toBe(1);
    expect(f.fvg_hold_bull).toBe(true);
    const broken = days("2025-01-06", [...base, [104, 104, 100, 100.5]]); // closes below 101
    expect(activeFvgs(broken, atrSeries(broken), broken.length - 1).filter((x) => x.dir === 1)).toHaveLength(0);
  });

  it("E4 (e): longs see the near side of bearish gaps on daily and weekly bars", () => {
    const b = days("2025-01-06", [...Array.from({ length: 16 }, (): [number, number, number, number] => [110, 111, 109, 110]), [110, 110.5, 107, 108], [107, 107.5, 104, 104.5], [104, 104.5, 101, 102]]);
    const levels = fvgNearSides(b, buildTf(b, "w"), b.length - 1, 1);
    expect(levels).toContain(104.5); // bearish gap [104.5, 107] from bars 16–18
  });
});

describe("23j cross-sectional helpers", () => {
  it("percentile with ties averaged; sector rank of 11", () => {
    expect(percentileOf([1, 2, 3, 4], 3)).toBe(62.5);
    expect(percentileOf([1, 2, 2, 4], 2)).toBe(50);
    expect(percentileOf([], 1)).toBeNull();
    const r = new Map<string, number | null>([["XLK", 0.05], ["XLF", 0.01], ["XLE", -0.02], ["XLU", null]]);
    expect(sectorRank(r, "XLF")).toBe(2);
    expect(sectorRank(r, "XLU")).toBeNull();
    expect(sectorRank(r, null)).toBeNull();
  });
});
