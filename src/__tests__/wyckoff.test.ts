import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import type { Pivot } from "@/lib/harvester/universe/swings";
import { accumulationEpisodes, adLine, classifyRange, lsSlope, sectorMoving, shakeoutIn, tradingRangeAt, wyckoffSeries } from "@/lib/eval/wyckoff";
import { detectMoves, MOVE_PRIMARY, MOVE_VARIANTS, type MoveInputs } from "@/lib/eval/moves";
import { p3k4WykMember, WYK_SIZE, wykSignalAt, wykSize, wyckoffSetups, type P3k4Candidate } from "@/lib/eval/moves-sim";
import { wyckoffHits } from "@/lib/harvester/watchlist";
import { LIVE_WYCKOFF_KEYS } from "@/lib/harvester/universe/stp-live";
import { isLiveStpKey } from "@/lib/health/harvest-health";

type Row = [number, number, number, number, number];
function weekdayBars(rows: Row[], start = Date.UTC(2025, 0, 6, 14, 30) / 1000): DailyBar[] {
  let t = start;
  return rows.map(([open, high, low, close, volume]) => {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86_400;
    const b = { open, high, low, close, volume, time: t };
    t += 86_400;
    return b;
  });
}
const piv = (kind: "high" | "low", i: number, price: number, confirmedAt: number): Pivot => ({ kind, i, price, confirmedAt, atr: 2 });

/**
 * 10 bars falling from 130 to 112 (too far above the base to join the range), then a 40-session base
 * between 101.2 and 102.2 (ATR 2), and a neutral bar D = 50 inside it:
 * up days close near their high on 1.5e6, down days near their low on 1e6 → up/down volume 1.5, A/D rising,
 * closes alternating 102 / 101.6 (flat).
 */
function accumulation(opts: { upVol?: number; downVol?: number; drift?: number; spring?: boolean } = {}): Row[] {
  const rows: Row[] = [];
  for (let k = 0; k < 10; k++) {
    const c = 130 - k * 2;
    rows.push([c + 1, c + 1.5, c - 0.5, c, 1e6]);
  }
  for (let k = 0; k < 40; k++) {
    const up = k % 2 === 0;
    const d = (opts.drift ?? 0) * k;
    rows.push(up ? [101.4 + d, 102.2 + d, 101.2 + d, 102 + d, opts.upVol ?? 1.5e6] : [102 + d, 102.1 + d, 101.5 + d, 101.6 + d, opts.downVol ?? 1e6]);
  }
  if (opts.spring) rows[35] = [101.4, 101.8, 99, 101.5, 1e6]; // undercut, closed back inside the same bar
  return rows;
}
const withD = (rows: Row[]): Row[] => [...rows, [101.8, 102.1, 101.5, 101.8, 1.2e6]];
const atr2 = (n: number) => Array.from({ length: n }, () => 2);
const priorHigh = [piv("high", 0, 131.5, 3)];

describe("trading range", () => {
  it("the longest N in 20–60 sessions ending at D−1 with width ≤ 4 ATR(D); the 4 ATR edge", () => {
    const bars = weekdayBars(withD(accumulation()));
    const r = tradingRangeAt(bars, atr2(bars.length), 50)!;
    expect(r).toMatchObject({ n: 40, start: 10, end: 49 }); // the decline bars widen it past 4 ATR
    // Width exactly 4 ATR qualifies; a hair more doesn't
    const flat = weekdayBars(Array.from({ length: 30 }, (_, k): Row => (k === 5 ? [100, 104, 96, 100, 1e6] : [100, 100.5, 99.5, 100, 1e6])));
    expect(tradingRangeAt(flat, atr2(30), 29)?.n).toBe(29);
    expect(tradingRangeAt(flat, atr2(30).map(() => 1.999), 29)?.n).toBe(23); // bar 5 now too wide: from bar 6 on
    expect(tradingRangeAt(flat, atr2(30), 15)).toBeNull(); // fewer than 20 sessions
  });
});

