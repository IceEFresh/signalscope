import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { atrSeries, initialShares, isHeadline, scanSymbol, type Setup } from "@/lib/eval/stp-sim";
import { pairKey, type Candidate, type FunnelContext, type FunnelTrade, type StopRule } from "@/lib/eval/funnel-sim";
import { e3SymbolRun, e3SymbolTrades, layersFor, symbolInputFor, type E3SymbolArgs } from "@/lib/eval/e3-symbol";
import { E13A_ATR, e13Pairs } from "@/lib/eval/explore-e13";
import { E14_RUNS, E14_TRIES, E14_VARIANTS, e14ExperimentRow, e14Lines, e14StopRule, type E14Variant } from "@/lib/eval/explore-e14";
import { walk } from "./fixtures/vault/vault-root";
import { e13OutputCases } from "./fixtures/e14/e13-output-cases";

const bars = walk(6000, 7);
const atr = atrSeries(bars);
const sessions = new Set(bars.map((b) => barDateOf(b)!));
const input = symbolInputFor("AAA", bars, sessions, null);
const ctx: FunnelContext = { sessions: [...sessions], events: [] };
const args: E3SymbolArgs = { input, layers: layersFor(new Map(), null, null), ctx, sessions, spyCloseOn: new Map(), secBars: null, sectorEtf: null, industryEtf: null, htf: null };
const info = scanSymbol("AAA", bars, sessions).info;
const run = (v: E14Variant | null, stopRule?: StopRule) =>
  e3SymbolRun({ ...args, run: { population: E14_RUNS.find((r) => r[1] === v)![0], stopRule: stopRule ?? (v ? e14StopRule(v, bars) : undefined) } });
const base = run(null);
const idx = (d: string) => bars.findIndex((b) => barDateOf(b) === d);

describe("23y E14 leaves E13 unchanged", () => {
  it("all three E13 runs, controls and report match main byte for byte", () => {
    expect(e13OutputCases()).toBe(readFileSync(join(__dirname, "fixtures/e14/e13-output-main.json"), "utf8"));
  });
});

describe("23y E14 stop rules", () => {
  const D = 200;
  const a = atr[D]!;
  const c = (dir: 1 | -1) => ({ dir, setup: { i: D, dir, entry: bars[D].high + 0.1, stop: bars[D].low - 0.1, fudge: 0.1 } as Setup }) as unknown as Candidate;

  it("E14a: entry − 1.2 × ATR14(D)", () => {
    expect(e14StopRule("E14a", bars, atr).trade(c(1))).toBeCloseTo(bars[D].high + 0.1 - E13A_ATR * a, 9);
    expect(e14StopRule("E14a", bars, atr).control(D, 1, 100 + bars[D].high, 0.1)).toBeCloseTo(100 + bars[D].high - E13A_ATR * a, 9);
  });

  it("E14b: the default stop 0.5 × ATR14(D) further away, on trades and on the control bar", () => {
    const rule = e14StopRule("E14b", bars, atr);
    expect(rule.trade(c(1))).toBeCloseTo(bars[D].low - 0.1 - 0.5 * a, 9);
    expect(rule.control(D + 3, 1, bars[D + 3].high + 0.2, 0.2)).toBeCloseTo(bars[D + 3].low - 0.2 - 0.5 * atr[D + 3]!, 9);
  });

  it("E14b is long only and null without an ATR", () => {
    const rule = e14StopRule("E14b", bars, atr);
    expect(rule.trade(c(-1))).toBeNull();
    expect(rule.control(D, -1, 50, 0.1)).toBeNull();
    expect(rule.control(3, 1, 100, 0.1)).toBeNull();
  });
});

