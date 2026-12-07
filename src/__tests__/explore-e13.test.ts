import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { atrSeries, barFudge, BASE_RISK_DOLLARS, initialShares, simulateExit } from "@/lib/eval/stp-sim";
import { extrasFor, funnelControl, simulateFunnelSymbol, type Candidate, type FunnelTrade } from "@/lib/eval/funnel-sim";
import { E13_RUNS, E13_TRIES, E13A_ATR, e13aStop, e13bStop, e13ExperimentRow, e13Lines, e13SimOptions, stopStats } from "@/lib/eval/explore-e13";
import { walkBars } from "./fixtures/e11/exitb-cases";

const bar = (open: number, high: number, low: number, close: number, k = 0): DailyBar => ({ open, high, low, close, volume: 1e6, time: Date.UTC(2025, 0, 2) / 1000 + k * 86_400 });

describe("23t E13 stop rules", () => {
  // mother bar 100–90, inside bar 98–93; ATR 4 at the inside bar; fudge 0.44
  const bars = [bar(95, 100, 90, 96, 0), bar(95, 98, 93, 97, 1)];
  const atr = [null, 4];
  const fudge = 0.44;

  it("E13a: entry ∓ 1.2 × ATR14(D), long and short; no ATR keeps the default (null)", () => {
    expect(e13aStop(bars, atr, 1, 1, 98 + fudge, fudge)).toBeCloseTo(98.44 - 4.8, 9);
    expect(e13aStop(bars, atr, 1, -1, 93 - fudge, fudge)).toBeCloseTo(92.56 + 4.8, 9);
    expect(e13aStop(bars, atr, 0, 1, 100.44, fudge)).toBeNull();
    expect(E13A_ATR).toBe(1.2);
  });

  it("E13b: the mother bar's low − fudge (shorts: its high + fudge); none before the first bar", () => {
    expect(e13bStop(bars, atr, 1, 1, 98.44, fudge)).toBeCloseTo(90 - 0.44, 9);
    expect(e13bStop(bars, atr, 1, -1, 92.56, fudge)).toBeCloseTo(100 + 0.44, 9);
    expect(e13bStop(bars, atr, 0, 1, 100.44, fudge)).toBeNull();
  });

  it("only inside setups get the rule; the base run and other types keep their stop", () => {
    const c = (type: string) => ({ setup: { type } }) as unknown as Candidate;
    const o = e13SimOptions({ size: () => 1 }, "E13a") as unknown as { stopRule: (c: Candidate) => unknown };
    expect(o.stopRule(c("inside"))).toBe(e13aStop);
    expect(o.stopRule(c("butn"))).toBeNull();
    expect((e13SimOptions({ size: () => 1 }, "E13b") as unknown as { stopRule: (c: Candidate) => unknown }).stopRule(c("inside"))).toBe(e13bStop);
    expect(e13SimOptions({ size: () => 1 }, null)).toEqual({ size: expect.any(Function) });
    expect(E13_RUNS.map(([p]) => p)).toEqual(["e13_base", "e13_E13a", "e13_E13b"]);
    expect(E13_TRIES).toBe(2);
  });
});

