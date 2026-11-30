import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import type { Pivot } from "@/lib/harvester/universe/swings";
import {
  avgVolume,
  volumeVsAverage,
  detectMoves as detectMovesRaw,
  moveProfile,
  movePosition,
  MOVE_PRIMARY,
  MOVE_VARIANTS,
  summarizeMoves,
  htfStateSeries,
  isWeekEnd,
  exhaustionAt,
  closeInRange,
  type Move,
  type MoveInputs,
  type MoveOptions,
  type MoveTrigger,
} from "@/lib/eval/moves";

/**
 * The daily rules (starts and ends) are tested on the daily-only detector: these short flat series
 * have no HTF state. The HTF amendment has its own tests below (detectMovesRaw, primary options).
 */
const daily = (o: MoveOptions): MoveOptions => ({ ...o, htf: false, endWeekly: false, dailyEnds: "any", endExhaustion: "off" });
const detectMoves = (inp: MoveInputs, dir: 1 | -1, opts: MoveOptions = MOVE_PRIMARY) => detectMovesRaw(inp, dir, daily(opts));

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

/** U-turn trigger bars get above-average volume (2e6 vs 1e6) unless their row sets one (volume amendment). */
function inputs(rows: Row[], extra: Partial<MoveInputs> = {}): MoveInputs {
  const r = rows.map((x) => [...x] as Row);
  for (const t of extra.triggers ?? []) if ((t.type === "butn" || t.type === "brutn") && r[t.i] && r[t.i].length === 4) r[t.i] = [...(r[t.i] as [number, number, number, number]), 2e6];
  const bars = weekdayBars(r);
  return { bars, pivots: [], atr: bars.map(() => 2), triggers: [], breakoutScreen: () => true, ...extra };
}

describe("starts", () => {
  it("swing: a confirmed swing low above the previous one starts the move at the low's bar, known at confirmation", () => {
    const rows = flat(40);
    rows[10] = [100, 100.5, 95, 99];
    rows[20] = [100, 100.5, 97, 99];
    const inp = inputs(rows, { pivots: [piv("low", 10, 95, 12), piv("high", 15, 100.5, 17), piv("low", 20, 97, 22)], breakoutScreen: () => false });
    const { activeAt } = detectMoves(inp, 1);
    expect(activeAt[21]).toBeNull();
    expect(activeAt[22]).toMatchObject({ startType: "swing", startBar: 20, knownAt: 22, anchor: 97 });
    // A lower second low doesn't start one
    const lower = inputs(rows, { pivots: [piv("low", 10, 95, 12), piv("low", 20, 94, 22)], breakoutScreen: () => false });
    expect(detectMoves(lower, 1).activeAt.every((m) => m == null)).toBe(true);
  });

  it("U-turn: a butn trigger starts the move on its bar; the anchor is the low since the last confirmed swing high", () => {
    const rows = flat(40);
    rows[25] = [100, 100.5, 96, 99];
    const inp = inputs(rows, { pivots: [piv("high", 22, 100.5, 24)], triggers: [trig(30, "butn")], breakoutScreen: () => false });
    expect(detectMoves(inp, 1).activeAt[30]).toMatchObject({ startType: "uturn", startBar: 30, anchor: 96 });
  });

  it("range breakout: close above a ≤ 3 ATR 20-session range with F25/F22; a wider range or no screen is rejected; the filter-off variant takes it", () => {
    const rows = flat(30);
    rows[25] = [100, 102, 99.6, 101.8];
    const ok = detectMoves(inputs(rows), 1).activeAt[25];
    expect(ok).toMatchObject({ startType: "breakout", anchor: 99.5, rangeEdge: 99.5 });
    const wide = flat(30);
    wide[10] = [100, 100.5, 93, 100]; // range 7.5 > 3 × 2
    wide[25] = rows[25];
    expect(detectMoves(inputs(wide), 1).activeAt[25]).toBeNull();
    expect(detectMoves(inputs(rows, { breakoutScreen: () => false }), 1).activeAt[25]).toBeNull();
    expect(detectMoves(inputs(rows, { breakoutScreen: () => false }), 1, MOVE_VARIANTS["breakout without Finviz"]).activeAt[25]).not.toBeNull();
  });

  it("a start signal during an active move is ignored", () => {
    const inp = inputs(flat(40), { triggers: [trig(25, "butn"), trig(30, "butn")], breakoutScreen: () => false });
    const { activeAt } = detectMoves(inp, 1);
    expect(activeAt[30]).toBe(activeAt[25]);
    expect(activeAt[30]!.startBar).toBe(25);
  });
});

