import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseChartBars, type DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { zigzag } from "@/lib/harvester/universe/swings";
import { beTriggered, scanSymbol, simulateExitB, type ExitExtras } from "@/lib/eval/stp-sim";
import { pairKey, REENTRY_EXITS, simulateFunnelSymbol, symbolCandidates, type FunnelTrade } from "@/lib/eval/funnel-sim";
import { baseSideR, E1_TRIES, E1_VARIANTS, e1ExperimentRow, windowMonths, e1Row, e1Setups, e1SimOptions, e1TradesCsv, promotionBar, reentryOk } from "@/lib/eval/explore-e1";

type Q = [number, number, number, number]; // open, high, low, close
const mk = (q: readonly Q[]): DailyBar[] => q.map(([open, high, low, close], k) => ({ open, high, low, close, volume: 1e6, time: Date.UTC(2025, 0, 6 + k) / 1000 }));

describe("23c E1 breakeven rules on exit B", () => {
  // long: trigger bar 0, fill 100 on bar 1, stop 90 (R = 10), ATR14(D) 2, adds out of reach
  const run = (q: readonly Q[], extra?: ExitExtras, stop0 = 90) => {
    const b = mk(q);
    return simulateExitB(b, b.map((x) => x.close), b.map(() => 2), 1, 1, 100, 10, stop0, 0.22, "inside", 100, 1000, 3, extra);
  };
  const flat = (c: number): Q => [c, c + 0.5, c - 0.5, c];
  const D: Q = [99, 100, 98, 99.5];

  it("BE1: a close ≥ entry + 1R moves the stop to the entry from the next bar (not on the trigger bar itself)", () => {
    const q: Q[] = [D, [100, 101, 99.5, 100.5], [104, 111, 99, 110], [110, 110.5, 95, 96]];
    expect(run(q, { be: "BE1" })).toMatchObject({ reason: "be_stop", exit: 100, exitIndex: 3 });
    expect(run(q)).toMatchObject({ reason: "end_of_data" }); // exit B as run: the stop stays at 90
    // the bar that reaches 1R also trades below the entry: no exit on that bar
    const same: Q[] = [D, [100, 101, 99.5, 100.5], [100, 111, 99, 110], flat(110)];
    expect(run(same, { be: "BE1" }).exitIndex).not.toBe(2);
    // a close just under 1R doesn't move it
    expect(run([D, [100, 101, 99.5, 100.5], [104, 110, 99, 109.99], [110, 110.5, 95, 96], [96, 96, 85, 86]], { be: "BE1" })).toMatchObject({ reason: "stop", exit: 90 });
  });

  it("BE2: a high ≥ entry + 1 × ATR14(D); BE3: only the close of the 3rd session after the fill, beyond the entry", () => {
    expect(run([D, [100, 102, 99.5, 101], [101, 101, 99, 99.5]], { be: "BE2" })).toMatchObject({ reason: "be_stop", exit: 100, exitIndex: 2 });
    expect(run([D, [100, 101.99, 99.5, 101], [101, 101, 99, 99.5], [99, 99, 85, 86]], { be: "BE2" })).toMatchObject({ reason: "stop" });
    // BE3: f + 1 and f + 2 close above the entry but don't count; f + 3 does
    const q: Q[] = [D, flat(100.4), flat(101), flat(101), flat(100.6), [100.5, 100.5, 99, 99.5]];
    expect(run(q, { be: "BE3" })).toMatchObject({ reason: "be_stop", exit: 100, exitIndex: 5 });
    expect(beTriggered("BE3", mk([flat(101)])[0], 3, 1, 1, 100, 10, 2)).toBe(false);
    expect(beTriggered("BE3", mk([flat(101)])[0], 4, 1, 1, 100, 10, 2)).toBe(true);
    expect(beTriggered("BE3", mk([flat(99)])[0], 4, 1, 1, 100, 10, 2)).toBe(false);
  });

  it("shorts mirrored; BE2 needs ATR at D", () => {
    const b = mk([[90, 91, 89, 90]])[0];
    expect(beTriggered("BE1", b, 2, 1, -1, 100, 10, 2)).toBe(true);
    expect(beTriggered("BE2", b, 2, 1, -1, 100, 10, 2)).toBe(true);
    expect(beTriggered("BE2", b, 2, 1, -1, 100, 10, null)).toBe(false);
  });

  it("never loosens a tighter stop", () => {
    // a stop already above the entry (102) stays there when BE1 fires
    expect(run([D, [100, 101, 99.5, 100.5], [104, 111, 103, 110], [110, 110.5, 95, 96]], { be: "BE1" }, 102)).toMatchObject({ reason: "stop", exit: 102 });
  });

  it("no be option: exit B unchanged", () => {
    const q: Q[] = [D, [100, 101, 99.5, 100.5], [104, 111, 99, 110], [110, 110.5, 95, 96], [96, 96, 85, 86]];
    expect(run(q, {})).toEqual(run(q, { be: undefined }));
  });
});

