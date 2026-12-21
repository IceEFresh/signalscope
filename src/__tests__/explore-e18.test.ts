import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import { buildTf } from "@/lib/eval/htf-features";
import {
  E18_CHRIS_QUOTE, E18_CHRIS_QUOTE_2, E18_CHRIS_QUOTE_3, E18_CHRIS_QUOTE_4, E18_CHRIS_QUOTE_5, E18_CHRIS_QUOTE_6, E18_CHRIS_QUOTE_7, E18_CFG, E18_CFG_LABEL, E18_SENS, E18_TRIES, E18_VARIANTS, OPEN_POS, biasOf, biasScore, biasSeries, htfMaAt, htfMaHistoryByYear, htfMaOf, htfMaPart,
  htfMaScore, maBucket, maScoreByDate, maScorePlain, maWeightedAt, monthSignAt, openPos, opensPosByDate, pointBias, pointHtfMa, pointScore, e18ExperimentRow, e18Lines, e18Spot, e18Tag, htfScore, htfThirdsAt, keeps, rollingThirdsAt,
  maScore, maSumAt, sectorBias, shortsFrom2022, spyBias, spyYearTable, tfSmaState,
  type BiasCfg, type BiasPoint, type BiasSeries, type E18Context, type E18Row, type E18Variant, type HtfMa,
} from "@/lib/eval/explore-e18";

const rep = (v: number, n: number) => Array.from({ length: n }, () => v);

