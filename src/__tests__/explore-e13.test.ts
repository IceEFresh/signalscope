import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { atrSeries, initialShares, isHeadline, type Setup } from "@/lib/eval/stp-sim";
import { pairKey, simulateFunnelSymbol, symbolCandidates, type Candidate, type FunnelTrade } from "@/lib/eval/funnel-sim";
import {
  annotatePostStop,
  E13_RUNS,
  E13_TRIES,
  E13_VARIANTS,
  E13A_ATR,
  e13ExperimentRow,
  e13Lines,
  e13Pairs,
  e13SimOptions,
  e13StopRule,
  median,
  stopStats,
} from "@/lib/eval/explore-e13";
import { insideDefaultCases, insideInput, insideWalk } from "./fixtures/e13/inside-default-cases";

const mkBars = (rows: Array<[number, number, number, number]>): DailyBar[] =>
  rows.map(([o, h, l, c], k) => ({ open: o, high: h, low: l, close: c, volume: 1e6, time: Date.UTC(2025, 0, 6, 15) / 1000 + k * 86_400 }));

const cand = (i: number, dir: 1 | -1, entry: number, stop: number, fudge: number): Candidate => ({ setup: { i, dir, entry, stop, fudge, type: "inside" } as Setup, dir }) as unknown as Candidate;

describe("23t E13 default path is unchanged", () => {
  // inside-default-main.json was written by fixtures/e13/inside-default-cases.ts run on main @ 1aa171a (before
  // the stopRule hook existed): every inside setup of a fixed walk, long and short, with its matched controls.
  const main = readFileSync(join(__dirname, "fixtures/e13/inside-default-main.json"), "utf8");

  it("the recorded fixture holds long and short inside-day trades", () => {
    const j = JSON.parse(main) as { trades: Array<{ dir: number; type: string }> };
    expect(j.trades.length).toBeGreaterThan(40);
    expect(j.trades.some((t) => t.dir === 1)).toBe(true);
    expect(j.trades.some((t) => t.dir === -1)).toBe(true);
    expect(j.trades.every((t) => t.type === "inside")).toBe(true);
  });

  it("with no stop rule, every trade, control and count matches main byte for byte", () => {
    expect(insideDefaultCases()).toBe(main);
  });

  it("with E13 unset (the base run), the inside filter and no stop rule give the same bytes", () => {
    const bars = insideWalk();
    const opts = e13SimOptions({ member: () => true, size: () => 1 }, null, bars);
    expect("stopRule" in opts).toBe(false);
    expect(insideDefaultCases(opts)).toBe(main);
  });
});

