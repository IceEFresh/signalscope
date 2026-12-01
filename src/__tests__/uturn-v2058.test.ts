import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { computeStp, htfOpensAt, rollingOpensTrend, uturnAt, uturnTrend3, uturnWithTrend, wellBidAt } from "@/lib/harvester/universe/stp";
import { computeStpRolling, rollingHtfOpensAt, ROLLING_WINDOWS } from "@/lib/harvester/universe/stp-rolling";
import { removedUturns } from "@/lib/eval/uturn-v2058";

/** Weekday bars from Mon 2026-01-05, 14:30 UTC (09:30 ET), volume 1e6. */
function weekdays(n: number): DailyBar[] {
  let t = Date.UTC(2026, 0, 5, 14, 30) / 1000;
  return Array.from({ length: n }, () => {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86_400;
    const b = { open: 0, high: 0, low: 0, close: 0, volume: 1e6, time: t };
    t += 86_400;
    return b;
  });
}
const dateOf = (b: DailyBar) => new Date(b.time! * 1000).toISOString().slice(0, 10);

/**
 * SPY 7 May 2026 in miniature: a steady trend, then 3 bars before the U-turn a session that opens a
 * new calendar week and month (Mon 2026-06-01) and closes against its own open, so the calendar
 * trend 3 bars back flips while the rolling 5/20 opens still read the trend.
 */
function fixture(dir: 1 | -1, kDate = "2026-06-01") {
  const bars = weekdays(120);
  const k = bars.findIndex((b) => dateOf(b) === kDate);
  bars.forEach((b, j) => {
    const c = dir === 1 ? 100 + 0.5 * j : 200 - 0.5 * j;
    Object.assign(b, { open: c - dir * 0.3, close: c, high: c + 0.6, low: c - 0.6 });
  });
  const kc = bars[k].close;
  Object.assign(bars[k], { open: kc + dir * 1, high: kc + 1.6, low: kc - 1.6 }); // closes against its own open
  const i = k + 3;
  const p = bars[i - 2];
  if (dir === 1) {
    // uptrend: i−1 well-bid (+1), i a bearish U-turn shape (brutn) on volume
    Object.assign(bars[i - 1], { open: p.high + 0.1, low: p.low + 0.5, high: p.high + 2, close: p.high + 1.8 });
    const q = bars[i - 1];
    Object.assign(bars[i], { open: q.high + 0.4, high: q.high + 0.5, low: q.low + 0.1, close: q.high - 0.2, volume: 2e6 });
  } else {
    // downtrend: i−1 well-offered (−1), i a bullish U-turn shape (butn) on volume
    Object.assign(bars[i - 1], { open: p.low - 0.1, high: p.high - 0.5, low: p.low - 2, close: p.low - 1.8 });
    const q = bars[i - 1];
    Object.assign(bars[i], { open: q.low - 0.4, low: q.low - 0.5, high: q.high - 0.1, close: q.low + 0.2, volume: 2e6 });
  }
  return { bars, k, i };
}

describe("22w: U-turn trend on the rolling 5/20 opens only (STP v2058)", () => {
  it("calendar trend 3 bars back −1, rolling +1: no brutn (the SPY 7 May 2026 case); the old calendar rule would have fired", () => {
    const { bars, k, i } = fixture(1);
    expect(htfOpensAt(bars, k)).toBe(-1); // the new week and month open on bar k, which closed below it
    expect(uturnTrend3(bars, i)).toBe(1); // close[k] above open[k−4] and open[k−19]
    expect(wellBidAt(bars, i - 1)).toBe(1);
    expect(uturnWithTrend(bars, i, htfOpensAt(bars, k))).toBe(-1); // what the calendar rule did
    expect(uturnAt(bars, i)).toBe(0);
    const slice = bars.slice(0, i + 1);
    expect(computeStp(slice).firedRules).not.toContain("brutn-");
    expect(computeStpRolling(slice).firedRules).not.toContain("brutn-");
    expect(removedUturns(bars)).toEqual([{ i, dir: -1, firstSessions: true }]); // trend bar Mon 1 Jun opens the week and month
  });

  it("the mirror: calendar +1, rolling −1 → no butn", () => {
    const { bars, k, i } = fixture(-1);
    expect(htfOpensAt(bars, k)).toBe(1);
    expect(uturnTrend3(bars, i)).toBe(-1);
    expect(wellBidAt(bars, i - 1)).toBe(-1);
    expect(uturnWithTrend(bars, i, htfOpensAt(bars, k))).toBe(1);
    expect(uturnAt(bars, i)).toBe(0);
    expect(computeStp(bars.slice(0, i + 1)).firedRules).not.toContain("butn+");
  });

  it("when the rolling trend agrees, the U-turn still fires (calendar and rolling STP alike)", () => {
    const { bars, i } = fixture(-1);
    // Turn the downtrend fixture's trend into an uptrend context for a butn: rolling opens 3 bars back below close[i−3]
    for (let j = 0; j <= i - 3; j++) bars[j].open = bars[i - 3].close - 5;
    expect(uturnTrend3(bars, i)).toBe(1);
    expect(uturnAt(bars, i)).toBe(1);
    expect(computeStp(bars.slice(0, i + 1)).firedRules).toContain("butn+");
    expect(computeStpRolling(bars.slice(0, i + 1)).firedRules).toContain("butn+");
  });

  it("the rolling trend needs 22 prior bars (close[i−3] vs open[i−22]); fewer → null, no U-turn", () => {
    const { bars } = fixture(1);
    expect(uturnTrend3(bars, 21)).toBeNull();
    expect(uturnTrend3(bars, 22)).not.toBeNull();
    expect(uturnAt(bars, 21)).toBe(0);
  });

  it("removedUturns: a trend bar later in the week and month is not flagged", () => {
    // Trend bar Wed 3 Jun (3rd session of the week and month); the week and month opened on Mon 1 Jun far above
    const { bars, i } = fixture(1, "2026-06-03");
    const mon = bars.findIndex((b) => dateOf(b) === "2026-06-01");
    Object.assign(bars[mon], { open: bars[i - 3].close + 5, high: bars[i - 3].close + 5.5 });
    expect(htfOpensAt(bars, i - 3)).toBe(-1);
    expect(uturnTrend3(bars, i)).toBe(1);
    expect(removedUturns(bars)).toEqual([{ i, dir: -1, firstSessions: false }]);
  });
});

describe("22y: one rolling-opens function", () => {
  it("rollingHtfOpensAt, rollingOpensTrend and uturnTrend3 agree on every bar (stock and crypto windows)", () => {
    const { bars } = fixture(1);
    for (const w of [ROLLING_WINDOWS.stock, ROLLING_WINDOWS.crypto])
      for (let i = -2; i < bars.length + 2; i++) {
        expect(rollingHtfOpensAt(bars, i, w)).toBe(rollingOpensTrend(bars, i, w));
        expect(uturnTrend3(bars, i, w)).toBe(rollingHtfOpensAt(bars, i - 3, w));
      }
    expect(ROLLING_WINDOWS.stock).toEqual({ week: 5, month: 20 });
  });
});
