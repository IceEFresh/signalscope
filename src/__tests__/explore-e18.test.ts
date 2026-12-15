import { describe, it, expect } from "vitest";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import {
  E18_CHRIS_QUOTE, E18_TRIES, E18_VARIANTS, biasSeries, biasStateAt, crossAt, crossWithin, e18ExperimentRow, e18Lines, e18Spot, e18Tag, inFamily, keeps, shortsFrom2022, sizeWeight,
  spyYearTable, type BiasSeries, type BiasState, type E18Context, type E18Row,
} from "@/lib/eval/explore-e18";
import { walk } from "./fixtures/vault/vault-root";

const rep = (v: number, n: number) => Array.from({ length: n }, () => v);

describe("23aj bias state classifier", () => {
  it("UP: close above the 50 and the 20 above the 50", () => {
    expect(biasStateAt(Array.from({ length: 60 }, (_, i) => 1 + i), 59)).toBe("UP");
  });
  it("DOWN: close below the 50 and the 20 below the 50", () => {
    expect(biasStateAt(Array.from({ length: 60 }, (_, i) => 100 - i), 59)).toBe("DOWN");
  });
  it("EARLY_UP: close above the 50 with the 20 below it", () => {
    expect(biasStateAt([...rep(110, 30), ...rep(90, 19), 105], 49)).toBe("EARLY_UP");
  });
  it("EARLY_DOWN: close below the 50 with the 20 above it", () => {
    expect(biasStateAt([...rep(90, 30), ...rep(110, 19), 95], 49)).toBe("EARLY_DOWN");
  });
  it("SMA20 equal to SMA50 counts as early (<= and >=), not as UP or DOWN", () => {
    const up = [...rep(100, 30), ...rep(95, 19), 195]; // sma20 = sma50 = 100, close 195
    const dn = [...rep(100, 30), ...rep(105, 19), 5];
    expect(biasStateAt(up, 49)).toBe("EARLY_UP");
    expect(biasStateAt(dn, 49)).toBe("EARLY_DOWN");
  });
  it("a close exactly at the SMA50 has no state", () => {
    expect(biasStateAt(rep(100, 50), 49)).toBeNull();
  });
  it("fewer than 50 bars gives null", () => {
    expect(biasStateAt(rep(100, 49), 48)).toBeNull();
    expect(biasStateAt(Array.from({ length: 60 }, (_, i) => 1 + i), 48)).toBeNull();
  });
  it("uses bars <= D only", () => {
    const base = Array.from({ length: 80 }, (_, i) => 50 + Math.sin(i / 5) * 5 + i * 0.1);
    const later = base.map((c, i) => (i > 70 ? c * 3 : c));
    expect(biasStateAt(later, 70)).toBe(biasStateAt(base, 70));
    const bars = walk(120, 5);
    const changed = bars.map((b, i) => (i > 90 ? { ...b, close: b.close * 4 } : b));
    const a = biasSeries(bars);
    const b = biasSeries(changed);
    const d = String(new Date(bars[90].time! * 1000).toISOString().slice(0, 10));
    expect(b.states.get(d)).toBe(a.states.get(d));
  });
  it("family membership by direction", () => {
    expect(inFamily("UP", 1) && inFamily("EARLY_UP", 1)).toBe(true);
    expect(inFamily("EARLY_DOWN", 1) || inFamily("DOWN", 1)).toBe(false);
    expect(inFamily("DOWN", -1) && inFamily("EARLY_DOWN", -1)).toBe(true);
    expect(inFamily("UP", -1) || inFamily(null, 1)).toBe(false);
  });
});