describe("23t E13 stop rules", () => {
  // bar 2 is the inside bar D, bar 1 the mother bar; ATR14 needs 15 bars so pad the front with a flat range of 2
  const pad = Array.from({ length: 20 }, () => [100, 101, 99, 100] as [number, number, number, number]);
  const bars = mkBars([...pad, [100, 106, 98, 104], [102, 104, 100, 103]]);
  const D = bars.length - 1;
  const atr = atrSeries(bars);

  it("E13a: entry − 1.2 × ATR14(D) for a long, entry + 1.2 × ATR14(D) for a short", () => {
    const a = atr[D]!;
    expect(a).toBeGreaterThan(0);
    const rule = e13StopRule("E13a", bars, atr);
    expect(rule.trade(cand(D, 1, 104.5, 99.9, 0.2))).toBeCloseTo(104.5 - E13A_ATR * a, 9);
    expect(rule.trade(cand(D, -1, 99.5, 104.1, 0.2))).toBeCloseTo(99.5 + E13A_ATR * a, 9);
    expect(rule.control(D, 1, 104.5, 0.2)).toBeCloseTo(104.5 - E13A_ATR * a, 9);
    expect(rule.control(D, -1, 99.5, 0.2)).toBeCloseTo(99.5 + E13A_ATR * a, 9);
  });

  it("E13b: the mother bar's low − fudge for a long, its high + fudge for a short", () => {
    const mother = bars[D - 1];
    const rule = e13StopRule("E13b", bars, atr);
    expect(rule.trade(cand(D, 1, 104.5, 99.9, 0.2))).toBeCloseTo(mother.low - 0.2, 9);
    expect(rule.trade(cand(D, -1, 99.5, 104.1, 0.2))).toBeCloseTo(mother.high + 0.2, 9);
    // a control on bar k uses the bar before k and its own fudge
    expect(rule.control(D, 1, 104.5, 0.3)).toBeCloseTo(mother.low - 0.3, 9);
    expect(rule.control(D, -1, 99.5, 0.3)).toBeCloseTo(mother.high + 0.3, 9);
  });

  it("an unusable stop is null: no ATR, no mother bar, or a stop on the wrong side of the entry", () => {
    expect(e13StopRule("E13a", bars, atr).trade(cand(3, 1, 104.5, 99.9, 0.2))).toBeNull(); // ATR14 not formed yet
    expect(e13StopRule("E13b", bars, atr).trade(cand(0, 1, 104.5, 99.9, 0.2))).toBeNull(); // no bar before
    expect(e13StopRule("E13b", bars, atr).trade(cand(D, 1, 90, 85, 0.2))).toBeNull(); // entry below the mother's low − fudge
    expect(e13StopRule("E13b", bars, atr).trade(cand(D, -1, 110, 115, 0.2))).toBeNull(); // entry above the mother's high + fudge
  });

  it("reads only bars up to D (no look-ahead): cutting the data at D gives the same stops", () => {
    const cut = bars.slice(0, D + 1);
    for (const v of E13_VARIANTS) {
      const full = e13StopRule(v, bars).trade(cand(D, 1, 104.5, 99.9, 0.2));
      const part = e13StopRule(v, cut).trade(cand(D, 1, 104.5, 99.9, 0.2));
      expect(part).toBe(full);
    }
  });

  it("the median helper", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});

describe("23t E13 risk, shares and controls on the fixture walk", () => {
  const bars = insideWalk();
  const { input, ctx } = insideInput(bars);
  const cands = symbolCandidates(input, ctx);
  const run = (v: (typeof E13_VARIANTS)[number] | null) => simulateFunnelSymbol(input, cands, "all", "stop", ctx, e13SimOptions({ member: () => true, size: () => 1 }, v, bars));
  const base = run(null);
  const baseline = new Map(base.trades.map((t) => [pairKey(t), t]));

  for (const v of E13_VARIANTS) {
    it(`${v}: stop, risk and shares come from the new stop; sizing is the same dollar risk`, () => {
      const r = run(v);
      expect(r.trades.length).toBeGreaterThan(20);
      const atr = atrSeries(bars);
      for (const t of r.trades) {
        const i = bars.findIndex((b) => barDateOf(b) === t.scanId);
        const expected = v === "E13a" ? t.entry - t.dir * E13A_ATR * atr[i]! : t.dir === 1 ? bars[i - 1].low - input.scanned.info[i].fudge! : bars[i - 1].high + input.scanned.info[i].fudge!;
        expect(t.stop).toBeCloseTo(expected, 9);
        expect(t.risk).toBeCloseTo(Math.abs(t.fill - t.stop), 9);
        expect(t.shares).toBe(initialShares(t.baseRisk, t.risk));
        const twin = baseline.get(pairKey(t));
        if (twin && v === "E13b") {
          // the mother bar contains the inside bar, so its stop is never closer: no more shares at the same dollar risk
          expect(t.dir * (t.entry - t.stop)).toBeGreaterThanOrEqual(twin.dir * (twin.entry - twin.stop) - 1e-9);
          expect(t.shares).toBeLessThanOrEqual(twin.shares);
        }
      }
      expect(e13Pairs(r.trades, base.trades).length).toBeGreaterThan(10);
    });
  }

  it("the matched controls use the same stop rule (their R changes with it, and a stop rule that never applies changes nothing)", () => {
    const r = run("E13b");
    const same = e13Pairs(r.trades, base.trades).filter((p) => p.v.controlNetR != null && p.b.controlNetR != null);
    expect(same.length).toBeGreaterThan(10);
    expect(same.some((p) => p.v.controlNetR !== p.b.controlNetR)).toBe(true);
    // a rule that returns the trigger bar's own stop for trades and controls reproduces the default run
    const passthrough = simulateFunnelSymbol(input, cands, "all", "stop", ctx, {
      member: () => true,
      size: () => 1,
      stopRule: { trade: (c) => c.setup.stop, control: (k, dir, _e, fudge) => (dir === 1 ? bars[k].low - fudge : bars[k].high + fudge) },
    });
    expect(passthrough.trades.map((t) => [t.stop, t.risk, t.netR, t.controlNetR])).toEqual(base.trades.map((t) => [t.stop, t.risk, t.netR, t.controlNetR]));
  });

  it("a null stop skips the trigger and counts it", () => {
    const r = simulateFunnelSymbol(input, cands, "all", "stop", ctx, { member: () => true, size: () => 1, stopRule: { trade: () => null, control: () => null } });
    expect(r.trades).toHaveLength(0);
    expect(r.counts.stopSkip).toBe(cands.length);
  });
});

describe("23t E13 post-stop look", () => {
  const trade = (over: Partial<FunnelTrade>): FunnelTrade => ({ dir: 1, fill: 100, risk: 1, reason: "stop", exitDate: "", ...over }) as FunnelTrade;
  const n = 30;
  const flat = (): Array<[number, number, number, number]> => Array.from({ length: n }, () => [100, 100.5, 99.5, 100]);
  const withBar = (k: number, bar: [number, number, number, number]) => {
    const rows = flat();
    rows[k] = bar;
    return mkBars(rows);
  };

  it("long: a bar within 10 sessions after the exit reaching fill + 3R is a post-stop ≥ 3R; the 11th is not", () => {
    const hit = withBar(15, [100, 103.2, 100, 103]);
    const late = withBar(16, [100, 103.2, 100, 103]);
    const t1 = trade({ exitDate: barDateOf(hit[5])! });
    const t2 = trade({ exitDate: barDateOf(late[5])! });
    annotatePostStop([t1], hit);
    annotatePostStop([t2], late);
    expect(t1.e13).toEqual({ post3R: true }); // 15 = 5 + 10
    expect(t2.e13).toEqual({ post3R: false }); // 16 = 5 + 11
  });

  it("short mirrors it, uses the trade's own risk, and the exit bar itself is not looked at", () => {
    const b = withBar(8, [100, 100, 96.5, 97]);
    const t = trade({ dir: -1, exitDate: barDateOf(b[8])!, risk: 1.2 }); // −3 × 1.2 = 96.4: 96.5 doesn't reach it
    annotatePostStop([t], b);
    expect(t.e13).toEqual({ post3R: false });
    const t2 = trade({ dir: -1, exitDate: barDateOf(b[8])!, risk: 1 });
    annotatePostStop([t2], b);
    expect(t2.e13).toEqual({ post3R: false }); // the only low that reaches 97 is on the exit bar itself
    const t3 = trade({ dir: -1, exitDate: barDateOf(b[7])!, risk: 1 });
    annotatePostStop([t3], b);
    expect(t3.e13).toEqual({ post3R: true });
  });

  it("null when the trade wasn't stopped or fewer than 10 bars follow the exit", () => {
    const b = mkBars(flat());
    const ok = trade({ reason: "trail_stop", exitDate: barDateOf(b[5])! });
    const edge = trade({ exitDate: barDateOf(b[n - 1])! });
    annotatePostStop([ok, edge], b);
    expect(ok.e13).toEqual({ post3R: null });
    expect(edge.e13).toEqual({ post3R: null });
  });

  it("stop statistics: stopped within a day, the median stop in ATR and the post-stop share", () => {
    const ts = [
      trade({ holding: 1, stopAtr: 0.8, e13: { post3R: true } }),
      trade({ holding: 4, stopAtr: 1, e13: { post3R: false } }),
      trade({ reason: "trail_stop", holding: 1, stopAtr: 1.2, e13: { post3R: null } }),
      trade({ reason: "stop_gap", holding: 1, stopAtr: 1.4, e13: { post3R: null } }),
    ];
    expect(stopStats(ts)).toEqual({ trades: 4, fastStopped: 2, medianStopAtr: 1.1, stopped: 3, looked: 2, post3R: 1 });
  });
});

describe("23t E13 report and log rows", () => {
  const t = (over: Partial<FunnelTrade>): FunnelTrade =>
    ({ arm: "stop", dir: 1, type: "inside", symbol: "AAA", scanId: "2025-03-03", reason: "stop", holding: 1, netR: -1, controlNetR: -1, stopAtr: 0.85, path: { atrEntry: 2 }, e13: { post3R: true }, ...over }) as unknown as FunnelTrade;
  const rows: FunnelTrade[] = [];
  for (const [p] of E13_RUNS) for (const dir of [1, -1] as const) rows.push(t({ population: p, dir, symbol: dir === 1 ? "AAA" : "BBB", netR: p === "e13_exitB" ? -1 : -0.5 }));
  const cuts = { mid: "2025-06-01", heldFrom: "2025-09-01" };
  const lines = e13Lines(rows, { date: "2026-12-07", commit: "abc1234", from: "2025-01-02", to: "2025-12-31", symbols: 1, cuts, skipped: { E13a: 2, E13b: 1 } });
  const text = lines.join("\n");

  it("reports long and short separately, with both tries and the base's columns", () => {
    expect(isHeadline(rows[0])).toBe(true);
    expect(text).toContain("## Long");
    expect(text).toContain("## Short");
    expect(text).toContain("| default |");
    expect(text).toContain("| E13a |");
    expect(text).toContain("| E13b |");
    for (const col of ["stopped ≤ 1 day", "median stop (ATR14)", "post-stop ≥ 3R", "half 1", "half 2", "newest 30%", "promotion bar", "paired mean R"]) expect(text).toContain(col);
    expect(text).toContain("Count of tries: 2.");
    expect(text).toContain("2 triggers skipped");
  });

  it("the experiment rows are one line each, name the try and state the count of tries", () => {
    for (const v of E13_VARIANTS) {
      const row = e13ExperimentRow(v, { number: 40, date: "2026-12-07", commit: "abc1234", reportPath: "scripts/output/explore-e13-2026-12-07.md" });
      expect(row.split("\n")).toHaveLength(1);
      expect(row).toContain(`Exploration E13 ${v}`);
      expect(row).toContain(`Tries: ${E13_TRIES}.`);
      expect(row.startsWith("| 40 |")).toBe(true);
    }
    expect(E13_TRIES).toBe(2);
  });
});
