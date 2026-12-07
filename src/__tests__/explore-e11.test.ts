import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { exitBCases } from "./fixtures/e11/exitb-cases";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import type { Pivot } from "@/lib/harvester/universe/swings";
import { pmxBeyond, reversalEligible, simulateExitB, type Dir, type ExitExtras, type ReversalRule } from "@/lib/eval/stp-sim";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import {
  datedKinds,
  E11_RUNS,
  E11_TRIES,
  E11_VARIANTS,
  e11ExperimentRow,
  e11Lines,
  e11Pairs,
  e11Rule,
  e11Signals,
  e11SimOptions,
  reversalKinds,
  stoppedSummary,
  type DatedKinds,
  type E11Context,
} from "@/lib/eval/explore-e11";

type Q = [number, number, number, number]; // open, high, low, close
const day = (k: number) => Date.UTC(2025, 0, 6 + k) / 1000;
const mk = (q: readonly Q[]): DailyBar[] => q.map(([open, high, low, close], k) => ({ open, high, low, close, volume: 1e6, time: day(k) }));
const always = (labels = ["mkt:brutn"]): ReversalRule["signals"] => () => labels;
const onBars = (js: readonly number[], labels = ["mkt:brutn"]): ReversalRule["signals"] => (j) => (js.includes(j) ? labels : null);

// long: trigger bar 0, fill 100 on bar 1, stop 90 (R = 10), ATR14 2 everywhere, adds out of reach; bar-stop fudge = 0.11 × 2 = 0.22
const run = (q: readonly Q[], extra?: ExitExtras, f = 1) => {
  const b = mk(q);
  return simulateExitB(b, b.map((x) => x.close), b.map(() => 2), f, 1, 100, 10, 90, 0.22, "inside", 100, 1000, 3, extra);
};
const D: Q = [99, 100, 98, 99.5];
const FILL: Q = [100, 101, 99.5, 100.5];
const tail: Q[] = [[101.8, 101.9, 99, 99.5], [99.5, 99.5, 85, 86]]; // opens above a 101.58 bar stop and trades through it, then through 90