describe("23aj 40-session SMA cross detector", () => {
  const flat = rep(100, 60);
  const up = [...flat, ...Array.from({ length: 80 }, (_, k) => 100 + 2 * (k + 1))];
  const j = Array.from({ length: up.length }, (_, k) => k).find((k) => crossAt(up, k) === 1)!;
  it("finds the upward cross and none on a flat series", () => {
    expect(j).toBeGreaterThanOrEqual(60);
    expect(crossAt(flat, 55)).toBe(0);
    expect(crossAt(up, j - 1)).toBe(0);
  });
  it("counts it for the 40 sessions ending 39 sessions after the cross (D included), not the 41st", () => {
    expect(crossWithin(up, j, 1)).toBe(true);
    expect(crossWithin(up, j + 39, 1)).toBe(true);
    expect(crossWithin(up, j + 40, 1)).toBe(false);
  });
  it("is directional: an upward cross is not a downward one, and the mirror works", () => {
    expect(crossWithin(up, j + 5, -1)).toBe(false);
    const dn = up.map((c) => 400 - c);
    expect(crossWithin(dn, j + 5, -1)).toBe(true);
  });
  it("is null with too little history for any cross, and uses bars <= i only", () => {
    expect(crossWithin(rep(100, 40), 39, 1)).toBeNull();
    expect(crossWithin(up.map((c, i) => (i > j + 3 ? c * 5 : c)), j + 3, 1)).toBe(true);
  });
});

const ser = (states: Record<string, BiasState | null>): BiasSeries => ({ states: new Map(Object.entries(states)), closes: [], index: new Map() });
const trade = (o: Partial<FunnelTrade> & { scanId: string; dir: 1 | -1 }): FunnelTrade =>
  ({ arm: "stop", type: "inside", symbol: "HUM", population: "p3k3_all", netR: 1, controlNetR: 0, path: { atrEntry: 2 }, htf: { sec_rank_1m: 2, sec_rank_1q: 5, d_sr_res_atr: 3, d_sr_sup_atr: 3 }, ...o }) as unknown as FunnelTrade;
const ctx = (spy: Record<string, BiasState | null>, xlv: Record<string, BiasState | null>): E18Context => ({ spy: ser(spy), sectors: new Map([["XLV", ser(xlv)]]) });
const D = "2022-02-28";

