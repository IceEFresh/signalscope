import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { symbolInputFor, layersFor } from "@/lib/eval/e3-symbol";
import type { FunnelContext, FunnelTrade } from "@/lib/eval/funnel-sim";
import { E17_BASE, E17_MECH, e17BaseTrades, e17SymbolTrades } from "@/lib/eval/explore-e17";
import type { Regime } from "@/lib/eval/explore-e15";
import { E20_CELLS, E20_SENTENCE, E20_TRIES, E20_VARIANTS, e20ExperimentRow, e20Inputs, e20Keeps, e20Lines, e20Sets } from "@/lib/eval/explore-e20";

type Tri = boolean | null;
/** A base trade on `scanId` with the given E17e flag. */
const trade = (scanId: string, e17e: Tri, o: Partial<FunnelTrade> = {}): FunnelTrade =>
  ({
    arm: "stop", population: E17_BASE, scanId, netR: 1, controlNetR: 0, path: { atrEntry: 2 }, type: "butn", dir: 1,
    e17: { E17a: null, E17b: null, E17c: null, E17d: null, E17e: e17e, run: null, e16a: null, marks: [null, null, null, null] }, ...o,
  }) as unknown as FunnelTrade;
const regime = (m: Record<string, Tri>): Regime => new Map(Object.entries(m));

describe("23al E20 set logic: both, either, nulls excluded", () => {
  const cases: Array<[Tri, Tri, boolean, boolean]> = [
    // e15b, e17e, E20a (both), E20b (either)
    [true, true, true, true],
    [true, false, false, true],
    [false, true, false, true],
    [false, false, false, false],
    [null, true, false, false],
    [true, null, false, false],
    [null, null, false, false],
    [null, false, false, false],
    [false, null, false, false],
  ];
  it.each(cases)("E15b %s, E17e %s: E20a %s, E20b %s", (e15b, e17e, a, b) => {
    expect(e20Keeps("E20a", { e15b, e17e })).toBe(a);
    expect(e20Keeps("E20b", { e15b, e17e })).toBe(b);
  });
  it("reads E15b from the regime at the trigger date and E17e from the trade; a date with no regime entry is null", () => {
    const r = regime({ "2022-01-03": true, "2022-01-04": false, "2022-01-05": null });
    expect(e20Inputs(trade("2022-01-03", true), r)).toEqual({ e15b: true, e17e: true });
    expect(e20Inputs(trade("2022-01-04", false), r)).toEqual({ e15b: false, e17e: false });
    expect(e20Inputs(trade("2022-01-05", null), r)).toEqual({ e15b: null, e17e: null });
    expect(e20Inputs(trade("2030-01-01", true), r).e15b).toBeNull();
    expect(e20Inputs({ scanId: "2022-01-03" }, r).e17e).toBeNull(); // an untagged trade
  });
});

describe("23al E20 sets, cells and null counts", () => {
  const r = regime({ "2021-03-01": true, "2022-03-01": true, "2022-06-01": false, "2023-03-01": false, "2023-06-01": null });
  const all = [
    trade("2021-03-01", true), //  in, yes
    trade("2022-03-01", true), //  in, yes
    trade("2022-03-01", false), // in, no
    trade("2022-06-01", true), //  out, yes
    trade("2022-06-01", false), // out, no
    trade("2023-03-01", false), // out, no
    trade("2023-06-01", true), //  regime null
    trade("2023-03-01", null), //  E17e null
    trade("2023-06-01", null), //  both null
    trade("2022-03-01", true, { path: { atrEntry: 1.2 } as never }), // ATR14 < $1.50: not headline
    trade("2022-03-01", true, { population: E17_MECH }), // not the base
    trade("2022-03-01", true, { arm: "limit" as never }), // not the stop arm
  ];
  const s = e20Sets(all, r);
  it("the base is the headline stop-arm E17 base trades only", () => {
    expect(s.base).toHaveLength(9);
  });
  it("E20a is both, E20b is either; nulls are in neither", () => {
    expect(s.sets.E20a).toHaveLength(2);
    expect(s.sets.E20b).toHaveLength(4);
    expect(s.sets.E20a.every((t) => t.scanId === "2021-03-01" || t.scanId === "2022-03-01")).toBe(true);
  });
  it("the four cells hold exactly the trades with both inputs known and partition them", () => {
    expect(Object.fromEntries(E20_CELLS.map((c) => [c.key, s.cells[c.key].length]))).toEqual({ in_yes: 2, in_no: 1, out_yes: 1, out_no: 2 });
    const known = s.base.length - s.nulls.either.length;
    expect(E20_CELLS.reduce((a, c) => a + s.cells[c.key].length, 0)).toBe(known);
    // E20a = in_yes, E20b = in_yes + in_no + out_yes
    expect(s.sets.E20a).toEqual(s.cells.in_yes);
    expect(s.sets.E20b).toHaveLength(s.cells.in_yes.length + s.cells.in_no.length + s.cells.out_yes.length);
  });
  it("counts the null trades: E15b null, E17e null, and either (no double count)", () => {
    expect(s.nulls.e15b).toHaveLength(2);
    expect(s.nulls.e17e).toHaveLength(2);
    expect(s.nulls.either).toHaveLength(3);
    expect(s.nulls.either.every((t) => !s.sets.E20b.includes(t))).toBe(true);
  });
});