describe("23q E11 exit rule (stp-sim ReversalRule)", () => {
  it("a signal at the close of j on a trade at ≥ 1 ATR profit sets the bar stop, live from j + 1; exit B as run is unchanged", () => {
    // bar 2 closes 102.5 (profit 2.5 ≥ ATR 2), low 101.8 → stop 101.58; bar 3 trades down to 101
    const q: Q[] = [D, FILL, [101, 102.8, 101.8, 102.5], ...tail];
    const x = run(q, { reversal: { signals: onBars([2], ["sec:distribution"]) } });
    expect(x).toMatchObject({ reason: "reversal_stop", exitIndex: 3 });
    expect(x.exit).toBeCloseTo(101.58, 9);
    expect(x.reversal).toEqual({ moves: 1, last: ["sec:distribution"] });
    expect(run(q)).toMatchObject({ reason: "stop", exit: 90 });
    expect(run(q).reversal).toBeUndefined();
    // the same signal on bar 3 only (after the bar it would have stopped on) can't act on bar 3 itself
    expect(run(q, { reversal: { signals: onBars([3]) } }).reason).toBe("stop");
  });

  it("eligibility edges: profit exactly 1 ATR qualifies, a hair under doesn't; up to 3R; never once 3R is touched", () => {
    expect(run([D, FILL, [101, 102.5, 101.8, 102], ...tail], { reversal: { signals: always() } }).reason).toBe("reversal_stop");
    expect(run([D, FILL, [101, 102.5, 101.8, 101.99], ...tail], { reversal: { signals: always() } }).reason).toBe("stop");
    expect(reversalEligible(102, 100, 1, 10, 2, false)).toBe(true);
    expect(reversalEligible(101.99, 100, 1, 10, 2, false)).toBe(false);
    expect(reversalEligible(130, 100, 1, 10, 2, false)).toBe(true); // exactly 3R
    expect(reversalEligible(130.01, 100, 1, 10, 2, false)).toBe(false);
    expect(reversalEligible(110, 100, 1, 10, 2, true)).toBe(false); // already touched 3R (trailing)
    expect(reversalEligible(110, 100, 1, 10, null, false)).toBe(false); // no ATR
    expect(reversalEligible(97, 100, -1, 10, 2, false)).toBe(true); // short: profit 3
    // in the simulation: bar 2 touches 130 (3R), bar 3 closes back at 105 with a signal → no E11 move
    const touched: Q[] = [D, FILL, [101, 131, 101, 104], [104, 105.5, 103, 105], [105, 105, 60, 61]];
    expect(run(touched, { reversal: { signals: always() } }).reversal).toEqual({ moves: 0, last: null });
  });

  it("never loosens: a later signal with a lower bar stop leaves the stop where it was", () => {
    // bar 2 sets 101.58; bar 3 (low 101.7, close 102.2, signal) would give 101.48; bar 4 trades to 101.5 → out at 101.58
    const q: Q[] = [D, FILL, [101, 102.8, 101.8, 102.5], [102.4, 102.6, 101.7, 102.2], [102.2, 102.3, 101.5, 101.6], [101.6, 101.6, 85, 86]];
    const x = run(q, { reversal: { signals: always() } });
    expect(x).toMatchObject({ reason: "reversal_stop", exitIndex: 4 });
    expect(x.exit).toBeCloseTo(101.58, 9);
    expect(x.reversal?.moves).toBe(1);
  });

  it("E11d's pmX distance: only when the close is more than 1 ATR beyond the 10 SMA", () => {
    // ten bars before the trigger, so the 10 SMA exists at the signal bar (index 12)
    const pre = (c: number): Q[] => Array.from({ length: 10 }, (): Q => [c, c + 0.5, c - 0.5, c]);
    const sig: Q = [101, 102.8, 101.8, 102.5];
    const far = [...pre(99), D, FILL, sig, ...tail]; // SMA10 at 12 = 99.55: close 2.95 beyond (> ATR 2)
    const near = [...pre(101), D, FILL, sig, ...tail]; // SMA10 = 100.95: 1.55 beyond
    const pmx = { reversal: { signals: always(), pmxAtr: true } };
    expect(run(far, pmx, 11).reason).toBe("reversal_stop");
    expect(run(near, pmx, 11).reason).toBe("stop");
    expect(run(near, { reversal: { signals: always() } }, 11).reason).toBe("reversal_stop"); // E11c ignores it
    const closes = near.map((x) => x[3]);
    expect(pmxBeyond(closes, 12, 1, 2)).toBe(false);
    expect(pmxBeyond(closes, 12, 1, 1.5)).toBe(true);
    expect(pmxBeyond(closes, 5, 1, 0)).toBe(false); // fewer than 10 closes: no SMA, no pass
  });

  it("shorts mirror it: a bullish signal sets the bar stop above the high, and the rule asks for signals against a short", () => {
    const b = mk([[101, 102, 100, 100.5], [100, 100.5, 99, 99.5], [98.4, 98.5, 97.2, 97.5], [97.5, 99, 97.4, 98.8], [99, 115, 99, 114]]);
    const asked: Dir[] = [];
    const signals: ReversalRule["signals"] = (j, dir) => {
      asked.push(dir);
      return j === 2 ? ["mkt:brutn"] : null;
    };
    const x = simulateExitB(b, b.map((y) => y.close), b.map(() => 2), 1, -1, 100, 10, 110, 0.22, "inside", 100, 1000, 3, { reversal: { signals } });
    expect(x).toMatchObject({ reason: "reversal_stop", exitIndex: 3 });
    expect(x.exit).toBeCloseTo(98.72, 9); // high 98.5 + 0.22
    expect(new Set(asked)).toEqual(new Set([-1]));
  });
});

