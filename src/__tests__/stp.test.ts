import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { parseChartBars, type DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { wilderAtr } from "@/lib/harvester/universe/bar-features";
import { avgVolumePrior, computeStp, insideAt, isFirstBarAfterEarnings, maState, STP_TRIGGER_DEF, uturnShapeAt, wellBidAt } from "@/lib/harvester/universe/stp";
import { computeStpRolling } from "@/lib/harvester/universe/stp-rolling";
import { toUnixSeconds } from "@/lib/harvester/universe/build";

const DAY = 86_400;
// Weekday 9:30 ET bar times ending Fri 2026-11-20.
function weekdayTimes(count: number): number[] {
  const out: number[] = [];
  let t = Date.UTC(2026, 10, 20, 14, 30) / 1000;
  while (out.length < count) {
    const dow = new Date(t * 1000).getUTCDay();
    if (dow !== 0 && dow !== 6) out.unshift(t);
    t -= DAY;
  }
  return out;
}
type Ohlc = { o: number; h: number; l: number; c: number; v?: number };
function series(closes: number[], overrides: Record<number, Ohlc> = {}): DailyBar[] {
  const times = weekdayTimes(closes.length);
  return closes.map((c, i) => {
    const o = overrides[i];
    return o
      ? { open: o.o, high: o.h, low: o.l, close: o.c, volume: o.v ?? 1000, time: times[i] }
      : { open: c, high: c + 1, low: c - 1, close: c, volume: 1000, time: times[i] };
  });
}

describe("STP states", () => {
  it("maState follows docs/STP-SIGNALS.md", () => {
    expect(maState(110, 105, 100)).toBe(1);
    expect(maState(90, 95, 100)).toBe(-1);
    expect(maState(102, 105, 100)).toBe(0);
    expect(maState(100, null, 100)).toBeNull();
  });

  it("wellBid is +1 for an outside-up close above the prior high, -1 for the mirror", () => {
    const up = series([100, 100], { 1: { o: 100, h: 104, l: 100, c: 103.5 } });
    expect(wellBidAt(up, 1)).toBe(1);
    const down = series([100, 100], { 1: { o: 100, h: 100.5, l: 96, c: 96.5 } });
    expect(wellBidAt(down, 1)).toBe(-1);
    expect(wellBidAt(series([100, 100]), 1)).toBe(0);
  });

  it("returns nulls, not 0, with fewer than 51 bars", () => {
    const r = computeStp(series(Array.from({ length: 40 }, (_, i) => 100 + i)));
    expect(r.trigger).toBeNull();
    expect(r.htfOpens).toBeNull();
    expect(r.entry).toBeNull();
    expect(r.barDate).toBe("2026-11-20");
  });
});

describe("STP triggers", () => {
  const up = (n: number) => Array.from({ length: n }, (_, i) => 100 + i);

  it("inside candle with trendDirection +1 → bullish, full size, with trade parameters", () => {
    const closes = up(60);
    const b = series(closes, { 59: { o: 157.5, h: 159, l: 157, c: 158.5, v: 500 } }); // inside bar 58 (157..159), volume below average
    const r = computeStp(b);
    expect(r.htfOpens).toBe(1);
    expect(r.maState).toBe(1);
    expect(r.sizeFactor).toBe(1);
    expect(r.trigger).toBe(1);
    expect(r.triggerType).toBe("inside");
    const atr = wilderAtr(b).at(-1)!;
    const fudge = Math.max(0.11 * atr, 0.02);
    expect(r.atr14).toBeCloseTo(atr, 12);
    expect(r.fudge).toBeCloseTo(fudge, 12);
    expect(r.entry).toBeCloseTo(159 + fudge, 12);
    expect(r.stop).toBeCloseTo(157 - fudge, 12);
    const risk = 2 + 2 * fudge;
    expect(r.risk).toBeCloseTo(risk, 12);
    expect(r.target2R).toBeCloseTo(159 + fudge + 2 * risk, 12);
    expect(r.target3R).toBeCloseTo(159 + fudge + 3 * risk, 12);
    expect(r.addLevel2R).toBeCloseTo(159 + fudge + atr, 12);
    expect(r.addLevel3R).toBeCloseTo(159 + fudge + 2 * atr, 12);
  });

  it("inside candle with trendDirection -1 → bearish, parameters mirrored around the low", () => {
    const closes = Array.from({ length: 60 }, (_, i) => 200 - i);
    const b = series(closes, { 59: { o: 142.5, h: 143, l: 141, c: 141.5, v: 500 } });
    b[58] = { ...b[58], high: 143.5, low: 140.5 }; // bar 59 (141..143) sits inside bar 58 (140.5..143.5)
    const r = computeStp(b);
    expect(r.htfOpens).toBe(-1);
    expect(r.trigger).toBe(-1);
    expect(r.triggerType).toBe("inside");
    expect(r.entry).toBeCloseTo(141 - r.fudge!, 12);
    expect(r.stop).toBeCloseTo(143 + r.fudge!, 12);
    expect(r.target2R!).toBeLessThan(r.entry!);
  });

  it("Mechanical I: close crosses above SMA20 with SMA20 >= SMA50 and SMA10 <= SMA20", () => {
    const closes = [...Array.from({ length: 50 }, (_, i) => 100 + i), ...Array(8).fill(140), 160];
    const r = computeStp(series(closes));
    expect(r.firedRules).toContain("mech1+");
    expect(r.firedRules).not.toContain("mech2+");
    expect(r.trigger).toBe(1);
    expect(r.triggerType).toBe("mech1");
  });

  it("BUTN after a well-bid -1 bar, with trendDirection +1 three bars back", () => {
    const closes = Array.from({ length: 60 }, (_, i) => 140 + i * 0.2);
    const b = series(closes, {
      57: { o: 150, h: 152, l: 148, c: 151 },
      58: { o: 149, h: 150, l: 144, c: 145 }, // well bid -1
      59: { o: 143.5, h: 147, l: 143, c: 146.5, v: 2000 }, // BUTN, volume above average
    });
    expect(wellBidAt(b, 58)).toBe(-1);
    const r = computeStp(b);
    expect(r.firedRules).toContain("butn+");
    expect(r.trigger).toBe(1);
  });

  it("EGOP fires only on the first bar after the earnings release", () => {
    const closes = up(60);
    const b = series(closes, { 59: { o: 162, h: 165, l: 161, c: 164 } }); // low 161 > prior high 159
    const before = b[59].time! - 2 * 3600; // 7:30 ET release, before the open
    expect(computeStp(b, before).firedRules).toContain("egop+");
    expect(computeStp(b, null).firedRules).not.toContain("egop+");
    expect(computeStp(b, b[57].time!).firedRules).not.toContain("egop+"); // released two sessions ago
  });

  it("bullish wins when bullish and bearish rules both fire, and firedRules keeps both", () => {
    // Uptrend (sma20 ≥ sma50) for Mechanical I bull, while the last bar is an inside candle
    // with trendDirection −1 (close below the week and month opens) for an inside bear.
    const closes = [...Array.from({ length: 50 }, (_, i) => 100 + i), ...Array(8).fill(140), 145];
    const b = series(closes);
    // Make the last bar inside the prior one and push the week/month opens above the close.
    expect(b).toHaveLength(59); // last bar t = 58 is Fri 11-20
    b[57] = { ...b[57], high: 147, low: 138 };
    b[58] = { ...b[58], open: 141, high: 146, low: 139, close: 145, volume: 500 };
    const weekStartIdx = 54; // Mon 11-16
    const monthStartIdx = 44; // Mon 11-02
    b[weekStartIdx] = { ...b[weekStartIdx], open: 150 };
    b[monthStartIdx] = { ...b[monthStartIdx], open: 150 };
    const r = computeStp(b);
    expect(r.firedRules).toContain("mech1+");
    expect(r.firedRules).toContain("inside-");
    expect(r.trigger).toBe(1);
    expect(r.triggerType).toBe("mech1");
    expect(r.entry).toBeCloseTo(146 + r.fudge!, 12); // long parameters
  });

  it("no rule → trigger 0 and no trade parameters", () => {
    const r = computeStp(series(up(60)));
    expect(r.trigger).toBe(0);
    expect(r.triggerType).toBeNull();
    expect(r.entry).toBeNull();
    expect(r.atr14).not.toBeNull();
  });
});

describe("v2055 U-turn and inside definitions", () => {
  const rising = Array.from({ length: 60 }, (_, i) => 140 + i * 0.2);
  const gapButn = (v: number) =>
    series(rising, {
      57: { o: 150, h: 152, l: 148, c: 151 },
      58: { o: 149, h: 150, l: 144, c: 145 }, // well bid −1
      59: { o: 140, h: 143, l: 139, c: 142, v }, // gap down, green, closes below the prior close and the prior low
    });

  it("a gap-down green bar below the prior low is a butn (the old close > prior close / prior low conditions are gone)", () => {
    expect(STP_TRIGGER_DEF).toBe("v2055");
    const b = gapButn(2000);
    expect(uturnShapeAt(b, 59)).toBe(1);
    expect(computeStp(b).firedRules).toContain("butn+");
    expect(computeStpRolling(b).firedRules).toContain("butn+");
  });

  it("volume equal to the prior-20 average is neither a U-turn nor an inside day; missing volume or < 20 prior sessions → no trigger", () => {
    expect(uturnShapeAt(gapButn(1000), 59)).toBe(0);
    expect(computeStp(gapButn(1000)).firedRules).not.toContain("butn+");
    expect(uturnShapeAt(gapButn(999), 59)).toBe(0); // below average
    const inside = (v: number | undefined) => {
      const b = series(rising, { 59: { o: 151.5, h: 151.8, l: 151.0, c: 151.6 } }); // inside bar 58 (150.6..152.6)
      b[59] = { ...b[59], volume: v as number };
      return b;
    };
    expect(insideAt(inside(999), 59)).toBe(true);
    expect(insideAt(inside(1000), 59)).toBe(false);
    expect(insideAt(inside(1001), 59)).toBe(false);
    expect(insideAt(inside(undefined), 59)).toBe(false);
    const b = gapButn(2000);
    b[45] = { ...b[45], volume: undefined as unknown as number }; // inside the 20-session window
    expect(uturnShapeAt(b, 59)).toBe(0);
    expect(insideAt(series([100, 100.5].concat(Array(18).fill(100)), { 19: { o: 100, h: 100.2, l: 99.8, c: 100, v: 1 } }), 19)).toBe(false); // 19 prior sessions
  });

  it("the 20-prior-bar average excludes the current bar and bars more than 20 back", () => {
    const b = gapButn(2000);
    expect(avgVolumePrior(b, 59)).toBe(1000);
    b[38] = { ...b[38], volume: 1e9 }; // 21 bars back: outside the window
    expect(avgVolumePrior(b, 59)).toBe(1000);
    b[39] = { ...b[39], volume: 21_000 }; // 20 bars back: inside
    expect(avgVolumePrior(b, 59)).toBe(2000);
    expect(uturnShapeAt(b, 59)).toBe(0); // 2000 is no longer above the average
  });

  it("brutn mirrors: a gap-up red bar above the prior high after a well-bid bar", () => {
    const falling = Array.from({ length: 60 }, (_, i) => 200 - i * 0.2);
    const mk = (v: number) =>
      series(falling, {
        57: { o: 190, h: 191, l: 187, c: 188 },
        58: { o: 188.5, h: 194, l: 188, c: 193.5 }, // well bid +1
        59: { o: 198, h: 199, l: 196, c: 197, v }, // gap up, red, closes above the prior close and the prior high
      });
    expect(wellBidAt(mk(2000), 58)).toBe(1);
    expect(uturnShapeAt(mk(2000), 59)).toBe(-1);
    expect(computeStp(mk(2000)).firedRules).toContain("brutn-");
    expect(uturnShapeAt(mk(1000), 59)).toBe(0);
  });
});

describe("isFirstBarAfterEarnings", () => {
  const b = series([1, 2, 3]);
  it("is true for a release after the prior bar's start and up to this bar's start", () => {
    expect(isFirstBarAfterEarnings(b, 2, b[1].time! + 7 * 3600)).toBe(true); // prior day after close
    expect(isFirstBarAfterEarnings(b, 2, b[2].time!)).toBe(true);
    expect(isFirstBarAfterEarnings(b, 2, b[1].time!)).toBe(false);
    expect(isFirstBarAfterEarnings(b, 2, b[2].time! + 60)).toBe(false); // during today's session
  });
});

describe("toUnixSeconds", () => {
  it("accepts a Date, unix seconds or milliseconds", () => {
    expect(toUnixSeconds(new Date("2026-11-20T21:00:00Z"))).toBe(1795208400);
    expect(toUnixSeconds(1795208400)).toBe(1795208400);
    expect(toUnixSeconds(1795208400000)).toBe(1795208400);
    expect(toUnixSeconds("soon")).toBeNull();
    expect(toUnixSeconds(undefined)).toBeNull();
  });
});

describe("computeStp on the real AMD fixture", () => {
  it("fills every state on the last completed session", () => {
    const amd = JSON.parse(readFileSync(join(__dirname, "fixtures/universe/chart-AMD-3mo.json"), "utf8"));
    const r = computeStp(parseChartBars(amd, new Date(1795210000 * 1000)));
    expect(r.barDate).toBe("2026-11-20");
    expect(r.htfOpens).not.toBeNull();
    expect(r.maState).not.toBeNull();
    expect(r.wellBid).not.toBeNull();
    expect([0.5, 1]).toContain(r.sizeFactor);
    expect([-1, 0, 1]).toContain(r.trigger);
    expect(r.atr14).toBeGreaterThan(0);
  });
});