describe("ends", () => {
  const base = (vol: number, opts = MOVE_PRIMARY) => {
    const rows = flat(40);
    rows[32] = [100, 101, 99, 99.6, vol];
    return detectMoves(inputs(rows, { triggers: [trig(25, "butn"), trig(32, "brutn", -1)], breakoutScreen: () => false }), 1, opts);
  };

  it("a brutn trigger ends the move (v2055: its volume rule is in the trigger definition); endUturn off ignores it", () => {
    expect(base(2e6).moves[0]).toMatchObject({ endType: "uturn_volume", endBar: 32 });
    expect(base(2e6, { ...MOVE_PRIMARY, endUturn: false }).activeAt[32]).not.toBeNull();
  });

  // Flat at 100 (sma20 = 100), a U-turn start on bar 30 closing 101, bar 31 closes 99.5: mX (close × sma20) arms low[31] − fudge = 98.78
  const mxRows = (after: Row[]): Row[] => [...flat(30), [100, 101.2, 99.8, 101], [101, 101, 99, 99.5], ...after];

  it("mX/pmX arms a level; the first later close below it ends the move", () => {
    const inp = inputs(mxRows([[99.5, 100, 99, 99.2], [99, 99.2, 98, 98.5]]), { triggers: [trig(30, "butn")], breakoutScreen: () => false });
    const { moves, activeAt } = detectMoves(inp, 1);
    expect(activeAt[32]).not.toBeNull(); // 99.2 is above 98.78
    expect(moves[0]).toMatchObject({ endType: "mx_break", endBar: 33 });
    // The "firing ends" variant ends on bar 31 itself
    expect(detectMoves(inp, 1, MOVE_VARIANTS["mX/pmX firing ends"]).moves[0]).toMatchObject({ endType: "mx_break", endBar: 31 });
  });

  it("a close at a new move high disarms the level", () => {
    const inp = inputs(mxRows([[100, 102, 100, 101.9], [101, 101.5, 98, 98.5]]), { triggers: [trig(30, "butn")], breakoutScreen: () => false });
    const { moves, activeAt } = detectMoves(inp, 1, { ...MOVE_PRIMARY, endStructure: false });
    expect(moves.filter((m) => m.endBar === 33 && m.endType === "mx_break")).toHaveLength(0);
    expect(activeAt[33]).not.toBeNull();
  });

  it("structure: a lower confirmed swing high, then a close below the last confirmed swing low", () => {
    const rows = flat(50);
    rows[38] = [100, 100.5, 99, 99]; // close 99 < swing low 99.4
    const pivots = [piv("high", 26, 104, 28), piv("low", 29, 99.4, 31), piv("high", 33, 103, 35)];
    const inp = inputs(rows, { pivots, triggers: [trig(25, "butn")], breakoutScreen: () => false });
    const { moves } = detectMoves(inp, 1, { ...MOVE_PRIMARY, endMx: "off" });
    expect(moves[0]).toMatchObject({ endType: "structure", endBar: 38 });
    // Same lows without the lower high: no structure end
    const higher = [piv("high", 26, 104, 28), piv("low", 29, 99.4, 31), piv("high", 33, 105, 35)];
    expect(detectMoves({ ...inp, pivots: higher }, 1, { ...MOVE_PRIMARY, endMx: "off" }).moves).toHaveLength(0);
  });

  it("failed breakout: a close back below the range low", () => {
    const rows = flat(32);
    rows[25] = [100, 102, 99.6, 101.8];
    rows[28] = [100, 100, 99, 99.3];
    const { moves } = detectMoves(inputs(rows), 1, { ...MOVE_PRIMARY, endMx: "off" });
    expect(moves[0]).toMatchObject({ startType: "breakout", endType: "failed_breakout", endBar: 28 });
  });
});

const mv = (endBar: number | null, size: number, extra: Partial<Move> = {}): Move => ({
  dir: 1, startType: "uturn", startBar: 0, knownAt: 0, anchor: 0, rangeEdge: null, atrStart: 1, extreme: size, endType: endBar == null ? null : "structure", endBar, size, legs: 2, pauses: [1], duration: 5, failed: size < 1, extremeBar: 0, chop: false, pauseWarnings: 0, ...extra,
});

