import { describe, it, expect } from "vitest";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { zigzag } from "@/lib/harvester/universe/swings";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { p3kCandidates } from "@/lib/eval/aligned-sim";
import { p3k3Trigger } from "@/lib/eval/aligned-v2-sim";
import { atrSeries } from "@/lib/eval/stp-sim";
import { simulateFunnelSymbol, type Candidate, type FunnelContext, type FunnelTrade, type SymbolInput } from "@/lib/eval/funnel-sim";
import { symbolInputFor } from "@/lib/eval/e3-symbol";
import { changeOfCharacterAt, E9_PERF_1M, E9_PERF_1W, perfAt, perfPass } from "@/lib/eval/explore-e9";
import type { Regime } from "@/lib/eval/explore-e15";
import { evaluateF1, evaluateF3, f3SymbolTrades, fwdE9Tag, forwardLines, fwdSimOptions, FORWARD_FROM } from "@/lib/eval/forward-sim";
import { funnelTradesCsv } from "@/lib/eval/funnel-report";
import { walk } from "./fixtures/vault/vault-root";

// Synthetic, seeded walks on the same sessions as the F3 test (no network, no live bar store).
const dates = walk(1200, 1, "2025-01-06").map((b) => barDateOf(b)!);
const ctx: FunnelContext = { sessions: dates, events: [], regime: new Map() };
const noLayers = { industry: null, sector: null, market: [null, null, null] };
const stocks = Array.from({ length: 40 }, (_, k) => {
  const bars = walk(1200, 31 + 17 * k, "2025-01-06");
  const input: SymbolInput = symbolInputFor(`S${k}`, bars, new Set(dates.filter((d) => d >= "2026-01-02")), null);
  return { input, cands: p3kCandidates(input, noLayers, ctx, undefined, p3k3Trigger) };
});
const cand = (i: number) => ({ setup: { i } }) as unknown as Candidate;

