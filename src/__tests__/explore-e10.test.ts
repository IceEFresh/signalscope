import { describe, it, expect } from "vitest";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import { addSpyFlips, E10_ALTS, E10_DEFAULT, E10_RUNS, E10_TRIES, e10ExperimentRow, e10Lines, e10SimOptions, eventStopFollow, htfFlippedWithin, newFlipTable } from "@/lib/eval/explore-e10";

describe("23p E10 options and log rows", () => {
  it("the event rule goes on the trade and its controls; three tries", () => {
    const o = e10SimOptions({ size: () => 1 }, "v1") as unknown as { exit: () => unknown; controlExit: unknown };
    expect(o.exit()).toEqual({ eventRule: "v1" });
    expect(o.controlExit).toEqual({ eventRule: "v1" });
    expect(E10_TRIES).toBe(3);
    expect(e10ExperimentRow("beany", { number: 1, date: "d", commit: "c", reportPath: "r" })).toContain("(c) breakeven on any profit");
    expect(e10ExperimentRow("off", { number: 1, date: "d", commit: "c", reportPath: "r" }).split(" | ")).toHaveLength(14);
  });

  it("23p2: (a) v1 is the default and the pairing base; the 23p rule be1atr is one of the three alternatives; four populations", () => {
    expect(E10_DEFAULT).toBe("e10_v1");
    expect(E10_RUNS.map(([p]) => p)).toEqual(["e10_v1", "e10_be1atr", "e10_off", "e10_beany"]);
    expect(E10_ALTS).toEqual(["be1atr", "off", "beany"]);
    expect(E10_ALTS).toHaveLength(E10_TRIES);
    const row = e10ExperimentRow("be1atr", { number: 1, date: "d", commit: "c", reportPath: "r" });
    expect(row).toContain("Exploration E10 v1 vs be1atr");
    expect(row).toContain("default macro event rule ((a) the P3-0j rule");
    expect(row).toContain("breakeven at ≥ 1 ATR (the 23p rule)");
  });
});

describe("23p trend-change study", () => {
  it("a flip within n: some state in t..t+n−1 differs from the state at t − 1; null at the edges", () => {
    const s = [1, 1, 1, 0, 1, 1, -1] as const;
    expect(htfFlippedWithin(s, 1, 2)).toBe(false); // states 1, 1
    expect(htfFlippedWithin(s, 2, 2)).toBe(true); // 1, 0
    expect(htfFlippedWithin(s, 5, 3)).toBeNull(); // runs past the end
    expect(htfFlippedWithin([null, 1], 1, 1)).toBeNull();
  });

  it("SPY sessions by event type, any event and no event", () => {
    const t = newFlipTable();
    const dates = ["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8", "d9", "d10", "d11", "d12", "d13", "d14", "d15", "d16", "d17", "d18", "d19", "d20", "d21", "d22"];
    const states = dates.map((_, k) => (k >= 3 ? -1 : 1) as 1 | -1);
    addSpyFlips(t, states, dates, (d) => d === "d1" || d === "d2", new Map([["d2", ["CPI", "PPI"]]]));
    expect(t["no event"]).toEqual({ n: 1, flipped5: 1, flipped20: 1 });
    expect(t["any event"]).toEqual({ n: 1, flipped5: 1, flipped20: 1 });
    expect(t.CPI.n).toBe(1);
    expect(t.PPI.n).toBe(1);
  });

  it("after an old-rule event stop: HTF left the direction, the move ended (mX / pmX), and the run", () => {
    const states = [1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1];
    const m = { endBar: 6, endType: "mx_break" };
    const f = eventStopFollow({ states: states as never, activeAt: [m, m, m] as never, exitIndex: 2, dir: 1, runR: 2.5 });
    expect(f).toEqual({ htfLeft: true, moveEnded: true, mxEnd: true, runR: 2.5 });
    expect(eventStopFollow({ states: states as never, activeAt: [null, null, null] as never, exitIndex: 2, dir: 1, runR: null })).toMatchObject({ moveEnded: null, mxEnd: null });
    expect(eventStopFollow({ states: states as never, activeAt: [m, m, m] as never, exitIndex: 5, dir: 1, runR: 1 }).htfLeft).toBeNull(); // fewer than 10 sessions left
  });
});

describe("23p E10 report", () => {
  it("pairs the default (a) v1 with be1atr, off and beany, counts breakeven moves and the ones stopped there", () => {
    const tr = (population: string, scanId: string, netR: number, extra: Partial<FunnelTrade> = {}) =>
      ({ population, arm: "stop", symbol: "X", scanId, dir: 1, type: "inside", netR, controlNetR: 0, reason: "stop", eventTiers: [], path: { atrEntry: 2 }, ...extra }) as unknown as FunnelTrade;
    const lines = e10Lines(
      [
        tr("e10_be1atr", "2025-01-02", -0.1, { reason: "event_stop", eventTiers: ["event_be"] }),
        tr("e10_be1atr", "2025-06-02", 1, { eventTiers: ["event_be"] }),
        tr("e10_v1", "2025-01-02", 0.5),
        tr("e10_v1", "2025-06-02", 1),
        tr("e10_off", "2025-01-02", -1),
        tr("e10_beany", "2025-06-02", 0.5, { reason: "event_stop", eventTiers: ["event_be"] }),
      ],
      [{ htfLeft: true, moveEnded: false, mxEnd: false, runR: 3 }],
      { "no event": { n: 10, flipped5: 4, flipped20: 8 } },
      { date: "d", commit: "c", from: "2025-01-01", to: "2025-12-31", symbols: 1, cuts: { mid: "2025-03-01", heldFrom: null } },
    ).join("\n");
    expect(lines).toMatch(/\| \(a\) the P3-0j rule \(exit B default, 23p2\) \| 2 \| 0\.750 \| 0\.000 \| 1\.5 .*\| – \| – \| – \| – \|/);
    expect(lines).toMatch(/\| breakeven at ≥ 1 ATR \(the 23p rule\) \| 2 \| 0\.450 .*\| 0\.300 \(2\) \| 0\.600 \| 0\.000 \|/);
    expect(lines).toMatch(/\| \(b\) no event rule .*\| 1\.500 \(1\) \|/);
    expect(lines).toMatch(/\| \(c\) breakeven on any profit .*\| 0\.500 \(1\) \|/);
    expect(lines.indexOf("| (a) the P3-0j rule")).toBeLessThan(lines.indexOf("| breakeven at ≥ 1 ATR (the 23p rule) |"));
    expect(lines).toContain("**Breakeven at ≥ 1 ATR (the 23p rule) at work:** 2 of 2 trades (100.0%) were moved to breakeven before an event; 1 of those (50.0%) were then stopped at breakeven");
    expect(lines).toContain("**(c) Breakeven on any profit at work:** 1 of 1 trades");
    expect(lines).toContain("| no event | 10 | 40.0% | 80.0% |");
    expect(lines).toContain("≥ 3R in 100.0%");
  });
});
