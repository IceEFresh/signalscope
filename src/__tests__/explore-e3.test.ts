import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { insideAt, uturnAt } from "@/lib/harvester/universe/stp";
import { buildTf, mechAt, ROLLING, type TfSeries } from "@/lib/eval/htf-features";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import { E3_TESTS, E3_TRIES, e3Base, e3ExperimentRow, e3Lines, e3SplitsCsv, leaderFirstAt, sma20gt50At, weeklyTrendAt, weeklyTriggerAt } from "@/lib/eval/explore-e3";

function days(n: number, close: (k: number) => number, start = "2022-01-03"): DailyBar[] {
  const out: DailyBar[] = [];
  let t = Date.parse(`${start}T14:30:00Z`) / 1000;
  for (let k = 0; k < n; k++) {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86_400;
    const c = close(k);
    out.push({ open: c, high: c * 1.01, low: c * 0.99, close: c, volume: 1e6, time: t });
    t += 86_400;
  }
  return out;
}

describe("23k E3 base and conditions", () => {
  it("base: BUTN long with no earnings ≤ 5 (unknown kept)", () => {
    const c = (type: string, dir: 1 | -1, earnings5: boolean | null) => ({ setup: { type }, dir, earnings5 }) as never;
    expect(e3Base(c("butn", 1, false))).toBe(true);
    expect(e3Base(c("butn", 1, null))).toBe(true);
    expect(e3Base(c("butn", 1, true))).toBe(false);
    expect(e3Base(c("brutn", -1, false))).toBe(false);
    expect(e3Base(c("inside", 1, false))).toBe(false);
  });

  it("daily 20 > 50 SMA, and the weekly 10 > 20 trend both rising, on a steady rise; the reverse on a fall", () => {
    const up = days(400, (k) => 50 + k * 0.2);
    const down = days(400, (k) => 130 - k * 0.2);
    expect(sma20gt50At(up, 399)).toBe(true);
    expect(sma20gt50At(down, 399)).toBe(false);
    expect(sma20gt50At(up, 30)).toBeNull();
    expect(weeklyTrendAt(buildTf(up, "w"), 399)).toBe(true);
    expect(weeklyTrendAt(buildTf(down, "w"), 399)).toBe(false);
    expect(weeklyTriggerAt(buildTf(up, "w"), 5)).toBeNull();
  });

  it("leader first: the RS line's 52-week high in the last 20 sessions comes before price's", () => {
    // price flat then up only at the end; SPY falling from session 260, so RS makes its high first
    const n = 300;
    const stock = days(n, (k) => (k < 290 ? 100 : 100 + (k - 289)));
    const spy = new Map(days(n, (k) => (k < 285 ? 400 : 400 - (k - 284) * 5)).map((b) => [barDateOf(b) ?? "", b.close]));
    expect(leaderFirstAt(stock, spy, n - 1)).toBe(true);
    // SPY rising with the stock: RS never leads
    const spyUp = new Map(days(n, (k) => 400 + k).map((b) => [barDateOf(b) ?? "", b.close]));
    expect(leaderFirstAt(stock, spyUp, n - 1)).toBe(false);
    expect(leaderFirstAt(stock, spy, 100)).toBeNull();
  });

  it("the eleven conditions read the 23j columns and the extras", () => {
    const t = (htf: Record<string, unknown>, e3: Record<string, unknown> = {}) => ({ htf, e3 }) as never;
    const pass = (id: string, x: never) => E3_TESTS.find((z) => z.id === id)!.pass(x);
    expect(E3_TRIES).toBe(11);
    expect(pass("E3-1", t({ d_opens_cal: "up" }))).toBe(true);
    expect(pass("E3-2", t({ d_opens_roll: "mixed" }))).toBe(false);
    expect(pass("E3-4", t({ mkt_spy_d_c_vs_sma50: 1, mkt_qqq_d_c_vs_sma50: 1, mkt_dia_d_c_vs_sma50: 1, mkt_spy_d_c_vs_sma200: 1 }))).toBe(true);
    expect(pass("E3-4", t({ mkt_spy_d_c_vs_sma50: 1, mkt_qqq_d_c_vs_sma50: -1, mkt_dia_d_c_vs_sma50: 1, mkt_spy_d_c_vs_sma200: 1 }))).toBe(false);
    expect(pass("E3-5", t({ sec_rank_1w: 2, sec_rank_1m: 3, sec_rank_1q: 9 }))).toBe(true);
    expect(pass("E3-5", t({ sec_rank_1w: 2, sec_rank_1m: 4, sec_rank_1q: null }))).toBe(false);
    expect(pass("E3-6", t({ rs26_pct: 80 }))).toBe(true);
    expect(pass("E3-10", t({ sec_d_opens_cal: "up" }, { sectorWeeklyTrend: true }))).toBe(true);
    expect(pass("E3-11", t({ d_fvg_hold_bull: false, w_fvg_hold_bull: true }))).toBe(true);
  });
});

