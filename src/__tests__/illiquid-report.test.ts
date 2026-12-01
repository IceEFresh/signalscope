import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseChartBars } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { entryIndex, forwardReturns, groupsOf, illiquidLines, sideOf, type Observation } from "@/lib/eval/illiquid-report";

const amd = parseChartBars(JSON.parse(readFileSync(join(__dirname, "fixtures/universe/chart-AMD-3mo.json"), "utf8")), new Date("2030-01-01T00:00:00Z"));
const dates = amd.map((b) => barDateOf(b));

describe("23f illiquid vs universe", () => {
  it("side: FILTERED / illiquid vs in-universe; other filters and unknowns are left out", () => {
    expect(sideOf({ stage: "FILTERED", filterReason: "illiquid", inUniverse: false })).toBe("illiquid");
    expect(sideOf({ stage: "EARLY", filterReason: null, inUniverse: true })).toBe("universe");
    expect(sideOf({ stage: "FILTERED", filterReason: null, inUniverse: false })).toBeNull(); // a P&D filter
    expect(sideOf({ stage: "EARLY", filterReason: null, inUniverse: null })).toBeNull();
  });

  it("source groups: social, insider, congressional, volume spike; others ignored", () => {
    expect(groupsOf(["REDDIT", "TWITTER", "CONGRESS"])).toEqual(["social", "congressional"]);
    expect(groupsOf(["VOLUME_SPIKE", "SEC_INSIDER"])).toEqual(["insider", "volume spike"]);
    expect(groupsOf(["OPTIONS_FLOW", "GRADUATION"])).toEqual([]);
  });

  it("entry at the next open: a pre-09:30 ET row enters that day; a row during or after the session enters the next one", () => {
    const d = dates[10]!;
    const pre = new Date(`${d}T13:00:00Z`); // 08:00 or 09:00 ET
    const mid = new Date(`${d}T17:00:00Z`); // midday ET
    expect(entryIndex(amd, pre)).toBe(10);
    expect(entryIndex(amd, mid)).toBe(11);
    expect(entryIndex(amd, new Date("2099-01-01T00:00:00Z"))).toBe(-1);
  });

  it("k-session returns: the k-th close (entry session = 1) ÷ the entry open − 1; unfinished windows are null", () => {
    const r = forwardReturns(amd, 10);
    expect(r[5]).toBeCloseTo(amd[14].close / amd[10].open! - 1, 12);
    expect(r[20]).toBeCloseTo(amd[29].close / amd[10].open! - 1, 12);
    const late = forwardReturns(amd, amd.length - 7);
    expect(late[5]).not.toBeNull();
    expect(late[10]).toBeNull();
    expect(forwardReturns(amd, -1)[5]).toBeNull();
  });

  it("report: counts, maturing windows, the first-appearance view, and excess vs SPY", () => {
    const o = (symbol: string, side: "illiquid" | "universe", r5: number | null, first: boolean): Observation => ({
      symbol, createdAt: "2026-11-02T13:00:00Z", side, groups: ["social"], first, ret: { 5: r5, 10: null, 20: null }, spy: { 5: 0.01, 10: null, 20: null },
    });
    const lines = illiquidLines([o("AAA", "illiquid", 0.05, true), o("AAA", "illiquid", -0.01, false), o("BBB", "universe", 0.02, true), o("CCC", "illiquid", null, true)], {
      date: "2026-12-01", commit: "abc", from: "2026-11-02", to: "2026-11-30", rows: 10, skipped: { noSide: 3, noGroup: 2, noBars: 1 },
    }).join("\n");
    expect(lines).toContain("| all | illiquid | 5 | 2 | 1 | 2.00% | 2.00% | 50.00% | 1.00% |");
    expect(lines).toContain("| social | universe | 5 | 1 | 0 | 2.00% | 2.00% | 100.00% | 1.00% |");
    expect(lines).toMatch(/## First appearance per symbol only[\s\S]*\| all \| illiquid \| 5 \| 1 \| 1 \| 5\.00% /);
    expect(lines).toContain("3 rows neither FILTERED/illiquid nor in-universe");
  });
});
