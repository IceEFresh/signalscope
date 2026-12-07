import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { zigzag } from "@/lib/harvester/universe/swings";
import { buildTf } from "@/lib/eval/htf-features";
import { atrSeries } from "@/lib/eval/stp-sim";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import { funnelTradesCsv } from "@/lib/eval/funnel-report";
import {
  accumulationAt,
  ATR_BANDS,
  changeOfCharacterAt,
  E9_COLS,
  E9_TESTS,
  E9_TRIES,
  e9Base,
  e9ExperimentRow,
  e9Lines,
  openDistAt,
  openTurnAt,
  PCT_BANDS,
  perfAt,
  perfPass,
  rsTurnFrom,
  sma50TurnAt,
  stage12At,
} from "@/lib/eval/explore-e9";

const WEEKDAY = (t: number) => [0, 6].includes(new Date(t * 1000).getUTCDay());
function days(n: number, close: (k: number) => number, vol: (k: number) => number | null = () => 1e6, start = "2022-01-03"): DailyBar[] {
  const out: DailyBar[] = [];
  let t = Date.parse(`${start}T14:30:00Z`) / 1000;
  for (let k = 0; k < n; k++) {
    while (WEEKDAY(t)) t += 86_400;
    const c = close(k);
    out.push({ open: c, high: c * 1.005, low: c * 0.995, close: c, volume: vol(k) as number, time: t });
    t += 86_400;
  }
  return out;
}
/** Replace everything after D with different bars (the "future" must not matter). */
const garble = (bs: DailyBar[], d: number, f: (k: number) => number) => bs.map((b, k) => (k <= d ? b : { ...b, open: f(k), high: f(k) * 1.02, low: f(k) * 0.98, close: f(k), volume: 7e6 }));

describe("23n E9 base and tries", () => {
  it("base is E3's: BUTN long, earnings ≤ 5 excluded, unknown kept", () => {
    const c = (type: string, dir: 1 | -1, earnings5: boolean | null) => ({ setup: { type }, dir, earnings5 }) as never;
    expect(e9Base(c("butn", 1, false))).toBe(true);
    expect(e9Base(c("butn", 1, null))).toBe(true);
    expect(e9Base(c("butn", 1, true))).toBe(false);
    expect(e9Base(c("butn", -1, false))).toBe(false);
    expect(E9_TRIES).toBe(7);
    expect(E9_TESTS.map((t) => t.id)).toEqual(["E9-1", "E9-2", "E9-3", "E9-4", "E9-5", "E9-6", "E9-7"]);
  });
});

describe("23n E9-7 perf thresholds and the open-distance columns", () => {
  it("Perf 1W ≥ +0.25% over 5 sessions and Perf 1M ≥ +1% over 21 are minimums, not a band", () => {
    expect(perfPass(0.25, 1)).toBe(true);
    expect(perfPass(0.2499, 1)).toBe(false);
    expect(perfPass(0.25, 0.9999)).toBe(false);
    expect(perfPass(50, 90)).toBe(true); // no upper bound
    expect(perfPass(null, 2)).toBeNull();
    const bs = days(40, (k) => 100 + k);
    expect(perfAt(bs, 30, 5)).toBeCloseTo((100 * 5) / 125, 6); // close 130 vs 125
    expect(perfAt(bs, 4, 5)).toBeNull();
  });

  it("close vs the calendar weekly and monthly opens, in % and ATR14 at D (the first bar of the period)", () => {
    // 2022-03-02 is a Wednesday: its week opens Monday 03-28? no: week of 2022-02-28 (Mon), month opens 03-01
    const bs = days(60, (k) => 100 + k); // 2022-01-03 + business days
    const w = buildTf(bs, "w");
    const m = buildTf(bs, "m");
    const atr = bs.map(() => 4);
    const d = bs.findIndex((b) => new Date((b.time as number) * 1000).toISOString().startsWith("2022-03-02"));
    const mOpen = m.bars[m.of[d]].open!;
    const wOpen = w.bars[w.of[d]].open!;
    const o = openDistAt(bs, w, m, atr, d);
    expect(o.m_open_dist_pct).toBeCloseTo((100 * (bs[d].close - mOpen)) / mOpen, 9);
    expect(o.w_open_dist_pct).toBeCloseTo((100 * (bs[d].close - wOpen)) / wOpen, 9);
    expect(o.m_open_dist_atr).toBeCloseTo((bs[d].close - mOpen) / 4, 9);
    expect(o.w_open_dist_atr).toBeCloseTo((bs[d].close - wOpen) / 4, 9);
    expect(mOpen).toBe(bs[bs.findIndex((b) => new Date((b.time as number) * 1000).toISOString().startsWith("2022-03-01"))].open); // March's first bar
    expect(openDistAt(bs, w, m, bs.map(() => null), d).m_open_dist_atr).toBeNull(); // no ATR, no ATR column
  });

  it("bands cover the line without gaps", () => {
    for (const bands of [PCT_BANDS, ATR_BANDS]) for (let k = 1; k < bands.length; k++) expect(bands[k][1]).toBe(bands[k - 1][2]);
  });
});

