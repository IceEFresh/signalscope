import { describe, it, expect } from "vitest";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { e3SymbolRun, layersFor, symbolInputFor, type E3SymbolArgs } from "@/lib/eval/e3-symbol";
import type { FunnelContext } from "@/lib/eval/funnel-sim";
import { walk } from "./fixtures/vault/vault-root";
import { E15_VARIANTS, e15Lines, type E15Regimes } from "@/lib/eval/explore-e15";
import { PF_CAPS, PF_CLUSTER_MIN, PF_MODES, PF_RISKS, PF_SAME_DAY_ORDER, PORTFOLIO_RULES, pfControls, pfTrades, portfolioLines, runPortfolio, skipDiagnostics, type PfRules, type PfTrade } from "@/lib/eval/portfolio-sim";
import { simulateExit } from "@/lib/eval/stp-sim";

// Hand-made numbers only: no real results.
const days = (n: number) => Array.from({ length: n }, (_, i) => `2025-01-${String(i + 1).padStart(2, "0")}`);
const S = days(28);
const t = (symbol: string, fill: string, exit: string, r: number, release?: string | null): PfTrade => ({ symbol, fill, exit, r, ...(release !== undefined ? { release } : {}) });
const rules = (o: Partial<PfRules> = {}): PfRules => ({ ...PORTFOLIO_RULES, ...o });

describe("23ag caps and skip counting", () => {
  it("skips at the position cap and counts it", () => {
    const ts = [t("A", "2025-01-02", "2025-01-10", 1), t("B", "2025-01-03", "2025-01-10", 1), t("C", "2025-01-04", "2025-01-10", 1)];
    const r = runPortfolio(ts, S, rules({ maxPositions: 2 }));
    expect([r.taken, r.skippedPositions, r.skippedRisk]).toEqual([2, 1, 0]);
    expect(r.maxConcurrent).toBe(2);
  });
  it("skips at the open-risk cap when positions are free, and counts it separately", () => {
    // 2% each, 6% cap: three fit, the fourth doesn't
    const ts = ["A", "B", "C", "D"].map((s, i) => t(s, `2025-01-0${i + 2}`, "2025-01-20", 1));
    const r = runPortfolio(ts, S, rules({ riskPct: 0.02 }));
    expect([r.taken, r.skippedPositions, r.skippedRisk]).toEqual([3, 0, 1]);
  });
  it("with the defaults (1%, 6%) the risk cap binds at six positions before the ten-position cap", () => {
    const ts = Array.from({ length: 8 }, (_, i) => t(`S${i}`, "2025-01-02", "2025-01-20", 1));
    const r = runPortfolio(ts, S);
    expect([r.taken, r.skippedPositions, r.skippedRisk]).toEqual([6, 0, 2]);
  });
  it("a skipped trade never reaches the equity", () => {
    const ts = [t("A", "2025-01-02", "2025-01-05", 1), t("B", "2025-01-02", "2025-01-05", 50)];
    const r = runPortfolio(ts, S, rules({ maxPositions: 1 }));
    expect(r.finalEquity).toBeCloseTo(101_000, 6);
  });
});

describe("23ag compounding at exit dates", () => {
  it("sizes from realized equity: a later entry sees an earlier exit, an overlapping one doesn't", () => {
    const seq = runPortfolio([t("A", "2025-01-02", "2025-01-03", 2), t("B", "2025-01-04", "2025-01-05", 1)], S);
    // A: +2R of 1,000 = 2,000; B risks 1% of 102,000 = 1,020
    expect(seq.finalEquity).toBeCloseTo(102_000 + 1_020, 6);
    const overlap = runPortfolio([t("A", "2025-01-02", "2025-01-06", 2), t("B", "2025-01-03", "2025-01-05", 1)], S);
    // B enters while A is open: it risks 1,000, not 1,020
    expect(overlap.finalEquity).toBeCloseTo(100_000 + 2_000 + 1_000, 6);
  });
  it("books P&L by exit year and month", () => {
    const r = runPortfolio([t("A", "2024-12-30", "2025-01-03", 1), t("B", "2025-01-06", "2025-02-04", -1)], ["2024-12-30", ...S, "2025-02-04"]);
    expect(r.pnlByYear.get("2024")).toBeUndefined();
    expect(r.pnlByYear.get("2025")).toBeCloseTo(1_000 - 1_010, 6);
    expect(r.monthlyReturns.get("2024-12")).toBeCloseTo(0, 12);
    expect(r.monthlyReturns.get("2025-01")).toBeCloseTo(0.01, 12);
    expect(r.monthlyReturns.get("2025-02")).toBeCloseTo(-1010 / 101_000, 12);
  });
});