describe("23t E13 in the funnel sim: risk, shares and controls from the new stop", () => {
  // A deterministic random walk; hand-made inside (and one butn) candidates at fixed bars, long and short
  const bars = walkBars(400, 41);
  const atr = atrSeries(bars);
  const dates = bars.map((_, k) => `2024-${String(1 + Math.floor(k / 28)).padStart(2, "0")}-${String(1 + (k % 28)).padStart(2, "0")}`);
  const info = bars.map((_, k) => ({ date: dates[k], trigger: 0, triggerRolling: 0, fudge: barFudge(atr[k]) }));
  const mk = (i: number, dir: 1 | -1, type = "inside"): Candidate => {
    const fudge = barFudge(atr[i])!;
    const entry = dir === 1 ? bars[i].high + fudge : bars[i].low - fudge;
    const stop = dir === 1 ? bars[i].low - fudge : bars[i].high + fudge;
    info[i] = { ...info[i], trigger: dir };
    return {
      symbol: "X", date: dates[i], dir, rr: { rr: 3, level: null, openAir: false }, gates: { countertrend: false, gateFinviz: null, pass: true }, rallyUsed: null,
      eventHalf: false, earnings5: null, rank: null, rankNoAir: null, stopAtr: Math.abs(entry - stop) / atr[i]!,
      setup: { variant: "calendar", htf: 1, maState: 1, symbol: "X", date: dates[i], i, dir, type, firedRules: [type], entry, stop, fudge },
    } as unknown as Candidate;
  };
  const cands = [60, 100, 140, 180, 220, 260, 300, 340].flatMap((i, k) => [mk(i, k % 2 ? -1 : 1, k === 3 ? "butn" : "inside")]);
  const input = { symbol: "X", bars, scanned: { info } as never, pivots: [], pyramid: { market: [null, null, null] as [null, null, null], sector: null, industry: null } };
  const ctx = { sessions: [], events: [] };
  const base = { member: () => true, size: () => 1 };
  const sim = (o: object) => simulateFunnelSymbol(input as never, cands, "e13_base", "stop", ctx, o).trades;
  const strip = (ts: FunnelTrade[]) => ts.map(({ population, ...t }) => (void population, t));

  it("with E13 unset, the inside path is unchanged (as run, as the null variant, and with a rule that keeps the default)", () => {
    const b = sim(base);
    expect(b.filter((t) => t.type === "inside").length).toBeGreaterThan(2);
    expect(sim(e13SimOptions(base, null))).toEqual(b);
    expect(sim({ ...base, stopRule: () => null })).toEqual(b);
    expect(sim({ ...base, stopRule: () => () => null })).toEqual(b);
    for (const t of b.filter((x) => x.type === "inside")) expect(t.stop).toBeCloseTo(cands.find((c) => c.date === t.scanId)!.setup.stop, 12);
  });

  it("E13a / E13b: the inside trade's stop, risk, shares and stop in ATR come from the new stop; long and short; the butn trade is untouched", () => {
    const b = sim(base);
    for (const v of ["E13a", "E13b"] as const) {
      const ts = sim(e13SimOptions(base, v));
      const ins = ts.filter((t) => t.type === "inside");
      expect(new Set(ins.map((t) => t.dir))).toEqual(new Set([1, -1]));
      for (const t of ins) {
        const c = cands.find((x) => x.date === t.scanId)!;
        const s = c.setup;
        const want = v === "E13a" ? s.entry - s.dir * 1.2 * atr[s.i]! : s.dir === 1 ? bars[s.i - 1].low - s.fudge : bars[s.i - 1].high + s.fudge;
        expect(t.stop).toBeCloseTo(want, 9);
        expect(t.fill).toBeCloseTo(s.entry, 12);
        expect(t.risk).toBeCloseTo(Math.abs(s.entry - want), 9);
        expect(t.shares).toBe(initialShares(t.baseRisk, t.risk));
        expect(t.stopAtr).toBeCloseTo(Math.abs(s.entry - want) / atr[s.i]!, 9);
        expect(t.path!.riskAtr).toBeCloseTo(t.risk / atr[s.i]!, 9);
        if (v === "E13a") expect(t.stopAtr).toBeCloseTo(1.2, 9);
        // exit B on the new risk, independently recomputed
        const { extra } = extrasFor(s.i + 1, dates, new Set(), undefined);
        expect(t.netR).toBeCloseTo(simulateExit(bars, bars.map((x) => x.close), atr, s.i + 1, s.dir, t.fill, t.risk, want, s.fudge, "inside", "B", t.baseRisk, extra).netR, 12);
      }
      // a wider stop means fewer shares at the same dollar risk
      for (const t of ins) {
        const tb = b.find((x) => x.scanId === t.scanId);
        if (tb && t.risk > tb.risk) expect(t.shares).toBeLessThanOrEqual(tb.shares);
      }
      const butn = strip(ts.filter((t) => t.type === "butn"));
      if (butn.length) expect(butn).toEqual(strip(b.filter((t) => t.type === "butn" && butn.some((x) => x.scanId === t.scanId))));
    }
  });

  it("matched controls use the same rule at their own bar", () => {
    const c = cands[0];
    const s = c.setup;
    for (const rule of [e13aStop, e13bStop]) {
      const ctl = funnelControl(c, bars, bars.map((x) => x.close), atr, dates, info as never, "stop", BASE_RISK_DOLLARS, new Set(), undefined, "after", undefined, undefined, rule)!;
      expect(ctl).not.toBeNull();
      const k = ctl.i;
      const fudge = info[k].fudge!;
      const entry = s.dir === 1 ? bars[k].high + fudge : bars[k].low - fudge;
      const stop = rule(bars, atr, k, s.dir, entry, fudge)!;
      const { extra } = extrasFor(k + 1, dates, new Set(), undefined);
      expect(ctl.netR).toBeCloseTo(simulateExit(bars, bars.map((x) => x.close), atr, k + 1, s.dir, entry, Math.abs(entry - stop), stop, fudge, s.type, "B", BASE_RISK_DOLLARS, extra).netR, 12);
    }
    // no rule: the control's stop is its own bar's low − fudge, as before
    const plain = funnelControl(c, bars, bars.map((x) => x.close), atr, dates, info as never, "stop", BASE_RISK_DOLLARS, new Set(), undefined, "after");
    expect(funnelControl(c, bars, bars.map((x) => x.close), atr, dates, info as never, "stop", BASE_RISK_DOLLARS, new Set(), undefined, "after", undefined, undefined, null)).toEqual(plain);
  });
});

