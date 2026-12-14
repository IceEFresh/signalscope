import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import {
  BreadthCounter, E15_SENTENCE, E15_TRIES, E15_VARIANTS, E15_MEDIAN_MIN, E15_MEDIAN_SESSIONS, aboveOwnMedian, dispersionRegime, e15ExperimentRow, e15Lines, e15Split,
  sectorDispersion, volatilityRegime, type E15Regimes,
} from "@/lib/eval/explore-e15";
import { walk } from "./fixtures/vault/vault-root";

const date = (b: DailyBar) => barDateOf(b)!;
const spy = walk(700, 3);
/** A copy of `bars` with every bar after index d changed. */
const changedAfter = (bars: DailyBar[], d: number) => bars.map((b, i) => (i > d ? { ...b, open: b.open == null ? b.open : b.open * 3, high: b.high * 5, low: b.low / 5, close: b.close * 2 } : b));
const withCloses = (closes: number[]) => spy.slice(0, closes.length).map((b, i) => ({ ...b, close: closes[i] }));

describe("23ab E15 median", () => {
  it("is above the median of the n values ending at it, strictly, and null with fewer than the minimum", () => {
    expect(aboveOwnMedian([1, 2, 3, 4, 2, 9], 3, 3)).toEqual([null, null, true, true, false, true]);
    expect(aboveOwnMedian([1, null, 3, 4, 5], 3, 3)).toEqual([null, null, null, null, true]);
    expect(aboveOwnMedian([5, 5, 5], 3, 3)).toEqual([null, null, false]);
  });
  it("runs over the available values when fewer than n exist, with at least the minimum", () => {
    expect(aboveOwnMedian([1, 2, 3, 0, 9], 4, 2)).toEqual([null, true, true, false, true]);
    expect(aboveOwnMedian([1, null, 3, 4, 5], 3, 2)).toEqual([null, null, true, true, true]);
  });
  it("defaults to 252 sessions with a minimum of 126: a value at the window start after a ~206-session warm-up, null at 125", () => {
    expect(E15_MEDIAN_SESSIONS).toBe(252);
    expect(E15_MEDIAN_MIN).toBe(126);
    const ramp = (k: number) => Array.from({ length: k }, (_, i) => i);
    expect(aboveOwnMedian(ramp(125)).at(-1)).toBeNull();
    expect(aboveOwnMedian(ramp(126)).at(-1)).toBe(true);
    expect(aboveOwnMedian(ramp(206)).at(-1)).toBe(true);
  });
});

describe("23ab E15a volatility", () => {
  const reg = volatilityRegime(spy);
  it("needs 126 ATR values: ATR starts at bar 14, so the first value is at bar 139", () => {
    expect(reg.get(date(spy[138]))).toBeNull();
    expect(reg.get(date(spy[139]))).not.toBeNull();
  });
  it("has a value at D with the ~206-session backfill warm-up", () => {
    expect(volatilityRegime(spy.slice(0, 207)).get(date(spy[206]))).not.toBeNull();
  });
  it("is true when the range expands", () => {
    const wide = spy.map((b, i) => (i > 400 ? { ...b, high: b.close * 1.2, low: b.close * 0.8 } : b));
    expect(volatilityRegime(wide).get(date(spy[420]))).toBe(true);
  });
  it("uses bars ≤ D only", () => {
    expect(volatilityRegime(changedAfter(spy, 500)).get(date(spy[500]))).toBe(reg.get(date(spy[500])));
  });
});

describe("23ab E15b sector dispersion", () => {
  const flat = withCloses(Array.from({ length: 700 }, () => 100));
  const up = withCloses(Array.from({ length: 700 }, (_, i) => (i >= 21 ? 110 : 100)));
  const xlc = flat.slice(300).map((b) => ({ ...b, close: 100 }));

  it("is the standard deviation of the 21-session returns", () => {
    const d = sectorDispersion(spy, new Map([["XLK", up], ["XLF", flat]]));
    expect(d[20]).toBeNull();
    expect(d[21]).toBeCloseTo(0.05, 9);
  });
  it("leaves XLC out until it has 21 sessions, then includes it", () => {
    const late = xlc.map((b, i) => ({ ...b, close: i >= 21 ? 130 : 100 }));
    const d = sectorDispersion(spy, new Map([["XLK", flat], ["XLF", flat], ["XLC", late]]));
    expect(d[100]).toBeCloseTo(0, 9);
    expect(d[320]).toBeCloseTo(0, 9);
    expect(d[321]).toBeGreaterThan(0.1);
  });
  it("is null when another sector ETF has no return at D", () => {
    expect(sectorDispersion(spy, new Map([["XLK", up], ["XLF", []]]))[100]).toBeNull();
  });
  it("needs 126 dispersion values and uses bars ≤ D only", () => {
    const etfs = (a: DailyBar[], b: DailyBar[]) => new Map([["XLK", a], ["XLF", b]]);
    const a = walk(700, 11), b = walk(700, 12);
    const reg = dispersionRegime(spy, etfs(a, b));
    expect(reg.get(date(spy[145]))).toBeNull();
    expect(reg.get(date(spy[146]))).not.toBeNull();
    expect(dispersionRegime(changedAfter(spy, 500), etfs(changedAfter(a, 500), changedAfter(b, 500))).get(date(spy[500]))).toBe(reg.get(date(spy[500])));
  });
});

