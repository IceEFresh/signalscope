import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { simulateExitB, type ExitExtras } from "@/lib/eval/stp-sim";
import { E1_SPEC, e1Lines } from "@/lib/eval/explore-e1";
import { E6_SPEC, E6_TRIES, E6_VARIANTS, e6ExperimentRow, e6SimOptions } from "@/lib/eval/explore-e6";

type Q = [number, number, number, number]; // open, high, low, close
const mk = (q: readonly Q[]): DailyBar[] => q.map(([open, high, low, close], k) => ({ open, high, low, close, volume: 1e6, time: Date.UTC(2025, 0, 6 + k) / 1000 }));
// long: trigger bar 0, fill 100 on bar 1, stop 90 (R = 10), ATR14(D) 2, adds out of reach
const run = (q: readonly Q[], extra?: ExitExtras) => {
  const b = mk(q);
  return simulateExitB(b, b.map((x) => x.close), b.map(() => 2), 1, 1, 100, 10, 90, 0.22, "inside", 100, 1000, 3, extra);
};
const D: Q = [99, 100, 98, 99.5];
const FILL: Q = [100, 101, 99.5, 100.5];
const tail: Q[] = [[101, 101, 99, 99.5], [99.5, 99.5, 85, 86]]; // dips through 100, then through 90

describe("23i E6 structural breakeven", () => {
  it("reach fill + 1 ATR, then a fractal low above the fill confirmed on the next close: the stop moves to the fill from the bar after", () => {
    // bar 2 reaches 103 (≥ 102); bar 3's low 101.2 is below bars 2 (101.8) and 4 (101.6): confirmed at bar 4's close
    const q: Q[] = [D, FILL, [101, 103, 101.8, 102.5], [102, 102.4, 101.2, 101.5], [101.7, 102.5, 101.6, 102], ...tail];
    expect(run(q, { structuralBe: true })).toMatchObject({ reason: "be_stop", exit: 100, exitIndex: 5 });
    expect(run(q)).toMatchObject({ reason: "stop", exit: 90 }); // exit B as run
  });

  it("a fractal low before the 1-ATR reach, or at / below the fill, doesn't count", () => {
    // fractal at bar 2 (low 100.6 between 101 and 101.2), the reach only on bar 4: no later fractal
    const early: Q[] = [D, FILL, [100.8, 101.5, 100.6, 101], [101, 101.6, 101.2, 101.5], [101.5, 103, 101.4, 102.8], ...tail];
    expect(run(early, { structuralBe: true }).reason).toBe("stop");
    // reach on bar 2, then a fractal low at 99.8 (below the fill)
    const below: Q[] = [D, FILL, [101, 103, 101.8, 102.5], [102, 102.4, 99.8, 100.2], [100.2, 101, 100.1, 100.8], ...tail];
    expect(run(below, { structuralBe: true }).reason).toBe("stop");
  });

  it("shorts mirrored: a fractal high below the fill after reaching fill − 1 ATR", () => {
    const b = mk([[101, 102, 100, 100.5], [100, 100.5, 99, 99.5], [98.4, 98.5, 97, 97.5], [97.5, 98.8, 97.6, 98.5], [98.5, 98.4, 97.8, 98], [99, 101, 99, 100.5], [100.5, 115, 100, 114]]);
    const x = simulateExitB(b, b.map((y) => y.close), b.map(() => 2), 1, -1, 100, 10, 110, 0.22, "inside", 100, 1000, 3, { structuralBe: true });
    expect(x).toMatchObject({ reason: "be_stop", exit: 100, exitIndex: 5 });
  });
});

describe("23i E6 options, spec and report", () => {
  it("E6 sets the structural breakeven on the trade and its controls; E6R adds E1's re-entry", () => {
    const ok = () => true;
    const e6 = e6SimOptions({ size: () => 1 }, "E6", ok) as unknown as { exit: () => unknown; controlExit: unknown; reentry?: unknown };
    expect(e6.exit()).toEqual({ structuralBe: true });
    expect(e6.controlExit).toEqual({ structuralBe: true });
    expect(e6.reentry).toBeUndefined();
    expect((e6SimOptions({}, "E6R", ok) as { reentry?: { within: number } }).reentry?.within).toBe(10);
    expect(E6_VARIANTS).toEqual(["E6", "E6R"]);
    expect(E6_TRIES).toBe(2);
    expect(e6ExperimentRow("E6R", { number: 1, date: "d", commit: "c", reportPath: "r" }).split(" | ")).toHaveLength(14);
  });

  it("the shared per-setup report: E1's default spec unchanged, E6's spec titles and rows", () => {
    const meta = { date: "d", commit: "c", from: "2025-01-01", to: "2025-12-31", symbols: 1, cuts: { mid: "2025-06-01", heldFrom: null }, logRows: "2 rows" };
    expect(e1Lines([], meta, E1_SPEC).join("\n")).toBe(e1Lines([], meta).join("\n"));
    const e6 = e1Lines([], meta, E6_SPEC).join("\n");
    expect(e6).toContain("# Exploration E6: structural breakeven");
    expect(e6).toContain("docs/WORKFLOW.md 23i");
    expect(e6).toMatch(/\| E6 \| 0 \|[\s\S]*\| E6R \| 0 \|/);
  });
});