describe("23ag drawdown and time under water on a hand-made path", () => {
  // +1R, -1R, -1R, +3R on consecutive sessions; each trade is one day long
  const path = [t("A", "2025-01-02", "2025-01-02", 1), t("B", "2025-01-03", "2025-01-03", -1), t("C", "2025-01-06", "2025-01-06", -1), t("D", "2025-01-07", "2025-01-07", 3)];
  it("finds the max drawdown, its dates and the sessions under water", () => {
    const r = runPortfolio(path, S);
    const e1 = 101_000;
    const e2 = e1 - 1_010;
    const e3 = e2 - 0.01 * e2;
    expect(r.maxDd).toBeCloseTo(e3 / e1 - 1, 9);
    expect(r.ddPeakDate).toBe("2025-01-02");
    expect(r.ddTroughDate).toBe("2025-01-06");
    expect(r.finalEquity).toBeCloseTo(e3 + 3 * 0.01 * e3, 6);
    expect(r.finalEquity).toBeGreaterThan(e1);
    // from the 01-02 high to the 01-07 recovery: sessions 1 (01-02) to 6 (01-07) = 5
    expect(r.underwaterSessions).toBe(5);
  });
  it("counts a never-recovered stretch to the last exit", () => {
    const r = runPortfolio(path.slice(0, 3), S);
    expect(r.underwaterSessions).toBe(4);
  });
  it("has no drawdown on a rising path", () => {
    const r = runPortfolio([t("A", "2025-01-02", "2025-01-03", 1), t("B", "2025-01-06", "2025-01-07", 1)], S);
    expect(r.maxDd).toBe(0);
    expect(r.ddPeakDate).toBeNull();
    expect(r.underwaterSessions).toBe(0);
  });
});

describe("23ag order", () => {
  it("breaks entry-date ties by symbol, whatever the input order", () => {
    const a = [t("BBB", "2025-01-02", "2025-01-09", 1), t("AAA", "2025-01-02", "2025-01-09", -1)];
    for (const ts of [a, [...a].reverse()]) {
      const r = runPortfolio(ts, S, rules({ maxPositions: 1 }));
      expect(r.taken).toBe(1);
      expect(r.finalEquity).toBeCloseTo(99_000, 6); // AAA (-1R) took the slot
    }
  });
  it("same day: entries before exits, so an exiting position still holds its slot on its exit date", () => {
    expect(PF_SAME_DAY_ORDER).toMatch(/entries before exits/);
    const held = runPortfolio([t("A", "2025-01-02", "2025-01-05", 1), t("B", "2025-01-05", "2025-01-08", 1)], S, rules({ maxPositions: 1 }));
    expect([held.taken, held.skippedPositions]).toEqual([1, 1]);
    const next = runPortfolio([t("A", "2025-01-02", "2025-01-05", 1), t("B", "2025-01-06", "2025-01-08", 1)], S, rules({ maxPositions: 1 }));
    expect([next.taken, next.skippedPositions]).toEqual([2, 0]);
  });
  it("same day: an entry is sized from equity before that date's exits", () => {
    const r = runPortfolio([t("A", "2025-01-02", "2025-01-05", 2), t("B", "2025-01-05", "2025-01-08", 1)], S);
    expect(r.finalEquity).toBeCloseTo(100_000 + 2_000 + 1_000, 6); // B risked 1,000, not 1,020
  });
  it("a one-day trade (fill and exit on one date) is taken and booked", () => {
    const r = runPortfolio([t("A", "2025-01-02", "2025-01-02", 1)], S);
    expect(r.taken).toBe(1);
    expect(r.finalEquity).toBeCloseTo(101_000, 6);
  });
});

