import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { EXIT_B_CAP, simulateExitB } from "@/lib/eval/stp-sim";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trackedEarningsCache } from "@/lib/harvester/history-fs";
import type { Candidate, FunnelTrade } from "@/lib/eval/funnel-sim";
import {
  earningsCoverageNote,
  earningsFileCoverageEnd,
  evaluateF1,
  evaluateF2,
  MATURE_SESSIONS,
  maturedThrough,
  splitMatured,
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
    expect([l.trailRisk, s.trailRisk]).toEqual([1, 1]); // exit B's original risk (100 − 99), for the 3R trail trigger
    expect(fwdSimOptions("fwd_stop05").exit!(l)).toEqual({ eventRule: "v1", trailRisk: 1 });
    // 23p: F1 / F2 keep the frozen v1 event rule on trades and controls
    expect(fwdSimOptions("fwd_all").exit!(l)).toEqual({ eventRule: "v1" });
    expect(fwdSimOptions("fwd_butn_long").controlExit).toEqual({ eventRule: "v1" });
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
    const meta = { date: "2026-12-05", commit: "abc", asOf: "2026-12-04", from: FORWARD_FROM, symbols: 1, sessions: 3, maturedThrough: "2026-12-02" };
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

describe("22z review fixes (PHASE3-PREREG clarifications, 2026-11-30)", () => {
  it("matured trades only: a trigger counts once 60 sessions have passed to the look's last bar", () => {
    const sessions = Array.from({ length: 100 }, (_, k) => `2027-${String(1 + Math.floor(k / 28)).padStart(2, "0")}-${String(1 + (k % 28)).padStart(2, "0")}`);
    expect(MATURE_SESSIONS).toBe(EXIT_B_CAP);
    expect(EXIT_B_CAP).toBe(60);
    expect(maturedThrough(sessions, sessions[99])).toBe(sessions[39]);
    expect(maturedThrough(sessions, sessions[60])).toBe(sessions[0]);
    expect(maturedThrough(sessions, sessions[59])).toBeNull(); // fewer than 60 sessions in the look
    const { matured, maturing } = splitMatured([{ scanId: sessions[39] }, { scanId: sessions[40] }], sessions[39]);
    expect([matured.length, maturing.length]).toEqual([1, 1]);
    expect(splitMatured([{ scanId: sessions[0] }], null).maturing).toHaveLength(1);
  });

  it("maturing trades count toward nothing: not the tables, not the verdicts, not the 150 minimum", () => {
    const old = trade("fwd_butn_long", "2026-12-02", 0.4);
    const young = trade("fwd_butn_long", "2027-02-20", 5);
    const text = forwardLines([old, young], { mode: "forward", date: "d", commit: "c", asOf: "2027-03-01", from: FORWARD_FROM, symbols: 1, sessions: 60, maturedThrough: "2026-12-05" }).join("\n");
    expect(text).toContain("| F1 population: butn long (fwd_butn_long) | 1 | 0.400 |");
    expect(text).toContain("Maturing, not counted: 1 F1");
    expect(text).toContain("butn long (no gates; earnings ≤ 5 excluded) vs its after-trigger matched control | INTERIM | 1 |");
  });

  it("F2 trail: with trailRisk the 3R trigger stays at exit B's price (3 × the original risk), not 3 × the wider risk", () => {
    // Fill 100; original risk 1 (stop 99), variant risk 2 (stop 98). Bar 2 reaches 103.5: 3R for exit B, 1.75R for the variant.
    const bars: DailyBar[] = [[100, 100, 100], [100.5, 99.5, 100], [103.5, 101, 103], [103.6, 102.5, 103], ...Array(10).fill([103.6, 102.6, 103])].map(([high, low, close], k) => ({ open: close, high, low, close, volume: 1e6, time: k }));
    const closes = bars.map((b) => b.close);
    const atr = bars.map(() => 2);
    const plain = simulateExitB(bars, closes, atr, 1, 1, 100, 2, 98, 0.22, "inside", 200, 4, 3, { noTrail: false });
    const kept = simulateExitB(bars, closes, atr, 1, 1, 100, 2, 98, 0.22, "inside", 200, 4, 3, { trailRisk: 1 });
    expect(plain.reached3R).toBe(false); // 3 × 2 = 106 never touched
    expect(kept.reached3R).toBe(true); // 3 × 1 = 103 touched on bar 2
  });

  it("earnings coverage: warns when files predate the look's last session or cover under 80% of forward symbols", () => {
    expect(earningsCoverageNote({ symbols: 10, withFile: 9, oldestFetched: "2027-03-02" }, "2027-03-01")).toMatchObject({ warn: false });
    const stale = earningsCoverageNote({ symbols: 10, withFile: 9, oldestFetched: "2027-02-01" }, "2027-03-01");
    expect(stale.warn).toBe(true);
    expect(stale.line).toContain("Rerun backfill-earnings");
    expect(stale.line).toContain("Earnings coverage end: 2027-02-01");
    expect(stale.coverageEnd).toBe("2027-02-01");
    const low = earningsCoverageNote({ symbols: 10, withFile: 7, oldestFetched: "2027-03-02" }, "2027-03-01");
    expect(low.warn).toBe(true);
    expect(low.line).toContain("under 80% coverage");
    expect(earningsCoverageNote({ symbols: 5, withFile: 0, oldestFetched: null }, "2027-03-01").warn).toBe(true);
  });
});

describe("22z review: the earnings coverage end is when the filings were fetched, not builtAt", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "earn-raw-"));
  const old = new Date("2026-11-20T12:00:00Z");
  const now = new Date("2027-03-02T12:00:00Z");

  it("a cache hit keeps the raw file's (fetch) time; a fresh fetch is now; the oldest of an issuer's files wins", () => {
    const d = dir();
    writeFileSync(join(d, "CIK0000000001.json"), JSON.stringify({ filings: {} }));
    utimesSync(join(d, "CIK0000000001.json"), old, old);
    const t = trackedEarningsCache(d, false, now);
    expect(t.cache.read("CIK0000000001.json")).toEqual({ filings: {} });
    t.cache.write("CIK0000000001-submissions-001.json", { filings: [] }); // a page fetched now
    expect(t.fetchedAt("CIK0000000001")).toBe(old.toISOString());
    expect(t.fetchedAt("CIK0000000002")).toBeNull();
    t.cache.write("CIK0000000002.json", {});
    expect(t.fetchedAt("CIK0000000002")).toBe(now.toISOString());
  });

  it("a cached rerun without --refresh still warns: the file's builtAt is new but its filings are old", () => {
    const d = dir();
    writeFileSync(join(d, "CIK0000000001.json"), "{}");
    utimesSync(join(d, "CIK0000000001.json"), old, old);
    const t = trackedEarningsCache(d, false, now);
    t.cache.read("CIK0000000001.json");
    const file = { builtAt: now.toISOString(), filingsFetchedAt: t.fetchedAt("CIK0000000001") };
    const end = earningsFileCoverageEnd(file);
    expect(end).toBe("2026-11-20");
    const note = earningsCoverageNote({ symbols: 1, withFile: 1, oldestFetched: end }, "2027-03-01");
    expect(note.warn).toBe(true);
    expect(note.line).toContain("Earnings coverage end: 2026-11-20");
    expect(note.line).toContain("backfill-earnings --refresh");
  });

  it("--refresh ignores the cache, so the rerun's filings are fetched now and the look doesn't warn", () => {
    const d = dir();
    writeFileSync(join(d, "CIK0000000001.json"), "{}");
    utimesSync(join(d, "CIK0000000001.json"), old, old);
    const t = trackedEarningsCache(d, true, now);
    expect(t.cache.read("CIK0000000001.json")).toBeNull();
    t.cache.write("CIK0000000001.json", {});
    const end = earningsFileCoverageEnd({ filingsFetchedAt: t.fetchedAt("CIK0000000001") });
    expect(earningsCoverageNote({ symbols: 1, withFile: 1, oldestFetched: end }, "2027-03-01").warn).toBe(false);
  });

  it("a file without filingsFetchedAt (built before this fix) is unknown and warns, whatever its builtAt", () => {
    expect(earningsFileCoverageEnd({ builtAt: "2027-03-05T00:00:00Z" })).toBeNull();
    const note = earningsCoverageNote({ symbols: 2, withFile: 2, oldestFetched: "2027-03-05", unknownFetched: 1 }, "2027-03-01");
    expect(note).toMatchObject({ warn: true, coverageEnd: null });
    expect(note.line).toContain("Earnings coverage end: unknown");
  });
});