describe("23n E9-1 stage 1 → 2", () => {
  const flatPx = (k: number) => (k >= 400 && k < 405 ? 120 : 100);
  const vol = (breakout: number) => (k: number) => (k >= 400 && k < 405 ? breakout : 1e6);
  const D = 405; // the first session of the week after the breakout week (week 80)
  // Weeks that straddle a month are two bars (23j), so the 10-week average is read off the built series
  const base = buildTf(days(430, flatPx, vol(1e6)), "w");
  const k0 = base.of[D] - 1;
  const avg10 = base.bars.slice(k0 - 10, k0).reduce((x, b) => x + b.volume, 0) / 10;
  const mult = (m: number) => vol((m * avg10) / 5);
  it("a weekly close above the 30-week SMA on ≥ 2 × volume after a flat base is true; just under 2 × is false", () => {
    expect(stage12At(buildTf(days(430, flatPx, mult(3)), "w"), D)).toBe(true);
    expect(stage12At(buildTf(days(430, flatPx, mult(2)), "w"), D)).toBe(true); // exactly 2 ×
    expect(stage12At(buildTf(days(430, flatPx, mult(1.99)), "w"), D)).toBe(false);
  });
  it("the signal week is only seen once it is complete, and only for 2 weeks", () => {
    const w = buildTf(days(430, flatPx, mult(3)), "w");
    expect(stage12At(w, 402)).toBe(false); // still inside the breakout week: it is not a completed week
    expect(stage12At(w, D + 5)).toBe(true); // 2nd completed week after
    expect(stage12At(w, D + 10)).toBe(false); // 3 weeks back
  });
  it("a falling 30-week SMA slope (not turning up) is false even on the volume and close", () => {
    const fall = (k: number) => (k >= 400 && k < 405 ? 60 : 150 - k * 0.05); // the close is below the SMA
    expect(stage12At(buildTf(days(430, fall, mult(3)), "w"), D)).toBe(false);
  });
  it("null volume or a short history gives null, not false", () => {
    expect(stage12At(buildTf(days(430, flatPx, (k) => (k >= 395 ? null : 1e6)), "w"), D)).toBeNull();
    expect(stage12At(buildTf(days(120, flatPx), "w"), 110)).toBeNull();
  });
});