describe("profile", () => {
  it("failed starts (< 1 ATR) are counted but excluded; a move ending after D is excluded; < 3 moves → none", () => {
    const moves = [mv(100, 6), mv(150, 8), mv(180, 0.5), mv(190, 10), mv(260, 20), mv(null, 30)];
    expect(moveProfile(moves, 200)).toEqual({ n: 3, medianSize: 8, p75Size: 9, medianLegs: 2 });
    expect(moveProfile(moves, 170)).toBeNull(); // only 2 completed by then
    // Ends more than 750 sessions before D drop out
    expect(moveProfile(moves, 860)).toEqual({ n: 3, medianSize: 10, p75Size: 15, medianLegs: 2 });
    expect(summarizeMoves(moves)).toMatchObject({ moves: 5, failed: 1, open: 1 });
  });
});

describe("position and gate", () => {
  // Three completed moves of size 10 ATR (U-turn starts, brutn-on-volume ends), then an open one from bar 90
  function setup(extraPivots: Pivot[] = []) {
    const rows: Row[] = flat(130);
    for (const [s, e] of [[25, 35], [45, 55], [65, 75]]) {
      rows[s + 3] = [110, 120, 109, 119];
      rows[e] = [100, 101, 99, 99.6, 3e6];
    }
    const triggers = [25, 45, 65, 90].map((i) => trig(i, "butn")).concat([35, 55, 75].map((i) => trig(i, "brutn", -1)));
    const inp = inputs(rows, { triggers, pivots: extraPivots, breakoutScreen: () => false });
    return { inp, det: detectMoves(inp, 1, { ...MOVE_PRIMARY, endMx: "off", endStructure: false }) };
  }

  it("the profile comes from the completed moves; no active move → not a candidate", () => {
    const { inp, det } = setup();
    expect(det.moves.filter((m) => !m.failed)).toHaveLength(3);
    expect(det.moves[0].size).toBeCloseTo(10.25, 2); // (120 − 99.5) ÷ 2
    expect(movePosition(inp, det, 85, 1, 100, "inside")).toMatchObject({ active: false, pass: false });
    // Bar 70: the third move is active but only 2 have completed → no profile, no candidate
    expect(movePosition(inp, det, 70, 1, 100, "inside")).toMatchObject({ active: true, profile: null, pass: false });
  });

  it("pauses_so_far: confirmed swing highs inside the move before D, + 1 for a pause trigger below the move high (0/1/2/3)", () => {
    const highs = [piv("high", 92, 104, 94), piv("high", 96, 105, 98)];
    const rows = (d: number) => {
      const { inp, det } = setup(highs);
      (inp.bars as DailyBar[])[92] = { ...inp.bars[92], high: 104 };
      (inp.bars as DailyBar[])[96] = { ...inp.bars[96], high: 105 };
      return { inp, det, d };
    };
    let { inp, det } = rows(0);
    expect(movePosition(inp, det, 93, 1, 100.5, "mech1").pausesSoFar).toBe(1); // trigger below the move high (104)
    expect(movePosition(inp, det, 93, 1, 100.5, "egop").pausesSoFar).toBe(0); // not a pause trigger
    expect(movePosition(inp, det, 95, 1, 100.5, "egop").pausesSoFar).toBe(1); // high at 92 confirmed on 94
    expect(movePosition(inp, det, 99, 1, 100.5, "inside").pausesSoFar).toBe(3);
    ({ inp, det } = rows(0));
    const p2 = movePosition(inp, det, 95, 1, 100.5, "inside");
    expect(p2).toMatchObject({ pausesSoFar: 2, pass: true });
    expect(movePosition(inp, det, 99, 1, 100.5, "inside").pass).toBe(false); // 3 pauses
  });

  it("move_used at the 0.5 edge", () => {
    const { inp, det } = setup([piv("high", 92, 104, 94)]);
    (inp.bars as DailyBar[])[92] = { ...inp.bars[92], high: 104 };
    // Move from bar 90: no confirmed swing high before it, so the anchor is the 20-bar low (99, bar 75).
    // Profile: moves of 10.25, 10.5 and 10.5 ATR → median 10.5. move_used 0.5 at entry 99 + 0.5 × 10.5 × 2
    expect(movePosition(inp, det, 95, 1, 99 + 10.5, "inside")).toMatchObject({ pass: true, profile: { n: 3, medianSize: 10.5 } });
    expect(movePosition(inp, det, 95, 1, 99 + 10.5, "inside").moveUsed).toBeCloseTo(0.5, 9);
    expect(movePosition(inp, det, 95, 1, 99 + 10.6, "inside").pass).toBe(false);
  });

  it("no look-ahead: changing bars after D leaves the profile and position at D unchanged", () => {
    const { inp, det } = setup([piv("high", 92, 104, 94)]);
    const at = movePosition(inp, det, 95, 1, 101, "inside");
    const bars2 = inp.bars.map((b, k) => (k > 95 ? { ...b, close: 50, low: 40, high: 60, volume: 9e6 } : b));
    const trig2 = [...inp.triggers, trig(97, "brutn", -1)];
    const det2 = detectMoves({ ...inp, bars: bars2, triggers: trig2 }, 1, { ...MOVE_PRIMARY, endMx: "off", endStructure: false });
    // endBar is the exit-D lookup (known after the fact, never a gate input); every gate input is unchanged
    const strip = ({ endBar: _e, ...rest }: ReturnType<typeof movePosition>) => (void _e, rest);
    expect(strip(movePosition({ ...inp, bars: bars2 }, det2, 95, 1, 101, "inside"))).toEqual(strip(at));
  });
});