describe("accumulation and distribution", () => {
  const classify = (rows: Row[], pivots = priorHigh) => {
    const bars = weekdayBars(withD(rows));
    const atr = atr2(bars.length);
    return classifyRange(bars, atr, pivots, 50, tradingRangeAt(bars, atr, 50)!);
  };

  it("all conditions → accumulation; the A/D slope is positive and the close flat", () => {
    const { acc, dist } = classify(accumulation());
    expect(acc).toMatchObject({ kind: "acc", n: 40 });
    expect(acc!.volumeRatio).toBeCloseTo(28.5 / 20, 9); // 19 up days at 1.5e6 vs 20 down days at 1e6 inside the range
    expect(acc!.adSlope).toBeGreaterThan(0);
    expect(Math.abs(acc!.closeSlopeAtr)).toBeLessThanOrEqual(0.05);
    expect(dist).toBeNull();
  });

  it("each condition failing alone → no accumulation", () => {
    expect(classify(accumulation(), [piv("high", 0, 105, 3)]).acc).toBeNull(); // prior high < 4 ATR above the range low
    expect(classify(accumulation(), []).acc).toBeNull(); // no confirmed swing high before the range
    expect(classify(accumulation(), [piv("high", 0, 131.5, 60)]).acc).toBeNull(); // confirmed after D
    expect(classify(accumulation({ upVol: 1.1e6 })).acc).toBeNull(); // up/down volume 1.1 < 1.2
    expect(classify(accumulation({ upVol: 0.8e6, downVol: 1e6 })).acc).toBeNull(); // A/D falls too
    expect(classify(accumulation({ drift: 0.15 })).acc).toBeNull(); // close slope > 0.05 ATR / session
  });

  it("the A/D line: close at the high adds volume, at the low subtracts; the slope sign follows", () => {
    const bars = weekdayBars([[1, 2, 1, 2, 10], [2, 2, 1, 1, 5], [1, 2, 1, 1.5, 7]]);
    expect(adLine(bars)).toEqual([10, 5, 5]);
    expect(lsSlope([1, 2, 3])).toBeCloseTo(1, 9);
    expect(lsSlope([3, 2, 1])).toBeCloseTo(-1, 9);
  });

  it("distribution mirrors it after a rally (down/up volume, falling A/D, flat close)", () => {
    const rows: Row[] = accumulation().map(([o, h, l, c, v], k) => (k < 10 ? [200 - o, 200 - l, 200 - h, 200 - c, v] : [200 - o, 200 - l, 200 - h, 200 - c, v]));
    const { dist, acc } = classify(rows, [piv("low", 0, 68.5, 3)]);
    expect(dist).toMatchObject({ kind: "dist", n: 40 });
    expect(dist!.adSlope).toBeLessThan(0);
    expect(acc).toBeNull();
  });

  it("spring / upthrust: an undercut of the range-so-far low closed back inside within 3 sessions", () => {
    const bars = weekdayBars(accumulation({ spring: true }));
    expect(shakeoutIn(bars, 10, 49, 1)).toBe(true);
    expect(shakeoutIn(weekdayBars(accumulation()), 10, 49, 1)).toBe(false);
    // Undercut with no close back inside within 3 sessions
    const r = accumulation({ spring: true });
    r[35] = [101.4, 101.8, 99, 99.2, 1e6];
    for (const k of [36, 37, 38]) r[k] = [99.3, 99.4, 99.0, 99.1, 1e6];
    expect(shakeoutIn(weekdayBars(r), 10, 39, 1)).toBe(false);
  });

  it("no look-ahead: bars after D don't change the range or classification at D", () => {
    const rows = withD(accumulation());
    const a = wyckoffSeries(weekdayBars(rows), atr2(51), priorHigh)[50];
    expect(a.acc).not.toBeNull();
    const more = [...rows, ...Array.from({ length: 10 }, (): Row => [130, 140, 120, 135, 9e6])];
    expect(wyckoffSeries(weekdayBars(more), atr2(61), priorHigh)[50]).toEqual(a);
  });

  it("episodes resolve up or down; sector moving needs RS20 > 0 and rising", () => {
    const rows = accumulation();
    rows.push([102, 106, 101.8, 105.5, 2e6]);
    const bars = weekdayBars(rows);
    const eps = accumulationEpisodes(bars, wyckoffSeries(bars, atr2(bars.length), priorHigh));
    expect(eps.at(-1)).toMatchObject({ broke: "up" });
    expect(sectorMoving(0.02, 0.01)).toBe(true);
    expect(sectorMoving(0.02, 0.03)).toBe(false);
    expect(sectorMoving(-0.01, -0.02)).toBe(false);
    expect(sectorMoving(null, 0)).toBeNull();
  });
});

