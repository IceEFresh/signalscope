import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { simulateExitB, type ExitExtras } from "@/lib/eval/stp-sim";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import { E5_TRIES, e5ExperimentRow, e5Extras, e5Pairs, e5SimOptions, peakSize } from "@/lib/eval/explore-e5";

type Q = [number, number, number, number];
const mk = (q: readonly Q[]): DailyBar[] => q.map(([open, high, low, close], k) => ({ open, high, low, close, volume: 1e6, time: Date.UTC(2025, 0, 6 + k) / 1000 }));
// long: fill 100 on bar 0, stop 90 (risk 10), adds every +2 (addStep), $1,000 base risk → 100 shares; trail at 3R = 130
const run = (q: readonly Q[], extra: ExitExtras) => {
  const b = mk(q);
  return simulateExitB(b, b.map((x) => x.close), b.map(() => 2), 0, 1, 100, 10, 90, 0.22, "inside", 1000, 2, 3, extra);
};
// A steady climb: each bar +2 (one add level per bar), never near the stop, below the 3R trail trigger
const climb = (n: number): Q[] => Array.from({ length: n }, (_, k) => [100 + 2 * k, 101 + 2 * k, 99.5 + 2 * k, 100.5 + 2 * k]);

describe("23h E5a: more adds, each 50% of the initial shares", () => {
  it("exit B stops at 3 adds of 50% of the current position; E5a takes 5 adds of 50% of the initial shares", () => {
    const b = run(climb(8), {});
    expect(b.adds).toBe(3);
    expect(b.sharesAtExit).toBe(100 + 50 + 75 + 112);
    const a = run(climb(8), { maxAdds: 5, addFromInitial: true });
    expect(a.adds).toBe(5);
    expect(a.sharesAtExit).toBe(100 + 5 * 50);
    expect(a.addCapReached).toBe(true);
    expect(a.peakCost).toBeCloseTo(100 * 100 + 50 * (102 + 104 + 106 + 108 + 110), 9);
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

  it("an out-of-hours event keeps its event rule; an in-hours one is skipped once held", () => {
    const q2 = climb(10);
    q2[6] = [112, 122, 120, 121]; // profit ≥ 2R at the close before the event: the event rule sets a bar stop at 120 − fudge
    q2[7] = [121, 121, 100, 101]; // then drops through it
    const inHours = run(q2, { eventBefore: new Set([6]), holdThroughEvents: true, outOfHoursBefore: new Set() });
    const outHours = run(q2, { eventBefore: new Set([6]), holdThroughEvents: true, outOfHoursBefore: new Set([6]) });
    expect(outHours).toMatchObject({ reason: "event_stop", exitIndex: 7 });
    expect(inHours.reason).not.toBe("event_stop"); // held: the in-hours event rule doesn't apply
    expect(inHours.exit).toBeLessThan(outHours.exit);
  });
});

describe("23h E5 options, pairing and peak size", () => {
  it("variants map to extras; controls get the same", () => {
    const oob = new Set([3]);
    expect(e5Extras("E5a", oob)).toEqual({ maxAdds: 5, addFromInitial: true });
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