// ── Signal series ───────────────────────────────────────────────────────────────────────────────

type Row = [number, number, number, number, number];
function weekdayBars(rows: Row[], start = Date.UTC(2025, 0, 6, 14, 30) / 1000): DailyBar[] {
  let t = start;
  return rows.map(([open, high, low, close, volume]) => {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86_400;
    const b = { open, high, low, close, volume, time: t };
    t += 86_400;
    return b;
  });
}

/** 30 falling bars, a well-bid bar (30), then a bearish U-turn on above-average volume (31): BRUTN (v2058) on bar 31. */
function brutnRows(): Row[] {
  const rows: Row[] = Array.from({ length: 30 }, (_, k): Row => [200 - k, 200.3 - k, 199.2 - k, 199.5 - k, 1e6]);
  rows.push([170.6, 172.5, 170.4, 172.2, 1e6]); // above bar 29's high: well bid
  rows.push([172.8, 173, 171, 171.2, 3e6]); // higher high, higher low, red, after a green bar
  return rows;
}
/** 30 flat bars, then a climax bar: close beyond SMA20 ± 3 ATR on > 1.5 × the prior-20 volume. */
const climaxRows = (close: number, volume: number): Row[] => [...Array.from({ length: 30 }, (): Row => [100, 100.5, 99.5, 100, 1e6]), [100, Math.max(100, close) + 0.2, Math.min(100, close) - 0.2, close, volume]];
const ones = (n: number) => Array.from({ length: n }, () => 1);

/** wyckoff.test.ts's accumulation fixture: a fall from 130, then a 40-session base on rising A/D, and a bar D = 50 inside it. */
function accumulationRows(): Row[] {
  const rows: Row[] = [];
  for (let k = 0; k < 10; k++) {
    const c = 130 - k * 2;
    rows.push([c + 1, c + 1.5, c - 0.5, c, 1e6]);
  }
  for (let k = 0; k < 40; k++) rows.push(k % 2 === 0 ? [101.4, 102.2, 101.2, 102, 1.5e6] : [102, 102.1, 101.5, 101.6, 1e6]);
  rows.push([101.8, 102.1, 101.5, 101.8, 1.2e6]);
  return rows;
}
const piv = (kind: "high" | "low", i: number, price: number, confirmedAt: number): Pivot => ({ kind, i, price, confirmedAt, atr: 2 });
const twos = (n: number) => Array.from({ length: n }, () => 2);

/** A deterministic random walk with random volume, for the look-ahead checks. */
function walk(n: number, seed = 7): DailyBar[] {
  let s = seed;
  const r = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const rows: Row[] = [];
  let c = 100;
  for (let k = 0; k < n; k++) {
    const o = c + (r() - 0.5);
    c = Math.max(5, o + (r() - 0.5) * 4);
    rows.push([o, Math.max(o, c) + r() * 1.5, Math.min(o, c) - r() * 1.5, c, 5e5 + r() * 2e6]);
  }
  return weekdayBars(rows);
}

