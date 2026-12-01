import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { simulateExitB, type ExitExtras } from "@/lib/eval/stp-sim";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import { addTrendHazard, E5_TRIES, e5EventLines, e5ExperimentRow, e5Extras, e5Pairs, e5SimOptions, eventClassOf, newTrendHazard, peakSize, postExitMfeR } from "@/lib/eval/explore-e5";

type Q = [number, number, number, number];
const mk = (q: readonly Q[]): DailyBar[] => q.map(([open, high, low, close], k) => ({ open, high, low, close, volume: 1e6, time: Date.UTC(2025, 0, 6 + k) / 1000 }));
// long: fill 100 on bar 0, stop 90 (risk 10), adds every +2 (addStep), $1,000 base risk → 100 shares; trail at 3R = 130
const run = (q: readonly Q[], extra: ExitExtras) => {
  const b = mk(q);
  return simulateExitB(b, b.map((x) => x.close), b.map(() => 2), 0, 1, 100, 10, 90, 0.22, "inside", 1000, 2, 3, extra);
};
// A steady climb: each bar +2 (one add level per bar), never near the stop, below the 3R trail trigger
const climb = (n: number): Q[] => Array.from({ length: n }, (_, k) => [100 + 2 * k, 101 + 2 * k, 99.5 + 2 * k, 100.5 + 2 * k]);

describe("23h E5a: up to 5 adds, each 50% of the current position", () => {
  it("exit B stops at 3 adds; E5a takes 5, each 50% of the position so far", () => {
    const b = run(climb(8), {});
    expect(b.adds).toBe(3);
    expect(b.sharesAtExit).toBe(100 + 50 + 75 + 112);
    const a = run(climb(8), { maxAdds: 5 });
    expect(a.adds).toBe(5);
    expect(a.sharesAtExit).toBe(100 + 50 + 75 + 112 + 168 + 252);
    expect(a.addCapReached).toBe(true);
    expect(a.peakCost).toBeCloseTo(100 * 100 + 50 * 102 + 75 * 104 + 112 * 106 + 168 * 108 + 252 * 110, 9);
  });
});

describe("23h E5b: holding a protected trade through events", () => {
  // earnings session E = 7: exit B sells at the close of E−1 = 6
  const q = climb(10);
  it("with 3 adds and the stop at or beyond breakeven, the earnings sale and bar stop don't apply; exit B still sells", () => {
    expect(run(q, { earningsAt: 7 })).toMatchObject({ reason: "earnings", exitIndex: 6 });
    const held = run(q, { earningsAt: 7, holdThroughEvents: true, outOfHoursBefore: new Set() });
    expect(held.reason).not.toBe("earnings");
    expect(held.exitIndex).toBeGreaterThan(6);
  });

  it("fewer than 3 adds: the earnings exit still applies", () => {
    const flat: Q[] = [[100, 101, 99.5, 100.5], [100.5, 102.5, 100, 102], ...Array.from({ length: 8 }, (): Q => [102, 102.5, 101.5, 102])];
    expect(run(flat, { earningsAt: 7, holdThroughEvents: true, outOfHoursBefore: new Set() })).toMatchObject({ reason: "earnings", exitIndex: 6 });
  });

  it("in-hours events (FOMC) keep exit B's breakeven / bar stop for a held trade", () => {
    const q2 = climb(10);
    q2[6] = [112, 122, 120, 121]; // profit ≥ 2R at the close before the event: exit B sets a bar stop at 120 − fudge
    q2[7] = [121, 121, 100, 101];
    const exitB = run(q2, { eventBefore: new Set([6]) });
    const held = run(q2, { eventBefore: new Set([6]), holdThroughEvents: true, outOfHoursBefore: new Set() });
    expect(held).toMatchObject({ reason: "event_stop", exitIndex: 7, exit: exitB.exit });
  });

  it("before an out-of-hours release a held trade trails a bar stop on the two sessions before it; exit B doesn't", () => {
    const q2 = climb(10);
    q2[6] = [110.5, 111, 108, 110]; // E−1 (the release opens bar 7): dips below bar 5's low − fudge, still above breakeven
    const oob = new Set([6]);
    const held = run(q2, { eventBefore: oob, holdThroughEvents: true, outOfHoursBefore: oob });
    expect(held).toMatchObject({ reason: "event_stop", exitIndex: 6 });
    expect(held.exit).toBeCloseTo(109.5 - 0.22, 9);
    expect(run(q2, { eventBefore: oob }).exitIndex).not.toBe(6);
  });
});