// Weekly bars built directly: closes drive the shape; the last bar is the still-open week at D (of[0] = its index).
const wk = (closes: number[], tweak: Record<number, Partial<DailyBar>> = {}): TfSeries => {
  const bars: DailyBar[] = closes.map((c, i) => ({ open: c, high: c + 0.5, low: c - 0.5, close: c, volume: 100, time: 1_600_000_000 + i * 604_800, ...tweak[i] }));
  return { tf: "w", bars, keys: [], first: [], last: [], of: [bars.length - 1] };
};
const flat = (n: number, c = 100) => Array.from({ length: n }, () => c);

describe("23k E3 weeklyTriggerAt", () => {
  it("fewer than 3 completed weeks is null", () => {
    expect(weeklyTriggerAt(wk([100, 100, 100]), 0)).toBeNull(); // 2 completed + the open week
    expect(weeklyTriggerAt(wk(flat(4)), 0)).not.toBeNull(); // 3 completed
  });
  it("a quiet series is false", () => {
    expect(weeklyTriggerAt(wk(flat(50)), 0)).toBe(false);
  });
  it("a weekly BUTN in the last completed week is true", () => {
    // rise to week 38, a well-bid-down week 39 (low volume irrelevant), then the butn candle in week 40 (high volume), then the open week
    const c = Array.from({ length: 41 }, (_, i) => 100 + i);
    const c0 = c[38];
    const tweak: Record<number, Partial<DailyBar>> = {
      39: { open: c0 + 0.2, high: c0 + 0.3, low: c0 - 4, close: c0 - 3.5 },
      40: { open: c0 - 3.8, high: c0, low: c0 - 5, close: c0 - 2, volume: 300 },
    };
    const s = wk([...c, c0 - 2], tweak);
    expect(uturnAt(s.bars.slice(0, 41), 40, ROLLING.w)).toBe(1); // the precondition: it is a weekly butn
    expect(weeklyTriggerAt(s, 0)).toBe(true);
  });
  it("an inside-week breakout in the last completed week is true", () => {
    const s = wk([...flat(40), 100, 102, 102], { 40: { high: 100.5, low: 99.5, volume: 50 }, 41: { high: 102.5, low: 101.5 } });
    expect(insideAt(s.bars.slice(0, 42), 40)).toBe(true);
    expect(weeklyTriggerAt(s, 0)).toBe(true);
  });
  it("a weekly mech1 (pullback then a close back above the 20 SMA) is true", () => {
    const s = wk([...flat(40), ...flat(10, 120), ...flat(9), 112, 112]);
    const closes = s.bars.slice(0, 60).map((b) => b.close);
    expect(mechAt(closes, s.bars, 59, 1, 1)).toBe(true);
    expect(mechAt(closes, s.bars, 59, 2, 1)).toBe(false);
    expect(weeklyTriggerAt(s, 0)).toBe(true);
  });
  it("a weekly mech2 (SMA 10 crossing above the 20 on a close above it) is true", () => {
    const s = wk([...flat(55), 102, 102]);
    const closes = s.bars.slice(0, 56).map((b) => b.close);
    expect(mechAt(closes, s.bars, 55, 2, 1)).toBe(true);
    expect(mechAt(closes, s.bars, 55, 1, 1)).toBe(false);
    expect(weeklyTriggerAt(s, 0)).toBe(true);
  });
  it("a trigger only in the still-open week is false", () => {
    const s = wk([...flat(55), 102]); // the spike is the open week: 45 completed weeks, all flat
    expect(weeklyTriggerAt(s, 0)).toBe(false);
  });
  it("a trigger 3 completed weeks back is false (only the last 2 count)", () => {
    const s = wk([...flat(55), 102, 102, 102, 102]); // spike at week 55; completed weeks 0..57 (n = 58), so it is n-3; open week 58
    // sanity: with the spike at the last completed week it is true, so only the window made it false
    expect(weeklyTriggerAt(wk([...flat(55), 102, 102]), 0)).toBe(true);
    expect(weeklyTriggerAt(wk([...flat(55), 102, 102, 102]), 0)).toBe(true); // spike at week 55 of 57 completed weeks: n-2, still inside the window
    expect(weeklyTriggerAt(s, 0)).toBe(false); // 3 back
  });
});