describe("23ag concurrency and inputs", () => {
  it("reports max, median and the share of sessions at the cap", () => {
    const ts = [t("A", "2025-01-02", "2025-01-06", 0), t("B", "2025-01-03", "2025-01-06", 0)];
    const r = runPortfolio(ts, S, rules({ maxPositions: 2 }));
    // sessions 01-02 .. 01-06 hold 1, 2, 2, 2, 2 positions
    expect(r.maxConcurrent).toBe(2);
    expect(r.medianConcurrent).toBe(2);
    expect(r.shareAtCap).toBeCloseTo(4 / 5, 12);
  });
  it("an empty set gives a flat result", () => {
    const r = runPortfolio([], S);
    expect([r.taken, r.finalEquity, r.maxDd, r.cagr]).toEqual([0, 100_000, 0, null]);
  });
  it("builds trades from FunnelTrade fields, leaving out missing dates and missing controls", () => {
    const ft = [
      { symbol: "A", fillDate: "2025-01-02", exitDate: "2025-01-05", netR: 1.5, controlNetR: 0.5, controlFillDate: "2025-01-03", controlExitDate: "2025-01-04" },
      { symbol: "B", fillDate: "", exitDate: "2025-01-05", netR: 1, controlNetR: null, controlFillDate: null, controlExitDate: null },
      { symbol: "C", fillDate: "2025-01-02", exitDate: "2025-01-05", netR: 1, controlNetR: 1, controlFillDate: null, controlExitDate: null },
    ];
    expect(pfTrades(ft)).toEqual([t("A", "2025-01-02", "2025-01-05", 1.5), t("C", "2025-01-02", "2025-01-05", 1)]);
    expect(pfControls(ft)).toEqual([t("A", "2025-01-03", "2025-01-04", 0.5)]);
  });
});

describe("23ag report", () => {
  it("prints the rules, the same-day order and the descriptive label, and a section per set with the sensitivity lines", () => {
    const md = portfolioLines([{ name: "BUTN-long base", trades: [t("A", "2025-01-02", "2025-01-03", 1), t("B", "2025-02-03", "2025-02-05", -1)] }], [...S, "2025-02-03", "2025-02-05"], { date: "2026-12-15", commit: "abc", from: "2025-01-01", to: "2025-02-05", symbols: 2 }).join("\n");
    expect(md).toMatch(/Descriptive, not a test/);
    expect(md).toContain(PF_SAME_DAY_ORDER);
    for (const s of ["risk 0.5%", "risk 2%", "cap 5 positions", "cap 20 positions", "Worst 5 months", "Monthly returns", "P&L by exit year", "## BUTN-long base"]) expect(md).toContain(s);
    expect(md).toMatch(/Starting equity 100,000/);
    expect(md).toMatch(/at most 10 open positions|At most 10 open positions/i);
  });
});

describe("23ag leaves E15 unchanged", () => {
  const trade = (scanId: string, netR: number, extra: object = {}) => ({ scanId, netR, controlNetR: 0, arm: "stop", path: { atrEntry: 2 }, ...extra }) as unknown as FunnelTrade;
  const regimes = Object.fromEntries(E15_VARIANTS.map((v) => [v, new Map([["2024-01-02", true], ["2024-06-03", false], ["2025-01-02", true]])])) as unknown as E15Regimes;
  it("the control dates on the trades don't change the E15 report", () => {
    const base = [trade("2024-01-02", 1), trade("2024-06-03", -1), trade("2025-01-02", 4)];
    const dated = base.map((x) => ({ ...x, controlFillDate: "2024-01-03", controlExitDate: "2024-01-09" }) as FunnelTrade);
    const meta = { date: "2026-12-15", commit: "abc", from: "2024-01-02", to: "2025-01-02", symbols: 1, cuts: { mid: "2024-09-01", heldFrom: "2024-12-01" } };
    expect(e15Lines(dated, regimes, meta).join("\n")).toBe(e15Lines(base, regimes, meta).join("\n"));
  });
});

