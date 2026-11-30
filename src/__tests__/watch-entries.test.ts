import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import type { Pivot } from "@/lib/harvester/universe/swings";
import type { InsiderEvent } from "@/lib/harvester/form4-history";
import { congressEvents, type PtrFiling, type PtrParse } from "@/lib/harvester/house-ptr";
import type { Move } from "@/lib/eval/moves";
import type { SymbolMoves, P3k4Candidate } from "@/lib/eval/moves-sim";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import type { WyckoffBar } from "@/lib/eval/wyckoff";
import {
  chopBreakoutAt,
  chopBreakoutSetups,
  congressWindows,
  convictionAt,
  convictionSize,
  extensionBand,
  insiderWindows,
  sectorRsPoint,
  usualMoveRR,
  vcpAt,
  volspikeWindows,
  windowAt,
  windowMask,
  type WatchWindow,
} from "@/lib/eval/watch-entries";
import { breakoutSplitLines, newWatchStats, WATCH_COMPARISONS, watchCache, watchCandidates, watchEntryLines, watchSimOptions, type WatchCtx } from "@/lib/eval/watch-sim";

type Row = [number, number, number, number] | [number, number, number, number, number];
function weekdayBars(rows: Row[], start = Date.UTC(2025, 0, 6, 14, 30) / 1000): DailyBar[] {
  let t = start;
  return rows.map(([open, high, low, close, volume = 1e6]) => {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86_400;
    const b = { open, high, low, close, volume, time: t };
    t += 86_400;
    return b;
  });
}
const flat = (n: number, c = 100): Row[] => Array.from({ length: n }, () => [c, c + 0.5, c - 0.5, c]);
const dateOf = (b: DailyBar) => new Date(b.time! * 1000).toISOString().slice(0, 10);
const atr2 = (n: number) => Array.from({ length: n }, () => 2);
const range = (start: number, end: number, low: number, high: number) => ({ n: end - start + 1, start, end, high, low });
const wyk = (n: number, at: Record<number, ReturnType<typeof range>>): WyckoffBar[] => Array.from({ length: n }, (_, i) => ({ range: at[i] ?? null, acc: null, dist: null }));
const mv = (endBar: number | null, size: number, extra: Partial<Move> = {}): Move => ({
  dir: 1, startType: "htf", startBar: 0, knownAt: 0, anchor: 0, rangeEdge: null, atrStart: 1, extreme: size, extremeBar: 0, endType: endBar == null ? null : "weekly", endBar, size, legs: 2, pauses: [], duration: 5, failed: false, chop: false, pauseWarnings: 0, ...extra,
});
const det = (moves: Move[], active: Record<number, Move> = {}, n = 60): SymbolMoves =>
  ({ 1: { moves, activeAt: Array.from({ length: n }, (_, i) => active[i] ?? null) }, [-1]: { moves: moves.map((m) => ({ ...m, dir: -1 })), activeAt: Array.from({ length: n }, (_, i) => (active[i] ? { ...active[i], dir: -1 } : null)) } }) as unknown as SymbolMoves;