describe("23c E1 re-entry in the funnel sim", () => {
  const amd = parseChartBars(JSON.parse(readFileSync(join(__dirname, "fixtures/universe/chart-AMD-3mo.json"), "utf8")), new Date("2030-01-01T00:00:00Z"));
  const input = { symbol: "AMD", bars: amd, scanned: scanSymbol("AMD", amd), pivots: zigzag(amd, 2), pyramid: { market: [null, null, null] as [null, null, null], sector: null, industry: null } };
  const ctx = { sessions: [], events: [] };
  const cands = symbolCandidates(input, ctx);
  const dates = amd.map((b) => barDateOf(b) ?? "");
  const sim = (opts: Parameters<typeof simulateFunnelSymbol>[5]) => simulateFunnelSymbol(input, cands, "all", "stop", ctx, opts).trades;
  const base = sim({});

  it("variants without re-entry, or a re-entry nothing qualifies for, leave the trade list's setups unchanged; exit B as run is untouched", () => {
    expect(sim(e1SimOptions({}, null, () => true))).toEqual(base);
    expect(sim(e1SimOptions({}, "BE1R", () => false)).every((t) => !t.reentryOf)).toBe(true);
    expect(sim(e1SimOptions({}, "BE1R", () => false)).map(pairKey)).toEqual(sim(e1SimOptions({}, "BE1", () => true)).map(pairKey));
  });

  it("a re-entry: once per setup, after a be_stop / stop / stop_gap exit, same direction, within 10 sessions of the exit bar", () => {
    for (const v of ["BE1R", "BE2R", "BE3R"] as const) {
      const ts = sim(e1SimOptions({}, v, () => true));
      const byKey = new Map(ts.filter((t) => !t.reentryOf).map((t) => [pairKey(t), t]));
      const seen = new Set<string>();
      for (const t of ts.filter((x) => x.reentryOf)) {
        const first = byKey.get(t.reentryOf!)!;
        expect(first).toBeDefined();
        expect(REENTRY_EXITS.has(first.reason)).toBe(true);
        expect(t.dir).toBe(first.dir);
        const k = dates.indexOf(t.scanId) - dates.indexOf(first.exitDate);
        expect(k).toBeGreaterThanOrEqual(0);
        expect(k).toBeLessThanOrEqual(10);
        expect(seen.has(t.reentryOf!)).toBe(false);
        seen.add(t.reentryOf!);
      }
    }
  });

  it("synthetic: a stopped setup is re-entered once by the next same-direction trigger within 10 sessions, if ok accepts it", () => {
    // flat at 100 to bar 9; bar 6 fills A's stop entry, bar 7 stops it out; from bar 10 a steady rise
    const q: Q[] = Array.from({ length: 40 }, (_, k): Q => (k < 10 ? (k === 6 ? [100, 101, 99.8, 100.8] : k === 7 ? [100.5, 100.6, 99, 99.2] : [100, 100.5, 99.5, 100]) : [100 + (k - 10) * 0.3, 100.8 + (k - 10) * 0.3, 99.9 + (k - 10) * 0.3, 100.5 + (k - 10) * 0.3]));
    const bars = mk(q);
    const ds = bars.map((b) => barDateOf(b) ?? "");
    const cand = (i: number, dir: 1 | -1 = 1) =>
      ({ symbol: "SYN", date: ds[i], dir, rank: null, rr: { rr: null, level: null, openAir: false }, gates: { countertrend: false }, eventHalf: false, setup: { i, date: ds[i], dir, type: "inside", entry: bars[i].high + 0.1, stop: bars[i].low - 0.1, fudge: 0.1 } }) as never;
    const inp = { symbol: "SYN", bars, scanned: { info: [] }, pivots: [], pyramid: { market: [null, null, null], sector: null, industry: null } } as never;
    const go = (cs: never[], ok: () => boolean) => simulateFunnelSymbol(inp, cs, "all", "stop", { sessions: [], events: [] }, { ...e1SimOptions({ member: () => true, size: () => 1 }, "BE1R", ok) }).trades;
    const [a, b] = go([cand(5), cand(9)], () => true);
    expect(a).toMatchObject({ reason: "stop", scanId: ds[5] });
    expect(a.reentryOf).toBeUndefined();
    expect(b).toMatchObject({ scanId: ds[9], reentryOf: pairKey(a) });
    expect(go([cand(5), cand(9)], () => false)[1].reentryOf).toBeUndefined();
    // outside 10 sessions of the exit bar (7): a new setup, not a re-entry
    const late = go([cand(5), cand(18)], () => true);
    expect(late[1]).toMatchObject({ scanId: ds[18] });
    expect(late[1].reentryOf).toBeUndefined();
    // a re-entry can't itself be re-entered
    const three = go([cand(5), cand(9), cand(30)], () => true);
    expect(three.filter((t) => t.reentryOf)).toHaveLength(1);
  });

  it("reentryOk: the HTF state agrees and the close is beyond the original initial stop", () => {
    const c = { dir: 1, setup: { i: 1 } } as never;
    expect(reentryOk([null, 1], [0, 95])(c, { dir: 1, stop: 90 })).toBe(true);
    expect(reentryOk([null, 0], [0, 95])(c, { dir: 1, stop: 90 })).toBe(false);
    expect(reentryOk([null, 1], [0, 90])(c, { dir: 1, stop: 90 })).toBe(false);
    expect(reentryOk([null, -1], [0, 85])({ dir: -1, setup: { i: 1 } } as never, { dir: -1, stop: 90 })).toBe(true);
  });
});

