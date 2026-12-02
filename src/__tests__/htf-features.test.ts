import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { activeFvgs, buildTf, completedAt, fvgFeatures, fvgNearSides, HTF_COLS, percentileOf, sectorRank, seriesFeaturesAt, tfFeatures, TFS, type Tf, type TfSeries } from "@/lib/eval/htf-features";
import { atrSeries } from "@/lib/eval/stp-sim";
import { insideAt, uturnAt } from "@/lib/harvester/universe/stp";
import { exhaustionAt, saturationAt } from "@/lib/eval/moves";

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
    expect(levels).toContainEqual({ near: 104.5, far: 107 }); // bearish gap [104.5, 107] from bars 16–18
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

describe("23j review fixes", () => {
  it("the daily calendar week open is cut at the month start (a month that starts midweek resets the week)", () => {
    // Mon 03-31 open 100; Tue 04-01 starts April and a new week, open 90; D = Wed 04-02 closes 95
    const b = days("2025-03-31", [[100, 101, 99, 100], [90, 91, 89, 90], [90, 96, 90, 95]]);
    const f = tfFeatures(b, 3, "d", { daily: b, d: 2 });
    expect(f.opens_cal).toBe("up"); // week open 90 and month open 90 are both below 95; the old key compared with 03-31's 100 and gave "mixed"
  });

  it("buildTf: volume stays null when every daily volume in the period is null; a partly null period sums what exists", () => {
    const rows = Array.from({ length: 10 }, (): [number, number, number, number] => [10, 11, 9, 10]);
    const b = days("2025-03-24", rows);
    for (let k = 0; k < 5; k++) (b[k] as { volume: number | null }).volume = null; // week of 03-24: all null
    (b[7] as { volume: number | null }).volume = null; // 04-02: one null in the week of 04-01 .. 04-04
    const w = buildTf(b, "w"); // 03-24 week; 03-31 alone (April starts midweek); 04-01 .. 04-04
    expect(w.bars).toHaveLength(3);
    expect(w.bars[0].volume).toBeNull();
    expect(w.bars[1].volume).toBe(1e6);
    expect(w.bars[2].volume).toBe(3e6);
  });

  it("a null-volume week gives no inside / butn / brutn trigger", () => {
    const b = walk(300);
    for (let k = 0; k < b.length; k++) (b[k] as { volume: number | null }).volume = null;
    const w = buildTf(b, "w");
    for (let n = 40; n <= w.bars.length; n++) {
      const f = tfFeatures(w.bars, n, "w", { daily: b, d: b.length - 1 });
      expect(f.inside_since).toBeNull();
      expect(f.butn_since).toBeNull();
      expect(f.brutn_since).toBeNull();
    }
  });
});