describe("23ag control dates are opt-in", () => {
  const bars = walk(6000, 7);
  const sessions = new Set(bars.map((b) => barDateOf(b)!));
  const args: E3SymbolArgs = { input: symbolInputFor("AAA", bars, sessions, null), layers: layersFor(new Map(), null, null), ctx: { sessions: [...sessions], events: [] } as FunnelContext, sessions, spyCloseOn: new Map(), secBars: null, sectorEtf: null, industryEtf: null, htf: null };
  it("off: no trade carries the dates; on: the same trades plus a control fill after the trigger and an exit on or after it", () => {
    const off = e3SymbolRun(args).trades;
    const on = e3SymbolRun({ ...args, controlDates: true }).trades;
    expect(off.length).toBeGreaterThan(0);
    expect(off.every((x) => !("controlFillDate" in x) && !("controlExitDate" in x))).toBe(true);
    expect(on.map((x) => JSON.parse(JSON.stringify({ ...x, controlFillDate: undefined, controlExitDate: undefined })))).toEqual(off.map((x) => JSON.parse(JSON.stringify(x))));
    const withControl = on.filter((x) => x.controlNetR != null);
    expect(withControl.length).toBeGreaterThan(0);
    for (const x of withControl) {
      expect(x.controlFillDate).toBeTruthy();
      expect(x.controlExitDate! >= x.controlFillDate!).toBe(true);
    }
    for (const x of on.filter((y) => y.controlNetR == null)) expect(x.controlFillDate).toBeNull();
  });
});


describe("23ag2 risk released at breakeven", () => {
  const rel = (o: Partial<PfRules> = {}) => rules({ riskPct: 0.02, riskRelease: true, ...o });
  // 2% each, 6% cap: three positions fill the risk cap
  const three = (release: string | null | undefined) => [t("A", "2025-01-02", "2025-01-20", 1, release), t("B", "2025-01-03", "2025-01-20", 1), t("C", "2025-01-04", "2025-01-20", 1)];
  it("a position released at breakeven frees its risk for a later entry; without the release the entry is skipped", () => {
    const later = t("D", "2025-01-10", "2025-01-21", 1);
    const held = runPortfolio([...three("2025-01-08"), later], S, rules({ riskPct: 0.02 }));
    expect([held.taken, held.skippedRisk]).toEqual([3, 1]);
    const freed = runPortfolio([...three("2025-01-08"), later], S, rel());
    expect([freed.taken, freed.skippedRisk]).toEqual([4, 0]);
  });
  it("a trade that never reaches breakeven holds its risk to exit, in both modes", () => {
    const later = t("D", "2025-01-10", "2025-01-21", 1);
    for (const release of [null, undefined]) {
      const r = runPortfolio([...three(release), later], S, rel());
      expect([r.taken, r.skippedRisk]).toEqual([3, 1]);
    }
  });
  it("the release takes effect on its date: an entry on that date sees it released, one the day before does not", () => {
    const base = three("2025-01-10");
    const onDate = runPortfolio([...base, t("D", "2025-01-10", "2025-01-21", 1)], S, rel());
    expect(onDate.taken).toBe(4);
    const before = runPortfolio([...base, t("D", "2025-01-09", "2025-01-21", 1)], S, rel());
    expect(before.taken).toBe(3);
  });
  it("the position cap is unchanged: a released position still holds its slot", () => {
    const ts = [t("A", "2025-01-02", "2025-01-20", 1, "2025-01-03"), t("B", "2025-01-03", "2025-01-20", 1), t("C", "2025-01-10", "2025-01-21", 1)];
    const r = runPortfolio(ts, S, rules({ riskRelease: true, maxPositions: 2 }));
    expect([r.taken, r.skippedPositions, r.skippedRisk]).toEqual([2, 1, 0]);
  });
  it("a trade released after its exit date or never changes nothing: both modes agree when no trade has a release date", () => {
    const ts = [t("A", "2025-01-02", "2025-01-09", 1), t("B", "2025-01-03", "2025-01-10", -1), t("C", "2025-01-06", "2025-01-12", 2)];
    const a = runPortfolio(ts, S, rules({ riskRelease: false }));
    const b = runPortfolio(ts, S, rules({ riskRelease: true }));
    expect([b.taken, b.finalEquity, b.maxDd]).toEqual([a.taken, a.finalEquity, a.maxDd]);
  });
  it("P&L is unchanged by the release: it only changes which trades are taken (sizing is from realized equity)", () => {
    const r = runPortfolio([t("A", "2025-01-02", "2025-01-05", 2, "2025-01-03")], S, rules({ riskRelease: true }));
    expect(r.finalEquity).toBeCloseTo(102_000, 6);
  });
});