describe("23h E5 options, pairing and peak size", () => {
  it("variants map to extras; controls get the same", () => {
    const oob = new Set([3]);
    expect(e5Extras("E5a", oob)).toEqual({ maxAdds: 5 });
    expect(e5Extras("E5b", oob)).toEqual({ holdThroughEvents: true, outOfHoursBefore: oob });
    expect(e5Extras("E5c", oob)).toMatchObject({ maxAdds: 5, holdThroughEvents: true });
    const o = e5SimOptions({ size: () => 1 }, "E5a", oob) as unknown as { exit: () => unknown; controlExit: unknown };
    expect(o.exit()).toEqual(o.controlExit);
    expect(e5SimOptions({ size: () => 1 }, null, oob)).toEqual({ size: expect.any(Function) });
  });

  it("pairs by trade; peak shares and peak dollars over the initial risk", () => {
    const t = (scanId: string, netR: number) => ({ symbol: "X", scanId, dir: 1, type: "inside", netR }) as FunnelTrade;
    expect(e5Pairs([t("2025-01-02", 1), t("2025-01-03", 0)], [t("2025-01-02", 0.5)])).toEqual([{ scanId: "2025-01-02", diff: 0.5 }]);
    expect(peakSize({ shares: 100, sharesAtExit: 250, peakCost: 25_000, baseRisk: 1000 })).toEqual({ shares: 2.5, dollars: 25 });
    expect(E5_TRIES).toBe(3);
    expect(e5ExperimentRow("E5b", { number: 1, date: "d", commit: "c", reportPath: "r" }).split(" | ")).toHaveLength(14);
  });
});

describe("23h E5 descriptive: event overreactions and trend changes", () => {
  it("post-exit run-up from the fill over the next 10 sessions, any exit; null near the end", () => {
    const b = mk(Array.from({ length: 20 }, (_, k): Q => [100, 100 + k, 99, 100]));
    expect(postExitMfeR(b, 5, 1, 100, 2)).toBe((115 - 100) / 2);
    expect(postExitMfeR(b, 9, 1, 100, 2)).toBe((119 - 100) / 2);
    expect(postExitMfeR(b, 10, 1, 100, 2)).toBeNull();
  });

  it("session classes: FOMC day and the next, then a data release day and the next, else other", () => {
    const fomc = new Set(["2025-01-29"]);
    const data = new Set(["2025-01-29", "2025-02-07"]);
    expect(eventClassOf("2025-01-29", "2025-01-28", fomc, data)).toBe("FOMC");
    expect(eventClassOf("2025-01-30", "2025-01-29", fomc, data)).toBe("FOMC");
    expect(eventClassOf("2025-02-10", "2025-02-07", fomc, data)).toBe("data release");
    expect(eventClassOf("2025-02-11", "2025-02-10", fomc, data)).toBe("other");
  });

  it("trend hazard counts move-days and ends by class; the table compares them with other sessions", () => {
    const dates = ["2025-01-27", "2025-01-28", "2025-01-29", "2025-01-30", "2025-01-31"];
    const m = { endBar: 3 as number | null };
    const h = newTrendHazard();
    addTrendHazard(h, [m, m, m, null, null], dates, () => true, new Set(["2025-01-29"]), new Set());
    expect(h.active).toEqual({ FOMC: 2, "data release": 0, other: 1 });
    expect(h.ends).toEqual({ FOMC: 1, "data release": 0, other: 0 });
    const t = (reason: string, post: number | null) => ({ reason, postExitMfeR10: post }) as never;
    const lines = e5EventLines([t("event_stop", 4), t("event_stop", 0.5), t("stop", 0.2)], h).join("\n");
    expect(lines).toContain("| event stop (macro event rule) | 2 | 2 | 50.0% | 50.0% |");
    expect(lines).toContain("| FOMC | 2 | 1 | 500.00 |");
  });
});