describe("23k E3 no look-ahead and the price-first case", () => {
  const N = 420;
  const px = (k: number) => 100 + 12 * Math.sin(k / 9) + k * 0.06;
  const spyPx = (k: number) => 300 + 8 * Math.cos(k / 13) + k * 0.1;
  const stock = days(N, px);
  const spyBars = days(N, spyPx);
  const spyMap = (bs: DailyBar[]) => new Map(bs.map((b) => [barDateOf(b) ?? "", b.close]));
  // Replace everything after D with different prices (and, in the second variant, drop it)
  const garble = (bs: DailyBar[], d: number, f: (k: number) => number) => bs.map((b, k) => (k <= d ? b : { ...b, open: f(k), high: f(k) * 1.02, low: f(k) * 0.98, close: f(k) }));
  const at = (bs: DailyBar[], spy: DailyBar[], d: number) => ({
    trend: weeklyTrendAt(buildTf(bs, "w"), d),
    trigger: weeklyTriggerAt(buildTf(bs, "w"), d),
    sma: sma20gt50At(bs, d),
    leader: leaderFirstAt(bs, spyMap(spy), d),
  });
  it("the E3 extras at D do not change when the bars after D change or are cut off", () => {
    let nonNull = 0;
    for (const d of [290, 301, 307, 333, 350, 371, 399]) {
      const base = at(stock, spyBars, d);
      const changed = at(garble(stock, d, (k) => 40 + (k % 7) * 30), garble(spyBars, d, (k) => 900 - (k % 5) * 90), d);
      const cut = at(stock.slice(0, d + 1), spyBars.slice(0, d + 1), d);
      expect(changed).toEqual(base);
      expect(cut).toEqual(base);
      if (base.trend != null && base.trigger != null && base.sma != null && base.leader != null) nonNull++;
    }
    expect(nonNull).toBe(7); // the comparison is not vacuous: every extra is defined at every D
  });
  it("leader first is false when price made its 52-week high first and RS followed", () => {
    const n = 300;
    const stockP = days(n, (k) => (k < 280 ? 100 : 101)); // a new price high at 280
    // SPY rises with the stock at 280 (RS flat, no new RS high), then falls from 290 (RS new high at 290)
    const spyP = new Map(days(n, (k) => (k < 280 ? 400 : k < 290 ? 404 : 390)).map((b) => [barDateOf(b) ?? "", b.close]));
    expect(leaderFirstAt(stockP, spyP, n - 1)).toBe(false);
  });
});

describe("23k E3 report and splits", () => {
  const tr = (scanId: string, netR: number, htf: Record<string, unknown>) =>
    ({ arm: "stop", scanId, netR, controlNetR: 0, path: { atrEntry: 2 }, htf, e3: {} }) as unknown as FunnelTrade;
  const trades = [tr("2024-01-02", 1, { d_opens_cal: "up", x_num: 1.5 }), tr("2024-06-03", -1, { d_opens_cal: "down", x_num: 3 }), tr("2024-09-03", 0.5, { d_opens_cal: "up", x_num: 9 })];
  it("each test against the bare base and its control", () => {
    const md = e3Lines(trades as never, { date: "d", commit: "c", from: "2024-01-01", to: "2024-12-31", symbols: 1, cuts: { mid: "2024-06-01", heldFrom: null } }).join("\n");
    expect(md).toContain("**Bare base:** 3 trades, net exp 0.167R");
    expect(md).toContain("| E3-1 | close above the calendar monthly and weekly opens | 2 | 66.7% | 0.750 | 0.000 | 0.583 | 0.750 | fail |");
    expect(e3ExperimentRow(E3_TESTS[0], { number: 1, date: "d", commit: "c", reportPath: "r" }).split(" | ")).toHaveLength(14);
  });
  it("splits: states by value, few-valued numbers by value, n/a counted", () => {
    const csv = e3SplitsCsv(trades, ["d_opens_cal", "x_num", "missing"]);
    expect(csv).toContain("d_opens_cal,up,2,0.75,0");
    expect(csv).toContain("x_num,1.5,1,1,0");
    expect(csv).not.toContain("missing,");
  });
});