describe("23n E9-2 change of character", () => {
  // pivots: low 70 → high 100 → low 80 → lower high 95 → higher low 85 → rally to 98
  const legs: Array<[number, number]> = [[70, 0], [100, 15], [80, 15], [95, 15], [85, 15], [98, 18]];
  const px = (k: number) => {
    if (k < 30) return 70 + (k % 2) * 0.3; // warm-up for the ATR
    let t = k - 30;
    for (let i = 1; i < legs.length; i++) {
      if (t <= legs[i][1]) return legs[i - 1][0] + ((legs[i][0] - legs[i - 1][0]) * t) / legs[i][1];
      t -= legs[i][1];
    }
    return 98;
  };
  const bs = days(30 + 15 * 4 + 18 + 12, px);
  const piv = zigzag(bs, 2, atrSeries(bs));
  const cross = bs.findIndex((b, k) => k > 30 + 60 && b.close > 95 * 1.005); // the first close above the lower high (its bar high is 0.5% above 95)
  it("true from the first close above the last lower swing high, after a higher swing low", () => {
    expect(piv.some((p) => p.kind === "high" && Math.abs(p.price - 95 * 1.005) < 0.6)).toBe(true);
    expect(changeOfCharacterAt(bs, piv, cross + 2)).toBe(true);
  });
  it("false while the close is still below that high, and null on a short history", () => {
    expect(changeOfCharacterAt(bs, piv, cross - 4)).toBe(false);
    expect(changeOfCharacterAt(bs, piv, 12)).toBeNull();
  });
  it("it is the cross that counts: true for 10 sessions from the first close above, then false while price stays above", () => {
    expect(changeOfCharacterAt(bs, piv, cross + 9)).toBe(true);
    expect(changeOfCharacterAt(bs, piv, cross + 10)).toBe(false);
  });
  it("uses only the pivots known by each session: the same answer with the future cut off", () => {
    for (const d of [cross - 4, cross + 2, cross + 8]) {
      const cut = bs.slice(0, d + 1);
      expect(changeOfCharacterAt(cut, zigzag(cut, 2, atrSeries(cut)), d)).toBe(changeOfCharacterAt(bs, piv, d));
    }
  });
});

describe("23n E9-3 50 SMA turning", () => {
  // flat 100 for 330 sessions, a dip to 94 (the 50 SMA falls), then a recovery above its 50 SMA
  const px = (k: number) => (k < 250 ? 100 : k < 300 ? 94 : k < 330 ? 94 + (k - 300) * 0.35 : 104.5);
  const bs = days(360, px);
  it("true after the 50 SMA's 10-session slope flips from ≤ 0 to > 0 inside the window with a flat 200 SMA", () => {
    const hits = [] as number[];
    for (let d = 230; d < 360; d++) if (sma50TurnAt(bs, d)) hits.push(d);
    expect(hits.length).toBeGreaterThan(0);
    expect(Math.min(...hits)).toBeGreaterThan(300); // never before the recovery starts
  });
  it("false when the 200 SMA is moving more than ±0.5% in 20 sessions, null on a short history", () => {
    const trend = days(360, (k) => 100 + k * 0.5);
    expect(sma50TurnAt(trend, 359)).toBe(false);
    expect(sma50TurnAt(bs, 150)).toBeNull();
  });
  it("is unchanged when the bars after D change", () => {
    const d = 320;
    expect(sma50TurnAt(garble(bs, d, (k) => 40 + (k % 5) * 40), d)).toBe(sma50TurnAt(bs, d));
    expect(sma50TurnAt(bs.slice(0, d + 1), d)).toBe(sma50TurnAt(bs, d));
  });
});

describe("23n E9-4 accumulation while flat", () => {
  const zig = (k: number) => 100 + (k % 2); // up, down, up, down: flat
  const alt = (up: number, down: number) => (k: number) => (k % 2 === 1 ? up : down); // odd sessions close higher
  it("up ÷ down volume ≥ 1.5 with a flat close is true; 1.4 is false", () => {
    expect(accumulationAt(days(80, zig, alt(3e6, 2e6)), 70)).toBe(true); // 1.5 exactly
    expect(accumulationAt(days(80, zig, alt(2.8e6, 2e6)), 70)).toBe(false); // 1.4
  });
  it("a close more than 10% from 50 sessions earlier is false", () => {
    expect(accumulationAt(days(80, (k) => zig(k) + k * 0.4, alt(3e6, 1e6)), 70)).toBe(false);
  });
  it("a missing volume or a short history is null", () => {
    expect(accumulationAt(days(80, zig, (k) => (k === 40 ? null : 1e6)), 70)).toBeNull();
    expect(accumulationAt(days(80, zig), 30)).toBeNull();
  });
});

