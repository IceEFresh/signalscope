import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { insideAt } from "@/lib/harvester/universe/stp";
import { buildTf, completedAt } from "@/lib/eval/htf-features";
import { initialShares, scanSymbol } from "@/lib/eval/stp-sim";
import { layersFor, symbolInputFor } from "@/lib/eval/e3-symbol";
import { dispersionRegime } from "@/lib/eval/explore-e15";
import type { FunnelContext, FunnelTrade } from "@/lib/eval/funnel-sim";
import {
  E16_BASE, E16_TRIES, E16_VARIANTS, e16ExperimentRow, e16Lines, e16Sets, e16Signals, e16SymbolTrades, firstStackSession, hvRatioAt, insideContext, lastInsideAt, motherHighClose, newE16Counts, stubInsideAt,
} from "@/lib/eval/explore-e16";

/** Weekdays from 2015-01-05: a steady uptrend; `edit` overrides single bars. */
function trend(n: number, edit: (i: number, b: DailyBar) => Partial<DailyBar> = () => ({})): DailyBar[] {
  const out: DailyBar[] = [];
  const day = new Date("2015-01-05T21:00:00Z");
  while (out.length < n) {
    if (day.getUTCDay() % 6 !== 0) {
      const i = out.length;
      const close = 100 + i * 0.2;
      const b = { time: day.getTime() / 1000, open: close - 0.1, high: close + 1, low: close - 1, close, volume: 1_000_000 } as DailyBar;
      out.push({ ...b, ...edit(i, b) });
    }
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return out;
}

const plain = trend(1500);
const weekly = buildTf(plain, "w");
// A full (5-session) week deep enough for the weekly stack, then made an inside week: narrow range, low volume, flat closes
const K = weekly.bars.findIndex((_, k) => k > 230 && weekly.last[k] - weekly.first[k] === 4 && weekly.last[k - 1] - weekly.first[k - 1] === 4);
const first = weekly.first[K];
const last = weekly.last[K];
const hold = plain[first - 1].close;
const insideHigh = hold + 0.5;
const insideLow = hold - 0.5;
const bars = trend(1500, (i, b) => {
  if (i >= first && i <= last) return { open: hold, high: insideHigh, low: insideLow, close: hold, volume: 100_000 };
  // three quiet sessions after it, then the breakout close
  if (i > last && i <= last + 3) return { open: hold, high: hold + 0.4, low: hold - 0.4, close: hold, volume: 1_000_000 };
  if (i === last + 4) return { open: hold, high: insideHigh + 1, low: hold - 0.2, close: insideHigh + 0.5, volume: 2_000_000 };
  if (i === last + 5) return { open: insideHigh, high: insideHigh + 3, low: insideHigh - 0.2, close: insideHigh + 2, volume: b.volume };
  return {};
});
const sessions = new Set(bars.map((b) => barDateOf(b)!));
const series = buildTf(bars, "w");
const info = scanSymbol("AAA", bars, sessions).info;

describe("23ae inside week and month", () => {
  it("is read only from completed periods: the week in progress is ignored", () => {
    const at = insideContext(bars, series);
    expect(insideAt(series.bars, K)).toBe(true);
    expect(at(K)).toBe(true);
    expect(completedAt(series, last)).toBe(K); // the inside week is still in progress on its last day
    expect(lastInsideAt(series, at, last)).toBe(false);
    expect(lastInsideAt(series, at, last + 1)).toBe(true);
  });

  it("is null without 50 periods of history, weekly and monthly", () => {
    const month = buildTf(bars, "m");
    expect(insideContext(bars, series)(48)).toBeNull();
    expect(insideContext(bars, series)(49)).not.toBeNull();
    expect(insideContext(bars, month)(48)).toBeNull();
    expect(insideContext(bars, month)(49)).not.toBeNull();
  });

  it("trend context: the mother bar needs a 20-session closing high before the inside week", () => {
    expect(motherHighClose(bars, series, K)).toBe(true);
    const weak = trend(1500, (i) => (i >= series.first[K - 1] && i < first ? { close: 100 } : i >= first && i <= last ? { open: hold, high: insideHigh, low: insideLow, close: hold, volume: 100_000 } : {}));
    expect(motherHighClose(weak, buildTf(weak, "w"), K)).toBe(false);
  });
});

describe("23ae stub periods", () => {
  // A month starting on a Tuesday to Friday cuts its week: find a 2-session stub after a longer week
  const k = weekly.bars.findIndex((_, i) => i > 230 && weekly.last[i] - weekly.first[i] === 1 && weekly.last[i - 1] - weekly.first[i - 1] >= 2);
  const a = weekly.first[k];
  const z = weekly.last[k];
  const hold = plain[a - 1].close;
  const made = trend(1500, (i) => {
    if (i >= a && i <= z) return { open: hold, high: hold + 0.5, low: hold - 0.5, close: hold, volume: 100_000 };
    if (i === z + 1) return { open: hold, high: hold + 3, low: hold - 0.2, close: hold + 2 };
    return {};
  });
  const s = buildTf(made, "w");
  const all = new Set(made.map((b) => barDateOf(b)!));

  it("a 2-session stub week inside its mother is not a setup, and is counted", () => {
    expect(insideAt(s.bars, k)).toBe(true);
    expect(motherHighClose(made, s, k)).toBe(true);
    expect(stubInsideAt(s, k)).toBe(true);
    expect(insideContext(made, s)(k)).toBe(false);
    const sig = e16Signals("E16c", "AAA", made, scanSymbol("AAA", made, all).info, all);
    expect(sig.setups.filter((x) => x.i > z && x.i <= z + 10)).toEqual([]);
    expect(sig.stubPeriods).toBeGreaterThan(0);
  });

  it("a full inside week is not a stub", () => {
    expect(stubInsideAt(series, K)).toBe(false);
  });
});

describe("23ae E16c entry", () => {
  const sig = e16Signals("E16c", "AAA", bars, info, sessions);

  it("triggers on the first close above the inside week, with the entry and stop prices", () => {
    const s = sig.setups.find((x) => x.i > last && x.i <= last + 10)!;
    expect(s.i).toBe(last + 4);
    const fudge = info[s.i].fudge!;
    expect(s.entry).toBeCloseTo(bars[s.i].high + fudge, 9);
    expect(s.stop).toBeCloseTo(insideLow - fudge, 9);
    expect(sig.setups.filter((x) => x.i > last && x.i <= last + 10)).toHaveLength(1);
    expect(sig.stopRule.control(s.i + 2, 1, 1000, 0.1)).toBeCloseTo(insideLow - 0.1, 9);
  });

  it("does not trigger after 10 sessions", () => {
    const late = trend(1500, (i, b) => (i > last && i <= last + 10 ? { high: hold + 0.4, close: hold } : i >= first ? bars[i] : b));
    const s = e16Signals("E16c", "AAA", late, scanSymbol("AAA", late, sessions).info, sessions);
    expect(s.setups.filter((x) => x.i > last && x.i <= last + 30)).toEqual([]);
  });

  it("bars after D change no flag or setup", () => {
    const D = last + 4;
    const changed = bars.map((b, i) => (i > D ? { ...b, high: b.high * 3, low: b.low / 3, close: b.close * 2, volume: 9e9 } : b));
    const s = e16Signals("E16c", "AAA", changed, scanSymbol("AAA", changed, sessions).info, sessions);
    const upTo = (x: typeof sig) => x.setups.filter((y) => y.i <= D);
    expect(upTo(s)).toEqual(upTo(sig));
    const w = buildTf(changed, "w");
    expect(lastInsideAt(w, insideContext(changed, w), D)).toBe(lastInsideAt(series, insideContext(bars, series), D));
    expect(hvRatioAt(changed, D)).toBe(hvRatioAt(bars, D));
  });

  it("R and shares come from the new stop, controls filled, long only, ATR stop recorded", () => {
    const input = symbolInputFor("AAA", bars, sessions, null);
    const ctx: FunnelContext = { sessions: [...sessions], events: [] };
    const counts = newE16Counts();
    const all = e16SymbolTrades({ input, layers: layersFor(new Map(), null, null), ctx, sessions, spyCloseOn: new Map(), sectorEtf: null, industryEtf: null }, counts);
    const t = all.find((x) => x.population === "e16_E16c" && x.scanId === barDateOf(bars[last + 4]))!;
    expect(t.stop).toBeCloseTo(insideLow - info[last + 4].fudge!, 9);
    expect(t.risk).toBeCloseTo(t.fill - t.stop, 9);
    expect(t.shares).toBe(initialShares(t.baseRisk, t.risk));
    expect(t.stopAtr).toBeGreaterThan(0);
    expect(t.controlNetR).not.toBeNull();
    expect(counts.E16c.triggers).toBeGreaterThan(0);
    expect(counts.E16d.triggers).toBe(0);
    expect(all.every((x) => x.dir === 1)).toBe(true);
    for (const b of all.filter((x) => x.population === E16_BASE)) expect(b.e16).toBeDefined();
  });
});

describe("23ae E16e historical-volatility ratio", () => {
  const make = (rets: number[]) => rets.reduce((a, r) => [...a, { close: a.at(-1)!.close * Math.exp(r) } as DailyBar], [{ close: 100 } as DailyBar]);

  it("is the 6-return stdev over the 100-return stdev", () => {
    const rets = [...Array.from({ length: 94 }, (_, i) => (i % 2 ? 0.02 : -0.02)), 0.001, -0.001, 0.001, -0.001, 0.001, -0.001];
    const long = Math.sqrt((94 * 0.02 ** 2 + 6 * 0.001 ** 2) / 99);
    const short = Math.sqrt((6 * 0.001 ** 2) / 5);
    expect(hvRatioAt(make(rets), 100)).toBeCloseTo(short / long, 9);
  });

  it("is null without 100 returns or with no volatility", () => {
    expect(hvRatioAt(make(Array(99).fill(0.01)), 99)).toBeNull();
    expect(hvRatioAt(make(Array(100).fill(0)), 100)).toBeNull();
  });
});

describe("23ae report", () => {
  const t = (i: number, population: string, e16?: FunnelTrade["e16"]) =>
    ({ arm: "stop", population, scanId: `202${1 + (i % 4)}-03-01`, netR: 1, controlNetR: 0, stopAtr: 2.5, path: { atrEntry: 2 }, e16 }) as unknown as FunnelTrade;
  const all = [
    ...Array.from({ length: 400 }, (_, i) => t(i, E16_BASE, { E16a: i < 10 ? true : null, E16b: null, E16e: true })),
    t(0, "e16_E16c"),
  ];

  it("splits the sets and prints the bar, nulls and the count of tries", () => {
    const { sets } = e16Sets(all);
    expect(E16_VARIANTS.map((v) => sets[v].length)).toEqual([10, 0, 1, 0, 400]);
    const md = e16Lines(all, dispersionRegime([], new Map()), { date: "d", commit: "c", from: "2021", to: "2025", symbols: 1, cuts: { mid: "2023-01-01", heldFrom: "2024-01-01" }, counts: newE16Counts() }).join("\n");
    expect(md).toContain("≥ 300 trades");
    expect(md).toContain("| E16e | yes | yes | yes | yes | yes | yes | yes | PASS |");
    expect(md).toContain("| E16b | no |");
    expect(md).toContain("| E16b | 400 | 400 |");
    expect(md).toContain("2.50 (above 2 ATR)");
    expect(md).toContain(`Count of tries: ${E16_TRIES}`);
  });

  it("prints the null stacks by year, and each row's years sum to its total", () => {
    const counts = newE16Counts();
    counts.E16c.nullByYear = { "2022": 3, "2023": 2 };
    counts.E16c.nullPeriods = 5;
    counts.E16c.firstStack = "2019-03-01";
    const md = e16Lines(all, dispersionRegime([], new Map()), { date: "d", commit: "c", from: "2021", to: "2025", symbols: 1, cuts: { mid: "2023-01-01", heldFrom: "2024-01-01" }, counts }).join("\n");
    expect(md).toContain("E16b / E16d can only take trades once 50 completed months exist; read them as a 2025-26 sample.");
    expect(md).toContain("| try | 2021 | 2022 | 2023 | 2024 | total |");
    // the 400 base trades: E16a is null on all but the first 10; by year 97 + 97 + 98 + 98 = 390
    expect(md).toContain("| E16a (weekly stack null) | 97 | 97 | 98 | 98 | 390 |");
    expect(md).toContain("| E16b (monthly stack null) | 100 | 100 | 100 | 100 | 400 |");
    expect(md).toContain("| E16c (inside weeks, stack null) | 0 | 3 | 2 | 0 | 5 |");
    expect(md).toContain("First session with both the weekly and the monthly stack non-null: 2019-03-01.");
  });

  it("the first session with both stacks needs 50 months of history", () => {
    const daily = trend(1500);
    const sess = new Set(daily.map((b) => barDateOf(b)!));
    const d = firstStackSession(daily, buildTf(daily, "w"), buildTf(daily, "m"), sess);
    expect(d).not.toBeNull();
    expect(d! >= "2019-03-01").toBe(true);
  });

  it("writes one log row per try", () => {
    expect(e16ExperimentRow("E16c", { number: 40, date: "d", commit: "c", reportPath: "p" })).toMatch(/^\| 40 \| d \| c \|.*Exploration E16c.*Tries: 5/);
  });
});

describe("23ae inside month and E16d (18 years of bars, enough for a monthly stack)", () => {
  const N = 4600;
  const long = trend(N);
  const months = buildTf(long, "m");
  const M = 205;
  const a = months.first[M];
  const z = months.last[M];
  const h = long[a - 1].close;
  const made = trend(N, (i) => {
    if (i >= a && i <= z) return { open: h, high: h + 0.5, low: h - 0.5, close: h, volume: 100_000 };
    if (i === z + 3) return { open: h, high: h + 2, low: h - 0.2, close: h + 1.5 };
    if (i > z && i < z + 3) return { open: h, high: h + 0.4, low: h - 0.4, close: h };
    return {};
  });
  const s = buildTf(made, "m");
  const all = new Set(made.map((b) => barDateOf(b)!));

  it("is flagged only once the month is complete", () => {
    const at = insideContext(made, s);
    expect(lastInsideAt(s, at, z)).toBe(false);
    expect(lastInsideAt(s, at, z + 1)).toBe(true);
  });

  it("triggers within 10 sessions of the month, stop under its low", () => {
    const inf = scanSymbol("AAA", made, all).info;
    const x = e16Signals("E16d", "AAA", made, inf, all).setups.find((y) => y.i > z && y.i <= z + 10)!;
    expect(x.i).toBe(z + 3);
    expect(x.type).toBe("e16d");
    expect(x.stop).toBeCloseTo(h - 0.5 - inf[x.i].fudge!, 9);
  });

  it("needs a bullish stack: the same shape in a downtrend is false", () => {
    const down = made.map((b) => ({ ...b, open: 2000 - b.open!, close: 2000 - b.close, high: 2000 - b.low, low: 2000 - b.high }));
    expect(insideContext(down, buildTf(down, "m"))(M)).toBe(false);
  });
});
