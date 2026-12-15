import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { buildTf, completedAt, periodKey } from "@/lib/eval/htf-features";
import { weeklyTriggerAt } from "@/lib/eval/explore-e3";
import { symbolInputFor, layersFor } from "@/lib/eval/e3-symbol";
import type { FunnelContext, FunnelTrade } from "@/lib/eval/funnel-sim";
import {
  E17_BASE, E17_MECH, E17_TRIES, E17_VARIANTS, dailySmasRisingAt, e17ExperimentRow, e17Lines, e17Sets, e17SymbolTrades, lowerLowRunAt, markedR, mechanicalTrendAt, overlapLines,
  undercutAt, weeklyUptrendAt, wellBidBothAt, wellBidPeriodAt,
} from "@/lib/eval/explore-e17";

/** Weekdays from `start`: a steady uptrend; `edit` overrides single bars. */
function trend(n: number, edit: (i: number, b: DailyBar) => Partial<DailyBar> = () => ({}), start = "2015-01-05"): DailyBar[] {
  const out: DailyBar[] = [];
  const day = new Date(`${start}T21:00:00Z`);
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
const date = (b: DailyBar) => barDateOf(b)!;
const lows = (xs: number[]) => xs.map((l) => ({ time: 0, open: l + 1, high: l + 2, low: l, close: l + 1, volume: 1 }) as DailyBar);

describe("23ai E17a lower-low run", () => {
  it("counts the successive lower lows ending at D−1, not D", () => {
    // lows: 10 9 8 7 6 5 (D−1 = index 5) then D = 4
    expect(lowerLowRunAt(lows([10, 9, 8, 7, 6, 5, 4]), 6)).toBe(5);
    // a higher low at index 4 breaks the run: 10 9 8 7 9 8 | D
    expect(lowerLowRunAt(lows([10, 9, 8, 7, 9, 8, 4]), 6)).toBe(1);
    // D−1's low is not below D−2's: the run is 0
    expect(lowerLowRunAt(lows([10, 9, 8, 9, 9, 4]), 5)).toBe(0);
    // an equal low is not lower
    expect(lowerLowRunAt(lows([10, 9, 8, 8, 7, 4]), 5)).toBe(1);
  });

  it("is 3 and 4 at the boundary and null without two bars", () => {
    expect(lowerLowRunAt(lows([10, 9, 8, 7, 3]), 4)).toBe(3);
    expect(lowerLowRunAt(lows([10, 9, 8, 7, 6, 3]), 5)).toBe(4);
    expect(lowerLowRunAt(lows([10, 9]), 1)).toBeNull();
  });

  it("ignores bars after D", () => {
    const a = lows([10, 9, 8, 7, 6, 5, 4]);
    expect(lowerLowRunAt([...a.slice(0, 6), ...lows([99, 98, 97])], 5)).toBe(lowerLowRunAt(a, 5));
  });
});

describe("23ai E17b undercut", () => {
  const bars = lows([10, 10, 10]);
  const atr = [null, 2, 2];
  it("needs D's low at least 0.5 × ATR14(D−1) below D−1's low", () => {
    expect(undercutAt([bars[0], bars[1], { ...bars[2], low: 9 }], atr, 2)).toBe(true); // exactly 0.5 × 2 below
    expect(undercutAt([bars[0], bars[1], { ...bars[2], low: 9.01 }], atr, 2)).toBe(false);
    expect(undercutAt([bars[0], bars[1], { ...bars[2], low: 7 }], atr, 2)).toBe(true);
  });
  it("is null without an ATR at D−1", () => {
    expect(undercutAt(bars, [null, null, 2], 2)).toBeNull();
    expect(undercutAt(bars, [null, 0, 2], 2)).toBeNull();
  });
  it("uses ATR14 of D−1, not D", () => {
    const b = [bars[0], bars[1], { ...bars[2], low: 9 }];
    expect(undercutAt(b, [null, 2, 100], 2)).toBe(true);
    expect(undercutAt(b, [null, 100, 2], 2)).toBe(false);
  });
});

describe("23ai E17c well-bid week and month on calendar weeks", () => {
  // 2015-01-05 is a Monday. Build a month start mid-week: find Wed 2015-04-01.
  const bars = trend(120, (i, b) => ({ open: 100, high: 110, low: 90, close: 100, volume: b.volume }));
  const at = (d: string) => bars.findIndex((b) => date(b) === d);
  const set = (d: string, p: Partial<DailyBar>) => Object.assign(bars[at(d)], p);

  it("a week in progress: the close above the open and in the top third of the range so far", () => {
    // week of Mon 2015-02-09: Monday open 100, Tuesday and Wednesday trade 90-110; Wednesday closes 108
    set("2015-02-09", { open: 100, high: 105, low: 95, close: 101 });
    set("2015-02-10", { open: 101, high: 110, low: 96, close: 104 });
    set("2015-02-11", { open: 104, high: 109, low: 100, close: 108 });
    expect(wellBidPeriodAt(bars, at("2015-02-11"), "week")).toBe(true); // range 95-110, top third starts 105
    set("2015-02-11", { close: 104.9 });
    expect(wellBidPeriodAt(bars, at("2015-02-11"), "week")).toBe(false); // below 105
    set("2015-02-11", { close: 99 });
    expect(wellBidPeriodAt(bars, at("2015-02-11"), "week")).toBe(false); // below the week's open
  });

  it("a partial week uses only the sessions so far (Monday's open, Tuesday's close)", () => {
    // Tuesday is the 2nd session: the range is Monday and Tuesday only; Friday's later high doesn't count
    set("2015-02-09", { open: 100, high: 104, low: 99, close: 101 });
    set("2015-02-10", { open: 101, high: 106, low: 100, close: 105.5 });
    set("2015-02-13", { high: 500 });
    expect(wellBidPeriodAt(bars, at("2015-02-10"), "week")).toBe(true); // range 99-106, top third from 103.67
    expect(wellBidPeriodAt(bars, at("2015-02-13"), "week")).toBe(false); // Friday: close 100 against a 99-500 range
  });

  it("uses the true calendar week across a month start; the month is the calendar month", () => {
    // Mon 2015-03-30, Tue 2015-03-31, Wed 2015-04-01: one calendar week, two months
    set("2015-03-30", { open: 100, high: 101, low: 99, close: 100.5 });
    set("2015-03-31", { open: 100.5, high: 102, low: 100, close: 101.5 });
    set("2015-04-01", { open: 101.5, high: 104, low: 101, close: 103.5 });
    expect(wellBidPeriodAt(bars, at("2015-04-01"), "week")).toBe(true); // the week opened Monday Mar 30 at 100; range 99-104
    expect(wellBidPeriodAt(bars, at("2015-04-01"), "month")).toBe(true); // the month opened Wednesday: 1 session, open 101.5, close 103.5
    // the 23j week would have restarted on April 1: its open 101.5 and range 101-104 give the same answer here, so check the key
    expect(periodKey("2015-04-01", "w")).not.toBe(periodKey("2015-03-31", "w"));
    expect(periodKey("2015-04-01", "w", true)).toBe(periodKey("2015-03-31", "w", true));
  });

  it("is null when the period's first session is the first bar", () => {
    expect(wellBidPeriodAt(bars, 2, "week")).toBeNull();
    expect(wellBidPeriodAt(bars, 10, "month")).toBeNull();
  });

  it("both must hold; false beats null", () => {
    expect(wellBidBothAt(bars, 2)).toBeNull();
    set("2015-02-09", { open: 100, high: 105, low: 95, close: 101 });
    set("2015-02-10", { open: 101, high: 110, low: 96, close: 80 });
    expect(wellBidBothAt(bars, at("2015-02-10"))).toBe(false);
  });

  it("bars after D change nothing", () => {
    set("2015-02-11", { open: 104, high: 109, low: 100, close: 108 });
    const d = at("2015-02-11");
    const before = [wellBidPeriodAt(bars, d, "week"), wellBidPeriodAt(bars, d, "month")];
    const changed = bars.map((b, i) => (i > d ? { ...b, high: 9999, low: 1, close: 5, open: 7000 } : b));
    expect([wellBidPeriodAt(changed, d, "week"), wellBidPeriodAt(changed, d, "month")]).toEqual(before);
  });
});

describe("23ai calendar weeks option", () => {
  const bars = trend(400);
  it("the default build is the 23j week, cut at month starts, and passing false changes nothing", () => {
    const a = buildTf(bars, "w");
    const b = buildTf(bars, "w", {});
    const c = buildTf(bars, "w", { calendarWeeks: false });
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(a.keys.every((k) => k.includes("|"))).toBe(true);
  });

  it("calendar weeks are never cut at a month start, so there are fewer of them", () => {
    const j = buildTf(bars, "w");
    const cal = buildTf(bars, "w", { calendarWeeks: true });
    expect(cal.bars.length).toBeLessThan(j.bars.length);
    // every calendar week is Monday to Friday: all its sessions share one Monday
    for (let k = 0; k < cal.bars.length; k++) {
      const first = date(bars[cal.first[k]]);
      const last = date(bars[cal.last[k]]);
      expect(periodKey(first, "w", true)).toBe(periodKey(last, "w", true));
    }
    // the month series ignores the option
    expect(buildTf(bars, "m", { calendarWeeks: true })).toEqual(buildTf(bars, "m"));
  });

  it("completedAt on calendar weeks excludes the week in progress", () => {
    const cal = buildTf(bars, "w", { calendarWeeks: true });
    const d = cal.last[50];
    expect(completedAt(cal, d)).toBe(50);
    expect(completedAt(cal, d + 1)).toBe(51);
  });
});

describe("23ai E17d the Mechanical trend", () => {
  const up = trend(400);
  const cal = (b: DailyBar[]) => buildTf(b, "w", { calendarWeeks: true });
  const closes = (b: DailyBar[]) => b.map((x) => x.close);

  it("rising SMAs, and a close above a rising weekly SMA20, in an uptrend", () => {
    expect(dailySmasRisingAt(closes(up), 300)).toBe(true);
    expect(weeklyUptrendAt(cal(up), 300)).toBe(true);
    expect(mechanicalTrendAt(closes(up), cal(up), 300)).toBe(true);
  });

  it("false in a downtrend", () => {
    const down = trend(400, (i) => ({ close: 300 - i * 0.2, open: 300 - i * 0.2, high: 301 - i * 0.2, low: 299 - i * 0.2 }));
    expect(dailySmasRisingAt(closes(down), 300)).toBe(false);
    expect(weeklyUptrendAt(cal(down), 300)).toBe(false);
    expect(mechanicalTrendAt(closes(down), cal(down), 300)).toBe(false);
  });

  it("the 5-session change: both the SMA20 and the SMA50 must be above their values 5 sessions ago", () => {
    // flat, the last 5 closes at 110: both rise over the last 5 sessions
    const flat = trend(300, (i) => ({ close: i >= 295 ? 110 : 100 }));
    expect(dailySmasRisingAt(closes(flat), 299)).toBe(true);
    // the SMA20 rises but the SMA50 falls: 200s at 45-49 leave the 50 window, 100s at 75-79 leave the 20 window, 110s arrive at 95-99
    const c = Array.from({ length: 100 }, (_, i) => (i >= 95 ? 110 : i >= 45 && i <= 49 ? 200 : 100));
    expect(dailySmasRisingAt(c, 99)).toBe(false);
    // the same without the 200s: both rise
    expect(dailySmasRisingAt(c.map((x) => (x === 200 ? 100 : x)), 99)).toBe(true);
  });

  it("the weekly SMA20 needs a 1-week rise; null without 21 completed weeks", () => {
    expect(weeklyUptrendAt(cal(up), 60)).toBeNull();
    // a flat series: the SMA20 doesn't rise
    const flat = trend(400, () => ({ close: 100, open: 100, high: 101, low: 99 }));
    expect(weeklyUptrendAt(cal(flat), 300)).toBe(false);
  });

  it("is read from completed calendar weeks only: changing the week in progress changes nothing", () => {
    const c = cal(up);
    const p = 50;
    const d = c.last[p]; // the last session of week p, still in progress
    expect(completedAt(c, d)).toBe(p);
    const changed = up.map((b, i) => (i >= c.first[p] && i <= d ? { ...b, close: 1, high: 1, low: 1, open: 1 } : b));
    expect(weeklyUptrendAt(cal(changed), d)).toBe(weeklyUptrendAt(c, d));
    expect(weeklyUptrendAt(c, d)).toBe(true);
    // the first session of the next week sees week p as completed
    const changedPrev = up.map((b, i) => (i >= c.first[p] && i <= d ? { ...b, close: 1, high: 1, low: 1, open: 1 } : b));
    expect(weeklyUptrendAt(cal(changedPrev), d + 1)).toBe(false);
  });

  it("bars after D change nothing", () => {
    const d = 300;
    const changed = up.map((b, i) => (i > d ? { ...b, close: 1, high: 1, low: 1, open: 1 } : b));
    expect(dailySmasRisingAt(closes(changed), d)).toBe(dailySmasRisingAt(closes(up), d));
    expect(mechanicalTrendAt(closes(changed), cal(changed), d)).toBe(mechanicalTrendAt(closes(up), cal(up), d));
  });
});

describe("23ai E17e four-week window", () => {
  const plain = trend(1500);
  const wk = buildTf(plain, "w");
  const K = wk.bars.findIndex((_, k) => k > 230 && wk.last[k] - wk.first[k] === 4 && wk.last[k - 1] - wk.first[k - 1] === 4 && wk.last[k + 1] - wk.first[k + 1] === 4);
  const hold = plain[wk.first[K] - 1].close;
  const bars = trend(1500, (i) => {
    if (i >= wk.first[K] && i <= wk.last[K]) return { open: hold, high: hold + 0.5, low: hold - 0.5, close: hold, volume: 100_000 };
    // the week after: a close above the inside week's high (an inside-week breakout on the weekly bars)
    if (i === wk.last[K + 1]) return { open: hold, high: hold + 3, low: hold - 0.2, close: hold + 2, volume: 1_000_000 };
    if (i > wk.first[K + 1] && i < wk.last[K + 1]) return { open: hold, high: hold + 0.4, low: hold - 0.4, close: hold, volume: 1_000_000 };
    if (i === wk.first[K + 1]) return { open: hold, high: hold + 0.4, low: hold - 0.4, close: hold, volume: 1_000_000 };
    return {};
  });
  const w = buildTf(bars, "w");

  it("the breakout week is a trigger in the next 2 and 4 completed weeks", () => {
    // d in week K+2: completed weeks run to K+1
    const d2 = w.first[K + 2];
    expect(weeklyTriggerAt(w, d2)).toBe(true);
    expect(weeklyTriggerAt(w, d2, 4)).toBe(true);
  });

  it("3 completed weeks later it is outside the 2-week window and inside the 4-week one", () => {
    const d = w.first[K + 4]; // completed weeks run to K+3
    expect(weeklyTriggerAt(w, d)).toBe(false);
    expect(weeklyTriggerAt(w, d, 2)).toBe(false);
    expect(weeklyTriggerAt(w, d, 4)).toBe(true);
  });

  it("5 completed weeks later it is outside both", () => {
    const d = w.first[K + 6];
    expect(weeklyTriggerAt(w, d, 4)).toBe(false);
  });

  it("bars after D change nothing", () => {
    const d = w.first[K + 4];
    const changed = bars.map((b, i) => (i >= d ? { ...b, close: b.close * 3, high: b.high * 3, low: b.low / 3 } : b));
    expect(weeklyTriggerAt(buildTf(changed, "w"), d, 4)).toBe(weeklyTriggerAt(w, d, 4));
  });
});

describe("23ai table 1 marks", () => {
  const bars = [100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112].map((c) => ({ time: 0, open: c, high: c + 1, low: c - 1, close: c, volume: 1 }) as DailyBar);
  it("marks the close N sessions after the fill session in R of the initial risk", () => {
    // fill at index 1 (101), risk 2: day 1 = close[2] = 102 → +0.5R, day 3 = close[4] = 104 → +1.5R
    expect(markedR(bars, 1, 12, 101, 2, 9, 1)).toBeCloseTo(0.5, 9);
    expect(markedR(bars, 1, 12, 101, 2, 9, 3)).toBeCloseTo(1.5, 9);
    expect(markedR(bars, 1, 12, 101, 2, 9, 10)).toBeCloseTo(5, 9);
  });
  it("a trade that exited on or before day N is marked at its final R", () => {
    expect(markedR(bars, 1, 3, 101, 2, -1, 1)).toBeCloseTo(0.5, 9); // still open on day 1
    expect(markedR(bars, 1, 3, 101, 2, -1, 3)).toBe(-1); // exited on index 3 = day 2: on or before day 3
    expect(markedR(bars, 1, 4, 101, 2, 2.5, 3)).toBe(2.5); // exits on the day-3 bar itself
  });
  it("is null when day N isn't in the data yet and the trade is still open", () => {
    expect(markedR(bars, 8, -1, 108, 2, 1, 10)).toBeNull();
    expect(markedR(bars, 8, 8, 108, 2, -1, 10)).toBe(-1);
    expect(markedR(bars, 1, 12, 101, 0, 1, 1)).toBeNull();
  });
});

describe("23ai symbol run", () => {
  const bars = trend(1500);
  const sessions = new Set(bars.map((b) => date(b)));
  const input = symbolInputFor("AAA", bars, sessions, null);
  const ctx: FunnelContext = { sessions: [...sessions], events: [] };
  const all = e17SymbolTrades({ input, layers: layersFor(new Map(), null, null), ctx, sessions, spyCloseOn: new Map(), sectorEtf: null, industryEtf: null });

  it("tags every base and Mechanical trade with the flags and four marks, longs only, and leaves p3k3_all untagged", () => {
    for (const t of all.filter((x) => x.population === E17_BASE || x.population === E17_MECH)) {
      expect(t.dir).toBe(1);
      expect(t.e17!.marks).toHaveLength(4);
      for (const k of E17_VARIANTS) expect([true, false, null]).toContain(t.e17![k]);
    }
    for (const t of all.filter((x) => x.population === "p3k3_all")) expect(t.e17).toBeUndefined();
    expect(all.filter((x) => x.population === E17_BASE).every((x) => x.type === "butn")).toBe(true);
    expect(all.filter((x) => x.population === E17_MECH).every((x) => x.type === "mech1" || x.type === "mech2")).toBe(true);
  });

  it("bars after the last trigger change no tag", () => {
    const cut = 1200;
    const head = bars.slice(0, cut);
    const s2 = new Set(head.map((b) => date(b)));
    const a = e17SymbolTrades({ input: symbolInputFor("AAA", head, s2, null), layers: layersFor(new Map(), null, null), ctx: { sessions: [...s2], events: [] }, sessions: s2, spyCloseOn: new Map(), sectorEtf: null, industryEtf: null });
    const tail = trend(1500, (i, b) => (i >= cut ? { close: b.close * 2, high: b.high * 2, low: b.low / 2 } : {}));
    const s3 = new Set(tail.map((b) => date(b)));
    const b = e17SymbolTrades({ input: symbolInputFor("AAA", tail, s3, null), layers: layersFor(new Map(), null, null), ctx: { sessions: [...s3], events: [] }, sessions: s3, spyCloseOn: new Map(), sectorEtf: null, industryEtf: null });
    const flags = (ts: FunnelTrade[]) => ts.filter((t) => t.e17 && t.scanId < date(bars[cut - 12])).map((t) => `${t.population}|${t.scanId}|${JSON.stringify({ ...t.e17, marks: null })}`);
    expect(flags(b)).toEqual(flags(a));
  });
});

describe("23ai report", () => {
  const trade = (i: number, population: string, e17: Partial<NonNullable<FunnelTrade["e17"]>>, extra: Partial<FunnelTrade> = {}) =>
    ({
      arm: "stop", population, scanId: `202${1 + (i % 4)}-03-01`, netR: 1, controlNetR: 0, stopAtr: 1.8, path: { atrEntry: 2 }, type: "butn", dir: 1,
      e17: { E17a: null, E17b: null, E17c: null, E17d: null, E17e: null, run: null, e16a: null, marks: [0.5, 1, 1.5, 2], ...e17 }, ...extra,
    }) as unknown as FunnelTrade;
  const all = [
    ...Array.from({ length: 400 }, (_, i) => trade(i, E17_BASE, { E17a: i < 10, E17b: false, E17c: null, E17e: i < 5, e16a: i < 2 })),
    ...Array.from({ length: 320 }, (_, i) => trade(i, E17_MECH, { E17d: i < 310 }, { type: "mech1" })),
    trade(0, "p3k3_all", {}, { type: "inside", dir: -1 }),
    trade(1, "p3k3_all", {}, { type: "mech2", dir: 1 }),
  ];

  it("splits the sets: E17a-c and e on the base, E17d on the Mechanical run", () => {
    const { sets, base, mech } = e17Sets(all);
    expect(base).toHaveLength(400);
    expect(mech).toHaveLength(320);
    expect(E17_VARIANTS.map((v) => sets[v].length)).toEqual([10, 0, 0, 310, 5]);
  });

  const meta = { date: "d", commit: "c", from: "2021", to: "2025", symbols: 1, cuts: { mid: "2023-01-01", heldFrom: "2024-01-01" } };
  it("prints the bar, null counts, the three descriptive tables and the count of tries", () => {
    const md = e17Lines(all, meta).join("\n");
    expect(md).toContain("| E17d | yes | yes | yes | yes | yes | yes | yes | PASS |");
    expect(md).toContain("| E17a | no |");
    expect(md).toContain("| E17c | 100 | 100 | 100 | 100 | 400 | 400 |");
    expect(md).toContain("| E17d | 0 | 0 | 0 | 0 | 0 | 320 |");
    expect(md).toContain("| set | trades | day 1 | day 3 | day 5 | day 10 | exit B final R |");
    expect(md).toContain("| mech base (Mechanical I / II long) | 320 | 0.500 | 1.000 | 1.500 | 2.000 | 1.000 |");
    expect(md).toContain("| inside | short | 1 |");
    expect(md).toContain("| mech2 | long | 1 |");
    expect(md).toContain("| 5 | 2 | 2 | 40.0% | 100.0% |");
    expect(md).toContain("was chosen after seeing E3-9");
    expect(md).toContain(`Count of tries: ${E17_TRIES}`);
  });

  it("the overlap table counts E17e trades that are also E16a", () => {
    expect(overlapLines(e17Sets(all).base).join("\n")).toContain("| 5 | 2 | 2 | 40.0% | 100.0% |");
  });

  it("writes one log row per try", () => {
    expect(e17ExperimentRow("E17c", { number: 50, date: "d", commit: "c", reportPath: "p" })).toMatch(/^\| 50 \| d \| c \|.*Exploration E17c.*Tries: 5/);
    expect(E17_TRIES).toBe(5);
  });
});
