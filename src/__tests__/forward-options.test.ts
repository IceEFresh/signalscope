import { describe, it, expect } from "vitest";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { p3kCandidates } from "@/lib/eval/aligned-sim";
import { p3k3Trigger } from "@/lib/eval/aligned-v2-sim";
import { simulateFunnelSymbol, type FunnelContext, type FunnelTrade, type SymbolInput } from "@/lib/eval/funnel-sim";
import { symbolInputFor } from "@/lib/eval/e3-symbol";
import type { Regime } from "@/lib/eval/explore-e15";
import { evaluateF1, evaluateF3, f3SymbolTrades, fwdE9Tag, forwardLines, fwdSimOptions, FORWARD_FROM } from "@/lib/eval/forward-sim";
import { buildOptionsFlow, fwdOptTag, optFlow5d, optFlowSince, scanCutoff, type OptionsFlowReader, type OptionsFlowRows } from "@/lib/eval/forward-options";
import { funnelTradesCsv } from "@/lib/eval/funnel-report";
import { walk } from "./fixtures/vault/vault-root";

// Fixture sessions: weekdays, with a weekend and a gap, as the bar store has them. No DB, no network.
const S = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15"];
const at = (d: string, hhmm = "12:30") => new Date(`${d}T${hhmm}:00Z`); // the 8:30 AM ET run is 13:30 or 12:30 UTC
const scan = (d: string, status = "COMPLETED", hhmm = "13:30") => ({ startedAt: at(d, hhmm), status });
const sig = (symbol: string, d: string, hhmm = "13:40") => ({ symbol, createdAt: at(d, hhmm) });
const everyDayScans = S.map((d) => scan(d));
const data = (rows: Partial<OptionsFlowRows>) => buildOptionsFlow({ scans: everyDayScans, signals: [], ...rows });

describe("23ah window: D and the 4 sessions before it", () => {
  it("counts signals in the 5 sessions up to and including D, and not the session before the window", () => {
    // D = 2026-12-09 (index 6): window is 12-03, 12-04, 12-07, 12-08, 12-09
    const d = data({ signals: [sig("AAA", "2026-12-02"), sig("AAA", "2026-12-03"), sig("AAA", "2026-12-04"), sig("AAA", "2026-12-07"), sig("AAA", "2026-12-08"), sig("AAA", "2026-12-09"), sig("BBB", "2026-12-09")] });
    expect(optFlow5d(d, S, "AAA", "2026-12-09")).toBe(5);
    expect(optFlow5d(d, S, "BBB", "2026-12-09")).toBe(1);
    expect(optFlow5d(d, S, "CCC", "2026-12-09")).toBe(0);
  });
  it("a weekend harvest or signal belongs to Monday's interval", () => {
    const d = data({ signals: [{ symbol: "AAA", createdAt: at("2026-12-05", "15:00") }, { symbol: "AAA", createdAt: at("2026-12-06", "15:00") }] });
    expect(optFlow5d(d, S, "AAA", "2026-12-11")).toBe(2); // window 12-07 to 12-11 holds Monday's interval
    expect(optFlow5d(d, S, "AAA", "2026-12-14")).toBe(0); // window 12-08 to 12-14: Monday's interval is out
  });
  it("symbols match case-insensitively; other symbols are not counted", () => {
    const d = data({ signals: [sig("aaa", "2026-12-09"), sig("AAAB", "2026-12-09")] });
    expect(optFlow5d(d, S, "AAA", "2026-12-09")).toBe(1);
  });
  it("is null when D isn't far enough into the session list for a window", () => {
    expect(optFlow5d(data({}), S, "AAA", "2026-12-04")).toBeNull(); // index 3: no session before the window
    expect(optFlow5d(data({}), S, "AAA", "2026-12-06")).toBeNull(); // not a session
  });
});

describe("23ah look-ahead: only signals stored at or before 21:00 UTC on D", () => {
  it("includes D's own morning harvest, includes 21:00:00 exactly, excludes a signal stored later", () => {
    const d = data({ signals: [sig("AAA", "2026-12-09", "13:40"), { symbol: "AAA", createdAt: scanCutoff("2026-12-09") }, sig("AAA", "2026-12-09", "21:00:01".slice(0, 5)), { symbol: "AAA", createdAt: new Date("2026-12-09T21:00:00.001Z") }, sig("AAA", "2026-12-10")] });
    // 13:40 and exactly 21:00:00 count; 21:00 (hh:mm) is the same instant as the cutoff and counts; 21:00:00.001 and the next day don't
    expect(optFlow5d(d, S, "AAA", "2026-12-09")).toBe(3);
  });
  it("a signal stored after D's cutoff does not change D's tag, whatever it holds", () => {
    const base = [sig("AAA", "2026-12-08"), sig("AAA", "2026-12-09")];
    const later = [...base, sig("AAA", "2026-12-10"), sig("AAA", "2026-12-11"), sig("AAA", "2026-12-15")];
    expect(optFlow5d(data({ signals: later }), S, "AAA", "2026-12-09")).toBe(optFlow5d(data({ signals: base }), S, "AAA", "2026-12-09"));
  });
  it("scans stored after D's cutoff can't fill a missing day of the window", () => {
    const scans = S.filter((d) => d !== "2026-12-09").map((d) => scan(d));
    scans.push({ startedAt: at("2026-12-09", "22:00"), status: "COMPLETED" }); // a late scan belongs to the next interval
    expect(optFlow5d(buildOptionsFlow({ scans, signals: [] }), S, "AAA", "2026-12-09")).toBeNull();
  });
});