describe("23al E20 report and log rows", () => {
  const r = regime({ "2021-03-01": true, "2022-03-01": true, "2022-06-01": false, "2023-03-01": false, "2023-06-01": null });
  const all = [
    ...Array.from({ length: 6 }, () => trade("2021-03-01", true, { netR: 2, controlNetR: 0.5 })),
    ...Array.from({ length: 4 }, () => trade("2022-03-01", false, { netR: -1, controlNetR: 0 })),
    trade("2022-06-01", true), trade("2023-03-01", false), trade("2023-06-01", true),
  ];
  const lines = e20Lines(all, r, { date: "2026-12-21", commit: "abc1234", from: "2021-03-01", to: "2023-06-01", symbols: 3, cuts: { mid: "2022-06-01", heldFrom: "2023-01-01" } });
  const text = lines.join("\n");
  const row = (name: string) => lines.find((l) => l.startsWith(`| ${name} |`))!.split("|").map((x) => x.trim());
  it("lists both tries, the 2x2, the overlap, the null counts and the weak-PASS sentence", () => {
    for (const v of E20_VARIANTS) expect(text).toContain(`**${v}:**`);
    for (const c of E20_CELLS) expect(text).toContain(`| ${c.name} |`);
    for (const h of ["2x2", "Promotion bar", "Overlap", "Trades with a null input", "E15b regime null", "E17e flag null", "either null (excluded)", "Total net R by year", "Mean net R by year"]) expect(text).toContain(h);
    expect(text).toContain(E20_SENTENCE);
    expect(E20_SENTENCE).toContain("chosen after exploration");
    expect(text).toContain(`Count of tries: ${E20_TRIES}.`);
    expect(E20_TRIES).toBe(2);
  });
  it("trade counts: base 13, E20a 6, E20b 11 (6 in-yes + 4 in-no + 1 out-yes), cells and nulls", () => {
    expect(row("base")[2]).toBe("13");
    expect(row("E20a")[2]).toBe("6");
    expect(row("E20b")[2]).toBe("11");
    expect(row("E15b in, E17e yes")[2]).toBe("6");
    expect(row("E15b in, E17e no")[2]).toBe("4");
    expect(row("E15b out, E17e yes")[2]).toBe("1");
    expect(row("E15b out, E17e no")[2]).toBe("1");
    expect(row("either null (excluded)")[2]).toBe("1");
  });
  it("the in-yes cell reports net 2, control 0.5, vs control 1.5, win rate 100%, >= 3R 0%", () => {
    const c = row("E15b in, E17e yes");
    expect(c.slice(3, 8)).toEqual(["2.000", "0.500", "1.500", "100.0%", "0.0%"]);
  });
  it("one pre-run experiment row per try with 14 columns and a pending result", () => {
    for (const v of E20_VARIANTS) {
      const x = e20ExperimentRow(v, { number: 50, date: "2026-12-21", commit: "abc1234", reportPath: "scripts/output/explore-e20-2026-12-21.md" });
      expect(x).toContain(`Exploration ${v}`);
      expect(x).toContain("pending");
      expect(x).toContain("a PASS is weak");
      expect(x.split("|").length).toBe(16);
    }
  });
});

describe("23al E17 base reuse: e17BaseTrades equals the base of e17SymbolTrades", () => {
  const bars: DailyBar[] = [];
  const day = new Date("2015-01-05T21:00:00Z");
  while (bars.length < 1500) {
    if (day.getUTCDay() % 6 !== 0) {
      const close = 100 + bars.length * 0.2;
      bars.push({ time: day.getTime() / 1000, open: close - 0.1, high: close + 1, low: close - 1, close, volume: 1_000_000 } as DailyBar);
    }
    day.setUTCDate(day.getUTCDate() + 1);
  }
  const sessions = new Set(bars.map((b) => barDateOf(b)!));
  const input = symbolInputFor("AAA", bars, sessions, null);
  const ctx: FunnelContext = { sessions: [...sessions], events: [] };
  const a = { input, layers: layersFor(new Map(), null, null), ctx, sessions, spyCloseOn: new Map<string, number>(), sectorEtf: null, industryEtf: null };
  it("the same trades with the same flags", () => {
    const lean = e17BaseTrades(a);
    const full = e17SymbolTrades(a).filter((t) => t.population === E17_BASE);
    expect(JSON.stringify(lean)).toBe(JSON.stringify(full));
    for (const t of lean) expect([true, false, null]).toContain(t.e17!.E17e);
  });
});