describe("23aj tries", () => {
  const c = ctx({ [D]: "DOWN" }, { [D]: "EARLY_DOWN" });
  it("E18a keeps shorts in DOWN and EARLY_DOWN and drops longs", () => {
    expect(keeps("E18a", -1, e18Tag({ t: trade({ scanId: D, dir: -1 }), sectorEtf: "XLV" }, c))).toBe(true);
    expect(keeps("E18a", 1, e18Tag({ t: trade({ scanId: D, dir: 1 }), sectorEtf: "XLV" }, c))).toBe(false);
  });
  it("E18b needs the sector in the same family", () => {
    const g = (sec: BiasState) => e18Tag({ t: trade({ scanId: D, dir: -1 }), sectorEtf: "XLV" }, ctx({ [D]: "DOWN" }, { [D]: sec }));
    expect(keeps("E18b", -1, g("DOWN"))).toBe(true);
    expect(keeps("E18b", -1, g("EARLY_DOWN"))).toBe(true);
    expect(keeps("E18b", -1, g("UP"))).toBe(false);
    expect(keeps("E18a", -1, g("UP"))).toBe(true);
  });
  it("a stock with no sector profile is kept by E18a, dropped by E18b to E18d, and tagged no-sector", () => {
    const g = e18Tag({ t: trade({ scanId: D, dir: -1 }), sectorEtf: null }, c);
    expect(g.sector).toBe("no-sector");
    expect(keeps("E18a", -1, g)).toBe(true);
    for (const v of ["E18b", "E18c-i", "E18c-ii", "E18d"] as const) expect(keeps(v, -1, g)).toBe(false);
    expect(e18Tag({ t: trade({ scanId: D, dir: -1 }), sectorEtf: "XLE" }, c).sector).toBe("no-sector");
  });
  it("a sector state that isn't computable drops the trade from E18b and is tagged null, not no-sector", () => {
    const g = e18Tag({ t: trade({ scanId: D, dir: -1 }), sectorEtf: "XLV" }, ctx({ [D]: "DOWN" }, { [D]: null }));
    expect(g.sector).toBeNull();
    expect(keeps("E18b", -1, g)).toBe(false);
  });
  it("E18c-ii: 1-month rank better than the 1-quarter rank by >= 2 for longs, mirrored for shorts", () => {
    const cl = ctx({ [D]: "UP" }, { [D]: "UP" });
    const long = (m: number, q: number) => keeps("E18c-ii", 1, e18Tag({ t: trade({ scanId: D, dir: 1, htf: { sec_rank_1m: m, sec_rank_1q: q } }), sectorEtf: "XLV" }, cl));
    expect(long(2, 4)).toBe(true);
    expect(long(3, 4)).toBe(false);
    const cs = ctx({ [D]: "DOWN" }, { [D]: "DOWN" });
    const short = (m: number, q: number) => keeps("E18c-ii", -1, e18Tag({ t: trade({ scanId: D, dir: -1, htf: { sec_rank_1m: m, sec_rank_1q: q } }), sectorEtf: "XLV" }, cs));
    expect(short(8, 6)).toBe(true);
    expect(short(7, 6)).toBe(false);
    expect(short(null as never, 6)).toBe(false);
  });
  it("E18d: room below 1 ATR is skipped, exactly 1.0 kept, open air kept, a missing HTF row dropped", () => {
    const cl = ctx({ [D]: "UP" }, { [D]: "UP" });
    const room = (htf: FunnelTrade["htf"], dir: 1 | -1 = 1) => keeps("E18d", dir, e18Tag({ t: trade({ scanId: D, dir, htf }), sectorEtf: "XLV" }, dir === 1 ? cl : ctx({ [D]: "DOWN" }, { [D]: "DOWN" })));
    expect(room({ d_sr_res_atr: 0.99 })).toBe(false);
    expect(room({ d_sr_res_atr: 1.0 })).toBe(true);
    expect(room({ d_sr_res_atr: null })).toBe(true);
    expect(room({ d_sr_sup_atr: 0.5 }, -1)).toBe(false);
    expect(room({ d_sr_sup_atr: 0.5, d_sr_res_atr: 3 })).toBe(true);
    expect(room(undefined)).toBe(false);
  });
  it("E18c-i uses the sector's own closes", () => {
    const flat = rep(100, 60);
    const up = [...flat, ...Array.from({ length: 80 }, (_, k) => 100 + 2 * (k + 1))];
    const j = Array.from({ length: up.length }, (_, k) => k).find((k) => crossAt(up, k) === 1)!;
    const d = `d${j + 10}`;
    const sec: BiasSeries = { states: new Map([[d, "UP"]]), closes: up, index: new Map([[d, j + 10]]) };
    const cl: E18Context = { spy: ser({ [d]: "UP" }), sectors: new Map([["XLV", sec]]) };
    expect(keeps("E18c-i", 1, e18Tag({ t: trade({ scanId: d, dir: 1 }), sectorEtf: "XLV" }, cl))).toBe(true);
    expect(keeps("E18c-i", -1, e18Tag({ t: trade({ scanId: d, dir: -1 }), sectorEtf: "XLV" }, cl))).toBe(false);
  });
  it("early SPY states weigh 0.5, the others 1", () => {
    const w = (s: BiasState | null) => sizeWeight({ spy: s, sector: null, cross: null, rank: null, room: null });
    expect([w("EARLY_UP"), w("EARLY_DOWN"), w("UP"), w("DOWN"), w(null)]).toEqual([0.5, 0.5, 1, 1, 1]);
  });
});

describe("23aj SPY sessions and whipsaw", () => {
  it("counts sessions per state and state changes by year, ignoring n/a gaps", () => {
    const spy = ser({ "2022-01-03": "UP", "2022-01-04": "UP", "2022-01-05": "DOWN", "2022-01-06": null, "2022-01-07": "DOWN", "2022-01-10": "UP", "2023-01-03": "UP" });
    const t = spyYearTable(spy, [...spy.states.keys()]);
    expect(t[0]).toMatchObject({ year: "2022", changes: 2, counts: { UP: 3, DOWN: 2, "n/a": 1, EARLY_UP: 0, EARLY_DOWN: 0 } });
    expect(t[1]).toMatchObject({ year: "2023", changes: 0 });
  });
});