describe("23c E1 scoring and the promotion bar", () => {
  const t = (scanId: string, netR: number, extra: Partial<FunnelTrade> = {}): FunnelTrade =>
    ({ symbol: "X", scanId, dir: 1, type: "butn", netR, controlNetR: 0, reason: "time", population: "e1_BE1R", arm: "stop", eventTiers: [], ...extra }) as FunnelTrade;

  it("setup R = the first trade + its re-entry; paired against exit B on the same setup", () => {
    const first = t("2022-01-03", -1, { reason: "stop", controlNetR: -0.5 });
    const re = t("2022-01-10", 2, { reentryOf: pairKey(first), controlNetR: 0.25 });
    const ss = e1Setups([first, re, t("2022-02-01", 0.5)]);
    expect(ss).toHaveLength(2);
    expect(ss[0]).toMatchObject({ r: 1, control: -0.25 });
    const base = e1Setups([t("2022-01-03", -1, { population: "e1_exitB" }), t("2022-02-01", 0.5, { population: "e1_exitB" })]);
    const row = e1Row("BE1R", ss, base, { mid: "2022-01-15", heldFrom: "2022-02-01" });
    expect(row).toMatchObject({ pairs: 2, pairedMean: 1, pairedH1: 2, pairedH2: 0, pairedHeld: 0, reentries: 1, reentryRate: 1, reentryExp: 2 });
  });

  it("a re-entry whose trigger exit B also traded: exit B's side is its first trade plus that trade (any trigger type); system-level total R and R per month", () => {
    const first = t("2022-01-03", -1, { reason: "stop" });
    const re = t("2022-01-10", 2, { type: "inside", reentryOf: pairKey(first) });
    const ss = e1Setups([first, re, t("2022-02-01", 0.5)]);
    const b = (scanId: string, netR: number, extra: Partial<FunnelTrade> = {}) => t(scanId, netR, { population: "e1_exitB", ...extra });
    // exit B: the same first trigger (−1), its own trade on the re-entry trigger (+0.5, type inside), and the later setup
    const base = e1Setups([b("2022-01-03", -1, { reason: "stop" }), b("2022-01-10", 0.5, { type: "inside" }), b("2022-02-01", 0.5)]);
    expect(baseSideR(ss[0], new Map(base.map((x) => [x.key, x])))).toEqual({ r: -0.5, withReentry: true });
    const row = e1Row("BE1R", ss, base, { mid: "2022-01-15", heldFrom: "2022-02-01" }, windowMonths("2022-01-01", "2022-12-31"));
    expect(row).toMatchObject({ pairs: 2, pairsWithBaseReentry: 1, pairedH1: 1.5, pairedH2: 0, totalR: 1.5 });
    expect(row.pairedMean).toBeCloseTo(0.75, 12);
    expect(row.rPerMonth).toBeCloseTo(1.5 / windowMonths("2022-01-01", "2022-12-31"), 12);
    expect(windowMonths("2022-01-01", "2022-12-31")).toBeCloseTo(364 / (365.25 / 12), 9);
    // exit B didn't take the re-entry trigger: its side is the first trade alone
    const base2 = e1Setups([b("2022-01-03", -1, { reason: "stop" }), b("2022-02-01", 0.5)]);
    expect(baseSideR(ss[0], new Map(base2.map((x) => [x.key, x])))).toEqual({ r: -1, withReentry: false });
    // exit B didn't trade the first trigger: no pair
    expect(baseSideR(ss[0], new Map())).toBeNull();
  });

  it("promotion bar: ≥ 300, exp > 0, ≥ 0.15R over control, both halves and the newest 30%, no year > half the R", () => {
    const years = ["2022", "2023", "2024", "2025", "2026"];
    const ok = e1Setups(Array.from({ length: 300 }, (_, k) => t(`${years[k % 5]}-0${1 + (k % 9)}-1${k % 10}`, 0.3, { symbol: `S${k}`, controlNetR: 0 })));
    const cuts = { mid: "2024-06-01", heldFrom: "2025-06-01" };
    expect(promotionBar(ok, cuts).pass).toBe(true);
    expect(promotionBar(ok.slice(0, 299), cuts).checks.find((c) => c.label === "≥ 300 trades")!.ok).toBe(false);
    const lumpy = e1Setups(Array.from({ length: 300 }, (_, k) => t(`${years[k % 5]}-03-1${k % 10}`, k % 5 === 0 ? 3 : 0.01, { symbol: `S${k}` })));
    expect(promotionBar(lumpy, cuts).checks.find((c) => c.label === "no year > half the total R")!.ok).toBe(false);
    const thin = e1Setups(Array.from({ length: 300 }, (_, k) => t(`${years[k % 5]}-03-1${k % 10}`, 0.1, { symbol: `S${k}` })));
    expect(promotionBar(thin, cuts).checks.find((c) => c.label === "≥ 0.15R above control")!.ok).toBe(false);
  });

  it("six variants, six pre-run log rows (14 columns), and the CSV marks re-entries", () => {
    expect(E1_VARIANTS).toEqual(["BE1", "BE2", "BE3", "BE1R", "BE2R", "BE3R"]);
    expect(E1_TRIES).toBe(6);
    const row = e1ExperimentRow("BE2R", { number: 40, date: "2026-12-01", commit: "abc1234", reportPath: "scripts/output/explore-e1-2026-12-01.md" });
    expect(row.split(" | ")).toHaveLength(14);
    expect(row).toContain("pending");
    const first = t("2022-01-03", -1, { reason: "stop" });
    const csv = e1TradesCsv([first, t("2022-01-10", 2, { reentryOf: pairKey(first) })]).trim().split("\n");
    expect(csv[0].endsWith(",reentry_of")).toBe(true);
    expect(csv[1].endsWith(",")).toBe(true);
    expect(csv[2].endsWith(`,"${pairKey(first)}"`)).toBe(true);
  });
});