/** Weekday bars from `start` (a Monday or not), one per session; open and close from `fn(i, date)`. */
function mk(start: string, n: number, fn: (i: number, date: string) => { open: number; close: number }): DailyBar[] {
  const out: DailyBar[] = [];
  const d = new Date(`${start}T15:00:00Z`);
  while (out.length < n) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) {
      const date = d.toISOString().slice(0, 10);
      const { open, close } = fn(out.length, date);
      out.push({ open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close, volume: 1e6, time: d.getTime() / 1000 });
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
const dateAt = (bars: readonly DailyBar[], i: number) => new Date(bars[i].time! * 1000).toISOString().slice(0, 10);

describe("23aj weighted MA score (weight = the longer period of each pair, total 720)", () => {
  it("all bullish: close > 20 > 50 > 200 gives +720 / 720 = +1 (unweighted +6 signs)", () => {
    const c = Array.from({ length: 250 }, (_, i) => 100 + i);
    expect(maWeightedAt(c, 249)).toBe(720);
    expect(maScore(720)).toBe(1);
    expect(maSumAt(c, 249)).toBe(6);
    expect(maScorePlain(6)).toBe(1);
  });
  it("all bearish: -1", () => {
    const c = Array.from({ length: 250 }, (_, i) => 400 - i);
    expect(maWeightedAt(c, 249)).toBe(-720);
    expect(maScore(-720)).toBe(-1);
    expect(maSumAt(c, 249)).toBe(-6);
  });
  it("worked example 1: close below the 20, above the 50 and 200, 20 > 50 > 200 gives (720 - 40) / 720 = 0.944", () => {
    const c = [...Array.from({ length: 249 }, (_, i) => 100 + i), 335];
    expect(maWeightedAt(c, 249)).toBe(680);
    expect(maScore(680)).toBeCloseTo(0.9444, 4);
    expect(maSumAt(c, 249)).toBe(4); // unweighted 4 / 6 = 0.667, the sensitivity row
  });
  it("worked example 2: close below the 20 and 50, above the 200, 20 > 50 > 200 gives (720 - 140) / 720 = 0.806", () => {
    const c = [...Array.from({ length: 249 }, (_, i) => 100 + i), 300];
    expect(maWeightedAt(c, 249)).toBe(580);
    expect(maScore(580)).toBeCloseTo(0.8056, 4);
  });
  it("mixed: close above all three, 20 above the 50, but 20 and 50 below the 200: 20 + 50 + 200 + 50 - 200 - 200 = -80", () => {
    const c = [...rep(200, 150), ...rep(100, 49), 200];
    expect(maWeightedAt(c, 199)).toBe(-80);
    expect(maSumAt(c, 199)).toBe(2);
  });
  it("equality counts 0: a flat series has score 0", () => {
    expect(maWeightedAt(rep(100, 250), 249)).toBe(0);
    expect(maSumAt(rep(100, 250), 249)).toBe(0);
  });
  it("fewer than 200 sessions gives null; exactly 200 is computable; later bars change nothing", () => {
    expect(maWeightedAt(Array.from({ length: 199 }, (_, i) => 100 + i), 198)).toBeNull();
    expect(maWeightedAt(Array.from({ length: 200 }, (_, i) => 100 + i), 199)).toBe(720);
    expect(maScore(null)).toBeNull();
    const c = Array.from({ length: 250 }, (_, i) => 100 + i);
    expect(maWeightedAt([...c, 1, 1, 1], 249)).toBe(maWeightedAt(c, 249));
  });
  it("maScoreByDate gives the weighted score at each bar's date", () => {
    const bars = mk("2020-01-06", 260, (i) => ({ open: 100 + i, close: 100 + i }));
    const m = maScoreByDate(bars);
    expect(m.get(dateAt(bars, 100))).toBeNull();
    expect(m.get(dateAt(bars, 259))).toBe(1);
  });
  it("buckets: >= 0.8, 0.5 to 0.8, < 0.5, n/a", () => {
    expect([maBucket(0.806), maBucket(0.8), maBucket(0.79), maBucket(0.5), maBucket(0.49), maBucket(-0.9), maBucket(null), maBucket(undefined)]).toEqual([
      "MA >= 0.8", "MA >= 0.8", "MA 0.5 to 0.8", "MA 0.5 to 0.8", "MA < 0.5", "MA < 0.5", "MA n/a", "MA n/a",
    ]);
  });
});

describe("23aj HTF score (2/3 month, 1/3 week)", () => {
  // 2021-12-27 is a Monday; the data starts there so the first period is not "before the window" for later dates.
  const OPEN = 100;
  const build = (closeAt: (date: string) => number, openAt: (date: string) => number = () => OPEN) => mk("2021-12-27", 60, (_, date) => ({ open: openAt(date), close: closeAt(date) }));
  const idx = (bars: DailyBar[], date: string) => bars.findIndex((_, i) => dateAt(bars, i) === date);
  // D = 2022-02-17 (Thursday): the month opened 2022-02-01, the week opened Monday 2022-02-14
  const D = "2022-02-17";
  it("each sign combination gives the thirds in the spec", () => {
    const at = (close: number, monthOpen: number, weekOpen: number) => {
      const bars = build(
        (d) => (d === D ? close : 100),
        (d) => (d === "2022-02-01" ? monthOpen : d === "2022-02-14" ? weekOpen : 100),
      );
      return htfThirdsAt(bars, idx(bars, D));
    };
    expect(at(110, 100, 100)).toBe(3);
    expect(at(110, 100, 120)).toBe(1); // above the month open, below the week open
    expect(at(90, 80, 100)).toBe(1);
    expect(at(90, 100, 80)).toBe(-1); // below the month open, above the week open
    expect(at(90, 100, 100)).toBe(-3);
    expect(at(100, 100, 100)).toBe(0);
    expect(htfScore(3)).toBe(1);
    expect(htfScore(1)).toBeCloseTo(1 / 3, 10);
    expect(htfScore(-1)).toBeCloseTo(-1 / 3, 10);
    expect(htfScore(null)).toBeNull();
  });
  it("first session of a month and of a week: the open is that day's own open", () => {
    // Tue 2022-02-01 opens a month (the week opened Mon 2022-01-31); Mon 2022-02-14 opens a week
    const bars = build(
      (d) => (d === "2022-02-01" ? 108 : d === "2022-02-14" ? 92 : 100),
      (d) => (d === "2022-01-31" ? 104 : d === "2022-02-01" ? 100 : d === "2022-02-14" ? 100 : 100),
    );
    expect(htfThirdsAt(bars, idx(bars, "2022-02-01"))).toBe(2 * 1 + 1 * Math.sign(108 - 104)); // month open 100, week open 104
    expect(htfThirdsAt(bars, idx(bars, "2022-02-14"))).toBe(2 * -1 + -1); // both opens are the day's own 100
  });
  it("weeks are Monday to Friday (a month start does not cut the week)", () => {
    // Mon 2022-01-31 .. Fri 2022-02-04 is one week: Feb 2's week open is Jan 31's open, not Feb 1's
    const bars = build(
      (d) => (d === "2022-02-02" ? 103 : 100),
      (d) => (d === "2022-01-31" ? 110 : d === "2022-02-01" ? 90 : 100),
    );
    expect(htfThirdsAt(bars, idx(bars, "2022-02-02"))).toBe(2 * Math.sign(103 - 90) + Math.sign(103 - 110));
  });
  it("null when the month or week open may start before the data", () => {
    const bars = build(() => 100);
    expect(htfThirdsAt(bars, 2)).toBeNull(); // Dec 29: the month began before the first bar
  });
});

describe("23aj HTF MA score (weighted pairs of close, SMA10, SMA20, SMA50 on completed weeks and months)", () => {
  const up = (n: number) => Array.from({ length: n }, (_, i) => 100 + i);
  const down = (n: number) => Array.from({ length: n }, (_, i) => 1000 - i);
  it("all bullish = +1 and all bearish = -1 with 50 completed periods (weights 10, 20, 50, 20, 50, 50; total 200)", () => {
    expect(htfMaOf(up(60), 59)).toEqual({ w: 200, tot: 200, fb: false });
    expect(htfMaOf(down(60), 59)).toEqual({ w: -200, tot: 200, fb: false });
    expect(htfMaPart(htfMaOf(up(60), 59))).toBe(1);
    expect(htfMaPart(htfMaOf(down(60), 59))).toBe(-1);
  });
  it("mixed: close above the 10 and 20, below the 50; 10 above the 20, both below the 50: 10 + 20 - 50 + 20 - 50 - 50 = -100", () => {
    const c = [...rep(300, 30), ...rep(100, 19), 200];
    expect(htfMaOf(c, 49)).toEqual({ w: -100, tot: 200, fb: false });
    expect(htfMaPart(htfMaOf(c, 49))).toBe(-0.5);
  });
  it("equality counts 0", () => {
    expect(htfMaOf(rep(100, 60), 59)).toEqual({ w: 0, tot: 200, fb: false });
  });
  it("20 to 49 completed periods fall back to the 10/20 pair (10, 20, 20; total 50); under 20 is null, never 0", () => {
    expect(htfMaOf(up(49), 48)).toEqual({ w: 50, tot: 50, fb: true });
    expect(htfMaOf(down(30), 29)).toEqual({ w: -50, tot: 50, fb: true });
    expect(htfMaOf(up(20), 19)).toEqual({ w: 50, tot: 50, fb: true });
    expect(htfMaOf(up(19), 18)).toBeNull();
    expect(htfMaOf([], -1)).toBeNull();
    expect(htfMaOf(up(50), 49)?.fb).toBe(false);
    // the fallback part: close above the 10 and 20 but the 10 below the 20 = 10 + 20 - 20
    expect(htfMaOf([...rep(100, 10), ...rep(300, 9), 50, 120], 20)).toMatchObject({ fb: true });
  });
  it("2/3 monthly + 1/3 weekly; null when either is null", () => {
    const mo: HtfMa = { w: 200, tot: 200, fb: false };
    const wk: HtfMa = { w: -200, tot: 200, fb: false };
    expect(htfMaScore(mo, wk)).toBeCloseTo(1 / 3, 10);
    expect(htfMaScore(mo, { w: 25, tot: 50, fb: true })).toBeCloseTo((2 / 3) * 1 + (1 / 3) * 0.5, 10);
    expect(htfMaScore(null, wk)).toBeNull();
    expect(htfMaScore(mo, null)).toBeNull();
    expect(htfMaPart(null)).toBeNull();
  });
  it("uses completed calendar periods only, and the fallback by history length", () => {
    const rising = mk("2016-01-04", 1300, (i) => ({ open: 100 + i, close: 100 + i }));
    const closes = rising.map((b) => b.close);
    const wk = buildTf(rising, "w", { calendarWeeks: true });
    const mo = buildTf(rising, "m");
    const wc = wk.bars.map((b) => b.close);
    const mc = mo.bars.map((b) => b.close);
    expect(htfMaAt(mo, mc, 1299)).toEqual({ w: 200, tot: 200, fb: false }); // about 59 completed months
    expect(htfMaAt(mo, mc, 600)).toMatchObject({ w: 50, fb: true }); // about 28 months: the 10/20 pair
    expect(htfMaAt(mo, mc, 300)).toBeNull(); // about 14 months
    expect(htfMaAt(wk, wc, 300)).toMatchObject({ fb: false }); // about 60 weeks
    expect(htfMaAt(wk, wc, 100)).toMatchObject({ fb: true }); // about 20 weeks
    expect(htfMaAt(wk, wc, 20)).toBeNull();
    // the current week's and month's closes change nothing
    const i = 800;
    const changed = rising.map((b, k) => (k >= i ? { ...b, close: b.close * 0.1 } : b));
    const cw = buildTf(changed, "w", { calendarWeeks: true });
    const cm = buildTf(changed, "m");
    expect(htfMaAt(cw, cw.bars.map((b) => b.close), i)).toEqual(htfMaAt(wk, wc, i));
    expect(htfMaAt(cm, cm.bars.map((b) => b.close), i)).toEqual(htfMaAt(mo, mc, i));
    expect(closes.length).toBe(1300);
  });
});

describe("23aj bias score: three parts (daily MA + HTF MA + opens) / 3", () => {
  it("1 / 1 / 3 thirds gives 1; -1 / -1 / -3 gives -1; any missing part is null, never 0", () => {
    expect(biasScore(1, 1, 3)).toBeCloseTo(1, 10);
    expect(biasScore(-1, -1, -3)).toBeCloseTo(-1, 10);
    expect(biasScore(null, 1, 3)).toBeNull();
    expect(biasScore(1, null, 3)).toBeNull();
    expect(biasScore(1, 1, null)).toBeNull();
  });
  it("worked example 1: daily 0.944, HTF MA 1.0, opens -0.333 gives 0.537 (UP)", () => {
    const s = biasScore(680 / 720, 1, -1);
    expect(s).toBeCloseTo(0.537, 3);
    expect(biasOf(s)).toBe("UP");
  });
  it("worked example 2: the same with opens -1 gives 0.315 (CHOP)", () => {
    const s = biasScore(680 / 720, 1, -3);
    expect(s).toBeCloseTo(0.315, 3);
    expect(biasOf(s)).toBe("CHOP");
  });
  it("boundary at 0.5 for the three-part blend (UP at +0.5, DOWN at -0.5, CHOP just inside)", () => {
    expect(biasScore(0.5, 1, 0)).toBeCloseTo(0.5, 10);
    expect(biasOf(biasScore(0.5, 1, 0))).toBe("UP");
    expect(biasOf(biasScore(0.49, 1, 0))).toBe("CHOP");
    expect(biasOf(biasScore(-0.5, -1, 0))).toBe("DOWN");
    expect(biasOf(biasScore(-0.49, -1, 0))).toBe("CHOP");
    expect(biasOf(biasScore(0.5, 0.5, 1.5))).toBe("UP"); // (0.5 + 0.5 + 0.5) / 3
  });
  it("the two-part sensitivity blends do not need the HTF MA: 2/3 + 1/3 gives 0.52 (UP) and 1/2 + 1/2 gives 0.31 (CHOP) on the old example", () => {
    const two = E18_SENS.find((x) => x.label.startsWith("2/3"))!.cfg;
    const half = E18_SENS.find((x) => x.label.startsWith("1/2 daily"))!.cfg;
    expect(biasScore(680 / 720, null, -1, two)).toBeCloseTo(0.5185, 4);
    expect(biasOf(biasScore(680 / 720, null, -1, two))).toBe("UP");
    expect(biasScore(680 / 720, null, -1, half)).toBeCloseTo(0.3056, 4);
    expect(biasOf(biasScore(680 / 720, null, -1, half))).toBe("CHOP");
    expect(biasScore(null, 1, 3, two)).toBeNull(); // the daily MA is still needed
  });
  it("direct thresholds: inclusive at +-0.5; 0.33 and 0.67 move the boundary", () => {
    expect(biasOf(0.5)).toBe("UP");
    expect(biasOf(-0.5)).toBe("DOWN");
    expect(biasOf(0)).toBe("CHOP");
    expect(biasOf(null)).toBeNull();
    expect(biasOf(0.34, 0.33)).toBe("UP");
    expect(biasOf(0.32, 0.33)).toBe("CHOP");
    expect(biasOf(0.66, 0.67)).toBe("CHOP");
    expect(biasOf(-0.68, 0.67)).toBe("DOWN");
  });
});

describe("23aj rolling opens (sensitivity row) and the monthly-flow sign", () => {
  const bars = (closeAt30: number) => mk("2022-01-03", 60, (i) => ({ open: 100 + i, close: i === 30 ? closeAt30 : 100 + i }));
  it("open[19] stands for the month open and open[4] for the week open: bars 11 and 26 when D is bar 30", () => {
    expect(rollingThirdsAt(bars(140), 30)).toBe(3); // opens 111 and 126
    expect(rollingThirdsAt(bars(120), 30)).toBe(2 * 1 + -1); // above 111, below 126
    expect(rollingThirdsAt(bars(115), 30)).toBe(2 * 1 + -1);
    expect(rollingThirdsAt(bars(100), 30)).toBe(-3);
    expect(rollingThirdsAt(bars(126), 30)).toBe(2 * 1 + 0); // equal to the week open counts 0
  });
  it("null with fewer than 20 bars", () => {
    expect(rollingThirdsAt(bars(140), 18)).toBeNull();
    expect(rollingThirdsAt(bars(140), 19)).not.toBeNull();
  });
  it("the rolling cfg scores the rolling opens, the default the calendar opens", () => {
    const p: BiasPoint = { ...pt(0.9), htf: 3, htfRoll: -3 };
    const roll = E18_SENS.find((x) => x.label.startsWith("rolling"))!.cfg;
    expect(pointScore(p)).toBeCloseTo((0.9 + 0.9 + 1) / 3, 10);
    expect(pointScore(p, roll)).toBeCloseTo((0.9 + 0.9 - 1) / 3, 10);
    expect(pointScore({ ...p, htfRoll: null }, roll)).toBeNull();
  });
  it("monthSignAt: close against the calendar month open", () => {
    const b = mk("2021-12-27", 60, (_, d) => ({ open: d === "2022-02-01" ? 100 : 100, close: d === "2022-02-17" ? 120 : d === "2022-02-18" ? 80 : 100 }));
    const at = (date: string) => b.findIndex((_, i) => dateAt(b, i) === date);
    expect(monthSignAt(b, at("2022-02-17"))).toBe(1);
    expect(monthSignAt(b, at("2022-02-18"))).toBe(-1);
    expect(monthSignAt(b, 2)).toBeNull(); // the month began before the data
  });
});

describe("23aj monthly-flow gate (sensitivity row)", () => {
  const gate = E18_SENS.find((x) => x.label.startsWith("monthly-flow"))!.cfg;
  it("UP needs close above the month open and DOWN needs it below; a gated-out UP or DOWN reads CHOP", () => {
    expect(pointBias(pt(0.8, { mSign: 1 }))).toBe("UP");
    expect(pointBias(pt(0.8, { mSign: -1 }))).toBe("UP"); // the tries do not gate
    expect(pointBias(pt(0.8, { mSign: 1 }), gate)).toBe("UP");
    expect(pointBias(pt(0.8, { mSign: -1 }), gate)).toBe("CHOP");
    expect(pointBias(pt(0.8, { mSign: 0 }), gate)).toBe("CHOP");
    expect(pointBias(pt(0.8, { mSign: null }), gate)).toBe("CHOP");
    expect(pointBias(pt(-0.8, { mSign: -1 }), gate)).toBe("DOWN");
    expect(pointBias(pt(-0.8, { mSign: 1 }), gate)).toBe("CHOP");
    expect(pointBias(pt(0.1, { mSign: 1 }), gate)).toBe("CHOP");
    expect(pointBias(pt(null), gate)).toBeNull();
  });
  it("applies to SPY in E18a and to the sector in E18b", () => {
    const c: E18Context = { spy: ser({ [D]: pt(0.8, { mSign: -1 }) }), sectors: new Map([["XLV", ser({ [D]: pt(0.8, { mSign: 1 }) })]]) };
    const g = e18Tag({ t: trade({ scanId: D, dir: 1 }), sectorEtf: "XLV" }, c);
    expect(keeps("E18a", 1, g)).toBe(true);
    expect(keeps("E18a", 1, g, gate)).toBe(false); // SPY closes below its month open
    const c2: E18Context = { spy: ser({ [D]: pt(0.8, { mSign: 1 }) }), sectors: new Map([["XLV", ser({ [D]: pt(0.8, { mSign: -1 }) })]]) };
    const g2 = e18Tag({ t: trade({ scanId: D, dir: 1 }), sectorEtf: "XLV" }, c2);
    expect(keeps("E18a", 1, g2, gate)).toBe(true);
    expect(keeps("E18b", 1, g2)).toBe(true);
    expect(keeps("E18b", 1, g2, gate)).toBe(false); // the sector closes below its month open
  });
});

describe("23aj stock position against the opens (Table 7)", () => {
  it("four positions, equality and missing opens", () => {
    expect(openPos(110, 100, 100)).toBe("above both opens");
    expect(openPos(110, 100, 120)).toBe("above month, below week");
    expect(openPos(110, 120, 100)).toBe("below month, above week");
    expect(openPos(90, 100, 100)).toBe("below both opens");
    expect(openPos(100, 100, 90)).toBe("at an open (equal)");
    expect(openPos(100, null, 90)).toBe("n/a");
    expect(openPos(100, 90, null)).toBe("n/a");
    expect(OPEN_POS).toHaveLength(6);
  });
  it("opensPosByDate gives the calendar and the rolling position at each date", () => {
    // D = 2022-02-17: month open 2022-02-01, week open Monday 2022-02-14; the rolling opens are bars D-19 and D-4 (both 100)
    const b = mk("2021-12-27", 60, (_, d) => ({ open: d === "2022-02-01" ? 100 : d === "2022-02-14" ? 120 : 100, close: d === "2022-02-17" ? 110 : 100 }));
    const m = opensPosByDate(b);
    expect(m.get("2022-02-17")).toEqual({ cal: "above month, below week", roll: "above both opens" });
    expect(m.get("2021-12-29")?.cal).toBe("n/a"); // the month began before the data
  });
});

describe("23aj weekly and monthly SMA20 / SMA50 state", () => {
  // 1,100 weekday sessions from 2016-01-04 is about 52 months and 220 weeks
  const rising = mk("2016-01-04", 1100, (i) => ({ open: 100 + i, close: 100 + i }));
  const falling = mk("2016-01-04", 1100, (i) => ({ open: 2000 - i, close: 2000 - i }));
  const flat = mk("2016-01-04", 1100, () => ({ open: 100, close: 100 }));
  const wk = (b: DailyBar[]) => buildTf(b, "w", { calendarWeeks: true });
  const mo = (b: DailyBar[]) => buildTf(b, "m");
  it("above in a rising series, below in a falling one, equal when flat", () => {
    expect(tfSmaState(wk(rising), 1099)).toBe("above");
    expect(tfSmaState(mo(rising), 1099)).toBe("above");
    expect(tfSmaState(wk(falling), 1099)).toBe("below");
    expect(tfSmaState(mo(falling), 1099)).toBe("below");
    expect(tfSmaState(wk(flat), 1099)).toBe("equal");
  });
  it("null with fewer than 50 completed periods", () => {
    expect(tfSmaState(wk(rising), 100)).toBeNull(); // about 20 weeks
    expect(tfSmaState(mo(rising), 600)).toBeNull(); // about 28 months
    expect(tfSmaState(wk(rising), 5)).toBeNull();
  });
  it("uses completed periods only: the current week's and month's closes change nothing", () => {
    const i = 800;
    const changed = rising.map((b, k) => (k >= i ? { ...b, close: b.close * 0.2 } : b));
    expect(tfSmaState(wk(changed), i)).toBe(tfSmaState(wk(rising), i));
    expect(tfSmaState(mo(changed), i)).toBe(tfSmaState(mo(rising), i));
  });
});

describe("23aj bias series (bars <= D only)", () => {
  const bars = mk("2020-01-06", 800, (i) => ({ open: 100 + i * 0.5, close: 100.4 + i * 0.5 }));
  const s = biasSeries(bars);
  const sensMa = E18_SENS.find((x) => x.label.startsWith("2/3"))!.cfg;
  it("no score before 200 sessions, a score once 20 completed months exist", () => {
    expect(pointScore(s.points.get(dateAt(bars, 198)))).toBeNull();
    expect(pointScore(s.points.get(dateAt(bars, 700)))).not.toBeNull();
  });
  it("under 20 completed months the HTF MA is null, so the tries have no score, while the sensitivity blend without it does", () => {
    const p = s.points.get(dateAt(bars, 300))!;
    expect(p.moMa).toBeNull();
    expect(pointHtfMa(p)).toBeNull();
    expect(pointScore(p)).toBeNull();
    expect(pointScore(p, sensMa)).not.toBeNull();
  });
  it("a steady uptrend scores UP; the monthly part is on the 10/20 fallback and the weekly is the full stack", () => {
    const p = s.points.get(dateAt(bars, 799))!;
    expect(p.maSum).toBe(6);
    expect(p.maW).toBe(720);
    expect(p.moMa?.fb).toBe(true);
    expect(p.wkMa?.fb).toBe(false);
    expect(pointHtfMa(p)).toBe(1);
    expect(p.mSign).toBe(1);
    expect(biasOf(pointScore(p))).toBe("UP");
    expect(p.wk).toBe("above");
  });
  it("bars after D change nothing at D", () => {
    const changed = bars.map((b, i) => (i > 700 ? { ...b, open: (b.open ?? b.close) * 0.1, close: b.close * 0.1 } : b));
    const a = s.points.get(dateAt(bars, 700));
    const b = biasSeries(changed).points.get(dateAt(bars, 700));
    expect(b).toEqual(a);
  });
});

/** A point whose default bias score is `score`: the daily MA, the HTF MA and the opens score all equal it. */
const hm = (x: number): HtfMa => ({ w: x * 200, tot: 200, fb: false });
function pt(score: number | null, extra: Partial<BiasPoint> = {}): BiasPoint {
  const n = score == null;
  return { maSum: null, maW: n ? null : score * 720, htf: n ? null : score * 3, htfRoll: n ? null : score * 3, mSign: n ? null : Math.sign(score), wkMa: n ? null : hm(score), moMa: n ? null : hm(score), wk: null, mo: null, ...extra };
}
const ser = (m: Record<string, BiasPoint>): BiasSeries => ({ points: new Map(Object.entries(m)) });
const trade = (o: Partial<FunnelTrade> & { scanId: string; dir: 1 | -1 }): FunnelTrade =>
  ({ arm: "stop", type: "inside", symbol: "HUM", population: "p3k3_all", netR: 1, controlNetR: 0, path: { atrEntry: 2 }, htf: { d_sr_res_atr: 3, d_sr_sup_atr: 3 }, ...o }) as unknown as FunnelTrade;
const D = "2022-02-28";
const ctx = (spy: number | null, xlv: number | null): E18Context => ({ spy: ser({ [D]: pt(spy) }), sectors: new Map([["XLV", ser({ [D]: pt(xlv) })]]) });
const tag = (dir: 1 | -1, spy: number | null, sec: number | null, sectorEtf: string | null = "XLV", htf?: FunnelTrade["htf"]) =>
  e18Tag({ t: trade({ scanId: D, dir, ...(htf ? { htf } : {}) }), sectorEtf }, ctx(spy, sec));
const kept = (dir: 1 | -1, g: ReturnType<typeof tag>, cfg?: BiasCfg) => E18_VARIANTS.filter((v) => keeps(v, dir, g, cfg));

describe("23aj E18a: market only", () => {
  it("longs only when SPY is UP, shorts only when SPY is DOWN, nothing in CHOP", () => {
    expect(kept(1, tag(1, 0.8, 0))).toEqual(["E18a"]);
    expect(kept(-1, tag(-1, -0.8, 0))).toEqual(["E18a"]);
    expect(kept(1, tag(1, 0.2, 0.8))).toEqual([]);
    expect(kept(-1, tag(-1, -0.2, -0.8))).toEqual([]);
  });
  it("no shorts in an obvious bull market and no longs in a bear market", () => {
    expect(kept(-1, tag(-1, 0.9, -0.9))).toEqual([]);
    expect(kept(1, tag(1, -0.9, 0.9))).toEqual([]);
  });
  it("no SPY score: no trade", () => {
    expect(kept(1, tag(1, null, 0.9))).toEqual([]);
  });
  it("the boundary is inclusive at +-0.5", () => {
    expect(keeps("E18a", 1, tag(1, 0.5, null))).toBe(true);
    expect(keeps("E18a", -1, tag(-1, -0.5, null))).toBe(true);
    expect(keeps("E18a", 1, tag(1, 0.49, null))).toBe(false);
  });
});

describe("23aj E18b: market and sector", () => {
  it("needs the sector in the same bias as the trade direction", () => {
    expect(kept(1, tag(1, 0.8, 0.6))).toEqual(["E18a", "E18b", "E18c"]);
    expect(kept(-1, tag(-1, -0.8, -0.6))).toEqual(["E18a", "E18b", "E18c"]);
  });
  it("sector CHOP, opposite or without a score is no trade for E18b", () => {
    expect(kept(1, tag(1, 0.8, 0.1))).toEqual(["E18a"]);
    expect(kept(1, tag(1, 0.8, -0.6))).toEqual(["E18a"]);
    expect(kept(1, tag(1, 0.8, null))).toEqual(["E18a"]);
  });
  it("a stock with no sector profile is its own state, not a silent drop", () => {
    const g = tag(1, 0.8, 0.8, null);
    expect(g.sector).toBe("no-sector");
    expect(sectorBias(g)).toBe("no-sector");
    expect(kept(1, g)).toEqual(["E18a"]);
  });
  it("a sector ETF without bars in the run is no-sector too", () => {
    const g = e18Tag({ t: trade({ scanId: D, dir: 1 }), sectorEtf: "XLK" }, ctx(0.8, 0.8));
    expect(g.sector).toBe("no-sector");
  });
  it("a sector with a series but no bar on D has no bias (n/a), not no-sector", () => {
    const c: E18Context = { spy: ser({ [D]: pt(0.8) }), sectors: new Map([["XLV", ser({})]]) };
    const g = e18Tag({ t: trade({ scanId: D, dir: 1 }), sectorEtf: "XLV" }, c);
    expect(g.sector).toBeNull();
    expect(sectorBias(g)).toBeNull();
  });
});

describe("23aj E18c: room to the nearest level", () => {
  it("skips a long with d_sr_res_atr < 1.0, keeps exactly 1.0 and open air", () => {
    expect(keeps("E18c", 1, tag(1, 0.8, 0.8, "XLV", { d_sr_res_atr: 0.99, d_sr_sup_atr: 5 } as never))).toBe(false);
    expect(keeps("E18c", 1, tag(1, 0.8, 0.8, "XLV", { d_sr_res_atr: 1.0, d_sr_sup_atr: 0 } as never))).toBe(true);
    expect(keeps("E18c", 1, tag(1, 0.8, 0.8, "XLV", { d_sr_res_atr: null, d_sr_sup_atr: 0 } as never))).toBe(true);
  });
  it("skips a short with d_sr_sup_atr < 1.0 and reads the support side for shorts", () => {
    expect(keeps("E18c", -1, tag(-1, -0.8, -0.8, "XLV", { d_sr_res_atr: 0, d_sr_sup_atr: 0.5 } as never))).toBe(false);
    expect(keeps("E18c", -1, tag(-1, -0.8, -0.8, "XLV", { d_sr_res_atr: 0, d_sr_sup_atr: 2 } as never))).toBe(true);
  });
  it("a trade with no HTF row is no trade, tagged null", () => {
    const g = e18Tag({ t: { ...trade({ scanId: D, dir: 1 }), htf: undefined } as FunnelTrade, sectorEtf: "XLV" }, ctx(0.8, 0.8));
    expect(g.room).toBeNull();
    expect(keeps("E18c", 1, g)).toBe(false);
    expect(keeps("E18b", 1, g)).toBe(true);
  });
  it("needs E18b first: no sector, no E18c", () => {
    expect(keeps("E18c", 1, tag(1, 0.8, 0.8, null))).toBe(false);
  });
});

describe("23aj sensitivity configs (rows, not tries)", () => {
  const th = (t: number): BiasCfg => ({ ...E18_CFG, th: t });
  it("0.33 admits a 0.4 score that 0.5 calls CHOP; 0.67 rejects a 0.6 that 0.5 calls UP", () => {
    expect(spyBias(tag(1, 0.4, null))).toBe("CHOP");
    expect(spyBias(tag(1, 0.4, null), th(0.33))).toBe("UP");
    expect(spyBias(tag(1, 0.6, null), th(0.67))).toBe("CHOP");
    expect(keeps("E18a", 1, tag(1, 0.4, null), th(0.33))).toBe(true);
    expect(keeps("E18a", 1, tag(1, 0.4, null))).toBe(false);
    expect(keeps("E18a", 1, tag(1, 0.6, null), th(0.67))).toBe(false);
  });
  it("the HTF MA moves the bias: the worked example is UP at 0.537 with it, and CHOP at 0.315 when the opens are -1", () => {
    const g = { spy: pt(null, { maSum: 4, maW: 680, htf: -1, htfRoll: -1, mSign: 1, wkMa: hm(1), moMa: hm(1) }), sector: "no-sector" as const, room: null };
    expect(pointScore(g.spy)).toBeCloseTo(0.537, 3);
    expect(spyBias(g)).toBe("UP");
    expect(spyBias({ spy: { ...g.spy, htf: -3 } })).toBe("CHOP");
  });
  it("without the HTF MA the old blends apply (2/3 + 1/3 UP, 1/2 + 1/2 CHOP); the unweighted MA score is its own row", () => {
    const g = { spy: pt(null, { maSum: 4, maW: 680, htf: -1, htfRoll: -1, mSign: 1, wkMa: null, moMa: null }), sector: "no-sector" as const, room: null };
    const two = E18_SENS.find((x) => x.label.startsWith("2/3"))!.cfg;
    const half = E18_SENS.find((x) => x.label.startsWith("1/2 daily"))!.cfg;
    expect(spyBias(g)).toBeNull(); // the tries need the HTF MA
    expect(spyBias(g, two)).toBe("UP"); // 0.52
    expect(spyBias(g, half)).toBe("CHOP"); // 0.31
    const un = { ...E18_CFG, weighted: false, wHtfMa: 0, wMa: 2 / 3, wOpens: 1 / 3 };
    expect(pointScore(g.spy, un)).toBeCloseTo((2 / 3) * (4 / 6) + (1 / 3) * (-1 / 3), 10); // 0.333
    expect(spyBias(g, un)).toBe("CHOP");
  });
  it("every sensitivity row has a distinct label and keeps the three-part weights summing to 1", () => {
    expect(new Set(E18_SENS.map((x) => x.label)).size).toBe(E18_SENS.length);
    for (const { cfg } of [{ cfg: E18_CFG }, ...E18_SENS]) expect(cfg.wMa + cfg.wHtfMa + cfg.wOpens).toBeCloseTo(1, 10);
  });
});

describe("23aj SPY sessions and whipsaw", () => {
  it("counts sessions per bias and changes by year, ignoring n/a gaps", () => {
    const spy = ser({
      "2022-01-03": pt(0.9), "2022-01-04": pt(0.9), "2022-01-05": pt(-0.9), "2022-01-06": pt(null), "2022-01-07": pt(-0.9), "2022-01-10": pt(0.9), "2022-01-11": pt(0), "2023-01-03": pt(0.9),
    });
    const t = spyYearTable(spy, [...spy.points.keys()]);
    expect(t[0]).toMatchObject({ year: "2022", changes: 3, counts: { UP: 3, DOWN: 2, CHOP: 1, "n/a": 1 } });
    expect(t[1]).toMatchObject({ year: "2023", changes: 1 }); // CHOP in 2022 to UP in 2023 carries across the year
  });
});

describe("23aj report", () => {
  const dates = ["2021-03-01", "2022-02-28", "2022-06-01", "2023-03-01"];
  const spy = ser(Object.fromEntries(dates.map((d) => [d, pt(-0.8, { wk: "below", mo: null })])));
  const fbDates = ser({ "2021-03-01": pt(-0.8, { moMa: { w: -50, tot: 50, fb: true } }), "2022-02-28": pt(-0.8, { moMa: null, wkMa: { w: -50, tot: 50, fb: true } }) });
  const xlv = ser(Object.fromEntries(dates.map((d) => [d, pt(-0.7, { wk: "below", mo: "below" })])));
  const c: E18Context = { spy, sectors: new Map([["XLV", xlv]]) };
  const rows: E18Row[] = [
    { t: trade({ scanId: "2022-02-28", dir: -1, netR: 2, controlNetR: 0.5 }), sectorEtf: "XLV" },
    { t: trade({ scanId: "2022-06-01", dir: -1, netR: 1, controlNetR: 0, type: "butn" }), sectorEtf: null },
    { t: trade({ scanId: "2023-03-01", dir: 1, netR: -1, controlNetR: 0, type: "butn" }), sectorEtf: "XLV", stockMa: 0.85, stockPos: { cal: "above month, below week", roll: "below both opens" } },
    { t: trade({ scanId: "2021-03-01", dir: -1, netR: 1, controlNetR: 0, path: { atrEntry: 1.2 } as never }), sectorEtf: "XLV" },
  ];
  const lines = e18Lines(rows, c, { date: "2026-12-21", commit: "abc1234", from: "2021-03-01", to: "2023-03-01", symbols: 4, sessions: dates, cuts: { mid: "2022-06-01", heldFrom: "2023-01-01" }, spot: e18Spot(rows, c, { symbol: "HUM", date: D, etf: "XLV" }) });
  const text = lines.join("\n");
  const row = (name: string) => lines.find((l) => l.startsWith(`| ${name} |`))!.split("|").map((x) => x.trim());
  it("quotes Chris (every version), lists the three tries and the tables, with the no-sector row", () => {
    for (const q of [E18_CHRIS_QUOTE, E18_CHRIS_QUOTE_2, E18_CHRIS_QUOTE_3, E18_CHRIS_QUOTE_4, E18_CHRIS_QUOTE_5, E18_CHRIS_QUOTE_6, E18_CHRIS_QUOTE_7]) expect(text).toContain(q);
    for (const v of E18_VARIANTS) expect(text).toContain(`**${v}:**`);
    for (const h of ["Table 1a", "Table 1b", "Table 2a", "Table 2b", "Table 3", "Table 4", "Table 6", "Table 7a", "Table 7b", "Table 8", "HTF MA score", "Opens score", "Promotion bar", "Short side and 2022", "Spot check", "Sensitivity", "MA score"]) expect(text).toContain(h);
    expect(text).toContain("| no-sector | short |");
    expect(text).toContain(`Count of tries: ${E18_TRIES}.`);
  });
  it("leaves the ATR14 < $1.50 split out of every set", () => {
    expect(row("base (no filter)")[2]).toBe("3");
  });
  it("filters: E18a keeps the two DOWN shorts, E18b drops the no-sector one, E18c keeps the one with room", () => {
    expect(row("E18a")[2]).toBe("2");
    expect(row("E18b")[2]).toBe("1");
    expect(row("E18c")[2]).toBe("1");
  });
  it("sensitivity rows for every try: thresholds, the two-part blends, the unweighted MA score, rolling opens and the monthly-flow gate", () => {
    for (const v of E18_VARIANTS) for (const l of [E18_CFG_LABEL, ...E18_SENS.map((x) => x.label)]) expect(text).toContain(`| ${v} | ${l}`);
  });
  it("table 6 shows BUTN longs by SPY bias and the stock's MA bucket", () => {
    expect(text).toContain("| butn | DOWN | MA >= 0.8 | 1 |");
    expect(text).not.toContain("| butn | DOWN | MA < 0.5 |");
  });
  it("table 7 shows BUTN longs by their position against the opens, overall and by SPY bias, calendar then rolling", () => {
    expect(text).toContain("| butn | above month, below week | all | 1 |");
    expect(text).toContain("| butn | above month, below week | DOWN | 1 |");
    expect(text).toContain("| butn | below both opens | all | 1 |");
    expect(text).not.toContain("| butn | above both opens |");
  });
  it("table 8 counts the sessions by the HTF MA history used, by year", () => {
    expect(text).toContain("| 2022 | 2 | 2 | 0 | 0 | 0 | 0 | 2 | 2 | 0 | 0 | 0 | 0 |");
    const h = htfMaHistoryByYear({ spy: fbDates, sectors: new Map() }, ["2021-03-01", "2022-02-28", "2022-06-01"]);
    expect(h[0]).toMatchObject({ year: "2021", spy: { n: 1, moFull: 0, moFb: 1, moNa: 0, wkFb: 0, wkNa: 0 }, sec: { n: 0 } });
    expect(h[1]).toMatchObject({ year: "2022", spy: { n: 2, moFull: 0, moFb: 0, moNa: 2, wkFb: 1, wkNa: 1 } }); // 2022-06-01 has no bar: n/a
  });
  it("weekly and monthly 20/50 tables carry the n/a (< 50 periods) row", () => {
    expect(text).toContain("n/a (< 50 periods)");
    expect(text).toContain("| below | n/a (< 50 periods) | short |");
  });
  it("shows the spot check with SPY and sector scores and bias", () => {
    expect(text).toContain(`${D}: SPY: MA score`);
    expect(text).toContain("bias DOWN");
    expect(text).toContain("HUM inside short triggered 2022-02-28");
    expect(e18Spot(rows, c, { symbol: "HUM", date: "2020-01-01", etf: "XLV" }).join(" ")).toContain("no trade in this run");
  });
  it("flags shorts whose R is mostly from 2022", () => {
    const sh = shortsFrom2022(rows.filter((r) => r.t.path && (r.t.path as { atrEntry: number }).atrEntry >= 1.5).map((r) => ({ row: r })));
    expect(sh).toMatchObject({ total: 3, in2022: 3, flag: true });
    expect(text).toContain("SHORT R MOSTLY FROM 2022");
    expect(shortsFrom2022([{ row: { t: trade({ scanId: "2022-02-28", dir: -1, netR: -1 }), sectorEtf: null } }]).flag).toBe(false);
  });
  it("logs one pre-run row per try, count of tries 3", () => {
    expect(E18_TRIES).toBe(3);
    for (const v of E18_VARIANTS as readonly E18Variant[]) {
      const r = e18ExperimentRow(v, { number: 40, date: "2026-12-21", commit: "abc1234", reportPath: "scripts/output/explore-e18-2026-12-21.md" });
      expect(r).toContain(`Exploration ${v}`);
      expect(r).toContain("pending");
      expect(r.split("|").length).toBe(16);
    }
  });
});
