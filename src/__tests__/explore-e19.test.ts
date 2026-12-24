import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { monthlyAndRolling20Green, p3k3Size } from "@/lib/eval/aligned-v2";
import { P3K3_GATE_STEPS, p3k3Candidates, p3k3SimOptions, type P3k3Candidate } from "@/lib/eval/aligned-v2-sim";
import { simulateFunnelSymbol, type FunnelContext, type FunnelTrade, type SymbolInput } from "@/lib/eval/funnel-sim";
import { computeStpRolling } from "@/lib/harvester/universe/stp-rolling";
import { zigzag } from "@/lib/harvester/universe/swings";
import { optimalEntry } from "@/lib/eval/aligned";
import {
  E19_ALL, E19_POP, E19_TRIES, E19_VARIANTS, e19Diff, e19ExperimentRow, e19Gate, e19HeadlineCount, e19Lines, e19Reference, e19Sanity, e19Sets, e19Size, e19SizeGreen, e19SymbolTrades, newE19GateCounts, sizedR,
} from "@/lib/eval/explore-e19";
import { BASE_RISK_DOLLARS, atrSeries, type Setup } from "@/lib/eval/stp-sim";

/** Weekdays from `start` (a Monday): a steady uptrend with no holidays; `edit` overrides single bars. */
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
const dow = (b: DailyBar) => new Date(`${date(b)}T12:00:00Z`).getUTCDay();
const dom = (b: DailyBar) => Number(date(b).slice(8, 10));

/**
 * A target bar i (a Thursday, day 22-24 of a month: the week starts at i−3, the month about 16 sessions earlier, and
 * i−19 falls in the previous month) with the four opens set exactly. close is the bar's close.
 */
function scenario(o: { month: number; week: number; r20: number; r5: number; close: number }) {
  const base = trend(200);
  const i = base.findIndex((b, k) => k > 60 && dow(b) === 4 && dom(b) >= 22 && dom(b) <= 24);
  const month = date(base[i]).slice(0, 7);
  const jm = base.findIndex((b) => date(b).startsWith(month));
  const jw = i - 3;
  const set = new Map<number, number>([[jm, o.month], [jw, o.week], [i - 19, o.r20], [i - 4, o.r5]]);
  expect(new Set([jm, jw, i - 19, i - 4, i]).size).toBe(5);
  const bars = base.map((b, k) => (k === i ? { ...b, close: o.close } : set.has(k) ? { ...b, open: set.get(k)! } : b));
  return { bars, i };
}
const HI = 90; // an open below the close of 100
const LO = 110; // an open above it
const at = (o: Partial<Record<"month" | "week" | "r20" | "r5", number>>) => scenario({ month: LO, week: LO, r20: LO, r5: LO, close: 100, ...o });

describe("23ak E19 gates (long)", () => {
  const g = (s: ReturnType<typeof scenario>, k: (typeof E19_ALL)[number]) => e19Gate(s.bars, s.i, 1, k);

  it("current (23ak2): no gate beyond the trigger's own trend, as p3k3_all", () => {
    for (const o of [{ week: HI }, { r5: HI }, { month: HI, r20: HI }, {}]) expect(g(at(o), "current")).toBe(true);
  });

  it("E19a: the calendar month OR the rolling-20 open", () => {
    expect(g(at({ month: HI }), "E19a")).toBe(true);
    expect(g(at({ r20: HI }), "E19a")).toBe(true);
    expect(g(at({ week: HI, r5: HI }), "E19a")).toBe(false);
    expect(g(at({}), "E19a")).toBe(false);
  });

  it("E19b: the calendar month open only", () => {
    expect(g(at({ month: HI }), "E19b")).toBe(true);
    expect(g(at({ r20: HI, week: HI, r5: HI }), "E19b")).toBe(false);
  });

  it("E19c: the calendar month AND the week open", () => {
    expect(g(at({ month: HI, week: HI }), "E19c")).toBe(true);
    expect(g(at({ month: HI }), "E19c")).toBe(false);
    expect(g(at({ week: HI }), "E19c")).toBe(false);
    expect(g(at({ month: HI, r5: HI, r20: HI }), "E19c")).toBe(false);
  });

  it("equality is not green, one tick above is", () => {
    for (const k of E19_VARIANTS) {
      const eq = scenario({ month: 100, week: 100, r20: 100, r5: 100, close: 100 });
      expect(g(eq, k)).toBe(false);
      const up = scenario({ month: 99.99, week: 99.99, r20: 99.99, r5: 99.99, close: 100 });
      expect(g(up, k)).toBe(true);
    }
  });
});