describe("23j every detector on the weekly series", () => {
  // Weekly bars given directly, as above. A long random walk gives every trigger a chance to fire.
  const wk = walk(500, 11);
  const daily = days("2030-01-07", [[100, 101, 99, 100]]);
  const at = (n: number) => tfFeatures(wk, n, "w", { daily, d: 0 });
  const W = { week: 4, month: 13 };

  it("inside / BUTN / BRUTN since: the weekly features equal the STP definitions on the same bars, and both U-turns occur", () => {
    let butn = 0;
    let brutn = 0;
    let inside = 0;
    for (let n = 40; n <= wk.length; n++) {
      const t = n - 1;
      const sl = wk.slice(0, n);
      const ref = (hit: (k: number) => boolean) => {
        for (let k = t; k >= Math.max(0, t - 20); k--) if (hit(k)) return t - k;
        return null;
      };
      const f = at(n);
      expect(f.butn_since).toBe(ref((k) => uturnAt(sl, k, W) === 1));
      expect(f.brutn_since).toBe(ref((k) => uturnAt(sl, k, W) === -1));
      expect(f.inside_since).toBe(ref((k) => insideAt(sl, k)));
      if (f.butn_since != null) butn++;
      if (f.brutn_since != null) brutn++;
      if (f.inside_since != null) inside++;
    }
    expect(butn).toBeGreaterThan(0);
    expect(brutn).toBeGreaterThan(0);
    expect(inside).toBeGreaterThan(0);
  });

  it("mech1 / mech2 up and down: the weekly features follow the definitions (20 vs 50 SMA side, 10 / 20 relation, close vs the 20 SMA)", () => {
    const closes = wk.map((b) => b.close);
    const m = (p: number, i: number) => (i >= p - 1 ? closes.slice(i - p + 1, i + 1).reduce((a, x) => a + x, 0) / p : null);
    const mech = (k: number, kind: 1 | 2, dir: 1 | -1) => {
      if (k < 1) return false;
      const s10 = m(10, k), s20 = m(20, k), s50 = m(50, k), s10p = m(10, k - 1), s20p = m(20, k - 1);
      if (s10 == null || s20 == null || s50 == null || s10p == null || s20p == null) return false;
      const b = wk[k], p = wk[k - 1];
      if (kind === 1) return dir === 1 ? s20 >= s50 && s10 <= s20 && p.close <= s20p && b.close > s20 : s20 <= s50 && s10 >= s20 && p.close >= s20p && b.close < s20;
      return dir === 1 ? s20 >= s50 && b.close > s20 && s10p <= s20p && s10 > s20 : s20 <= s50 && b.close < s20 && s10p >= s20p && s10 < s20;
    };
    const seen: Record<string, number> = {};
    for (let n = 60; n <= wk.length; n++) {
      const t = n - 1;
      const f = at(n);
      for (const [key, kind, dir] of [["mech1_up_since", 1, 1], ["mech1_dn_since", 1, -1], ["mech2_up_since", 2, 1], ["mech2_dn_since", 2, -1]] as const) {
        let want: number | null = null;
        for (let k = t; k >= Math.max(0, t - 20); k--)
          if (mech(k, kind, dir)) {
            want = t - k;
            break;
          }
        expect(f[key]).toBe(want);
        if (want != null) seen[key] = (seen[key] ?? 0) + 1;
      }
    }
    expect(Object.keys(seen).length).toBeGreaterThanOrEqual(2); // the walk fires at least two of the four kinds
  });

  it("swing support and resistance: the nearest confirmed k = 2 high above and low below, in weekly ATR", () => {
    // 30 flat weeks at 95 (their low of 94 is farther than the 100 low), a rise to a 120 high, a fall to a 100 low, a rise to 110
    const path: Array<[number, number, number, number]> = [
      ...Array.from({ length: 30 }, (): [number, number, number, number] => [95, 96, 94, 95]),
      [96, 104, 95, 103], [103, 112, 102, 111], [111, 120, 110, 118], [117, 118, 112, 113], [112, 113, 106, 107], [107, 108, 100, 101], [101, 105, 100.5, 104], [104, 108, 103, 107], [107, 112, 106, 110],
    ];
    const b = days("2024-01-01", path);
    const f = tfFeatures(b, b.length, "w", { daily, d: 0 });
    const a = atrSeries(b)[b.length - 1]!;
    expect((f.sr_res_atr as number) * a).toBeCloseTo(120 - 110, 6);
    expect((f.sr_sup_atr as number) * a).toBeCloseTo(110 - 100, 6);
  });

  it("Wyckoff: a tight range after a strong trend is a range state; a steady trend with no range is none", () => {
    const trend = Array.from({ length: 60 }, (_, k): [number, number, number, number, number] => [100 + k, 101.5 + k, 99.5 + k, 101 + k, 1e6]);
    const range = Array.from({ length: 40 }, (_, k): [number, number, number, number, number] => [160 + (k % 2), 161.5, 159, 160 + (k % 2), 1e6]);
    const withRange = days("2024-01-01", [...trend, ...range]);
    const r = tfFeatures(withRange, withRange.length, "w", { daily, d: 0 });
    expect(["accumulation", "distribution", "chop"]).toContain(r.wyckoff);
    const noRange = days("2024-01-01", trend);
    expect(tfFeatures(noRange, noRange.length, "w", { daily, d: 0 }).wyckoff).toBe("none");
  });

  it("exhaustion and saturation flags: the weekly features equal moves.ts on the same bars", () => {
    let up = 0;
    for (let n = 40; n <= wk.length; n++) {
      const t = n - 1;
      const sl = wk.slice(0, n);
      const f = at(n);
      const atr = atrSeries(sl);
      const closes = sl.map((b) => b.close);
      expect(f.exh_up).toBe(exhaustionAt(sl, closes, atr, t, 1));
      expect(f.exh_dn).toBe(exhaustionAt(sl, closes, atr, t, -1));
      let hi = -Infinity;
      let lo = Infinity;
      for (let k = Math.max(0, t - 20); k < t; k++) {
        hi = Math.max(hi, sl[k].high);
        lo = Math.min(lo, sl[k].low);
      }
      expect(f.sat_up).toBe(saturationAt(sl, atr, t, 1, hi));
      expect(f.sat_dn).toBe(saturationAt(sl, atr, t, -1, lo));
      if (f.exh_up === true || f.exh_dn === true || f.sat_up === true || f.sat_dn === true) up++;
    }
    expect(up).toBeGreaterThan(0);
  });

  it("opens_cal on the weekly series compares D's close with the calendar month and quarter opens", () => {
    // Jan open 100 (also the quarter open); Feb open 110; D = 02-12
    const rows: Array<[number, number, number, number]> = [];
    for (let k = 0; k < 20; k++) rows.push([100, 101, 99, 100]); // 2025-01-02 .. 01-29 area
    const b = days("2025-01-02", rows);
    const feb = days("2025-02-03", Array.from({ length: 8 }, (): [number, number, number, number] => [110, 111, 109, 110]));
    const all = [...b, ...feb];
    const d = all.length - 1;
    const withClose = (c: number) => all.map((x, i) => (i === d ? { ...x, close: c } : x));
    expect(tfFeatures(withClose(120), 3, "w", { daily: withClose(120), d }).opens_cal).toBe("up");
    expect(tfFeatures(withClose(105), 3, "w", { daily: withClose(105), d }).opens_cal).toBe("mixed"); // above the quarter open, below February's
    expect(tfFeatures(withClose(90), 3, "w", { daily: withClose(90), d }).opens_cal).toBe("down");
  });

  it("weekly fair value gaps through seriesFeaturesAt (fvg: true); monthly has none", () => {
    // 17 flat weeks from Mon 2025-01-06 (the 03-31 week is cut at April 1: one more flat bar), a bullish gap over the next 3 weeks, D = Mon 05-26
    const flat: [number, number, number, number] = [100, 101, 99, 100];
    const rep = (r: [number, number, number, number], n = 5) => Array.from({ length: n }, () => r);
    const b = days("2025-01-06", [...Array.from({ length: 17 }, () => rep(flat)).flat(), ...rep([100, 101, 99, 100.5]), ...rep([101, 104, 100.5, 103.5]), ...rep([104, 106, 103, 105.5]), ...rep([105.5, 106, 105, 105.5])]);
    const d = 100;
    const f = seriesFeaturesAt(b, tfsOf(b), d, { fvg: true });
    expect(f.w_fvg_bull_height_atr).toBeGreaterThan(0);
    expect(f.w_fvg_bull_age).toBe(0); // formed on the last completed week
    expect(f.w_fvg_bull_tested).toBe(0);
    expect(f.w_fvg_bull_dist_atr).toBeGreaterThan(0);
    expect(f.w_fvg_hold_bull).toBe(false);
    expect(f.w_fvg_bear_dist_atr).toBeNull();
    expect("m_fvg_bull_age" in f).toBe(false);
    expect("d_fvg_bull_age" in f).toBe(true);
  });
});