describe("23n E9-5 RS turning", () => {
  it("rose from < 50 to ≥ 80: the boundaries", () => {
    expect(rsTurnFrom([40, 45, 60, 85])).toBe(true);
    expect(rsTurnFrom([49.9, 80])).toBe(true);
    expect(rsTurnFrom([50, 80])).toBe(false); // 50 is not < 50
    expect(rsTurnFrom([40, 79.99])).toBe(false);
    expect(rsTurnFrom([60, 70, 85])).toBe(false); // never below 50
    expect(rsTurnFrom([null, 30, 90])).toBe(true);
  });
  it("null when D's percentile or the whole earlier window is unknown", () => {
    expect(rsTurnFrom([30, 40, null])).toBeNull();
    expect(rsTurnFrom([null, null, 90])).toBeNull();
  });
});

describe("23n E9-6 HTF open turn", () => {
  // months: 4 red, then 3 green. Prices run across month boundaries; red = last close below the first (open = close of the day)
  const monthOf = (b: DailyBar) => new Date((b.time as number) * 1000).toISOString().slice(0, 7);
  const build = (pattern: Array<"r" | "g">) => {
    const raw = days(21 * pattern.length + 40, () => 100);
    const months = [...new Set(raw.map(monthOf))];
    const seen = new Map<string, number>();
    return raw.map((b) => {
      const mi = months.indexOf(monthOf(b));
      const rank = seen.get(monthOf(b)) ?? 0;
      seen.set(monthOf(b), rank + 1);
      const dir = pattern[mi] === "g" ? 1 : -1;
      const c = 100 + dir * rank * 0.2;
      return { ...b, open: c, high: c * 1.005, low: c * 0.995, close: c };
    });
  };
  const pat: Array<"r" | "g"> = ["r", "r", "r", "r", "g", "g", "g", "g", "g", "g", "g", "g", "g"];
  const bs = build(pat);
  const m = buildTf(bs, "m");
  const firstOf = (mi: number) => m.first[mi];
  it("true in the first green month after ≥ 3 red months (current month on its close at D)", () => {
    expect(openTurnAt(m, bs, firstOf(4) + 6)).toBe(true);
  });
  it("still true the month after (the previous month is the first), then false", () => {
    expect(openTurnAt(m, bs, firstOf(5) + 3)).toBe(true);
    expect(openTurnAt(m, bs, firstOf(6) + 3)).toBe(false);
  });
  it("2 red months is not enough, and a month before the history is null", () => {
    const b2 = build(["g", "g", "r", "r", "g", "g", "g"]);
    const two = buildTf(b2, "m");
    expect(openTurnAt(two, b2, two.first[4] + 5)).toBe(false); // red months 2 and 3 only (month 1, 3 back, is green)
    expect(openTurnAt(m, bs, firstOf(2) + 3)).toBeNull();
  });
  it("is unchanged when the bars after D change", () => {
    const d = firstOf(4) + 6;
    const g = garble(bs, d, (k) => 20 + (k % 3) * 50);
    expect(openTurnAt(buildTf(g, "m"), g, d)).toBe(openTurnAt(m, bs, d));
  });
});