describe("23ak E19 gates (short, mirrored)", () => {
  const g = (s: ReturnType<typeof scenario>, k: (typeof E19_ALL)[number]) => e19Gate(s.bars, s.i, -1, k);
  const sh = (o: Partial<Record<"month" | "week" | "r20" | "r5", number>>) => scenario({ month: HI, week: HI, r20: HI, r5: HI, close: 100, ...o });
  it("needs the close below the open", () => {
    expect(g(sh({ month: LO }), "E19a")).toBe(true);
    expect(g(sh({ r20: LO }), "E19a")).toBe(true);
    expect(g(sh({ r20: LO }), "E19b")).toBe(false);
    expect(g(sh({ month: LO }), "E19b")).toBe(true);
    expect(g(sh({ month: LO }), "E19c")).toBe(false);
    expect(g(sh({ month: LO, week: LO }), "E19c")).toBe(true);
    expect(g(sh({}), "current")).toBe(true);
  });
});

describe("23ak E19 first day of a period and missing opens", () => {
  it("on the first session of a month the month open is that day's own open", () => {
    const bars = trend(200);
    const i = bars.findIndex((b, k) => k > 60 && dom(b) <= 3 && date(b).slice(0, 7) !== date(bars[k - 1]).slice(0, 7));
    expect(i).toBeGreaterThan(60);
    const set = (open: number, close: number) => bars.map((b, k) => (k === i ? { ...b, open, close } : b));
    expect(e19Gate(set(99, 100), i, 1, "E19b")).toBe(true);
    expect(e19Gate(set(101, 100), i, 1, "E19b")).toBe(false);
    expect(e19Gate(set(100, 100), i, 1, "E19b")).toBe(false);
  });

  it("on the first session of a week the week open is that day's own open (E19c needs the month too)", () => {
    const bars = trend(200);
    const i = bars.findIndex((b, k) => k > 60 && dow(b) === 1 && dom(b) >= 10 && dom(b) <= 20);
    const mi = bars.findIndex((b) => date(b).startsWith(date(bars[i]).slice(0, 7)));
    const set = (wo: number) => bars.map((b, k) => (k === i ? { ...b, open: wo, close: 100 } : k === mi ? { ...b, open: 90 } : b));
    expect(e19Gate(set(99), i, 1, "E19c")).toBe(true);
    expect(e19Gate(set(100), i, 1, "E19c")).toBe(false);
    expect(e19Gate(set(101), i, 1, "E19c")).toBe(false);
  });

  it("a period that may start before the data has no open, so no gate; a rolling open needs 20 bars", () => {
    const bars = trend(30);
    // bar 3 is in the first month of the data: its month may have started earlier
    expect(e19Gate(bars, 3, 1, "E19b")).toBe(false);
    expect(e19Gate(bars, 3, 1, "E19c")).toBe(false);
    expect(e19Gate(bars, 3, 1, "E19a")).toBe(false); // no open[i−19] either
    expect(e19Gate(bars, 25, 1, "E19a")).toBe(true); // rolling-20 open exists and the trend is green
  });

  it("a bar without an open is not green", () => {
    const s = at({ month: HI });
    const bars = s.bars.map((b, k) => (k === s.bars.findIndex((x) => date(x).startsWith(date(s.bars[s.i]).slice(0, 7))) ? { ...b, open: undefined as unknown as number } : b));
    expect(e19Gate(bars, s.i, 1, "E19b")).toBe(false);
  });
});

