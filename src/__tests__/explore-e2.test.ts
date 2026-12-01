import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import type { Pivot } from "@/lib/harvester/universe/swings";
import { detectMoves, MOVE_PRIMARY, type MoveInputs, type MoveTrigger } from "@/lib/eval/moves";
import { E2_BASES, E2_DETECTORS, E2_TRIES, E2_VARIANTS, e2ExperimentRow, e2Pop, moveGateOnly } from "@/lib/eval/explore-e2";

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
const piv = (kind: "high" | "low", i: number, price: number, confirmedAt: number): Pivot => ({ kind, i, price, confirmedAt, atr: 2 });
const trig = (i: number, type: string, dir: 1 | -1 = 1): MoveTrigger => ({ i, type, dir });
/** Flat bars at 100 (ATR 2) with an injected HTF state +1 on [from, to); U-turn bars get above-average volume. */
function htfInp(rows: Row[], from: number, to = rows.length, extra: Partial<MoveInputs> = {}): MoveInputs {
  const r = rows.map((x) => [...x] as Row);
  for (const t of extra.triggers ?? []) if ((t.type === "butn" || t.type === "brutn") && r[t.i] && r[t.i].length === 4) r[t.i] = [...(r[t.i] as [number, number, number, number]), 2e6];
  const bars = weekdayBars(r);
  return { bars, pivots: [], atr: bars.map(() => 2), triggers: [], breakoutScreen: () => false, htfState: rows.map((_, i) => (i >= from && i < to ? 1 : 0)), ...extra };
}

describe("23d E2 detector variants", () => {
  it("options absent or set to their primary values: the primary detector, move for move", () => {
    const rows = flat(40);
    rows[20] = [100, 100.5, 98, 98.5];
    const inp = htfInp(rows, 10, 40, { triggers: [trig(20, "brutn", -1), trig(30, "butn")] });
    expect(detectMoves(inp, 1, { ...MOVE_PRIMARY, pullbackPauses: false, htfStart: true })).toEqual(detectMoves(inp, 1, MOVE_PRIMARY));
    expect(E2_DETECTORS.primary).toBe(MOVE_PRIMARY);
  });

  it("E2a: a brutn below the 20 SMA logs a pause instead of ending the move", () => {
    const rows = flat(40);
    rows[20] = [100, 100.5, 98, 98.5];
    const inp = htfInp(rows, 10, 40, { triggers: [trig(20, "brutn", -1)] });
    const off = { endMx: "off" as const, endStructure: false };
    expect(detectMoves(inp, 1, { ...MOVE_PRIMARY, ...off }).moves[0]).toMatchObject({ endBar: 20, endType: "uturn_volume" });
    const a = detectMoves(inp, 1, { ...E2_DETECTORS.E2a, ...off });
    expect(a.moves).toHaveLength(0);
    expect(a.activeAt[39]).toMatchObject({ startType: "htf", startBar: 10, pauseWarnings: 1 });
  });

  it("E2a: structure ends the move whatever the 20 SMA (primary: a pause warning above it)", () => {
    const rows = flat(40);
    for (let k = 21; k < 40; k++) rows[k] = [101, 101.5, 100.5, 101];
    rows[30] = [101, 101, 100.6, 100.7]; // closes below the swing low (100.8) but above the 20 SMA (~100.5)
    const pivots = [piv("high", 15, 102, 17), piv("low", 20, 100.8, 22), piv("high", 25, 101.5, 27)];
    const inp = htfInp(rows, 10, 40, { pivots });
    const opts = { endMx: "off" as const };
    expect(detectMoves(inp, 1, { ...E2_DETECTORS.E2a, ...opts }).moves[0]).toMatchObject({ endBar: 30, endType: "structure" });
    const p = detectMoves(inp, 1, { ...MOVE_PRIMARY, ...opts });
    expect(p.moves).toHaveLength(0);
    expect(p.activeAt[30]?.pauseWarnings).toBe(1);
  });

  it("E2b: an HTF flip alone starts nothing; the first daily start while the HTF state holds does, anchored on the 20-session low", () => {
    const rows = flat(40);
    rows[15] = [100, 100.5, 97, 100];
    const inp = htfInp(rows, 26, 40, { triggers: [trig(30, "butn")] });
    expect(detectMoves(inp, 1, MOVE_PRIMARY).activeAt[26]).toMatchObject({ startType: "htf", startBar: 26 });
    const b = detectMoves(inp, 1, E2_DETECTORS.E2b);
    expect(b.activeAt[29]).toBeNull();
    expect(b.activeAt[30]).toMatchObject({ startType: "uturn", startBar: 30, anchor: 97 });
    // a daily start outside the HTF state still doesn't count
    expect(detectMoves(htfInp(rows, 99, 99, { triggers: [trig(30, "butn")] }), 1, E2_DETECTORS.E2b).activeAt[30]).toBeNull();
    expect(E2_DETECTORS.E2c).toMatchObject({ pullbackPauses: true, htfStart: false });
  });
});

describe("23d E2 bases and log rows", () => {
  it("base 2 is the move gate alone with earnings ≤ 5 excluded", () => {
    const c = (earnings: boolean, inRange: boolean, pass: boolean) => ({ v2: { earnings }, move: { inRange, pass } }) as never;
    expect(moveGateOnly(c(true, false, true))).toBe(true);
    expect(moveGateOnly(c(false, false, true))).toBe(false);
    expect(moveGateOnly(c(true, true, true))).toBe(false);
    expect(moveGateOnly(c(true, false, false))).toBe(false);
  });

  it("six tries (3 variants × 2 bases), each a 14-column pending row; populations by detector and base", () => {
    expect(E2_TRIES).toBe(6);
    const rows = E2_VARIANTS.flatMap((v) => E2_BASES.map((b) => e2ExperimentRow(v, b, { number: 1, date: "2026-12-01", commit: "abc1234", reportPath: "r.md" })));
    expect(rows).toHaveLength(6);
    for (const r of rows) {
      expect(r.split(" | ")).toHaveLength(14);
      expect(r).toContain("pending");
    }
    expect(e2Pop("E2c", "move")).toBe("e2_E2c_move");
  });
});