describe("23n E9 every column at D ignores the bars after D", () => {
  const px = (k: number) => 100 + 10 * Math.sin(k / 11) + k * 0.05;
  const bs = days(420, px, (k) => 1e6 + (k % 7) * 1e5);
  const all = (b: DailyBar[], d: number) => {
    const w = buildTf(b, "w");
    const m = buildTf(b, "m");
    const atr = atrSeries(b);
    return { open: openDistAt(b, w, m, atr, d), p1: perfAt(b, d, 5), p2: perfAt(b, d, 21), s1: stage12At(w, d), s2: changeOfCharacterAt(b, zigzag(b, 2, atr), d), s3: sma50TurnAt(b, d), s4: accumulationAt(b, d), s6: openTurnAt(m, b, d) };
  };
  it("changing or cutting off the future leaves the columns unchanged", () => {
    for (const d of [260, 301, 333, 377, 410]) {
      const base = all(bs, d);
      expect(all(garble(bs, d, (k) => 30 + (k % 9) * 25), d)).toEqual(base);
      expect(all(bs.slice(0, d + 1), d)).toEqual(base);
    }
  });
});

describe("23n E9 report, log row and CSV columns", () => {
  const tr = (scanId: string, netR: number, htf: Record<string, unknown>) =>
    ({ arm: "stop", scanId, netR, controlNetR: 0, path: { atrEntry: 2 }, htf }) as unknown as FunnelTrade;
  const trades = [
    tr("2024-01-02", 1, { d_opens_cal: "up", e9_1: true, m_open_dist_pct: 0.5, w_open_dist_pct: 1.5, m_open_dist_atr: 0.4, w_open_dist_atr: 0.9 }),
    tr("2024-06-03", -1, { d_opens_cal: "down", e9_1: true, e9_7: true, m_open_dist_pct: -2, w_open_dist_pct: -1, m_open_dist_atr: -1, w_open_dist_atr: -0.5 }),
    tr("2024-09-03", 0.5, { d_opens_cal: "up", e9_7: false, m_open_dist_pct: 7, w_open_dist_pct: 0.3, m_open_dist_atr: 2.5, w_open_dist_atr: 0.1 }),
  ];
  const md = e9Lines(trades, { date: "d", commit: "c", from: "2024-01-01", to: "2024-12-31", symbols: 1, cuts: { mid: "2024-06-01", heldFrom: null } }).join("\n");
  it("each test against the bare base, E3-1 and its control, with its overlap with E3-1", () => {
    expect(md).toContain("**Bare base:** 3 trades, net exp 0.167R");
    expect(md).toContain("**E3-1 reference** (close above the calendar monthly and weekly opens): 2 trades, net exp 0.750R");
    // E9-1: trades 1 and 2 (net exp 0), overlap with E3-1 is 1 of 2 = 50%, vs bare base −0.167, vs E3-1 −0.75
    expect(md).toContain("| E9-1 |");
    expect(md).toMatch(/\| E9-1 \|[^|]*\| 2 \| 66\.7% \| 50\.0% \| 0\.000 \| 0\.000 \| -0\.167 \| -0\.750 \| 0\.000 \| fail \|/);
  });
  it("the calendar-open split and the open-distance bands are reported", () => {
    expect(md).toContain("**E9-7 calendar-open version (split, not a try):**");
    expect(md).toContain("| ≥ +0.25% above the weekly open and ≥ +1% above the monthly open | 1 | 0.500 |"); // trade 3 only: trade 1 is 0.5% above the monthly open
  });
  it("experiment rows have the log's 14 cells and name the test", () => {
    const r = e9ExperimentRow(E9_TESTS[3], { number: 40, date: "d", commit: "c", reportPath: "r" });
    expect(r.split(" | ")).toHaveLength(14);
    expect(r).toContain("Exploration E9-4");
  });
  it("the trades CSV gets the E9 columns only on E9 runs", () => {
    const withCols = funnelTradesCsv(trades.map((t) => ({ ...t, population: "e9_base", dir: 1, eventTiers: [] }) as unknown as FunnelTrade)).split("\n")[0];
    for (const c of E9_COLS) expect(withCols).toContain(c);
    const plain = funnelTradesCsv([{ ...trades[0], htf: { d_opens_cal: "up" }, population: "e9_base", dir: 1, eventTiers: [] } as unknown as FunnelTrade]).split("\n")[0];
    expect(plain).not.toContain("e9_1");
  });
});