describe("23ak E19 current is the existing rule; bars after D change nothing", () => {
  const bars = trend(400, (i, b) => (i % 7 === 3 ? { open: b.close + 0.5 } : i % 11 === 0 ? { open: b.close - 3 } : {}));
  it("current passes every bar; its size input equals monthlyAndRolling20Green on every bar and direction", () => {
    for (let i = 0; i < bars.length; i++) {
      for (const dir of [1, -1] as const) {
        expect(e19Gate(bars, i, dir, "current")).toBe(true);
        expect(e19SizeGreen(bars, i, dir, "current")).toBe(monthlyAndRolling20Green(bars, i, dir));
        expect(e19SizeGreen(bars, i, dir, "E19c")).toBe(monthlyAndRolling20Green(bars, i, dir));
      }
    }
  });

  it("no gate or size input reads a bar after D", () => {
    const i = 300;
    const tail = bars.map((b, k) => (k > i ? { ...b, open: b.open! * 3, close: b.close / 3 } : b));
    for (const k of E19_ALL) for (const dir of [1, -1] as const) {
      expect(e19Gate(tail, i, dir, k)).toBe(e19Gate(bars, i, dir, k));
      expect(e19SizeGreen(tail, i, dir, k)).toBe(e19SizeGreen(bars, i, dir, k));
    }
  });

  it("the variants differ somewhere (the fixture exercises them)", () => {
    for (const k of E19_VARIANTS) expect(bars.some((_, i) => e19Gate(bars, i, 1, k) !== e19Gate(bars, i, 1, "current"))).toBe(true);
  });
});

describe("23ak E19 size input", () => {
  const sg = (s: ReturnType<typeof scenario>, k: (typeof E19_ALL)[number]) => e19SizeGreen(s.bars, s.i, 1, k);
  it("E19a / E19b halve unless the week AND the rolling-5 open are both green", () => {
    for (const k of ["E19a", "E19b"] as const) {
      expect(sg(at({ week: HI, r5: HI }), k)).toBe(true);
      expect(sg(at({ week: HI }), k)).toBe(false);
      expect(sg(at({ r5: HI }), k)).toBe(false);
      expect(sg(at({ month: HI, r20: HI }), k)).toBe(false); // the month no longer sizes
    }
  });
  it("current and E19c keep the month AND rolling-20 input", () => {
    for (const k of ["current", "E19c"] as const) {
      expect(sg(at({ month: HI, r20: HI }), k)).toBe(true);
      expect(sg(at({ month: HI }), k)).toBe(false);
      expect(sg(at({ week: HI, r5: HI }), k)).toBe(false);
    }
  });
  it("equality is not green; a short mirrors", () => {
    expect(sg(scenario({ month: 100, week: 100, r20: 100, r5: 100, close: 100 }), "E19a")).toBe(false);
    const s = scenario({ month: HI, week: HI, r20: HI, r5: HI, close: 100 });
    expect(e19SizeGreen(s.bars, s.i, -1, "E19a")).toBe(false);
    const sh = scenario({ month: LO, week: LO, r20: LO, r5: LO, close: 100 });
    expect(e19SizeGreen(sh.bars, sh.i, -1, "E19a")).toBe(true);
  });

  const cand = (o: Partial<P3k3Candidate>) => ({ sector: "aligned", market: "aligned", industryV2: null, ...o }) as unknown as P3k3Candidate;
  it("keeps every other layer and the 0.25 floor", () => {
    expect(e19Size(cand({}), true)).toBe(1);
    expect(e19Size(cand({}), false)).toBe(0.5);
    expect(e19Size(cand({ sector: "mixed" }), false)).toBe(0.25);
    expect(e19Size(cand({ sector: "mixed", market: "against", industryV2: "mixed" }), false)).toBe(0.25);
    expect(e19Size(cand({ sector: "mixed" }), true)).toBe(0.5);
    expect(e19Size(cand({ industryV2: "against" }), true)).toBe(0.5);
    expect(e19Size(cand({ sector: "against" }), false)).toBe(p3k3Size({ monthlyR20Green: false, sector: "against", market: "aligned", industry: null }));
  });
});