describe("23q E11 signals: each type, on bars ≤ j", () => {
  it("BRUTN against a long (BUTN against a short), from STP v2058's uturnAt", () => {
    const bars = weekdayBars(brutnRows());
    const k = reversalKinds(bars);
    expect(k.long[31]).toContain("brutn");
    expect(k.short[31]).not.toContain("brutn");
    expect(k.long[30]).not.toContain("brutn");
    // the mirror image: a BUTN, named "brutn" on the short side
    const m = weekdayBars(brutnRows().map(([o, h, l, c, v]): Row => [400 - o, 400 - l, 400 - h, 400 - c, v]));
    expect(reversalKinds(m).short[31]).toContain("brutn");
    expect(reversalKinds(m).long[31]).not.toContain("brutn");
    // look-ahead: bars after 31 don't change it; without the volume it doesn't fire
    const more = weekdayBars([...brutnRows(), [171, 180, 171, 179, 9e6], [179, 185, 178, 184, 9e6]]);
    expect(reversalKinds(more).long.slice(0, 32)).toEqual(k.long);
    const quiet = brutnRows();
    quiet[31] = [172.8, 173, 171, 171.2, 0.9e6];
    expect(reversalKinds(weekdayBars(quiet)).long[31]).not.toContain("brutn");
  });

  it("exhaustion: a buying climax is against a long, a selling climax against a short; volume must exceed 1.5 × the average", () => {
    const up = weekdayBars(climaxRows(104, 2e6));
    expect(reversalKinds(up, ones(31), []).long[30]).toContain("exhaustion");
    expect(reversalKinds(up, ones(31), []).short[30]).not.toContain("exhaustion");
    const dn = weekdayBars(climaxRows(96, 2e6));
    expect(reversalKinds(dn, ones(31), []).short[30]).toContain("exhaustion");
    expect(reversalKinds(dn, ones(31), []).long[30]).not.toContain("exhaustion");
    expect(reversalKinds(weekdayBars(climaxRows(104, 1.4e6)), ones(31), []).long[30]).not.toContain("exhaustion");
    // look-ahead: a later bar doesn't change bar 30
    const more = weekdayBars([...climaxRows(104, 2e6), [104, 110, 103, 109, 5e6]]);
    expect(reversalKinds(more, ones(32), []).long[30]).toEqual(reversalKinds(up, ones(31), []).long[30]);
  });

  it("distribution against a long, accumulation against a short (wyckoffSeries, pivots confirmed before j)", () => {
    const acc = weekdayBars(accumulationRows());
    const ka = reversalKinds(acc, twos(51), [piv("high", 0, 131.5, 3)]);
    expect(ka.short[50]).toContain("distribution");
    expect(ka.long[50]).not.toContain("distribution");
    const dist = weekdayBars(accumulationRows().map(([o, h, l, c, v]): Row => [200 - o, 200 - l, 200 - h, 200 - c, v]));
    const kd = reversalKinds(dist, twos(51), [piv("low", 0, 68.5, 3)]);
    expect(kd.long[50]).toContain("distribution");
    expect(kd.short[50]).not.toContain("distribution");
    // a pivot confirmed after j doesn't count
    expect(reversalKinds(dist, twos(51), [piv("low", 0, 68.5, 60)]).long[50]).not.toContain("distribution");
  });

  it("no look-ahead on the whole-series pass (default ATR and k = 2 pivots): every bar ≤ t matches a pass over bars ≤ t", () => {
    const full = walk(320);
    const all = reversalKinds(full);
    let fired = 0;
    for (const t of [60, 120, 200, 260, 319]) {
      const pre = reversalKinds(full.slice(0, t + 1));
      expect(all.long.slice(0, t + 1)).toEqual(pre.long);
      expect(all.short.slice(0, t + 1)).toEqual(pre.short);
    }
    for (const xs of [...all.long, ...all.short]) fired += xs.length;
    expect(fired).toBeGreaterThan(0); // the walk does produce signals, so the comparison is not vacuous
  });
});

