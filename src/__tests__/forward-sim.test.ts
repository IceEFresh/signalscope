import { describe, it, expect } from "vitest";
import type { Candidate, FunnelTrade } from "@/lib/eval/funnel-sim";
import {
  evaluateF1,
  evaluateF2,
  FORWARD_FROM,
  forwardLines,
  forwardMonths,
  fwdMember,
  fwdSimOptions,
  halves,
  stop05Candidates,
  stop05Pairs,
} from "@/lib/eval/forward-sim";

const cand = (type: string, dir: 1 | -1, earnings5: boolean | null = false, i = 10, stop = dir === 1 ? 99 : 101) =>
  ({ symbol: "X", date: "2026-12-02", dir, earnings5, setup: { i, type, dir, entry: 100, stop, fudge: 0.2 } }) as unknown as Candidate;

/** A filled trade; controlNetR null = no control. */
const trade = (population: string, scanId: string, netR: number, opts: Partial<FunnelTrade> = {}) =>
  ({ population, arm: "stop", scanId, scanStart: new Date(`${scanId}T21:00:00Z`), symbol: "X", dir: 1, type: "butn", netR, grossR: netR, controlNetR: 0, reached3R: false, fillDate: scanId, exitDate: scanId, dollarNet: netR * 200, ...opts }) as unknown as FunnelTrade;

describe("22z populations", () => {
  it("F1 is butn long only; earnings within 5 sessions excluded (unknown earnings kept); no other gate", () => {
    expect(fwdMember.fwd_butn_long(cand("butn", 1))).toBe(true);
    expect(fwdMember.fwd_butn_long(cand("butn", 1, null))).toBe(true);
    expect(fwdMember.fwd_butn_long(cand("butn", 1, true))).toBe(false);
    expect(fwdMember.fwd_butn_long(cand("brutn", -1))).toBe(false);
    expect(fwdMember.fwd_butn_long(cand("inside", 1))).toBe(false);
    expect(fwdMember.fwd_all(cand("mech2", -1))).toBe(true);
    expect(fwdMember.fwd_all(cand("mech2", -1, true))).toBe(false);
    expect(fwdSimOptions("fwd_stop05").size()).toBe(1);
  });

  it("F2 variant: the stop moves 0.5 × ATR14(D) further from the entry (shorts up); entry unchanged; no ATR → no variant", () => {
    const atr = Array(20).fill(2);
    const [l, s] = stop05Candidates([cand("butn", 1), cand("brutn", -1)], atr);
    expect(l.setup).toMatchObject({ entry: 100, stop: 98 });
    expect(s.setup).toMatchObject({ entry: 100, stop: 102 });
    expect(stop05Candidates([cand("butn", 1, false, 3)], [null, null, null, null])).toEqual([]);
  });
});

describe("22z evaluation", () => {
  it("months since 2026-12-01; halves by trigger date (older first, odd middle in the first)", () => {
    expect(FORWARD_FROM).toBe("2026-12-01");
    expect(forwardMonths("2027-03-01")).toBe(3);
    expect(forwardMonths("2027-02-28")).toBeLessThan(3);
    expect(forwardMonths("2026-11-01")).toBe(0);
    const [a, b] = halves([{ scanId: "c" }, { scanId: "a" }, { scanId: "b" }]);
    expect([a.map((x) => x.scanId), b.map((x) => x.scanId)]).toEqual([["a", "b"], ["c"]]);
  });

  it("F1: INTERIM below 150 trades or 3 months even when it would pass; KEEP needs > 0 and > control in the whole window and both halves", () => {
    const pass = (n: number) => Array.from({ length: n }, (_, k) => trade("fwd_butn_long", `2027-01-${String(1 + (k % 28)).padStart(2, "0")}`, 0.5, { controlNetR: -0.1 }));
    expect(evaluateF1(pass(149), "2027-04-01").verdict).toBe("INTERIM");
    expect(evaluateF1(pass(200), "2027-02-15").verdict).toBe("INTERIM");
    expect(evaluateF1(pass(200), "2027-04-01").verdict).toBe("KEEP");
    // Second half negative → DROP even though the whole window is positive
    const mixed = Array.from({ length: 200 }, (_, k) => trade("fwd_butn_long", `2027-${k < 100 ? "01" : "02"}-${String(1 + (k % 28)).padStart(2, "0")}`, k < 100 ? 1.5 : -0.2, { controlNetR: -0.3 }));
    expect(evaluateF1(mixed, "2027-04-01")).toMatchObject({ verdict: "DROP" });
  });

  it("F2: pairs by trade (variant − exit B); INTERIM below 150 pairs; KEEP needs > 0 whole, both halves, longs and shorts", () => {
    const ts: FunnelTrade[] = [];
    for (let k = 0; k < 200; k++) {
      const d = `2027-${k < 100 ? "01" : "02"}-${String(1 + (k % 28)).padStart(2, "0")}`;
      const dir = k % 2 ? 1 : -1;
      ts.push(trade("fwd_all", d, -1, { symbol: `S${k}`, dir } as Partial<FunnelTrade>));
      ts.push(trade("fwd_stop05", d, dir === 1 ? -0.5 : -0.9, { symbol: `S${k}`, dir } as Partial<FunnelTrade>));
    }
    ts.push(trade("fwd_stop05", "2027-02-01", 3, { symbol: "LONELY" } as Partial<FunnelTrade>)); // unpaired: ignored
    expect(stop05Pairs(ts)).toHaveLength(200);
    const r = evaluateF2(ts, "2027-04-01");
    expect(r).toMatchObject({ verdict: "KEEP", n: 200 });
    expect(r.long!.value).toBeCloseTo(0.5, 10);
    expect(r.short!.value).toBeCloseTo(0.1, 10);
    expect(evaluateF2(ts.slice(0, 200), "2027-04-01").verdict).toBe("INTERIM"); // 100 pairs
    // Shorts worse with the wide stop → DROP
    const bad = ts.map((t) => (t.population === "fwd_stop05" && t.dir === -1 ? { ...t, netR: -1.2 } : t));
    expect(evaluateF2(bad, "2027-04-01").verdict).toBe("DROP");
  });

  it("reports: the forward one carries verdicts; the backfill one is labelled descriptive with no verdict or F1 row", () => {
    const ts = [trade("fwd_all", "2026-12-02", -1), trade("fwd_stop05", "2026-12-02", -0.5), trade("fwd_butn_long", "2026-12-02", 0.4)];
    const meta = { date: "2026-12-05", commit: "abc", asOf: "2026-12-04", from: FORWARD_FROM, symbols: 1, sessions: 3 };
    const f = forwardLines(ts, { ...meta, mode: "forward" }).join("\n");
    expect(f).toContain("fwd:butn:vs-control:long INTERIM");
    expect(f).toContain("fwd:stop05:paired INTERIM");
    expect(f).toContain("| all | 1 | 0.500 | 100.0% |");
    const b = forwardLines(ts, { ...meta, mode: "backfill" }).join("\n");
    expect(b).toContain("DESCRIPTIVE, no verdict");
    expect(b).not.toContain("Forward verdicts");
    expect(b).not.toContain("fwd_butn_long");
  });
});