describe("23ak E19 membership, diff and report", () => {
  const trade = (i: number, key: (typeof E19_ALL)[number], extra: Partial<FunnelTrade> = {}) =>
    ({
      arm: "stop", population: E19_POP[key], symbol: `S${i}`, scanId: `202${1 + (i % 4)}-03-01`, netR: 1, controlNetR: 0, stopAtr: 1.8, path: { atrEntry: 2 }, type: "inside", dir: 1,
      dollarNet: BASE_RISK_DOLLARS * 0.5, ...extra,
    }) as unknown as FunnelTrade;

  it("sized R is net dollars over the base risk", () => {
    expect(sizedR(trade(0, "current"))).toBeCloseTo(0.5);
  });

  it("diffs by symbol, date, direction and type", () => {
    const cur = [trade(1, "current"), trade(2, "current"), trade(3, "current")];
    const v = [trade(2, "E19a"), trade(3, "E19a", { type: "butn" }), trade(4, "E19a")];
    const d = e19Diff(cur, v);
    expect(d.added.map((t) => t.symbol + t.type)).toEqual(["S3butn", "S4inside"]);
    expect(d.dropped.map((t) => t.symbol + t.type)).toEqual(["S1inside", "S3inside"]);
    expect(d.kept.map((t) => t.symbol)).toEqual(["S2"]);
  });

  const all = [
    ...Array.from({ length: 400 }, (_, i) => trade(i, "current", { netR: i % 2 ? 1 : 0.2 })),
    ...Array.from({ length: 320 }, (_, i) => trade(i, "E19a", { netR: 1, dir: -1, type: "inside" })),
    ...Array.from({ length: 320 }, (_, i) => trade(i, "E19b", { type: "butn" })),
    ...Array.from({ length: 5 }, (_, i) => trade(i, "E19c", { type: "brutn", dir: -1 })),
    trade(0, "current", { arm: "pullback" as FunnelTrade["arm"] }),
    trade(0, "current", { type: "mech1" }),
  ];
  it("splits the sets by population, stop arm and trigger type only where the headline allows", () => {
    const s = e19Sets(all);
    expect(s.current).toHaveLength(401);
    expect(s.E19a).toHaveLength(320);
    expect(s.E19b).toHaveLength(320);
    expect(s.E19c).toHaveLength(5);
  });

  it("prints the by-variant and by-type rows, sized and unsized R, the bar, the diff table and the count of tries", () => {
    const md = e19Lines(all, { date: "d", commit: "c", from: "2021", to: "2025", symbols: 1, cuts: { mid: "2023-01-01", heldFrom: "2024-01-01" } }).join("\n");
    expect(md).toContain("| variant | group | trades | net exp R | control exp R | vs control R | win rate | ≥ 3R | total R (unsized) | total R (sized) | mean sized R |");
    expect(md).toContain("| E19a | inside short | 320 |");
    expect(md).toContain("| E19b | BUTN long | 320 |");
    expect(md).toContain("| E19c | BRUTN short | 5 |");
    expect(md).toContain("| E19-current | all four | 400 |");
    expect(md).toMatch(/\| E19a \| inside short \| (yes|no)( \| (yes|no))+ \| (PASS|fail) \|/);
    expect(md).toMatch(/\| E19-current \| all four \|.*\| reference \|/);
    expect(md).toContain("| variant | group | added | added mean R | added mean sized R | dropped | dropped mean R | dropped mean sized R | kept | kept mean R |");
    expect(md).toContain("A PASS is a candidate for one vault run");
    expect(md).toContain(`Count of tries: ${E19_TRIES}`);
    expect(E19_TRIES).toBe(3);
  });

  it("writes one log row per try, quoting Chris", () => {
    for (const v of E19_VARIANTS) {
      const row = e19ExperimentRow(v, { number: 50, date: "d", commit: "c", reportPath: "p" });
      expect(row).toMatch(new RegExp(`^\\| 50 \\| d \\| c \\|.*Exploration ${v} \\| pending.*Tries: 3`));
      expect(row).toContain("Monthly open is more significant than the weekly");
      expect(row.split("\n")).toHaveLength(1);
    }
  });
});