describe("sign of strength (p3k4_wyk)", () => {
  const inputs = (breakout: Row): MoveInputs => {
    const rows = [...accumulation(), breakout];
    const bars = weekdayBars(rows);
    const atr = atr2(bars.length);
    return { bars, pivots: priorHigh, atr, triggers: [], breakoutScreen: () => false, wyckoff: wyckoffSeries(bars, atr, priorHigh) };
  };
  // Range high 102.2, ATR 2, average volume ~1.25e6: clearance needs close ≥ 102.7, volume ≥ ~1.9e6
  it("close beyond the range high with volume ≥ 1.5×, ≥ 0.25 ATR clearance and a top-25% close; each alone failing fails", () => {
    expect(wykSignalAt(inputs([102.3, 103.6, 102.2, 103.5, 2.5e6]), 50, 1)).toMatchObject({ all: true });
    expect(wykSignalAt(inputs([102.3, 103.6, 102.2, 103.5, 1.5e6]), 50, 1)).toMatchObject({ volume: false, all: false });
    expect(wykSignalAt(inputs([102.3, 102.65, 102.2, 102.6, 2.5e6]), 50, 1)).toMatchObject({ clearance: false, all: false });
    expect(wykSignalAt(inputs([102.3, 105, 102.2, 103.5, 2.5e6]), 50, 1)).toMatchObject({ closeTop: false, all: false });
    expect(wykSignalAt(inputs([101.5, 102, 101, 101.8, 2.5e6]), 50, 1)).toBeNull(); // no close beyond the range high
    expect(wyckoffSetups("W", inputs([102.3, 103.6, 102.2, 103.5, 2.5e6])).map((s) => [s.i, s.dir, s.type])).toEqual([[50, 1, "wyk_sos"]]);
  });

  it("size is fixed at 0.25 (the event halving floors back to 0.25); membership skips the MA / opens / screen / optimal / pauses gates", () => {
    expect(WYK_SIZE).toBe(0.25);
    expect(wykSize({ eventHalf: false } as never)).toBe(0.25);
    expect(wykSize({ eventHalf: true } as never)).toBe(0.25);
    const c = (over: Partial<P3k4Candidate>) =>
      ({ setup: { type: "wyk_sos" }, dir: 1, v2: { ma: false, opens: false, screens: false, optimal: false, earnings: true, rr: true }, rs20: null, leaders: { count: null, block: false, neutral: true }, wyk: { all: true }, ...over }) as unknown as P3k4Candidate;
    expect(p3k4WykMember(c({}))).toBe(true);
    expect(p3k4WykMember(c({ rs20: -0.1 }))).toBe(false);
    expect(p3k4WykMember(c({ v2: { earnings: false, rr: true } as never }))).toBe(false);
    expect(p3k4WykMember(c({ wyk: { all: false } as never }))).toBe(false);
  });
});

describe("distribution as a move end", () => {
  // A long move from a butn on bar 12; a distribution range forms at the move high; a close below its low ends the move
  function run(rangeHigh: number, spike = false) {
    const rows: Row[] = [];
    for (let k = 0; k < 25; k++) rows.push([20 + 3 * k, 20.5 + 3 * k, 19.5 + 3 * k, 20 + 3 * k, 1e6]); // steep run-up, outside the range
    rows.push([101, 102, 100.5, 101.8, 3e6]); // bar 25: the U-turn start (volume above its 20-session average)
    for (let k = 0; k < 40; k++) {
      const up = k % 2 === 0;
      rows.push(up ? [rangeHigh - 0.8, rangeHigh, rangeHigh - 1.5, rangeHigh - 0.6, 1e6] : [rangeHigh - 0.6, rangeHigh - 0.2, rangeHigh - 2, rangeHigh - 1.8, 1.5e6]);
    }
    if (spike) rows[26] = [104, 111, 103.5, 104.2, 1e6]; // a move high 7 above the later range high (> 1 ATR), too tall to join the range
    rows.push([rangeHigh - 2, rangeHigh - 2, rangeHigh - 5, rangeHigh - 4.5, 1e6]); // bar 66: closes below the range low
    const bars = weekdayBars(rows);
    const atr = atr2(bars.length);
    const pivots = [piv("low", 2, 25.5, 4)];
    const inp: MoveInputs = { bars, pivots, atr, triggers: [{ i: 25, dir: 1, type: "butn" }], breakoutScreen: () => false, wyckoff: wyckoffSeries(bars, atr, pivots) };
    const opts = { ...MOVE_PRIMARY, htf: false, endWeekly: false, dailyEnds: "any" as const, endExhaustion: "off" as const, endMx: "off" as const, endStructure: false }; // the daily-only detector: no HTF state on this series
    return { det: detectMoves(inp, 1, opts), off: detectMoves(inp, 1, { ...opts, endDistribution: false }), dist: inp.wyckoff![66].dist };
  }

  it("a distribution range at the move high, then a close below its low, ends the move; off, it doesn't", () => {
    const r = run(104);
    expect(r.dist).not.toBeNull();
    expect(r.det.moves.at(-1)).toMatchObject({ endType: "distribution", endBar: 66 });
    expect(r.off.moves.filter((m) => m.endType === "distribution")).toHaveLength(0);
    expect(MOVE_VARIANTS["distribution off"].endDistribution).toBe(false);
    // A distribution range more than 1 ATR below the move high doesn't arm the end
    const far = run(104, true);
    expect(far.dist).not.toBeNull();
    expect(far.det.moves.filter((m) => m.endType === "distribution")).toHaveLength(0);
  });
});

describe("live and watchlist", () => {
  it("accumulation rows become bullish wyckoff watch hits; the keys are log-only", () => {
    expect(wyckoffHits([{ symbol: "abc", features: { wyk_range: "acc" } }, { symbol: "X", features: { wyk_range: "dist" } }])).toEqual([{ symbol: "ABC", source: "wyckoff", direction: "bullish" }]);
    for (const k of LIVE_WYCKOFF_KEYS) expect(isLiveStpKey(k), k).toBe(true);
  });
});