describe("23aj report", () => {
  const dates = ["2021-03-01", "2022-02-28", "2022-06-01", "2023-03-01"];
  const states = Object.fromEntries(dates.map((d) => [d, "DOWN" as BiasState]));
  const c = ctx(states, states);
  const rows: E18Row[] = [
    { t: trade({ scanId: "2022-02-28", dir: -1, netR: 2, controlNetR: 0.5 }), sectorEtf: "XLV" },
    { t: trade({ scanId: "2022-06-01", dir: -1, netR: 1, controlNetR: 0, type: "butn" }), sectorEtf: null },
    { t: trade({ scanId: "2023-03-01", dir: 1, netR: -1, controlNetR: 0 }), sectorEtf: "XLV" },
    { t: trade({ scanId: "2021-03-01", dir: -1, netR: 1, controlNetR: 0, path: { atrEntry: 1.2 } as never }), sectorEtf: "XLV" },
  ];
  const lines = e18Lines(rows, c, { date: "2026-12-15", commit: "abc1234", from: "2021-03-01", to: "2023-03-01", symbols: 4, sessions: dates, cuts: { mid: "2022-06-01", heldFrom: "2023-01-01" }, spot: e18Spot(rows, c, { symbol: "HUM", date: D, type: "inside", dir: -1 }) });
  const text = lines.join("\n");
  it("quotes Chris, lists the tries and the four tables, with the no-sector row", () => {
    expect(text).toContain(E18_CHRIS_QUOTE);
    for (const v of E18_VARIANTS) expect(text).toContain(`**${v}:**`);
    for (const h of ["Table 1", "Table 2", "Table 3", "Promotion bar", "Short side and 2022", "Spot check"]) expect(text).toContain(h);
    expect(text).toContain("| no-sector | short |");
    expect(text).toContain(`Count of tries: ${E18_TRIES}.`);
  });
  it("leaves the ATR14 < $1.50 split out of every set", () => {
    expect(text).toContain("| base (no filter) | 3 |");
  });
  it("shows the spot check with the SPY and sector states", () => {
    expect(text).toContain("HUM inside short triggered 2022-02-28");
    expect(text).toContain("SPY DOWN, sector XLV DOWN");
    expect(e18Spot(rows, c, { symbol: "HUM", date: "2020-01-01", type: "inside", dir: 1 })[0]).toContain("not in this run's trades");
  });
  it("flags shorts whose R is mostly from 2022", () => {
    const sh = shortsFrom2022(rows.map((r) => ({ row: r, g: e18Tag(r, c) })).filter((x) => x.row.t.path && (x.row.t.path as { atrEntry: number }).atrEntry >= 1.5));
    expect(sh).toMatchObject({ total: 3, in2022: 3, flag: true });
    expect(text).toContain("SHORT R MOSTLY FROM 2022");
    const lost = shortsFrom2022([{ row: { t: trade({ scanId: "2022-02-28", dir: -1, netR: -1 }), sectorEtf: null }, g: e18Tag({ t: trade({ scanId: D, dir: -1 }), sectorEtf: null }, c) }]);
    expect(lost.flag).toBe(false);
  });
  it("logs one pre-run row per try, count of tries 5", () => {
    expect(E18_TRIES).toBe(5);
    const row = e18ExperimentRow("E18c-ii", { number: 40, date: "2026-12-15", commit: "abc1234", reportPath: "scripts/output/explore-e18-2026-12-15.md" });
    expect(row).toContain("Exploration E18c-ii");
    expect(row).toContain("pending");
    expect(row.split("|").length).toBe(16);
  });
});