describe("23ak E19 symbol run", () => {
  // a saw-toothed uptrend; rolling inside / U-turn setups injected on every session from 260 (the bars after them give fills and exits)
  const bars = (() => {
    let t = Date.UTC(2025, 0, 6, 14, 30) / 1000;
    return Array.from({ length: 420 }, (_, k): DailyBar => {
      const c = 100 + k + (k % 7 === 0 ? -3 : 0) + (k % 23 === 0 ? -9 : 0);
      while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86_400;
      const b = { open: c - 1, high: c + 1.5, low: c - 2, close: c, volume: 3e6, time: t };
      t += 86_400;
      return b;
    });
  })();
  const atr = atrSeries(bars);
  const piv = zigzag(bars, 2);
  const setups: Setup[] = [];
  for (let i = 260; i < bars.length - 40; i++) {
    const entry = bars[i].high + 0.11 * atr[i]!;
    const op = optimalEntry(bars, bars.map((b) => b.close), i, 1, entry, entry - 1, atr[i]!, piv);
    const stop = (op.support ?? bars[i].low) - 0.4 * atr[i]!;
    setups.push({ variant: "rolling", htf: 1, maState: 1, symbol: "S", date: date(bars[i]), i, dir: 1, type: i % 3 === 0 ? "butn" : "inside", firedRules: [], entry, stop, fudge: 0.11 * atr[i]! });
  }
  const input = { symbol: "S", bars, scanned: { setups: [], rollingSetups: setups, info: [] }, pivots: piv, pyramid: { market: [null, null, null], sector: null, industry: null } } as unknown as SymbolInput;
  const ctx: FunnelContext = { sessions: bars.map(date), events: [] };
  const layers = { industry: null, sector: null, market: [null, null, null] };
  const all = e19SymbolTrades({ input, layers, ctx });
  const of = (k: (typeof E19_ALL)[number]) => all.filter((t) => t.population === E19_POP[k]);
  const key = (t: FunnelTrade) => `${t.symbol}|${t.scanId}|${t.dir}|${t.type}|${t.netR}|${t.sizeCombined}|${t.controlNetR}`;

  it("the fixture fires triggers under current and under every variant (the checks below aren't vacuous)", () => {
    for (const k of E19_ALL) expect(of(k).length).toBeGreaterThan(0);
    expect(new Set(all.map((t) => t.type))).toEqual(new Set(["inside", "butn"]));
  });

  it("E19-current reproduces the p3k3_all run on the same triggers, trade for trade, sizes and controls included", () => {
    const c3 = p3k3Candidates(input, layers, ctx);
    const ref = simulateFunnelSymbol(input, c3, "p3k3_all", "stop", ctx, p3k3SimOptions("p3k3_all")).trades;
    expect(ref.length).toBeGreaterThan(0);
    expect(of("current").map(key)).toEqual(ref.map(key));
    expect(e19Reference({ input, layers, ctx }).map(key)).toEqual(ref.map(key));
  });

  it("every trade carries a p3k3 size; a variant's trades obey its own gate", () => {
    const c3 = p3k3Candidates(input, layers, ctx);
    const byDate = new Map(c3.map((c) => [`${c.date}|${c.setup.type}`, c]));
    for (const k of E19_ALL) {
      for (const t of of(k)) {
        const c = byDate.get(`${t.scanId}|${t.type}`)!;
        expect(e19Gate(bars, c.setup.i, c.dir, k)).toBe(true);
        expect(t.sizeCombined).toBe(e19Size(c, e19SizeGreen(bars, c.setup.i, c.dir, k)));
      }
    }
  });

  it("bars after the last trigger change no earlier trade", () => {
    const cut = 380;
    const run = (bs: DailyBar[], ss: Setup[]) =>
      e19SymbolTrades({ input: { ...input, bars: bs, scanned: { setups: [], rollingSetups: ss, info: [] }, pivots: zigzag(bs, 2) } as unknown as SymbolInput, layers, ctx: { sessions: bs.map(date), events: [] } });
    const a = run(bars.slice(0, cut), setups.filter((x) => x.i < cut - 30));
    const tail = bars.map((b, i) => (i >= cut ? { ...b, close: b.close * 2, high: b.high * 2, low: b.low / 2, open: b.open! * 2 } : b));
    const b = run(tail, setups.filter((x) => x.i < cut - 30));
    const keys = (ts: FunnelTrade[]) => ts.filter((t) => t.scanId < date(bars[cut - 45])).map((t) => `${t.population}|${key(t)}`);
    expect(keys(b)).toEqual(keys(a));
  });
});