describe("23ah a day with no harvest scan gives null, not 0", () => {
  const without = (day: string, status?: string) => buildOptionsFlow({ scans: S.flatMap((d) => (d === day ? (status ? [scan(d, status)] : []) : [scan(d)])), signals: [] });
  it("D itself missing", () => expect(optFlow5d(without("2026-12-09"), S, "AAA", "2026-12-09")).toBeNull());
  it("any earlier session of the window missing", () => expect(optFlow5d(without("2026-12-04"), S, "AAA", "2026-12-09")).toBeNull());
  it("a missing day outside the window does not matter", () => expect(optFlow5d(without("2026-12-02"), S, "AAA", "2026-12-09")).toBe(0));
  it("a FAILED or RUNNING scan isn't a harvest", () => {
    expect(optFlow5d(without("2026-12-09", "FAILED"), S, "AAA", "2026-12-09")).toBeNull();
    expect(optFlow5d(without("2026-12-09", "RUNNING"), S, "AAA", "2026-12-09")).toBeNull();
  });
  it("with every day scanned and no signals the tag is 0", () => expect(optFlow5d(data({}), S, "AAA", "2026-12-09")).toBe(0));
});

describe("23ah reader and the bull subset", () => {
  it("builds from an injected reader with the window bounds, no database", async () => {
    const calls: Array<[Date, Date]> = [];
    const reader: OptionsFlowReader = async (since, until) => {
      calls.push([since, until]);
      return { scans: everyDayScans, signals: [sig("AAA", "2026-12-09")] };
    };
    const since = optFlowSince(S, "2026-12-09");
    const built = buildOptionsFlow(await reader(since, at("2026-12-15", "23:00")));
    expect(calls).toHaveLength(1);
    expect(since).toEqual(scanCutoff("2026-12-01")); // one session before the first window's lower bound (12-02): harmless over-fetch
    expect(optFlow5d(built, S, "AAA", "2026-12-09")).toBe(1);
  });
  it("opt_flow_bull_5d is null on every tagged trade (no direction field)", () => {
    const input = { symbol: "AAA", bars: walk(80, 3, "2026-09-01") } as unknown as SymbolInput;
    const tag = fwdOptTag(input, data({ signals: [sig("AAA", "2026-12-09")] }), S);
    for (const i of [10, 50, 79]) expect(tag({ setup: { i } } as never).fwdOpt).toMatchObject({ opt_flow_bull_5d: null });
  });
});

// The same synthetic, seeded walks as the 23ad test: forward trades, verdicts and the report.
const dates = walk(1200, 1, "2025-01-06").map((b) => barDateOf(b)!);
const ctx: FunnelContext = { sessions: dates, events: [], regime: new Map() };
const noLayers = { industry: null, sector: null, market: [null, null, null] };
const stocks = Array.from({ length: 40 }, (_, k) => {
  const bars = walk(1200, 31 + 17 * k, "2025-01-06");
  const input: SymbolInput = symbolInputFor(`S${k}`, bars, new Set(dates.filter((d) => d >= "2026-01-02")), null);
  return { input, cands: p3kCandidates(input, noLayers, ctx, undefined, p3k3Trigger) };
});