describe("watch windows", () => {
  const bars = weekdayBars(flat(40));
  const ev = (session: string, code: string, ownerCik = "1"): InsiderEvent =>
    ({ session, acceptance: `${session}T12:00:00Z`, accession: `a${ownerCik}${code}`, ownerCik, officer: true, director: false, tenPct: false, code, signal: code === "P" || code === "S", shares: 100, usd: 1000, transactionDate: null });

  it("the 10-session window edge: the signal session is 0, session 10 is in, 11 is out", () => {
    const w: WatchWindow[] = [{ source: "volspike", dir: 1, start: 5 }];
    expect(windowAt(w, 5, 1)).not.toBeNull();
    expect(windowAt(w, 15, 1)).not.toBeNull();
    expect(windowAt(w, 16, 1)).toBeNull();
    expect(windowAt(w, 4, 1)).toBeNull();
    expect(windowAt(w, 10, -1)).toBeNull(); // the other direction
    expect(windowMask(20, w).map((x, i) => (x ? i : -1)).filter((i) => i >= 0)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });

  it("Form 4 code S, M or A doesn't open a long window; P does; ≥ 2 insiders within 10 sessions is a cluster", () => {
    const d = (i: number) => dateOf(bars[i]);
    expect(insiderWindows(bars, [ev(d(10), "S"), ev(d(11), "M"), ev(d(12), "A")])).toEqual([]);
    const w = insiderWindows(bars, [ev(d(10), "P", "1"), ev(d(18), "P", "2"), ev(d(35), "P", "1")]);
    expect(w.map((x) => [x.start, x.dir, x.cluster])).toEqual([[10, 1, false], [18, 1, true], [35, 1, false]]);
  });

  it("a PTR transaction date before the filing date uses the filing date (the session after it)", () => {
    const sessions = bars.map(dateOf);
    const filing: PtrFiling = { docId: "x", member: "M", filingDate: sessions[20], year: 2025, state: null } as unknown as PtrFiling;
    const parsed = { txns: [{ ticker: "ABC", type: "purchase", amountMid: 8000, transactionDate: sessions[2] }, { ticker: "ABC", type: "sale", amountMid: 8000, transactionDate: sessions[2] }], unparsed: 0, noText: false } as unknown as PtrParse;
    const w = congressWindows(bars, congressEvents(filing, parsed, sessions), "ABC");
    expect(w).toHaveLength(1); // the sale opens nothing
    expect(w[0]).toMatchObject({ source: "congress", dir: 1, start: 21 });
    expect(w[0].filingLagDays).toBeGreaterThan(20);
    expect(congressWindows(bars, congressEvents(filing, parsed, sessions), "XYZ")).toEqual([]);
  });

  it("volume-spike windows take the spike's direction; a flat close opens none", () => {
    expect(volspikeWindows([{ i: 3, dir: 1, ratio: 2 }, { i: 4, dir: -1, ratio: 3 }, { i: 5, dir: null, ratio: 2 }]).map((w) => [w.start, w.dir])).toEqual([[3, 1], [4, -1]]);
  });
});

describe("chop breakout (the fifth trigger)", () => {
  // Range 99.5–100.5 for bars 0–29; ATR 2; bar 30 closes above it
  const mk = (bar: Row, dir: 1 | -1 = 1) => {
    const rows = flat(31);
    rows[30] = bar;
    const bars = weekdayBars(rows);
    return { inp: { bars, atr: atr2(31), wyckoff: wyk(31, { 30: range(0, 29, 99.5, 100.5) }) }, dir };
  };
  it("all three confirmed-breakout filters: volume ≥ 1.5 ×, ≥ 0.25 ATR beyond the edge, close in the top 25%", () => {
    const ok = mk([100.5, 101.2, 100.4, 101.1, 1.5e6]);
    expect(chopBreakoutAt(ok.inp, 30, 1)).toMatchObject({ volume: true, clearance: true, closeTop: true, all: true });
    expect(chopBreakoutAt(ok.inp, 30, 1)!.extensionAtr).toBeCloseTo(0.3, 10);
    expect(chopBreakoutAt(mk([100.5, 101.2, 100.4, 101.1, 1.49e6]).inp, 30, 1)!.volume).toBe(false);
    expect(chopBreakoutAt(mk([100.5, 101.2, 100.4, 100.99, 2e6]).inp, 30, 1)!.clearance).toBe(false); // 0.245 ATR
    expect(chopBreakoutAt(mk([100.5, 102, 100.4, 101.1, 2e6]).inp, 30, 1)!.closeTop).toBe(false);
    expect(chopBreakoutAt(mk([100, 100.4, 99.6, 100.2, 2e6]).inp, 30, 1)).toBeNull(); // inside the range
    expect(chopBreakoutSetups("X", ok.inp).map((s) => [s.i, s.dir, s.type])).toEqual([[30, 1, "chop_brk"]]);
  });
  it("shorts mirrored: a close below the range low, in the bottom 25%", () => {
    const s = mk([99.5, 99.6, 98.8, 98.9, 2e6]);
    expect(chopBreakoutAt(s.inp, 30, -1)).toMatchObject({ all: true });
    expect(chopBreakoutAt(s.inp, 30, 1)).toBeNull();
  });
});

describe("R/R from usual moves", () => {
  const bars = weekdayBars(flat(60));
  const done = [mv(10, 6), mv(20, 6), mv(30, 6)]; // median 6 ATR, known by D = 50
  const inp = (r?: ReturnType<typeof range>) => ({ bars, atr: atr2(60), wyckoff: wyk(60, r ? { 50: r } : {}) });
  it("with an active move: reward = median × ATR − (entry − move low)", () => {
    const u = usualMoveRR(inp(), det(done, { 50: mv(null, 0, { anchor: 96 }) }), 50, 1, 101, 99);
    expect(u).toMatchObject({ basis: "usual", moveLow: 96 });
    expect(u.rr).toBeCloseTo((12 - 5) / 2, 10);
  });
  it("with a trading range only: the range low; with neither: the 20-session low", () => {
    expect(usualMoveRR(inp(range(20, 49, 97, 101)), det(done), 50, 1, 101, 99)).toMatchObject({ moveLow: 97, rr: 4 });
    expect(usualMoveRR(inp(), det(done), 50, 1, 101, 99)).toMatchObject({ moveLow: 99.5, rr: (12 - 1.5) / 2 });
  });
  it("no profile (< 3 completed moves by D): 3R to the 60-session high, basis fallback", () => {
    const b = weekdayBars(flat(60).map((r, k) => (k === 20 ? [100, 110, 99.5, 100] : r)));
    const u = usualMoveRR({ bars: b, atr: atr2(60), wyckoff: wyk(60, {}) }, det([mv(10, 6), mv(20, 6)]), 50, 1, 101, 99);
    expect(u).toMatchObject({ basis: "fallback", rr: 4.5 });
    expect(usualMoveRR(inp(), det([...done.slice(0, 2), mv(55, 6)]), 50, 1, 101, 99).basis).not.toBe("usual"); // the third ends after D
  });
  it("no profile and no 60-session high above the entry (a breakout to new highs): open air, 10 ATR ÷ risk (Chris 2026-11-30)", () => {
    expect(usualMoveRR(inp(), det([]), 50, 1, 101, 99)).toMatchObject({ basis: "open_air", rr: 10 });
    expect(usualMoveRR(inp(), det([]), 50, -1, 99, 101)).toMatchObject({ basis: "open_air", rr: 10 }); // shorts: no 60-session low below
    const b = weekdayBars(flat(60).map((r, k) => (k === 20 ? [100, 101.5, 99.5, 100] : r)));
    expect(usualMoveRR({ bars: b, atr: atr2(60), wyckoff: wyk(60, {}) }, det([]), 50, 1, 101, 99)).toMatchObject({ basis: "fallback", rr: 0.25 }); // a high above: measured, not open air
  });
  it("shorts mirrored", () => {
    const u = usualMoveRR(inp(), det(done, { 50: mv(null, 0, { anchor: 104 }) }), 50, -1, 99, 101);
    expect(u.rr).toBeCloseTo((12 - 5) / 2, 10);
  });
});

describe("conviction", () => {
  // Rising bars: the weekly and monthly opens agree long; a 20-day high on every bar
  const up = weekdayBars(Array.from({ length: 60 }, (_, k): Row => [100 + k, 101 + k, 99.5 + k, 100.8 + k]));
  const base = { bars: up, atr: atr2(60), d: 50, windowStart: 45 };
  it("each point counts once, direction-matched; null data is no point", () => {
    const all = convictionAt({ ...base, dir: 1, chop: true, sectorHtf: 1, sectorRs: true, screens: (k) => (k === 47 ? { F28: true } : {}) as never });
    expect(all).toMatchObject({ sectorHtf: true, sectorRs: true, opens: true, volHigh: true, chop: true, score: 5 });
    const none = convictionAt({ ...base, dir: 1, chop: false, sectorHtf: -1, sectorRs: null, screens: () => ({}) as never });
    expect(none).toMatchObject({ sectorHtf: false, sectorRs: null, volHigh: false, chop: false, score: 1 }); // opens only
    expect(convictionAt({ ...base, dir: 1, chop: false, sectorHtf: null, sectorRs: false }).sectorHtf).toBeNull();
    expect(convictionAt({ ...base, dir: -1, chop: false, sectorHtf: -1, sectorRs: null }).opens).toBe(false);
  });
  it("point 4: F28 or a 20-day high (shorts F08 / F13) on a window session up to D only", () => {
    const at = (screens: Record<string, boolean>, dir: 1 | -1) => convictionAt({ ...base, dir, chop: false, sectorHtf: null, sectorRs: null, screens: (k) => (k === 48 ? screens : {}) as never }).volHigh;
    expect([at({ F25: true }, 1), at({ F22: true }, 1), at({ F08: true }, 1), at({ F08: true }, -1), at({ F13: true }, -1), at({ F28: true }, -1)]).toEqual([true, true, false, true, true, true]);
    const seen: number[] = [];
    convictionAt({ ...base, dir: 1, chop: false, sectorHtf: null, sectorRs: null, screens: (k) => (seen.push(k), {}) as never });
    expect(seen).toEqual([45, 46, 47, 48, 49, 50]);
  });
  it("sector RS: beyond 0 in the direction and moving that way over 5 sessions", () => {
    expect(sectorRsPoint(0.02, 0.01, 1)).toBe(true);
    expect(sectorRsPoint(0.02, 0.03, 1)).toBe(false);
    expect(sectorRsPoint(-0.02, -0.01, -1)).toBe(true);
    expect(sectorRsPoint(null, 0.01, 1)).toBeNull();
  });
  it("tier boundaries 1/2 and 3/4; × 0.5 for an event, floor 0.25", () => {
    expect([0, 1, 2, 3, 4, 5].map((s) => convictionSize(s, false))).toEqual([0.25, 0.25, 0.5, 0.5, 1, 1]);
    expect([1, 2, 4].map((s) => convictionSize(s, true))).toEqual([0.25, 0.25, 0.5]);
  });
});

describe("VCP and extension (descriptive)", () => {
  const n = 60;
  const bars = weekdayBars(flat(n));
  const piv = (kind: "high" | "low", i: number, price: number, confirmedAt = i + 2): Pivot => ({ kind, i, price, confirmedAt, atr: 2 });
  const r = range(20, 49, 90, 110);
  const pulls = (d2: number) => [piv("high", 22, 110), piv("low", 25, 102), piv("high", 30, 109), piv("low", 33, 109 - d2)]; // depths 4 ATR, then d2 / 2
  it("2 contractions at 0.75 × pass; 0.76 × fails; 1 contraction never makes a VCP", () => {
    expect(vcpAt(bars, atr2(n), 50, r, pulls(6))).toMatchObject({ contractions: 2, tight: true });
    expect(vcpAt(bars, atr2(n), 50, r, pulls(6.08))!.tight).toBe(false);
    expect(vcpAt(bars, atr2(n), 50, r, pulls(6).slice(0, 2))).toMatchObject({ contractions: 1, tight: false, vcp: false });
  });
  it("no pivot confirmed after D − 1 enters, and none outside the range", () => {
    const late = [...pulls(6).slice(0, 3), piv("low", 33, 103, 50)];
    expect(vcpAt(bars, atr2(n), 50, r, late)!.contractions).toBe(1);
    expect(vcpAt(bars, atr2(n), 50, range(26, 49, 90, 110), pulls(6))!.contractions).toBe(1);
    expect(vcpAt(bars, atr2(n), 50, null, pulls(6))).toBeNull();
  });
  it("dry-up: the mean of D − 10 … D − 1 below the prior-20 average at D − 10 (window edges)", () => {
    const vol = (dry: number, edge = 1e6) => weekdayBars(flat(n).map((x, k): Row => [...(x as [number, number, number, number]), k >= 40 && k < 50 ? dry : k === 50 ? 1e9 : k === 39 ? edge : 1e6]));
    expect(vcpAt(vol(0.9e6), atr2(n), 50, r, pulls(6))).toMatchObject({ dryup: true, vcp: true });
    expect(vcpAt(vol(1e6), atr2(n), 50, r, pulls(6))!.dryup).toBe(false); // equal
    expect(vcpAt(vol(0.99e6, 1e9), atr2(n), 50, r, pulls(6))!.dryup).toBe(true); // bar D − 11 is in the base, not the dry-up
    const b = vol(0.9e6);
    b[39] = { ...b[39], volume: 30e6 }; // raises the base (D − 30 … D − 11)
    expect(vcpAt(b, atr2(n), 50, r, pulls(6))!.dryup).toBe(true);
  });
  it("extension bands: exactly 1 ATR goes in the ≤ 1 band; shorts measure below the low", () => {
    expect([0.2, 0.25, 0.5, 1, 1.5, 2, 2.01].map(extensionBand)).toEqual(["< 0.25", "0.25–0.5", "0.25–0.5", "0.5–1", "1–2", "1–2", "> 2"]);
    const rows = flat(31);
    rows[30] = [99.5, 99.6, 97.4, 97.5, 2e6];
    const inp = { bars: weekdayBars(rows), atr: atr2(31), wyckoff: wyk(31, { 30: range(0, 29, 99.5, 100.5) }) };
    expect(chopBreakoutAt(inp, 30, -1)!.extensionAtr).toBeCloseTo(1, 10);
  });
});

describe("watch sim options", () => {
  const bars = weekdayBars(flat(60));
  const windows = { insider: [{ source: "insider" as const, dir: 1 as const, start: 20 }], congress: [], volspike: [{ source: "volspike" as const, dir: -1 as const, start: 40 }] };
  const ctx: WatchCtx = {
    bars,
    inp: { bars, pivots: [], atr: atr2(60), triggers: [], breakoutScreen: () => false, wyckoff: wyk(60, {}) },
    det: det([mv(1, 6), mv(2, 6), mv(3, 6)], {}, 60),
    windows,
    sectorHtf: () => null,
    sectorRs: () => null,
    pivotsK1: [],
  };
  const cache = watchCache(ctx);
  const cand = (i: number, type: string, extra: Partial<P3k4Candidate> = {}) =>
    ({ symbol: "X", date: dateOf(bars[i]), dir: 1, setup: { i, type, entry: 100.7, stop: 99.3, dir: 1 }, earnings5: false, eventHalf: false, rr: { rr: 1 }, industry: null, sector: null, market: null, ...extra }) as unknown as P3k4Candidate;
  const opts = watchSimOptions("insider", ctx, cache);

  it("the four STP triggers and the chop breakout count inside the window; EGOP and calendar inside / U-turn types never do", () => {
    expect(opts.member(cand(25, "mech1"))).toBe(true); // usual R/R: (12 − 1.2) / 1.4 > 3
    expect(opts.member(cand(25, "chop_brk"))).toBe(true);
    expect(opts.member(cand(25, "egop"))).toBe(false);
    expect(opts.member(cand(31, "mech1"))).toBe(false); // session 11
    expect(opts.member(cand(25, "mech1", { earnings5: true }))).toBe(false);
    expect(opts.member(cand(25, "mech1", { dir: -1 } as Partial<P3k4Candidate>))).toBe(false);
  });
  it("size 0.25 regardless of layers or conviction (event halving floors at 0.25)", () => {
    expect(opts.size(cand(25, "mech1", { sector: "aligned", market: "aligned", industry: "aligned" } as Partial<P3k4Candidate>))).toBe(0.25);
    expect(opts.size(cand(25, "mech1", { eventHalf: true }))).toBe(0.25);
    expect(opts.tag(cand(25, "mech1", { sector: "aligned", market: "aligned", industry: "aligned" } as Partial<P3k4Candidate>))).toMatchObject({ watchSizeLayer: 1, watchSource: "insider", watchSession: 5 });
  });
  it("one entry per window plus one re-entry after a stop-out inside it", () => {
    const t = (reason: string, exitDate: string) => ({ watchWindow: "insider|1|20", reason, exitDate }) as unknown as FunnelTrade;
    const g = watchSimOptions("insider", ctx, cache);
    expect(g.gate(cand(22, "mech1"), [])).toBe(true);
    const c26 = cand(26, "mech1");
    expect(g.gate(c26, [t("stop", dateOf(bars[24]))])).toBe(true);
    expect(g.tag(c26).watchReentry).toBe(true);
    expect(g.tag(cand(22, "mech1")).watchReentry).toBe(false);
    expect(g.gate(cand(29, "mech1"), [t("stop", dateOf(bars[24])), t("stop", dateOf(bars[27]))])).toBe(false); // a second re-entry
    expect(g.gate(cand(26, "mech1"), [t("trail_stop", dateOf(bars[24]))])).toBe(false); // not a stop-out
    expect(g.gate(cand(29, "mech1"), [t("stop", dateOf(bars[33]))])).toBe(false); // stopped out after the window
  });
  it("controls exclude every window's bars; the pooled run sees every source", () => {
    expect([19, 20, 30, 31, 40, 50, 51].map((k) => opts.controlExclude(k))).toEqual([false, true, true, false, true, true, false]);
    const pooled = watchSimOptions("pooled", ctx, cache);
    expect(pooled.member(cand(45, "mech1", { dir: -1, setup: { i: 45, type: "mech1", entry: 99.3, stop: 100.7, dir: -1 } } as unknown as Partial<P3k4Candidate>))).toBe(true);
  });
  it("a chop breakout wins a same-bar tie with an STP trigger", () => {
    const merged = watchCandidates([cand(25, "mech1"), cand(27, "mech2")], [cand(25, "chop_brk")]);
    expect(merged.map((c) => [c.setup.i, c.setup.type])).toEqual([[25, "chop_brk"], [27, "mech2"]]);
  });
  it("6 provisional comparisons; conviction needs every fold", () => {
    expect(WATCH_COMPARISONS.map((c) => c.id)).toEqual([
      "watch:insider:vs-control:long",
      "watch:congress:vs-control:long",
      "watch:volspike:vs-control:long",
      "watch:volspike:vs-control:short",
      "watch:conviction-hi-vs-lo",
      "watch:chopbreak-vs-other",
    ]);
    expect(WATCH_COMPARISONS.every((c) => c.provisional)).toBe(true);
    expect(WATCH_COMPARISONS.find((c) => c.id === "watch:conviction-hi-vs-lo")!.foldsRequired).toBe(3);
    const hi = { arm: "stop", population: "watch_pooled", watchConviction: 3 } as unknown as FunnelTrade;
    const lo = { ...hi, watchConviction: 2 } as FunnelTrade;
    const cv = WATCH_COMPARISONS.find((c) => c.id === "watch:conviction-hi-vs-lo")!;
    expect([cv.sel(hi), cv.sel(lo), cv.bench!(hi), cv.bench!(lo)]).toEqual([true, false, false, true]);
  });
});

describe("report", () => {
  it("the watch section and the VCP / extension splits render with no trades", () => {
    const lines = watchEntryLines([], [], newWatchStats()).join("\n");
    expect(lines).toContain("## P3-0l watch entries (provisional)");
    expect(lines).toContain("| insider, long (exit B) | 0 |");
    expect(lines).toContain("Pre-registered watch comparisons (0, provisional)");
    const t = (vcp: boolean | null, ext: number) => ({ arm: "stop", population: "p3k4_brk", symbol: "X", fillDate: "2026-01-02", exitDate: "2026-01-09", dollarNet: 50, scanId: "s", scanStart: new Date(), vcp, vcpTight: vcp, vcpDryup: vcp, brkExtensionAtr: ext, netR: 1, grossR: 1, controlNetR: null, reached3R: false }) as unknown as FunnelTrade;
    const split = breakoutSplitLines("p3k4_brk", [t(true, 1), t(false, 1.5)]).join("\n");
    expect(split).toContain("| extension ≤ 1 ATR | 1 |");
    expect(split).toContain("| extension > 1 ATR | 1 |");
    expect(split).toContain("| vcp (tight and dry-up) | 1 |");
  });
});