describe("23ak E19 against the rolling trigger's own trend", () => {
  // a rolling inside trigger needs the rolling-5 and rolling-20 opens green at D (stp-rolling), so for inside the
  // current gate and E19a's always pass; E19b (month only) and E19c (month and week) can still drop the trade
  const series = (monthOpen?: number) => {
    const rows = Array.from({ length: 58 }, (_, k): [number, number, number, number] => {
      const c = 100 + k * 0.5;
      const o = k === 40 && monthOpen != null ? monthOpen : c - 0.3;
      return [o, Math.max(o, c) + 0.6, Math.min(o, c) - 0.6, c];
    });
    const p = rows[56];
    rows[57] = [p[3] - 0.1, p[1] - 0.05, p[2] + 0.05, p[3]];
    const bs = trend(58).map((b, k) => ({ ...b, open: rows[k][0], high: rows[k][1], low: rows[k][2], close: rows[k][3] }));
    bs[57] = { ...bs[57], volume: 1e5 };
    return bs;
  };
  it("a firing rolling inside trigger passes current and E19a; a month open above the close fails E19b and E19c only", () => {
    const green = series();
    const red = series(200); // March opens (bar 40) above the close
    for (const bs of [green, red]) {
      expect(computeStpRolling(bs)).toMatchObject({ trigger: 1, triggerType: "inside" });
      expect(e19Gate(bs, 57, 1, "current")).toBe(true);
      expect(e19Gate(bs, 57, 1, "E19a")).toBe(true);
    }
    expect(e19Gate(green, 57, 1, "E19b")).toBe(true);
    expect(e19Gate(red, 57, 1, "E19b")).toBe(false);
    expect(e19Gate(red, 57, 1, "E19c")).toBe(false);
  });
});