describe("23ag2 skip diagnostics", () => {
  // three candidates on 01-02 (a cluster day), one on 01-03, one on 01-04; 2% risk, 6% cap: the 4th and 5th are skipped
  const ts = [t("A", "2025-01-02", "2025-01-20", 2), t("B", "2025-01-02", "2025-01-20", 1), t("C", "2025-01-02", "2025-01-20", 0), t("D", "2025-01-03", "2025-01-20", -1), t("E", "2025-01-04", "2025-01-20", 3)];
  const r = runPortfolio(ts, S, rules({ riskPct: 0.02 }));
  it("counts taken and skipped with their mean R", () => {
    const d = skipDiagnostics(r, ts);
    expect([d.candidates, d.taken, d.skipped]).toEqual([5, 3, 2]);
    expect(d.takenMeanR).toBeCloseTo(1, 12);
    expect(d.skippedMeanR).toBeCloseTo(1, 12); // -1 and 3
    expect(r.skippedTrades.map((x) => [x.symbol, x.reason])).toEqual([["D", "risk"], ["E", "risk"]]);
  });
  it(`gives the share of skips on days with ${PF_CLUSTER_MIN}+ same-day candidates, and the base rate of candidates on such days`, () => {
    expect(PF_CLUSTER_MIN).toBe(3);
    const d = skipDiagnostics(r, ts);
    expect(d.skipShareOnClusterDays).toBe(0); // the skips are on 01-03 and 01-04, one candidate each
    expect(d.candidateShareOnClusterDays).toBeCloseTo(3 / 5, 12);
    const clustered = [t("A", "2025-01-02", "2025-01-20", 1), t("B", "2025-01-02", "2025-01-20", 1), t("C", "2025-01-02", "2025-01-20", 1), t("D", "2025-01-02", "2025-01-20", -1), t("E", "2025-01-03", "2025-01-20", 1)];
    const rc = runPortfolio(clustered, S, rules({ riskPct: 0.02 }));
    const dc = skipDiagnostics(rc, clustered);
    expect(dc.skipped).toBe(2);
    expect(dc.skipShareOnClusterDays).toBeCloseTo(1 / 2, 12); // D is on a cluster day, E is not
  });
  it("no skips: shares and the skipped mean are null", () => {
    const d = skipDiagnostics(runPortfolio([t("A", "2025-01-02", "2025-01-03", 1)], S), [t("A", "2025-01-02", "2025-01-03", 1)]);
    expect([d.skipped, d.skippedMeanR, d.skipShareOnClusterDays]).toEqual([0, null, null]);
  });
});

describe("23ag2 trades carry the release date", () => {
  it("pfTrades and pfControls pass beDate and controlBeDate through, and leave the key out when the field is absent", () => {
    const ft = [{ symbol: "A", fillDate: "2025-01-02", exitDate: "2025-01-09", netR: 1, beDate: "2025-01-05", controlNetR: 0.5, controlFillDate: "2025-01-03", controlExitDate: "2025-01-08", controlBeDate: null }];
    expect(pfTrades(ft)).toEqual([t("A", "2025-01-02", "2025-01-09", 1, "2025-01-05")]);
    expect(pfControls(ft)).toEqual([t("A", "2025-01-03", "2025-01-08", 0.5, null)]);
    expect("release" in pfTrades([{ ...ft[0], beDate: undefined }])[0]).toBe(false);
  });
});

