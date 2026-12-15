import { describe, it, expect } from "vitest";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import {
  E18_CHRIS_QUOTE, E18_CHRIS_QUOTE_2, E18_CHRIS_QUOTE_3, E18_LADDER, E18_TRIES, E18_VARIANTS, biasSeries, biasStateAt, crossAt, crossWithin, e18ExperimentRow, e18Lines, e18Spot, e18Tag, inFamily, keeps,
  ladderSize, sectorMult, sectorRel, shortsFrom2022, sizeOf, spyYearTable, stpLadderSize, stpSectorMult, weighted,
  type BiasSeries, type BiasState, type E18Context, type E18Row, type E18Variant,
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

const ser = (states: Record<string, BiasState | null>, stp: { ma?: Record<string, number | null>; htf?: Record<string, number | null> } = {}): BiasSeries => ({
  states: new Map(Object.entries(states)),
  ma: new Map(Object.entries(stp.ma ?? {})),
  htf: new Map(Object.entries(stp.htf ?? {})),
  closes: [],
  index: new Map(),
});
const trade = (o: Partial<FunnelTrade> & { scanId: string; dir: 1 | -1 }): FunnelTrade =>
  ({ arm: "stop", type: "inside", symbol: "HUM", population: "p3k3_all", netR: 1, controlNetR: 0, path: { atrEntry: 2 }, htf: { sec_rank_1m: 2, sec_rank_1q: 5, d_sr_res_atr: 3, d_sr_sup_atr: 3 }, ...o }) as unknown as FunnelTrade;
const ctx = (spy: Record<string, BiasState | null>, xlv: Record<string, BiasState | null>): E18Context => ({ spy: ser(spy), sectors: new Map([["XLV", ser(xlv)]]) });
const D = "2022-02-28";
const tag = (dir: 1 | -1, spy: BiasState | null, sec: BiasState | null, sectorEtf: string | null = "XLV", htf?: FunnelTrade["htf"]) =>
  e18Tag({ t: trade({ scanId: D, dir, ...(htf ? { htf } : {}) }), sectorEtf }, ctx({ [D]: spy }, { [D]: sec }));

describe("23aj size ladder (Chris 2026-12-15)", () => {
  it("is the table in the amendment, both directions always allowed", () => {
    expect(E18_LADDER).toEqual({
      UP: { long: 1.0, short: 0.25 },
      EARLY_DOWN: { long: 0.75, short: 0.25 },
      DOWN: { long: 0.25, short: 0.75 },
      EARLY_UP: { long: 0.25, short: 0.75 },
    });
    for (const s of ["UP", "EARLY_UP", "EARLY_DOWN", "DOWN"] as const) for (const d of [1, -1] as const) expect(ladderSize(s, d)).toBeGreaterThan(0);
  });
  it("no SPY state gives size 0 (counted, not guessed)", () => {
    expect(ladderSize(null, 1)).toBe(0);
    expect(sizeOf("E18a", 1, tag(1, null, "UP"))).toBe(0);
  });
  it("E18a sizes a long and a short from SPY's state alone", () => {
    expect(sizeOf("E18a", 1, tag(1, "DOWN", "UP"))).toBe(0.25);
    expect(sizeOf("E18a", -1, tag(-1, "DOWN", "UP"))).toBe(0.75);
    expect(sizeOf("E18a", 1, tag(1, "EARLY_UP", null))).toBe(0.25);
    expect(sizeOf("E18a", -1, tag(-1, "EARLY_UP", null))).toBe(0.75);
    expect(sizeOf("E18a", 1, tag(1, "UP", null, null))).toBe(1);
    expect(sizeOf("E18a", -1, tag(-1, "EARLY_DOWN", null, null))).toBe(0.25);
    expect(sizeOf("E18a", 1, tag(1, "EARLY_DOWN", null, null))).toBe(0.75);
  });
});

describe("23aj sector multiplier", () => {
  it("1.0 in SPY's family (UP / EARLY_UP vs DOWN / EARLY_DOWN), 0.5 when not", () => {
    expect(sectorMult({ spy: "UP", sector: "EARLY_UP" })).toBe(1);
    expect(sectorMult({ spy: "EARLY_UP", sector: "UP" })).toBe(1);
    expect(sectorMult({ spy: "DOWN", sector: "EARLY_DOWN" })).toBe(1);
    expect(sectorMult({ spy: "EARLY_DOWN", sector: "DOWN" })).toBe(1);
    expect(sectorMult({ spy: "UP", sector: "DOWN" })).toBe(0.5);
    expect(sectorMult({ spy: "UP", sector: "EARLY_DOWN" })).toBe(0.5);
    expect(sectorMult({ spy: "DOWN", sector: "EARLY_UP" })).toBe(0.5);
  });
  it("is relative to SPY, not to the trade direction", () => {
    // a long in a DOWN market with a DOWN sector: family agrees, multiplier 1; size is the ladder's 0.25
    expect(sizeOf("E18b-halve", 1, tag(1, "DOWN", "DOWN"))).toBe(0.25);
    expect(sizeOf("E18b-halve", 1, tag(1, "DOWN", "UP"))).toBe(0.125);
    expect(sizeOf("E18b-halve", -1, tag(-1, "DOWN", "UP"))).toBe(0.375);
    expect(sizeOf("E18b-halve", 1, tag(1, "UP", "DOWN"))).toBe(0.5);
  });
  it("a trade with no sector profile gets 1.0, sits in the no-sector row and keeps its ladder size", () => {
    const g = tag(-1, "DOWN", null, null);
    expect(g.sector).toBe("no-sector");
    expect(sectorRel(g)).toBe("no-sector");
    expect(sectorMult(g)).toBe(1);
    expect(sizeOf("E18b-halve", -1, g)).toBe(0.75);
    expect(sizeOf("E18b", -1, g)).toBe(0);
    expect(tag(-1, "DOWN", null, "XLE").sector).toBe("no-sector");
  });
  it("a sector state that isn't computable is x1.0 and tagged null, not no-sector", () => {
    const g = tag(-1, "DOWN", null);
    expect(g.sector).toBeNull();
    expect(sectorRel(g)).toBe("sector n/a");
    expect(sizeOf("E18b-halve", -1, g)).toBe(0.75);
    expect(sizeOf("E18b", -1, g)).toBe(0);
  });
  it("E18b drops a trade whose sector disagrees with SPY and keeps one that agrees, at the ladder size", () => {
    expect(sizeOf("E18b", -1, tag(-1, "DOWN", "EARLY_DOWN"))).toBe(0.75);
    expect(sizeOf("E18b", -1, tag(-1, "DOWN", "UP"))).toBe(0);
    expect(keeps("E18b", 1, tag(1, "UP", "EARLY_UP"))).toBe(true);
    expect(keeps("E18b", 1, tag(1, "UP", "DOWN"))).toBe(false);
  });
  it("relations", () => {
    expect(sectorRel({ spy: "UP", sector: "EARLY_UP" })).toBe("same");
    expect(sectorRel({ spy: "UP", sector: "DOWN" })).toBe("different");
    expect(sectorRel({ spy: null, sector: "DOWN" })).toBe("SPY n/a");
  });
});

describe("23aj E18c / E18d on top of the ladder + sector-halve version", () => {
  it("E18c-ii: 1-month rank better than the 1-quarter rank by >= 2 for longs, mirrored for shorts, sized ladder x sector", () => {
    const long = (m: number | null, q: number) => sizeOf("E18c-ii", 1, tag(1, "UP", "UP", "XLV", { sec_rank_1m: m, sec_rank_1q: q } as FunnelTrade["htf"]));
    expect(long(2, 4)).toBe(1);
    expect(long(3, 4)).toBe(0);
    const short = (m: number | null, q: number) => sizeOf("E18c-ii", -1, tag(-1, "DOWN", "DOWN", "XLV", { sec_rank_1m: m, sec_rank_1q: q } as FunnelTrade["htf"]));
    expect(short(8, 6)).toBe(0.75);
    expect(short(7, 6)).toBe(0);
    expect(short(null, 6)).toBe(0);
    // sector disagrees with SPY: not dropped, halved
    expect(sizeOf("E18c-ii", -1, tag(-1, "DOWN", "UP", "XLV", { sec_rank_1m: 8, sec_rank_1q: 6 } as FunnelTrade["htf"]))).toBe(0.375);
  });
  it("E18d: room below 1 ATR is skipped, exactly 1.0 kept, open air kept, a missing HTF row dropped", () => {
    const room = (htf: FunnelTrade["htf"], dir: 1 | -1 = 1) => sizeOf("E18d", dir, e18Tag({ t: trade({ scanId: D, dir, htf }), sectorEtf: "XLV" }, dir === 1 ? ctx({ [D]: "UP" }, { [D]: "UP" }) : ctx({ [D]: "DOWN" }, { [D]: "DOWN" })));
    expect(room({ d_sr_res_atr: 0.99 })).toBe(0);
    expect(room({ d_sr_res_atr: 1.0 })).toBe(1);
    expect(room({ d_sr_res_atr: null })).toBe(1);
    expect(room({ d_sr_sup_atr: 0.5 }, -1)).toBe(0);
    expect(room({ d_sr_sup_atr: 0.5, d_sr_res_atr: 3 })).toBe(1);
    expect(room(undefined)).toBe(0);
  });
  it("E18d keeps a no-sector trade at x1.0 (the E18b drop no longer applies)", () => {
    expect(sizeOf("E18d", -1, tag(-1, "DOWN", null, null))).toBe(0.75);
  });
  it("E18c-i uses the sector's own closes", () => {
    const flat = rep(100, 60);
    const up = [...flat, ...Array.from({ length: 80 }, (_, k) => 100 + 2 * (k + 1))];
    const j = Array.from({ length: up.length }, (_, k) => k).find((k) => crossAt(up, k) === 1)!;
    const d = `d${j + 10}`;
    const sec: BiasSeries = { ...ser({ [d]: "UP" }), closes: up, index: new Map([[d, j + 10]]) };
    const cl: E18Context = { spy: ser({ [d]: "UP" }), sectors: new Map([["XLV", sec]]) };
    expect(sizeOf("E18c-i", 1, e18Tag({ t: trade({ scanId: d, dir: 1 }), sectorEtf: "XLV" }, cl))).toBe(1);
    expect(sizeOf("E18c-i", -1, e18Tag({ t: trade({ scanId: d, dir: -1 }), sectorEtf: "XLV" }, cl))).toBe(0);
  });
});

describe("23aj STP-state variants", () => {
  const stpCtx = (spyMa: number | null, secMa: number | null, spyHtf: number | null = null, secHtf: number | null = null): E18Context => ({
    spy: ser({ [D]: "UP" }, { ma: { [D]: spyMa }, htf: { [D]: spyHtf } }),
    sectors: new Map([["XLV", ser({ [D]: "UP" }, { ma: { [D]: secMa }, htf: { [D]: secHtf } })]]),
  });
  const g = (c: E18Context, dir: 1 | -1 = 1, sectorEtf: string | null = "XLV") => e18Tag({ t: trade({ scanId: D, dir }), sectorEtf }, c);
  it("stp_ma_state: +1 uses the UP weights, -1 the DOWN weights, 0 is 0.5 for both directions", () => {
    expect([stpLadderSize(1, 1), stpLadderSize(1, -1), stpLadderSize(-1, 1), stpLadderSize(-1, -1)]).toEqual([1, 0.25, 0.25, 0.75]);
    expect([stpLadderSize(0, 1), stpLadderSize(0, -1)]).toEqual([0.5, 0.5]);
    expect(stpLadderSize(null, 1)).toBe(0);
  });
  it("stp_htf_opens: +-0.5 are not mapped to a direction; they are 0.5 / 0.5 rows", () => {
    for (const v of [0.5, -0.5, 0]) expect([stpLadderSize(v, 1), stpLadderSize(v, -1)]).toEqual([0.5, 0.5]);
  });
  it("sector multiplier by sign family; a missing sector is x1.0", () => {
    expect(stpSectorMult(1, 1)).toBe(1);
    expect(stpSectorMult(1, -1)).toBe(0.5);
    expect(stpSectorMult(-1, -1)).toBe(1);
    expect(stpSectorMult(0, 0)).toBe(1);
    expect(stpSectorMult(0, 1)).toBe(0.5);
    expect(stpSectorMult(1, "no-sector")).toBe(1);
    expect(stpSectorMult(1, null)).toBe(1);
  });
  it("E18-stp-ma sizes from the STP script state, E18-stp-htf from the opens state", () => {
    expect(sizeOf("E18-stp-ma", 1, g(stpCtx(1, 1)))).toBe(1);
    expect(sizeOf("E18-stp-ma", 1, g(stpCtx(1, -1)))).toBe(0.5);
    expect(sizeOf("E18-stp-ma", -1, g(stpCtx(-1, -1), -1))).toBe(0.75);
    expect(sizeOf("E18-stp-ma", 1, g(stpCtx(0, 0)))).toBe(0.5);
    expect(sizeOf("E18-stp-ma", 1, g(stpCtx(null, 1)))).toBe(0);
    expect(sizeOf("E18-stp-htf", 1, g(stpCtx(null, null, 1, 1)))).toBe(1);
    expect(sizeOf("E18-stp-htf", 1, g(stpCtx(null, null, 0.5, 1)))).toBe(0.5);
    expect(sizeOf("E18-stp-htf", 1, g(stpCtx(null, null, 0.5, -1)))).toBe(0.25);
    expect(sizeOf("E18-stp-htf", -1, g(stpCtx(null, null, -1, -1), -1))).toBe(0.75);
    expect(sizeOf("E18-stp-htf", 1, g(stpCtx(1, 1, 1, 1), 1, null))).toBe(1);
  });
  it("biasSeries fills the STP states from bars up to each date", () => {
    const bars = walk(140, 3);
    const a = biasSeries(bars);
    const changed = biasSeries(bars.map((b, i) => (i > 100 ? { ...b, close: b.close * 4, open: (b.open ?? b.close) * 4 } : b)));
    const d = String(new Date(bars[100].time! * 1000).toISOString().slice(0, 10));
    expect(a.ma.has(d) && a.htf.has(d)).toBe(true);
    expect(changed.ma.get(d)).toBe(a.ma.get(d));
    expect(changed.htf.get(d)).toBe(a.htf.get(d));
    expect([1, 0, -1]).toContain(a.ma.get(d));
  });
});

describe("23aj sized-weighted R", () => {
  it("sum(size x R) / sum(size) is R per unit of risk deployed; per trade divides by the count", () => {
    const w = weighted([
      { t: trade({ scanId: D, dir: 1, netR: 2, controlNetR: 1 }), w: 1 },
      { t: trade({ scanId: D, dir: 1, netR: -1, controlNetR: null }), w: 0.25 },
      { t: trade({ scanId: D, dir: 1, netR: 1, controlNetR: 0 }), w: 0.75 },
    ]);
    expect(w.risk).toBeCloseTo(2);
    expect(w.sizedR).toBeCloseTo(2 - 0.25 + 0.75);
    expect(w.perRisk).toBeCloseTo(2.5 / 2);
    expect(w.perTrade).toBeCloseTo(2.5 / 3);
    expect(w.control).toBeCloseTo((1 * 1 + 0.75 * 0) / 1.75);
  });
  it("is null with nothing deployed", () => {
    expect(weighted([]).perRisk).toBeNull();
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
  it("quotes Chris (original and the amendment), lists the tries, the ladder and the tables, with the no-sector row", () => {
    expect(text).toContain(E18_CHRIS_QUOTE);
    expect(text).toContain(E18_CHRIS_QUOTE_2);
    expect(text).toContain(E18_CHRIS_QUOTE_3);
    for (const v of E18_VARIANTS) expect(text).toContain(`**${v}:**`);
    for (const h of ["Table 1", "Table 2", "Table 3", "Table 4", "Table 5", "Table 6", "Table 7", "Table 8", "Promotion bar", "Short side and 2022", "Spot check", "R per unit risk", "mirror assumption"]) expect(text).toContain(h);
    expect(text).toContain("| no-sector | short |");
    expect(text).toContain(`Count of tries: ${E18_TRIES}.`);
  });
  it("leaves the ATR14 < $1.50 split out of every set", () => {
    expect(text).toContain("| base (no filter) | 3 |");
  });
  it("sizes the ladder sets: E18a keeps both directions, E18b-halve keeps the no-sector trade at x1.0", () => {
    const row = (name: string) => lines.find((l) => l.startsWith(`| ${name} |`))!.split("|").map((x) => x.trim());
    // risk deployed, sized total R, R per unit risk: shorts in DOWN 0.75 (2 and 1), long 0.25 (-1)
    const a = row("E18a");
    expect(a[2]).toBe("3");
    expect(a[9]).toBe("1.8"); // risk deployed 0.75 + 0.75 + 0.25 = 1.75
    expect(a[10]).toBe("2.0"); // sized total R 0.75 x 2 + 0.75 x 1 - 0.25
    expect(Number(a[11])).toBeCloseTo(2 / 1.75, 3); // R per unit risk
    expect(Number(a[13])).toBeCloseTo(2 / 3, 3); // sized R per trade
    expect(row("E18b-halve")[2]).toBe("3");
    expect(row("E18b")[2]).toBe("2");
  });
  it("shows the spot check with the SPY and sector states and the sizes", () => {
    expect(text).toContain("HUM inside short triggered 2022-02-28");
    expect(text).toContain("SPY DOWN, sector XLV DOWN");
    expect(text).toContain("E18a 0.75");
    expect(e18Spot(rows, c, { symbol: "HUM", date: "2020-01-01", type: "inside", dir: 1 })[0]).toContain("not in this run's trades");
  });
  it("flags shorts whose R is mostly from 2022", () => {
    const sh = shortsFrom2022(rows.map((r) => ({ row: r, g: e18Tag(r, c) })).filter((x) => x.row.t.path && (x.row.t.path as { atrEntry: number }).atrEntry >= 1.5));
    expect(sh).toMatchObject({ total: 3, in2022: 3, flag: true });
    expect(text).toContain("SHORT R MOSTLY FROM 2022");
    const lost = shortsFrom2022([{ row: { t: trade({ scanId: "2022-02-28", dir: -1, netR: -1 }), sectorEtf: null } }]);
    expect(lost.flag).toBe(false);
  });
  it("logs one pre-run row per try, count of tries 8", () => {
    expect(E18_TRIES).toBe(8);
    for (const v of E18_VARIANTS as readonly E18Variant[]) {
      const row = e18ExperimentRow(v, { number: 40, date: "2026-12-15", commit: "abc1234", reportPath: "scripts/output/explore-e18-2026-12-15.md" });
      expect(row).toContain(`Exploration ${v}`);
      expect(row).toContain("pending");
      expect(row.split("|").length).toBe(16);
    }
  });
});