describe("short mirror", () => {
  it("brutn starts a short move, a butn on volume ends it; the anchor is the high since the last confirmed swing low", () => {
    const rows = flat(40);
    rows[22] = [100, 104, 99.5, 100];
    rows[34] = [100, 101, 99, 100.4, 2e6];
    const inp = inputs(rows, { pivots: [piv("low", 20, 99.5, 21)], triggers: [trig(25, "brutn", -1), trig(34, "butn")], breakoutScreen: () => false });
    const { moves } = detectMoves(inp, -1);
    expect(moves[0]).toMatchObject({ dir: -1, startType: "uturn", anchor: 104, endType: "uturn_volume", endBar: 34 });
    expect(detectMoves(inp, 1).moves).toHaveLength(0); // the long side ignores the brutn start
  });
});

describe("v2055: the detector takes the trigger list as given", () => {
  it("a butn trigger starts a move whatever the bar's volume (uturnTriggers already applied the volume rule)", () => {
    const rows = flat(40);
    rows[25] = [100, 100.5, 99.5, 100, 0.5e6];
    expect(detectMoves(inputs(rows, { triggers: [trig(25, "butn")], breakoutScreen: () => false }), 1).activeAt[25]).toMatchObject({ startType: "uturn" });
    expect(avgVolume(weekdayBars(flat(10)), 9)).toBeNull();
    expect(volumeVsAverage(weekdayBars(flat(30)), 25)).toBe("equal");
  });

  it("pause trigger: a below-high inside day adds a pause (its volume rule is in the v2055 trigger)", () => {
    const rows: Row[] = flat(130);
    for (const [s, e] of [[25, 35], [45, 55], [65, 75]]) {
      rows[s + 3] = [110, 120, 109, 119];
      rows[e] = [100, 101, 99, 99.6, 3e6];
    }
    rows[92] = [100, 104, 99.5, 100];
    const triggers = [25, 45, 65, 90].map((i) => trig(i, "butn")).concat([35, 55, 75].map((i) => trig(i, "brutn", -1)));
    const mk = (v: number) => {
      const r = rows.map((x) => [...x] as Row);
      r[95] = [100, 100.5, 99.6, 100, v];
      const inp = inputs(r, { triggers, pivots: [piv("high", 92, 104, 94)], breakoutScreen: () => false });
      return movePosition(inp, detectMoves(inp, 1, { ...MOVE_PRIMARY, endMx: "off", endStructure: false }), 95, 1, 101, "inside");
    };
    expect(mk(0.5e6)).toMatchObject({ pausesSoFar: 2, pass: true });
    expect(mk(1.5e6)).toMatchObject({ pausesSoFar: 2, pass: true });
  });
});