describe("23ag2 report", () => {
  const md = portfolioLines(
    [{ name: "BUTN-long base", trades: [t("A", "2025-01-02", "2025-01-09", 1, "2025-01-06"), t("B", "2025-01-02", "2025-01-10", -1), t("C", "2025-01-02", "2025-01-12", 2), t("D", "2025-02-03", "2025-02-05", -1)] }],
    [...S, "2025-02-03", "2025-02-05"],
    { date: "2026-12-21", commit: "abc", from: "2025-01-01", to: "2025-02-05", symbols: 2 },
  ).join("\n");
  it("prints both modes side by side for the set, and the rule that defines the release", () => {
    for (const m of PF_MODES) expect(md).toContain(m.label);
    expect(md).toContain("### Both modes side by side");
    expect(md).toMatch(/at or beyond the position's weighted average cost/);
    expect(md).toContain("1 of them reach breakeven");
  });
  it("prints the skip diagnostics and the cap x risk grid for both modes", () => {
    expect(md).toContain("### Skip diagnostics");
    expect(md).toContain("Skips on cluster days");
    expect(md).toContain("Open-risk cap x risk per trade");
    for (const cap of PF_CAPS) for (const risk of PF_RISKS) expect(md).toContain(`| ${(cap * 100).toFixed(0)}% | ${(risk * 100).toFixed(1)}% |`);
    expect(PF_CAPS).toEqual([0.06, 0.1, 0.15]);
    expect(PF_RISKS).toEqual([0.005, 0.01]);
  });
  it("keeps the 23ag sections", () => {
    for (const x of ["risk 0.5%", "risk 2%", "cap 5 positions", "cap 20 positions", "Worst 5 months", "Monthly returns", "P&L by exit year", "## BUTN-long base"]) expect(md).toContain(x);
  });
});

describe("23ag2 breakeven date in the simulation (opt-in, log only)", () => {
  // a long: fill 100, risk 1, add level 102 (step 2). Bar 2 reaches it, so the stop moves to the weighted cost from bar 3.
  const bar = (o: number, h: number, l: number, c: number) => ({ open: o, high: h, low: l, close: c, volume: 1e6, time: 0 });
  const bars = [bar(100, 100, 99, 100), bar(100, 100.5, 99.5, 100.2), bar(100.5, 102.5, 100, 102), bar(102, 102.8, 101.5, 102.4), bar(102, 102, 90, 91)];
  const closes = bars.map((b) => b.close);
  const atr = bars.map(() => 1);
  const run = (b: typeof bars, beLog?: { index: number | null }) => simulateExit(b, closes, atr, 1, 1, 100, 1, 99, 0.1, "inside", "B", 100, undefined, beLog);
  it("records the first bar on which the stop in force is at or beyond the weighted cost, after an add", () => {
    const log = { index: null as number | null };
    const x = run(bars, log);
    expect(x.adds).toBeGreaterThan(0);
    expect(log.index).toBe(3);
  });
  it("a trade that never gets its stop to cost records null", () => {
    const flat = [bar(100, 100, 99, 100), bar(100, 100.5, 99.5, 100.2), bar(100.2, 100.8, 99.6, 100.1), bar(100, 100.4, 98, 98.5)];
    const log = { index: null as number | null };
    run(flat, log);
    expect(log.index).toBeNull();
  });
  it("the log never changes the result", () => {
    const log = { index: null as number | null };
    expect(run(bars, log)).toEqual(run(bars));
  });
});

describe("23ag2 breakeven dates are opt-in", () => {
  const bars = walk(6000, 7);
  const sessions = new Set(bars.map((b) => barDateOf(b)!));
  const args: E3SymbolArgs = { input: symbolInputFor("AAA", bars, sessions, null), layers: layersFor(new Map(), null, null), ctx: { sessions: [...sessions], events: [] } as FunnelContext, sessions, spyCloseOn: new Map(), secBars: null, sectorEtf: null, industryEtf: null, htf: null };
  const clean = (x: FunnelTrade) => JSON.parse(JSON.stringify({ ...x, beDate: undefined, controlBeDate: undefined }));
  it("off: no trade carries the fields; on: the same trades plus dates inside each trade's own life", () => {
    const off = e3SymbolRun(args).trades;
    const on = e3SymbolRun({ ...args, beDates: true }).trades;
    expect(off.length).toBeGreaterThan(0);
    expect(off.every((x) => !("beDate" in x) && !("controlBeDate" in x))).toBe(true);
    expect(on.map(clean)).toEqual(off.map((x) => JSON.parse(JSON.stringify(x))));
    expect(on.every((x) => "beDate" in x && "controlBeDate" in x)).toBe(true);
    const got = on.filter((x) => x.beDate != null);
    for (const x of got) {
      expect(x.beDate! > x.fillDate).toBe(true);
      expect(x.beDate! <= x.exitDate).toBe(true);
    }
    // a breakeven stop that was hit implies a release date
    for (const x of on.filter((y) => y.reason === "be_stop")) expect(x.beDate).not.toBeNull();
  });
  it("with controlDates too: the control dates are the same as without beDates", () => {
    const a = e3SymbolRun({ ...args, controlDates: true }).trades;
    const b = e3SymbolRun({ ...args, controlDates: true, beDates: true }).trades;
    expect(b.map((x) => [x.controlFillDate, x.controlExitDate])).toEqual(a.map((x) => [x.controlFillDate, x.controlExitDate]));
    for (const x of b.filter((y) => y.controlBeDate != null)) expect(x.controlBeDate! <= x.controlExitDate!).toBe(true);
  });
});