describe("23ab E15c breadth", () => {
  const rising = withCloses(Array.from({ length: 60 }, (_, i) => 100 + i));
  const falling = withCloses(Array.from({ length: 60 }, (_, i) => 100 - i));
  const counter = (above: number, below: number, transform = (b: DailyBar[]) => b) => {
    const c = new BreadthCounter();
    for (let i = 0; i < above; i++) c.add(transform(rising));
    for (let i = 0; i < below; i++) c.add(transform(falling));
    return c;
  };
  const d = date(rising[55]);
  const at = (above: number, below: number) => counter(above, below).regime([d]).get(d);

  it("keeps 40% to 80% inclusive", () => {
    expect(at(80, 120)).toBe(true);
    expect(at(160, 40)).toBe(true);
    expect(at(79, 121)).toBe(false);
    expect(at(161, 39)).toBe(false);
  });
  it("is null under 200 symbols and before 50 bars", () => {
    expect(at(100, 99)).toBeNull();
    expect(counter(100, 100).share(date(rising[48]))).toBeNull();
    expect(counter(100, 100).share(date(rising[49]))).toBe(0.5);
  });
  it("uses bars ≤ D only", () => {
    expect(counter(100, 100, (b) => changedAfter(b, 55)).share(d)).toBe(counter(100, 100).share(d));
  });
});

const trade = (scanId: string, netR: number) => ({ scanId, netR, controlNetR: 0, arm: "stop", path: { atrEntry: 2 } }) as unknown as FunnelTrade;

describe("23ab E15 split and report", () => {
  const trades = [trade("2024-01-02", 1), trade("2024-06-03", -1), trade("2025-01-02", 4), trade("2025-06-02", 0.5)];
  const reg = new Map<string, boolean | null>([["2024-01-02", null], ["2024-06-03", false], ["2025-01-02", true]]);
  const regimes: E15Regimes = { E15a: reg, E15b: reg, E15c: reg };

  it("in plus out equals the base; a null or missing input is out and counted", () => {
    const s = e15Split(trades, reg);
    expect(s.in.map((t) => t.scanId)).toEqual(["2025-01-02"]);
    expect([...s.in, ...s.out]).toHaveLength(trades.length);
    expect(s.nulls.map((t) => t.scanId)).toEqual(["2024-01-02", "2025-06-02"]);
  });

  it("reports both sets, the bar table for the in sets, null counts, kept shares and the sentence", () => {
    const md = e15Lines(trades, regimes, { date: "2026-12-14", commit: "abc", from: "2024-01-02", to: "2025-06-02", symbols: 1, cuts: { mid: "2025-01-01", heldFrom: "2025-06-01" } }).join("\n");
    expect(md).toContain(E15_SENTENCE);
    expect(md).toContain("Count of tries: 3.");
    expect(md).toContain("Breadth membership (E15c) is the window-wide 23e research-universe list, not point-in-time membership");
    expect(md).toContain("with at least 126; below that the input is null");
    expect(md).toContain("| try | trades | in 2022 |");
    for (const v of E15_VARIANTS) {
      expect(md).toContain(`| ${v} in |`);
      expect(md).toContain(`| ${v} out |`);
      expect(md).toMatch(new RegExp(`\\| ${v} \\| (yes|no) \\|.*\\| fail \\|`));
    }
  });

  it("logs one row per try", () => {
    expect(E15_TRIES).toBe(3);
    expect(e15ExperimentRow("E15a", { number: 40, date: "d", commit: "c", reportPath: "r" })).toMatch(/^\| 40 \|.*Exploration E15a \| pending \|/);
  });
});