describe("23ad tags match explore-e9.ts at each trigger date", () => {
  it("e9_2 and e9_7 equal the explore-e9 functions on the same zigzag and ATR", () => {
    const seen = { e92: new Set<unknown>(), e97: new Set<unknown>() };
    let checked = 0;
    for (const s of stocks) {
      const tag = fwdE9Tag(s.input);
      const piv = zigzag(s.input.bars, 2, atrSeries(s.input.bars));
      for (const c of s.cands) {
        const d = c.setup.i;
        const got = tag(c).fwdE9;
        expect(got).toEqual({
          e9_2: changeOfCharacterAt(s.input.bars, piv, d),
          e9_7: perfPass(perfAt(s.input.bars, d, E9_PERF_1W.sessions), perfAt(s.input.bars, d, E9_PERF_1M.sessions)),
        });
        seen.e92.add(got?.e9_2);
        seen.e97.add(got?.e9_7);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
    // the fixtures exercise both outcomes of the e9_7 screen, so the match is not vacuous
    expect(seen.e97.has(true) && seen.e97.has(false)).toBe(true);
  });

  it("is null for each tag when the history is too short", () => {
    const bars: DailyBar[] = stocks[0].input.bars.slice(0, 40);
    const tag = fwdE9Tag({ ...stocks[0].input, bars });
    expect(tag(cand(10)).fwdE9).toEqual({ e9_2: null, e9_7: null });
    // e9_7 needs 21 sessions of history (1M), so D = 20 is null while D = 25 is not
    expect(tag(cand(20)).fwdE9?.e9_7).toBeNull();
    expect(tag(cand(25)).fwdE9?.e9_7).not.toBeNull();
    // e9_2 needs D ≥ 30
    expect(tag(cand(25)).fwdE9?.e9_2).toBeNull();
    expect(tag(cand(35)).fwdE9?.e9_2).not.toBeNull();
  });
});

describe("23ad look-ahead", () => {
  it("bars after D do not change the tag at D", () => {
    let checked = 0;
    for (const s of stocks.slice(0, 12)) {
      for (const c of s.cands) {
        const d = c.setup.i;
        const before = fwdE9Tag(s.input)(c).fwdE9;
        // rewrite every bar after D with a very different path; bars ≤ D are untouched
        const scrambled = s.input.bars.map((b, i): DailyBar => {
          if (i <= d) return b;
          const k = i % 2 === 0 ? 1.6 : 0.4;
          return { ...b, open: b.open == null ? undefined : b.open * k, high: b.high * k, low: b.low * k, close: b.close * k, volume: b.volume * 3 };
        });
        const after = fwdE9Tag({ ...s.input, bars: scrambled })(c).fwdE9;
        expect(after).toEqual(before);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });
});

describe("23ad leaves verdicts and existing output unchanged", () => {
  const allTrue: Regime = new Map(dates.map((d) => [d, true]));
  const f1Tagged: FunnelTrade[] = [];
  const f3Tagged: FunnelTrade[] = [];
  for (const s of stocks) {
    f1Tagged.push(...simulateFunnelSymbol(s.input, s.cands, "fwd_butn_long", "stop", ctx, { ...fwdSimOptions("fwd_butn_long"), tag: fwdE9Tag(s.input) }).trades);
    f3Tagged.push(...f3SymbolTrades(s.input, s.cands, ctx, allTrue).trades);
  }
  const stripTag = (t: FunnelTrade): FunnelTrade => {
    const { fwdE9: _drop, ...rest } = t;
    return rest as FunnelTrade;
  };
  const f1Plain = f1Tagged.map(stripTag);
  const f3Plain = f3Tagged.map(stripTag);
  const asOf = dates.at(-1)!;
  const meta = { mode: "forward" as const, date: "2027-06-01", commit: "test", asOf, from: FORWARD_FROM, symbols: stocks.length, sessions: dates.length, maturedThrough: asOf };
  const tagged = [...f1Tagged, ...f3Tagged];
  const plain = [...f1Plain, ...f3Plain];

  it("stripping the tags gives the trades the untagged run produces", () => {
    const untagged = stocks.flatMap((s) => simulateFunnelSymbol(s.input, s.cands, "fwd_butn_long", "stop", ctx, fwdSimOptions("fwd_butn_long")).trades);
    expect(f1Plain.map((t) => [t.scanId, t.fill, t.netR, t.controlNetR, t.reason])).toEqual(untagged.map((t) => [t.scanId, t.fill, t.netR, t.controlNetR, t.reason]));
    expect(f1Tagged.length).toBeGreaterThan(0);
    expect(f3Tagged.length).toBeGreaterThan(0);
  });

  it("F1 and F3 verdicts are the same with and without the tags", () => {
    expect(evaluateF1(tagged, asOf)).toEqual(evaluateF1(plain, asOf));
    expect(evaluateF3(tagged, asOf)).toEqual(evaluateF3(plain, asOf));
  });

  it("the report's existing lines are byte-identical, and the descriptive tables are appended after them", () => {
    const f3Meta = { ...meta, f3: { nullRegime: 0, outRegime: 0 } };
    const before = forwardLines(plain, f3Meta);
    const after = forwardLines(tagged, f3Meta);
    expect(after.slice(0, before.length)).toEqual(before);
    const extra = after.slice(before.length).join("\n");
    expect(extra).toContain("descriptive, not a test; no verdict");
    expect(extra).toContain("F1 population (fwd_butn_long)");
    expect(extra).toContain("F3 population (fwd_butn_e15b)");
    // the untagged report has no E9 section at all
    expect(before.join("\n")).not.toContain("23ad");
  });

  it("each F1 and F3 table splits every trade into exactly one e9_2 and one e9_7 value", () => {
    const rows = forwardLines(tagged, { ...meta, f3: { nullRegime: 0, outRegime: 0 } })
      .filter((l) => /^\| e9_(2|7) \| (true|false|null) \|/.test(l));
    // 6 rows per table: e9_2 and e9_7 each as true / false / null; the first 6 are F1's, the next 6 F3's
    expect(rows).toHaveLength(12);
    const f1 = rows.slice(0, 6).map((l) => Number(l.split("|")[3]));
    const f1Trades = f1Tagged.filter((t) => t.arm === "stop").length;
    expect(f1.slice(0, 3).reduce((a, b) => a + b, 0)).toBe(f1Trades);
    expect(f1.slice(3, 6).reduce((a, b) => a + b, 0)).toBe(f1Trades);
  });

  it("the CSV gets the e9_2 and e9_7 columns only when the tags are present", () => {
    const plainCsv = funnelTradesCsv(plain).split("\n");
    const taggedCsv = funnelTradesCsv(tagged).split("\n");
    expect(plainCsv[0]).not.toMatch(/e9_2/);
    expect(taggedCsv[0]).toBe(`${plainCsv[0]},e9_2,e9_7`);
    expect(taggedCsv.length).toBe(plainCsv.length);
    for (let i = 1; i < plainCsv.length; i++) if (plainCsv[i]) expect(taggedCsv[i].startsWith(`${plainCsv[i]},`)).toBe(true);
  });
});