describe("23q E11 scopes and options", () => {
  const kinds = (long: Record<string, string[]>, short: Record<string, string[]> = {}): DatedKinds =>
    ({ long: new Map(Object.entries(long)), short: new Map(Object.entries(short)) }) as DatedKinds;
  const spy = kinds({ "2025-01-07": ["brutn"] }, { "2025-01-08": ["exhaustion"] });
  const qqq = kinds({ "2025-01-07": ["brutn", "distribution"] });
  const sec = kinds({ "2025-01-09": ["distribution"] });
  const ctx: E11Context = [["mkt", spy], ["mkt", qqq], ["sec", sec], ["ind", null]];
  const dates = ["2025-01-06", "2025-01-07", "2025-01-08", "2025-01-09", "2025-01-10"];

  it("labels by scope and kind, deduplicated; the trade's direction picks the side; no bar or no series → null", () => {
    const all = e11Signals(dates, ctx, ["mkt", "sec", "ind"]);
    expect(all(1, 1)).toEqual(["mkt:brutn", "mkt:distribution"]);
    expect(all(1, -1)).toBeNull();
    expect(all(2, -1)).toEqual(["mkt:exhaustion"]);
    expect(all(3, 1)).toEqual(["sec:distribution"]);
    expect(all(0, 1)).toBeNull();
    expect(all(9, 1)).toBeNull();
  });

  it("E11a reads the market only, E11b the sector and industry only, E11c both; E11d adds the pmX filter", () => {
    expect(e11Rule("E11a", dates, ctx).signals(3, 1)).toBeNull();
    expect(e11Rule("E11a", dates, ctx).signals(1, 1)).toEqual(["mkt:brutn", "mkt:distribution"]);
    expect(e11Rule("E11b", dates, ctx).signals(1, 1)).toBeNull();
    expect(e11Rule("E11b", dates, ctx).signals(3, 1)).toEqual(["sec:distribution"]);
    expect(e11Rule("E11c", dates, ctx).signals(3, 1)).toEqual(["sec:distribution"]);
    expect(e11Rule("E11c", dates, ctx).pmxAtr).toBeUndefined();
    expect(e11Rule("E11d", dates, ctx).pmxAtr).toBe(true);
  });

  it("options: exit B as run untouched; a variant sets the rule on the trade and its controls", () => {
    const base = { size: () => 1 };
    expect(e11SimOptions(base, null, dates, ctx)).toBe(base);
    const o = e11SimOptions(base, "E11b", dates, ctx) as unknown as { exit: () => { reversal: ReversalRule }; controlExit: { reversal: ReversalRule } };
    expect(o.exit().reversal.signals(3, 1)).toEqual(["sec:distribution"]);
    expect(o.controlExit.reversal.signals(3, 1)).toEqual(["sec:distribution"]);
    expect(E11_VARIANTS).toEqual(["E11a", "E11b", "E11c", "E11d"]);
    expect(E11_TRIES).toBe(4);
    expect(E11_RUNS.map(([p]) => p)).toEqual(["e11_exitB", "e11_E11a", "e11_E11b", "e11_E11c", "e11_E11d"]);
  });

  it("datedKinds keys the non-empty bars by session date", () => {
    const bars = weekdayBars(brutnRows());
    const d = datedKinds(bars);
    expect([...d.long.values()].flat()).toContain("brutn");
    expect(d.long.size).toBe(reversalKinds(bars).long.filter((x) => x.length).length);
  });
});