describe("23ah leaves verdicts and existing output unchanged", () => {
  // Scans on every session except every 11th (so some trades are null); signals for about half of the symbol-days.
  const scans = dates.flatMap((d, i) => (i % 11 === 5 ? [] : [{ startedAt: at(d, "13:30"), status: "COMPLETED" }]));
  const signals = stocks.flatMap((s, k) => dates.filter((_, i) => (i * 7 + k * 3) % 23 === 0).map((d) => ({ symbol: s.input.symbol, createdAt: at(d, "13:40") })));
  const odata = buildOptionsFlow({ scans, signals });
  const allTrue: Regime = new Map(dates.map((d) => [d, true]));
  const f1Tagged: FunnelTrade[] = [];
  const f3Tagged: FunnelTrade[] = [];
  const f1Plain: FunnelTrade[] = [];
  const f3Plain: FunnelTrade[] = [];
  for (const s of stocks) {
    const opt = fwdOptTag(s.input, odata, dates);
    const e9 = fwdE9Tag(s.input);
    f1Tagged.push(...simulateFunnelSymbol(s.input, s.cands, "fwd_butn_long", "stop", ctx, { ...fwdSimOptions("fwd_butn_long"), tag: (c) => ({ ...e9(c), ...opt(c) }) }).trades);
    f3Tagged.push(...f3SymbolTrades(s.input, s.cands, ctx, allTrue, opt).trades);
    f1Plain.push(...simulateFunnelSymbol(s.input, s.cands, "fwd_butn_long", "stop", ctx, { ...fwdSimOptions("fwd_butn_long"), tag: e9 }).trades);
    f3Plain.push(...f3SymbolTrades(s.input, s.cands, ctx, allTrue).trades);
  }
  const asOf = dates.at(-1)!;
  const meta = { mode: "forward" as const, date: "2027-06-01", commit: "test", asOf, from: FORWARD_FROM, symbols: stocks.length, sessions: dates.length, maturedThrough: asOf, f3: { nullRegime: 0, outRegime: 0 } };
  const tagged = [...f1Tagged, ...f3Tagged];
  const plain = [...f1Plain, ...f3Plain];
  const optOf = (t: FunnelTrade) => t.fwdOpt?.opt_flow_5d ?? null;

  it("the fixture has tagged trades with a 0, a count >= 1 and a null", () => {
    const f1 = f1Tagged.filter((t) => t.arm === "stop");
    expect(f1.length).toBeGreaterThan(20);
    expect(f1.some((t) => optOf(t) === 0)).toBe(true);
    expect(f1.some((t) => (optOf(t) ?? 0) >= 1)).toBe(true);
    expect(f1.some((t) => optOf(t) == null)).toBe(true);
  });
  it("every tag equals optFlow5d at the trade's trigger date", () => {
    for (const t of f1Tagged.filter((x) => x.arm === "stop").slice(0, 60)) expect(optOf(t)).toBe(optFlow5d(odata, dates, t.symbol, t.scanId));
  });
  it("the trades, F1 and F3 verdicts and the 23ad tags are the same with and without the options tags", () => {
    const strip = (t: FunnelTrade): FunnelTrade => {
      const rest = { ...t };
      delete rest.fwdOpt;
      return rest;
    };
    expect(tagged.map(strip)).toEqual(plain);
    expect(evaluateF1(tagged, asOf)).toEqual(evaluateF1(plain, asOf));
    expect(evaluateF3(tagged, asOf)).toEqual(evaluateF3(plain, asOf));
  });
  it("the report's existing lines, 23ad tables included, are byte-identical; the 23ah section is appended after them", () => {
    const before = forwardLines(plain, meta);
    const after = forwardLines(tagged, meta);
    expect(after.slice(0, before.length)).toEqual(before);
    const extra = after.slice(before.length).join("\n");
    expect(extra).toContain("23ah");
    expect(extra).toContain("descriptive, not a test; no verdict");
    expect(extra).toContain("F1 population (fwd_butn_long)");
    expect(extra).toContain("F3 population (fwd_butn_e15b)");
    expect(extra).toContain("21:00 UTC on D");
    expect(before.join("\n")).not.toContain("23ah");
  });
  it("each F1 and F3 table splits every trade into exactly one of 0, >= 1 and null", () => {
    const rows = forwardLines(tagged, meta).filter((l) => /^\| (0|>= 1|null) \| \d+ \|/.test(l));
    expect(rows).toHaveLength(6);
    const n = rows.map((l) => Number(l.split("|")[2]));
    expect(n.slice(0, 3).reduce((a, b) => a + b, 0)).toBe(f1Tagged.filter((t) => t.arm === "stop").length);
    expect(n.slice(3, 6).reduce((a, b) => a + b, 0)).toBe(f3Tagged.filter((t) => t.arm === "stop").length);
  });
  it("the CSV gets opt_flow_5d and opt_flow_bull_5d after the e9 columns only when the tags are present", () => {
    const plainCsv = funnelTradesCsv(plain).split("\n");
    const taggedCsv = funnelTradesCsv(tagged).split("\n");
    expect(plainCsv[0]).not.toMatch(/opt_flow/);
    expect(taggedCsv[0]).toBe(`${plainCsv[0]},opt_flow_5d,opt_flow_bull_5d`);
    expect(taggedCsv.length).toBe(plainCsv.length);
    for (let i = 1; i < plainCsv.length; i++) if (plainCsv[i]) expect(taggedCsv[i].startsWith(`${plainCsv[i]},`)).toBe(true);
    const bull = taggedCsv[0].split(",").indexOf("opt_flow_bull_5d");
    for (const l of taggedCsv.slice(1)) if (l) expect(l.split(",")[bull]).toBe("");
  });
  it("when the store couldn't be read the report says so and carries no tags or zeros", () => {
    const lines = forwardLines(plain, { ...meta, optFlowNote: "Options-flow tags not computed: the signal store could not be read (test)." });
    const text = lines.join("\n");
    expect(text).toContain("not computed");
    expect(text).not.toContain("| opt_flow_5d | trades |");
  });
});