describe("23y E14 on the fixture walk", () => {
  it("the base run is the E3 run under another population name", () => {
    expect(base.trades.length).toBeGreaterThan(10);
    expect(base.trades.every((t) => t.dir === 1 && t.type === "butn")).toBe(true);
    expect(base.trades.map((t) => ({ ...t, population: "e3_base" }))).toEqual(e3SymbolTrades(args));
  });

  for (const v of E14_VARIANTS) {
    it(`${v}: R and shares come from the new stop, at the same dollar risk; trades pair with the default`, () => {
      const r = run(v);
      expect(r.trades.length).toBeGreaterThan(10);
      for (const t of r.trades) {
        const i = idx(t.scanId);
        const expected = v === "E14a" ? t.entry - E13A_ATR * atr[i]! : bars[i].low - info[i].fudge! - 0.5 * atr[i]!;
        expect(t.stop).toBeCloseTo(expected, 9);
        expect(t.risk).toBeCloseTo(t.fill - t.stop, 9);
        expect(t.shares).toBe(initialShares(t.baseRisk, t.risk));
      }
      expect(e13Pairs(r.trades, base.trades).length).toBeGreaterThan(5);
    });

    it(`${v}: the matched controls are asked for the same rule on their own bar`, () => {
      const rule = e14StopRule(v, bars, atr);
      const seen: Array<[number, number | null, number]> = [];
      const r = run(v, {
        trade: rule.trade,
        control: (k, dir, entry, fudge) => {
          const s = rule.control(k, dir, entry, fudge);
          seen.push([k, s, v === "E14a" ? entry - E13A_ATR * atr[k]! : bars[k].low - fudge - 0.5 * atr[k]!]);
          return s;
        },
      });
      expect(seen.length).toBeGreaterThan(10);
      for (const [, got, want] of seen) expect(got).toBeCloseTo(want, 9);
      const same = e13Pairs(r.trades, base.trades).filter((p) => p.v.controlNetR != null && p.b.controlNetR != null);
      expect(same.some((p) => p.v.controlNetR !== p.b.controlNetR)).toBe(true);
    });
  }

  it("a null stop skips the trigger and counts it", () => {
    const r = run("E14b", { trade: () => null, control: () => null });
    expect(r.trades).toHaveLength(0);
    expect(r.counts.stopSkip).toBeGreaterThan(0);
  });
});

describe("23y E14 report and log rows", () => {
  const t = (over: Partial<FunnelTrade>): FunnelTrade =>
    ({ arm: "stop", dir: 1, type: "butn", symbol: "AAA", scanId: "2025-03-03", reason: "stop", holding: 1, netR: -1, controlNetR: -1, stopAtr: 1.2, path: { atrEntry: 2 }, e13: { post3R: true }, ...over }) as unknown as FunnelTrade;
  const rows = [
    t({ population: "e14_exitB" }),
    t({ population: "e14_exitB", scanId: "2025-10-01" }),
    t({ population: "e14_E14a", netR: -0.5 }),
    t({ population: "e14_E14b", netR: -0.25 }),
    t({ population: "e14_E14b", symbol: "ZZZ" }),
    t({ population: "e14_E14a", symbol: "LOW", path: { atrEntry: 1.2 } as FunnelTrade["path"] }),
  ];
  const lines = e14Lines(rows, { date: "2026-12-14", commit: "abc1234", from: "2025-01-02", to: "2025-12-31", symbols: 1, cuts: { mid: "2025-06-01", heldFrom: "2025-09-01" }, skipped: { E14a: 2, E14b: 0 } });
  const text = lines.join("\n");

  it("has the runs, E13's columns, pairs, unpaired counts, skips and exit reasons", () => {
    expect(isHeadline(rows[0])).toBe(true);
    for (const s of ["| default |", "| E14a |", "| E14b |", "stopped ≤ 1 day", "median stop (ATR14)", "post-stop ≥ 3R", "R per month", "paired mean R", "newest 30%", "Exit reasons", "Count of tries: 2."]) expect(text).toContain(s);
    expect(text).toContain("E14a: 0 only in E14a, 1 only in the default, 2 triggers skipped");
    expect(text).toContain("E14b: 1 only in E14b, 1 only in the default");
    expect(text).toContain("(1 trades across the three runs left out)");
  });

  it("the promotion-bar table has 7 checks per variant", () => {
    const head = lines.find((l) => l.startsWith("| variant |"))!;
    expect(head.split("|").length - 3).toBe(7);
    expect(lines.filter((l) => /^\| E14[ab] \| (yes|no) /.test(l))).toHaveLength(2);
  });

  it("the experiment rows are one line each with the count of tries", () => {
    for (const v of E14_VARIANTS) {
      const row = e14ExperimentRow(v, { number: 40, date: "2026-12-14", commit: "abc1234", reportPath: "scripts/output/explore-e14-2026-12-14.md" });
      expect(row.split("\n")).toHaveLength(1);
      expect(row).toContain(`Exploration ${v}`);
      expect(row).toContain(`Tries: ${E14_TRIES}.`);
      expect(row.startsWith("| 40 |")).toBe(true);
    }
    expect(E14_TRIES).toBe(2);
  });
});