describe("23q E11 report", () => {
  const t = (over: Partial<FunnelTrade>): FunnelTrade =>
    ({ symbol: "AAA", scanId: "2025-03-03", dir: 1, type: "butn", arm: "stop", netR: 0, controlNetR: 0, reason: "stop", reached3R: false, path: { atrEntry: 2 }, ...over }) as FunnelTrade;

  it("pairs by setup; the stopped summary counts the tail given up and the R saved", () => {
    const base = [t({ population: "e11_exitB", netR: 5, reached3R: true }), t({ population: "e11_exitB", symbol: "BBB", netR: -1 }), t({ population: "e11_exitB", symbol: "CCC", netR: 2 })];
    const v = [
      t({ population: "e11_E11c", netR: 0.8, reason: "reversal_stop", e11: { moves: 1, last: ["mkt:brutn"] } }),
      t({ population: "e11_E11c", symbol: "BBB", netR: 0.6, reason: "reversal_stop", e11: { moves: 1, last: ["sec:distribution"] } }),
      t({ population: "e11_E11c", symbol: "DDD", netR: 1 }), // no exit B twin
    ];
    const pairs = e11Pairs(v, base);
    expect(pairs.map((p) => p.v.symbol)).toEqual(["AAA", "BBB"]);
    const s = stoppedSummary(pairs, 2);
    expect(s).toMatchObject({ stopped: 2, paired: 2, bReached3R: 1, reversed: 1 });
    expect(s.rGivenUp).toBeCloseTo(4.2, 9);
    expect(s.rSaved).toBeCloseTo(1.6, 9);
    expect(s.net).toBeCloseTo(-2.6, 9);

    const meta = { date: "d", commit: "c", from: "2025-01-01", to: "2025-12-31", symbols: 3, cuts: { mid: "2025-06-01", heldFrom: null } };
    const md = e11Lines([...base, ...v], meta).join("\n");
    expect(md).toContain("# Exploration E11: market and sector reversal protection");
    expect(md).toContain("docs/WORKFLOW.md 23q");
    expect(md).toMatch(/\| E11c \| 2 \| 2 \| 0\.700 \| 2\.000 \| 1 \(50\.0%\) \| 4\.2 \| 1 \(50\.0%\) \| 1\.6 \| -2\.6 \|/);
    expect(md).toMatch(/\| E11c \| mkt:brutn \| 1 \| 1 \| 1 \| -4\.2 \|/);
    expect(md).toMatch(/\| E11c \| sec:distribution \| 1 \| 1 \| 1 \| 1\.6 \|/);
    expect(md).not.toMatch(/\| E11a \| sec:/); // E11a lists market signals only
  });

  it("the pre-run experiment row has the log's 14 columns", () => {
    const row = e11ExperimentRow("E11d", { number: 41, date: "2026-12-07", commit: "abc", reportPath: "scripts/output/explore-e11-2026-12-07.md" });
    expect(row.split(" | ")).toHaveLength(14);
    expect(row).toContain("Exploration E11 E11d");
    expect(row).toContain("Tries: 4");
  });
});

describe("23q proof of no change: exit B is byte-identical to main", () => {
  // exitb-default-main.json was written by fixtures/e11/exitb-cases.ts run on main @ ae44111 (424 exits:
  // stops, gaps, breakeven after adds, the 3R trail, earnings bar stop and sale, end of data), then
  // rewritten by 23p2 when exit B's default event rule went back to v1 (2 exits changed; the 23p file is
  // kept as exitb-23p-be1atr.json, see event-rule-default.test.ts)
  const main = readFileSync(join(__dirname, "fixtures/e11/exitb-default-main.json"), "utf8");
  const noRecord = (x: object) => {
    const { reversal, ...rest } = x as { reversal?: unknown };
    void reversal;
    return rest;
  };

  it("with no E11 rule set, every exit matches main byte for byte (and carries no reversal record)", () => {
    expect(exitBCases()).toBe(main);
  });

  it("with an E11 rule that never fires, every exit matches main apart from the reversal record", () => {
    // main's simulateExitB already writes eventTiers: [] whenever any extras object is passed, so the cases
    // that had none on main (ex: null) drop that empty list here; every other field must match
    const strip = (x: object) => {
      const r = noRecord(x) as { ex: unknown; eventTiers?: unknown[] };
      if (r.ex === null && Array.isArray(r.eventTiers) && r.eventTiers.length === 0) delete r.eventTiers;
      return r;
    };
    expect(exitBCases({ reversal: { signals: () => null } }, strip)).toBe(main);
    expect(exitBCases({ reversal: { signals: () => [] } }, strip)).toBe(main);
  });

  it("the cases can see the rule: one that always fires changes some exits", () => {
    const fired = JSON.parse(exitBCases({ reversal: { signals: () => ["mkt:brutn"] } }, noRecord)) as Array<{ reason: string }>;
    expect(fired.some((x) => x.reason === "reversal_stop")).toBe(true);
    expect(JSON.stringify(fired)).not.toBe(main);
  });
});