describe("23t E13 report", () => {
  const tr = (population: string, scanId: string, dir: 1 | -1, netR: number, extra: Partial<FunnelTrade> = {}) =>
    ({ population, arm: "stop", symbol: "X", scanId, dir, type: "inside", netR, controlNetR: 0, reason: "target", holding: 5, path: { atrEntry: 2, riskAtr: 0.8, postStopMfeR10: null }, ...extra }) as unknown as FunnelTrade;

  it("stop diagnostics: fill day, within 1 day, within 3 sessions, median stop in ATR, post-stop ≥ 3R", () => {
    const s = stopStats([
      tr("e13_base", "2025-01-02", 1, -1, { reason: "stop", holding: 0, path: { atrEntry: 2, riskAtr: 0.6, postStopMfeR10: 3.5 } as never }),
      tr("e13_base", "2025-01-03", 1, -1, { reason: "stop_gap", holding: 1, path: { atrEntry: 2, riskAtr: 1.0, postStopMfeR10: 1 } as never }),
      tr("e13_base", "2025-01-04", 1, -1, { reason: "stop", holding: 2, path: { atrEntry: 2, riskAtr: 0.8, postStopMfeR10: null } as never }),
      tr("e13_base", "2025-01-05", 1, 0, { reason: "be_stop", holding: 0 }),
    ]);
    expect(s).toEqual({ n: 4, fillDay: 1, within1: 2, within3: 3, medianStopAtr: 0.8, stopped: 3, postKnown: 2, post3R: 1 });
  });

  it("long and short blocks, paired variant − base, the promotion bar and the whole-p3k3_all line", () => {
    const lines = e13Lines(
      [
        tr("e13_base", "2025-01-02", 1, -1, { reason: "stop", holding: 0 }),
        tr("e13_base", "2025-06-02", -1, 1),
        tr("e13_E13a", "2025-01-02", 1, 0.5),
        tr("e13_E13a", "2025-06-02", -1, 2),
        tr("e13_E13b", "2025-01-02", 1, -0.5),
        tr("e13_base", "2025-03-03", 1, 4, { type: "butn" }),
        tr("e13_E13a", "2025-03-03", 1, 4, { type: "butn" }),
      ],
      { date: "d", commit: "c", from: "2025-01-01", to: "2025-12-31", symbols: 1, cuts: { mid: "2025-03-01", heldFrom: null } },
    ).join("\n");
    expect(lines).toContain("### Inside setups, long and short");
    expect(lines).toContain("### Inside longs");
    expect(lines).toContain("### Inside shorts");
    expect(lines).toMatch(/\| E13a \| 2 \| 1\.250 .*\| 2 \| 1\.250 \| 1\.500 \| 1\.000 \| – \| fail \|/);
    expect(lines).toMatch(/### Inside longs[\s\S]*?\| E13a \| 1 \| 0\.500 .*\| 1 \| 1\.500 \|/);
    expect(lines).toMatch(/\| base \| 2 \| 0\.80 \| 50\.0% \| 50\.0% \| 50\.0% \| 1 \(50\.0%\) \| 0 of 0/);
    expect(lines).toMatch(/\| E13a \| 3 \| 6\.5 \| 2\.167 \|/); // whole p3k3_all, every type
    expect(lines).toContain("Count of tries: 2");
  });

  it("the pre-run experiment row has the log's 14 columns", () => {
    const row = e13ExperimentRow("E13b", { number: 40, date: "2026-12-07", commit: "abc", reportPath: "scripts/output/explore-e13-2026-12-07.md" });
    expect(row.split(" | ")).toHaveLength(14);
    expect(row).toContain("Exploration E13 E13b");
    expect(row).toContain("mother bar");
  });
});