describe("23ak2 regression: E19-current is the p3k3_all population, not the gated p3k3 one", () => {
  // the saw-toothed uptrend of the symbol run, with an inside long, a BUTN long and a BRUTN short injected (the short is
  // against the trend, so it fails the v2 MA gate), plus a calendar Mechanical I long that holds the ticker's position
  const bars = (() => {
    let t = Date.UTC(2025, 0, 6, 14, 30) / 1000;
    return Array.from({ length: 420 }, (_, k): DailyBar => {
      const c = 100 + k + (k % 7 === 0 ? -3 : 0) + (k % 23 === 0 ? -9 : 0);
      while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86_400;
      // bar 291 trades through the BRUTN's entry without gapping it, so the short fills
      const b = k === 291 ? { open: 391.5, high: 392.5, low: 387, close: 388, volume: 3e6, time: t } : { open: c - 1, high: c + 1.5, low: c - 2, close: c, volume: 3e6, time: t };
      t += 86_400;
      return b;
    });
  })();
  const atr = atrSeries(bars);
  const setup = (i: number, dir: 1 | -1, type: string, variant: "rolling" | "calendar"): Setup => {
    const f = 0.11 * atr[i]!;
    return { variant, htf: dir, maState: dir, symbol: "S", date: date(bars[i]), i, dir, type, firedRules: [], entry: dir === 1 ? bars[i].high + f : bars[i].low - f, stop: dir === 1 ? bars[i].low - f : bars[i].high + f, fudge: f };
  };
  const rolling = [setup(262, 1, "inside", "rolling"), setup(290, -1, "brutn", "rolling"), setup(330, 1, "butn", "rolling")];
  const calendar = [setup(250, 1, "mech1", "calendar")];
  const input = { symbol: "S", bars, scanned: { setups: calendar, rollingSetups: rolling, info: [] }, pivots: zigzag(bars, 2), pyramid: { market: [null, null, null], sector: null, industry: null } } as unknown as SymbolInput;
  const ctx: FunnelContext = { sessions: bars.map(date), events: [] };
  const layers = { industry: null, sector: null, market: [null, null, null] };
  const c3 = p3k3Candidates(input, layers, ctx);
  const ref = simulateFunnelSymbol(input, c3, "p3k3_all", "stop", ctx, p3k3SimOptions("p3k3_all")).trades;
  const four = ref.filter((t) => t.type !== "mech1");
  const all = e19SymbolTrades({ input, layers, ctx });
  const cur = all.filter((t) => t.population === E19_POP.current);
  const path = (t: FunnelTrade) => `${t.symbol}|${t.scanId}|${t.dir}|${t.type}|${t.fill}|${t.exitDate}|${t.exit}|${t.netR}|${t.sizeCombined}|${t.controlNetR}`;

  it("the p3k3_all run has an inside long, a BUTN long and a BRUTN short", () => {
    expect(four.map((t) => `${t.type}${t.dir}`)).toEqual(["inside1", "brutn-1", "butn1"]);
  });

  it("the gated p3k3 population (the 23ak bug) loses some of them", () => {
    const gated = simulateFunnelSymbol(input, c3, "p3k3", "stop", ctx, p3k3SimOptions("p3k3")).trades;
    expect(gated.length).toBeLessThan(four.length);
  });

  it("E19-current returns exactly those trades: same entries, exits and R as the p3k3_all path", () => {
    expect(cur.map(path)).toEqual(four.map(path));
    expect(cur.every((t) => t.type !== "mech1")).toBe(true);
  });

  it("the sanity check passes on it, and fails loudly beyond 0.5% or on an empty reference", () => {
    const n = e19HeadlineCount(cur);
    expect(e19Sanity(n, e19HeadlineCount(e19Reference({ input, layers, ctx })))).toMatch(/OK$/);
    expect(e19Sanity(1000, 1005)).toMatch(/OK$/);
    expect(() => e19Sanity(1000, 1006)).toThrow(/0\.5%/);
    expect(() => e19Sanity(2, 11917)).toThrow(/No report written/);
    expect(() => e19Sanity(0, 0)).toThrow();
  });

  it("counts the four-type candidates left after each p3k3 gate", () => {
    const g = newE19GateCounts();
    e19SymbolTrades({ input, layers, ctx }, g);
    expect([...g.keys()]).toEqual(["STP triggers", ...P3K3_GATE_STEPS.map(([s]) => s)]);
    expect(g.get("STP triggers")).toBe(3);
    const v = [...g.values()];
    for (let k = 1; k < v.length; k++) expect(v[k]).toBeLessThanOrEqual(v[k - 1]);
    const md = e19Lines(all, { date: "d", commit: "c", from: "a", to: "b", symbols: 1, cuts: { mid: "2026-01-01", heldFrom: null }, gates: g, sanity: "[explore e19] sanity: x: OK" }).join("\n");
    expect(md).toContain("| STP triggers | 3 |");
    expect(md).toContain("Check: sanity: x: OK");
  });
});