describe("HTF amendment (Chris, 2026-11-29): moves from the weekly / monthly state", () => {
  const H = MOVE_PRIMARY;
  /** Flat bars at 100 (range 99.5–100.5, ATR 2) with an injected HTF state: +1 on [from, to), else 0. */
  const htfInp = (rows: Row[], from: number, to = rows.length, extra: Partial<MoveInputs> = {}, state: 1 | -1 = 1) =>
    inputs(rows, { breakoutScreen: () => false, htfState: rows.map((_, i) => (i >= from && i < to ? state : 0)), ...extra });

  it("htfStateSeries: a rising 20-week SMA with the close above it and above the monthly / rolling-20 open is +1; mirrored −1; null without 23 completed weeks", () => {
    const up = weekdayBars(Array.from({ length: 160 }, (_, i): Row => [100 + i * 0.5, 100.6 + i * 0.5, 99.8 + i * 0.5, 100.4 + i * 0.5]));
    const st = htfStateSeries(up);
    expect(st[50]).toBeNull();
    expect(st[159]).toBe(1);
    const down = weekdayBars(Array.from({ length: 160 }, (_, i): Row => [200 - i * 0.5, 200.2 - i * 0.5, 199.4 - i * 0.5, 199.6 - i * 0.5]));
    expect(htfStateSeries(down)[159]).toBe(-1);
    expect(htfStateSeries(weekdayBars(flat(160)))[159]).toBe(0); // the SMA isn't rising: indecisive
    // Above the rising SMA but below both the monthly and the rolling-20 open: none; without the monthly condition: long
    const b = up.map((x) => ({ ...x }));
    b[159 - 19] = { ...b[159 - 19], open: 1e6 };
    for (let k = 159; k >= 0; k--) {
      b[k] = { ...b[k], open: 1e6 };
      const d = new Date(b[k].time! * 1000);
      if (d.getUTCDate() === 1 || (k > 0 && new Date(b[k - 1].time! * 1000).getUTCMonth() !== d.getUTCMonth())) break;
    }
    expect(htfStateSeries(b)[159]).toBe(0);
    expect(htfStateSeries(b, false)[159]).toBe(1);
  });

  it("an htf_long flip starts a move; the move low is the lowest low of the 20 sessions up to the start", () => {
    const rows = flat(40);
    rows[8] = [100, 100.5, 97, 100]; // 18 sessions before the start: inside the 20
    rows[4] = [100, 100.5, 95, 100]; // 22 before: outside
    const m = detectMovesRaw(htfInp(rows, 26), 1, H).activeAt[26];
    expect(m).toMatchObject({ startType: "htf", startBar: 26, anchor: 97 });
    expect(detectMovesRaw(htfInp(rows, 26), 1, H).activeAt[25]).toBeNull();
  });

  it("a daily start during htf_none is ignored; the same start while htf_long holds (after a move ended) counts", () => {
    const rows = flat(40);
    expect(detectMovesRaw(htfInp(rows, 99, 99, { triggers: [trig(25, "butn")] }), 1, H).activeAt[25]).toBeNull();
    expect(detectMoves(htfInp(rows, 99, 99, { triggers: [trig(25, "butn")] }), 1).activeAt[25]).not.toBeNull(); // daily-only takes it
    // htf_long from 10; that move ends on a brutn below the 20 SMA at 20; a butn at 30 restarts it
    const r2 = flat(40);
    r2[20] = [100, 100.5, 98, 98.5];
    const det = detectMovesRaw(htfInp(r2, 10, 40, { triggers: [trig(20, "brutn", -1), trig(30, "butn")] }), 1, { ...H, endMx: "off", endStructure: false });
    expect(det.moves[0]).toMatchObject({ startType: "htf", endBar: 20, endType: "uturn_volume" });
    expect(det.activeAt[30]).toMatchObject({ startType: "uturn", startBar: 30 });
  });

  it("a daily end rule above the 20 SMA is a pause warning; below it an end", () => {
    const rows = flat(40);
    rows[30] = [100, 101, 99.8, 100.8]; // brutn closing above sma20
    rows[34] = [100, 100.5, 98, 98.5]; // brutn closing below sma20
    const det = detectMovesRaw(htfInp(rows, 25, 40, { triggers: [trig(30, "brutn", -1), trig(34, "brutn", -1)] }), 1, { ...H, endMx: "off", endStructure: false });
    expect(det.activeAt[30]).not.toBeNull();
    expect(det.moves[0]).toMatchObject({ endType: "uturn_volume", endBar: 34, pauseWarnings: 1 });
    const any = detectMovesRaw(htfInp(rows, 25, 40, { triggers: [trig(30, "brutn", -1), trig(34, "brutn", -1)] }), 1, { ...MOVE_VARIANTS["daily end rules regardless of the 20 SMA"], endMx: "off", endStructure: false });
    expect(any.moves[0]).toMatchObject({ endBar: 30 });
  });

  it("a weekly close with htf_long false ends the move (end known on that bar, after the extreme)", () => {
    const rows = flat(50);
    rows[28] = [100, 104, 99.8, 103.5]; // the extreme
    const inp = htfInp(rows, 25, 32);
    const wk = [...Array(50).keys()].find((t) => t >= 32 && isWeekEnd(inp.bars, t))!;
    const det = detectMovesRaw(inp, 1, MOVE_VARIANTS["weekly close only"]);
    expect(det.moves[0]).toMatchObject({ endType: "weekly", endBar: wk, extremeBar: 28, duration: 3 });
    expect(det.moves[0].extremeBar).toBeLessThan(det.moves[0].endBar!);
    expect(det.activeAt[wk - 1]).not.toBeNull(); // htf_long false mid-week doesn't end it
    // The profile at D uses end_known_bar: excluded one bar before it, counted from it
    const done = [det.moves[0], { ...det.moves[0], endBar: 10 }, { ...det.moves[0], endBar: 11 }];
    expect(moveProfile(done, wk - 1)).toBeNull();
    expect(moveProfile(done, wk)?.n).toBe(3);
  });

  it("minimum length: start → extreme in 2 sessions is a failed start; 3 sessions counts", () => {
    const mk = (extremeAt: number) => {
      const rows = flat(50);
      rows[extremeAt] = [100, 104, 99.8, 103.5];
      return detectMovesRaw(htfInp(rows, 25, 27), 1, MOVE_VARIANTS["weekly close only"]).moves[0];
    };
    expect(mk(26)).toMatchObject({ extremeBar: 26, failed: true }); // sessions 25, 26
    expect(mk(27)).toMatchObject({ extremeBar: 27, failed: false }); // 25, 26, 27
    expect(moveProfile([mk(26), mk(26), mk(26)], 49)).toBeNull();
  });

  it("chop: a move whose high and low stay inside the trading range active at its start is excluded from the profile", () => {
    const mk = (high: number) => {
      const rows = flat(50);
      rows[3] = [100, 104, 96, 100]; // the range 0–24 spans 96–104 (≤ 4 ATR)
      rows[10] = [100, 100.5, 97, 100];
      rows[27] = [100, high, 99.8, 100.2];
      return detectMovesRaw(htfInp(rows, 25, 28), 1, MOVE_VARIANTS["weekly close only"]).moves[0];
    };
    expect(mk(103)).toMatchObject({ chop: true, failed: false });
    expect(mk(105)).toMatchObject({ chop: false });
    expect(summarizeMoves([mk(103)])).toMatchObject({ chop: 1, medianSize: null });
    expect(moveProfile([mk(103), mk(103), mk(103)], 49)).toBeNull();
    expect(moveProfile([mk(105), mk(105), mk(105)], 49)?.n).toBe(3);
  });

  it("a close inside an active trading range at D gives no p3k4 candidate (inRange); outside it does", () => {
    const rows = flat(40);
    const inp = htfInp(rows, 25);
    expect(closeInRange(inp, 35)).toBe(true);
    const out = rows.map((x) => [...x] as Row);
    out[35] = [100, 103, 100, 102.9];
    expect(closeInRange(htfInp(out, 25), 35)).toBe(false);
    const det = detectMovesRaw(inp, 1, H);
    expect(movePosition(inp, det, 35, 1, 101, "inside").inRange).toBe(true);
  });

  it("exhaustion edges: close beyond sma20 + 3 ATR (sma20 includes the bar) with volume > 1.5 × the prior-20 average; short mirror", () => {
    // sma20 = (19 × 100 + c) / 20, so c > 0.95 × 100 + c / 20 + 6 ⇔ c > 106.3158
    const at = (c: number, v: number, dir: 1 | -1 = 1) => {
      const rows = flat(30);
      rows[25] = [100, Math.max(c, 100) + 0.5, Math.min(c, 100) - 0.5, c, v];
      const bars = weekdayBars(rows);
      return exhaustionAt(bars, bars.map((b) => b.close), bars.map(() => 2), 25, dir);
    };
    expect(at(106.32, 1.51e6)).toBe(true);
    expect(at(106.31, 1.51e6)).toBe(false);
    expect(at(106.32, 1.5e6)).toBe(false);
    expect(at(93.68, 1.51e6, -1)).toBe(true);
    expect(at(93.69, 1.51e6, -1)).toBe(false);
  });

  it("exhaustion arms a bar stop (Chris 2026-11-30): a later bar trading through the exhaustion bar's low − fudge ends the move, above the 20 SMA too", () => {
    const mk = (after: Row) => {
      const rows = flat(40);
      rows[30] = [100, 107, 100.5, 106.8, 3e6]; // exhaustion: close > sma20 + 3 ATR, volume > 1.5 ×; stop = 100.5 − 0.22
      for (let k = 31; k < 40; k++) rows[k] = [107, 107.5, 106.5, 107];
      rows[33] = after;
      return detectMovesRaw(htfInp(rows, 25), 1, { ...H, endMx: "off", endStructure: false });
    };
    const hit = mk([107, 107.5, 100.2, 106.9]); // low 100.2 < 100.28, close far above the 20 SMA
    expect(hit.activeAt[30]).not.toBeNull(); // the exhaustion bar itself doesn't end it
    expect(hit.moves[0]).toMatchObject({ endType: "exhaustion", endBar: 33 });
    expect(hit.moves[0].endStop).toBeCloseTo(100.5 - 0.22, 10); // exit D fills at this level on bar 33
    expect(mk([107, 107.5, 100.3, 106.9]).activeAt[39]).not.toBeNull(); // 100.3 stays above the stop
    // Variants: warning-only (the 22u rule) and end-on-the-bar
    const rows = flat(40);
    rows[30] = [100, 107, 100.5, 106.8, 3e6];
    const daily = detectMovesRaw(htfInp(rows, 25), 1, { ...MOVE_VARIANTS["exhaustion as a daily end rule (warning above the 20 SMA)"], endMx: "off", endStructure: false });
    expect(daily.activeAt[30]).toMatchObject({ pauseWarnings: 1 });
    const v = detectMovesRaw(htfInp(rows, 25), 1, { ...MOVE_VARIANTS["exhaustion ends regardless of the 20 SMA"], endMx: "off", endStructure: false });
    expect(v.moves[0]).toMatchObject({ endType: "exhaustion", endBar: 30 });
  });

  it("exhaustion bar stop, short mirror: a bar trading above the exhaustion bar's high + fudge ends the short", () => {
    const rows = flat(40);
    rows[30] = [100, 99.5, 93, 93.2, 3e6]; // stop = 99.5 + 0.22
    for (let k = 31; k < 40; k++) rows[k] = [93, 93.5, 92.5, 93];
    rows[34] = [93, 99.8, 92.5, 93.1];
    const det = detectMovesRaw(htfInp(rows, 25, 40, {}, -1), -1, { ...H, endMx: "off", endStructure: false });
    expect(det.moves[0]).toMatchObject({ dir: -1, endType: "exhaustion", endBar: 34 });
  });

  it("short mirrors: an htf_short flip starts a short move; a weekly close without htf_short ends it", () => {
    const rows = flat(50);
    rows[28] = [100, 100.2, 96, 96.5];
    const inp = htfInp(rows, 25, 32, {}, -1);
    const det = detectMovesRaw(inp, -1, MOVE_VARIANTS["weekly close only"]);
    expect(det.moves[0]).toMatchObject({ dir: -1, startType: "htf", startBar: 25, extremeBar: 28, endType: "weekly" });
    expect(detectMovesRaw(inp, 1, H).moves).toHaveLength(0);
  });

  it("isWeekEnd: the last session before a new calendar week; the last bar only on a Friday", () => {
    const bars = weekdayBars(flat(10)); // starts Mon 2025-01-06
    expect([0, 1, 2, 3, 4].map((t) => isWeekEnd(bars, t))).toEqual([false, false, false, false, true]);
    const holiday = bars.filter((_, i) => i !== 4); // no Friday: Thursday closes the week
    expect(isWeekEnd(holiday, 3)).toBe(true);
    expect(isWeekEnd(bars, 9)).toBe(true); // last bar, a Friday
    expect(isWeekEnd(bars.slice(0, 9), 8)).toBe(false); // last bar, a Thursday
  });
});
