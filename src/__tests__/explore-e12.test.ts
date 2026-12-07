import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { simulateExitB, type ExitExtras } from "@/lib/eval/stp-sim";
import type { Candidate, FunnelTrade } from "@/lib/eval/funnel-sim";
import { GROUP_MIN_MEMBERS } from "@/lib/eval/group-index";
import {
  dollarVolumeMedians,
  E12_PEERS,
  E12_RUNS,
  E12_TRIES,
  E12_VARIANTS,
  e12ControlSignals,
  e12CoverageLine,
  e12ExperimentRow,
  e12Lines,
  e12SimOptions,
  e12TradeSignals,
  peersReporting,
  PeerUniverse,
  rankPeers,
} from "@/lib/eval/explore-e12";

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────────

const N = 140;
/** N weekday bars from 2025-01-06, flat at `close`, with `volume(t)`. */
function flatBars(close: number, volume: (t: number) => number, n = N): DailyBar[] {
  const out: DailyBar[] = [];
  let t = Date.UTC(2025, 0, 6, 14, 30) / 1000;
  while (out.length < n) {
    if (![0, 6].includes(new Date(t * 1000).getUTCDay())) out.push({ open: close, high: close + 1, low: close - 1, close, volume: volume(out.length), time: t });
    t += 86_400;
  }
  return out;
}
const SESSIONS = flatBars(10, () => 1).map((b) => barDateOf(b) ?? "");
const D = SESSIONS[65]; // the trigger session

interface Spec {
  industry?: string | null;
  vol: number | ((t: number) => number);
  earnings?: string[];
}
/** A universe: each symbol is flat at $10 with the given volume per bar, so its median dollar volume is 10 × vol. */
function universe(specs: Record<string, Spec>): PeerUniverse {
  const u = new PeerUniverse(SESSIONS);
  for (const [s, sp] of Object.entries(specs)) u.add(s, sp.industry === undefined ? "Semis" : sp.industry, flatBars(10, typeof sp.vol === "number" ? () => sp.vol as number : sp.vol), sp.earnings ? new Set(sp.earnings) : null);
  return u;
}
// Five Semis stocks (the group minimum): ME, then peers by dollar volume AAA > BBB > CCC > DDD
const semis = (over: Record<string, Spec> = {}): Record<string, Spec> => ({ ME: { vol: 500 }, AAA: { vol: 4000 }, BBB: { vol: 3000 }, CCC: { vol: 2000 }, DDD: { vol: 1000 }, ...over });

// ── Peers ───────────────────────────────────────────────────────────────────────────────────────

describe("23r E12 peers", () => {
  it("60-session median dollar volume: null before a full window and when any bar in it is unusable; even windows average the middle two", () => {
    const m = dollarVolumeMedians(flatBars(10, () => 100));
    expect(m.slice(0, 59).every((x) => x == null)).toBe(true);
    expect(m[59]).toBe(1000);
    const gap = flatBars(10, (t) => (t === 30 ? NaN : 100));
    expect(dollarVolumeMedians(gap)[59]).toBeNull(); // the NaN is inside the window ending at 59
    expect(dollarVolumeMedians(gap)[89]).toBeNull(); // 30..89 still holds it
    expect(dollarVolumeMedians(gap)[90]).toBe(1000); // 31..90 no longer does
    // 30 sessions at volume 100 and 30 at 300: the median of 60 is the mean of 1000 and 3000
    expect(dollarVolumeMedians(flatBars(10, (t) => (t < 30 ? 100 : 300)), 60)[59]).toBe(2000);
    expect(dollarVolumeMedians(flatBars(10, () => 0))[59]).toBe(0); // zero volume is a value, not a gap
  });

  it("the largest peers by dollar volume at D, the stock excluded, ties by symbol", () => {
    const u = universe(semis({ ME: { vol: 9e6 } })); // the stock itself is the largest and still excluded
    expect(rankPeers(u, "ME", D, 3)).toEqual(["AAA", "BBB", "CCC"]);
    expect(rankPeers(u, "ME", D, 1)).toEqual(["AAA"]);
    expect(rankPeers(u, "ME", D, 9)).toEqual(["AAA", "BBB", "CCC", "DDD"]);
    const tie = universe(semis({ BBB: { vol: 4000 } }));
    expect(rankPeers(tie, "ME", D, 2)).toEqual(["AAA", "BBB"]);
    expect(E12_PEERS).toEqual({ E12a: 3, E12b: 1 });
  });

  it("a peer with no median on D is left out; a group below the 23o minimum, no group and an unknown date give none", () => {
    const u = universe(semis({ AAA: { vol: (t) => (t === 65 ? NaN : 4000) } }));
    expect(rankPeers(u, "ME", D, 3)).toEqual(["BBB", "CCC", "DDD"]);
    const small = universe({ ME: { vol: 1 }, AAA: { vol: 2 }, BBB: { vol: 3 }, CCC: { vol: 4 } }); // GROUP_MIN_MEMBERS − 1 stocks
    expect(GROUP_MIN_MEMBERS).toBe(5);
    expect(rankPeers(small, "ME", D, 3)).toEqual([]);
    expect(rankPeers(universe(semis({ ME: { vol: 500, industry: null } })), "ME", D, 3)).toEqual([]);
    expect(rankPeers(universe(semis()), "ME", "2030-01-01", 3)).toEqual([]);
  });

  it("one industry spelled with an em dash, a spaced hyphen and an en dash is one 23o group", () => {
    const u = universe({
      ME: { vol: 500, industry: "Software—Application" },
      AAA: { vol: 4000, industry: "Software - Application" },
      BBB: { vol: 3000, industry: "Software – Application" },
      CCC: { vol: 2000, industry: "Software—Application" },
    });
    expect(u.industry("ME")).toBeNull(); // 4 stocks, below the 23o minimum
    u.add("DDD", "Software -  Application", flatBars(10, () => 1000), null);
    expect(GROUP_MIN_MEMBERS).toBe(5);
    expect(u.members.size).toBe(1);
    expect(u.industry("ME")).toBe("Software—Application");
    expect(u.industry("AAA")).toBe("Software—Application");
    expect(rankPeers(u, "ME", D, 9)).toEqual(["AAA", "BBB", "CCC", "DDD"]);
    expect(rankPeers(u, "DDD", D, 3)).toEqual(["AAA", "BBB", "CCC"]);
  });

  it("only bars up to D count: changing every bar after D leaves the ranking at D unchanged", () => {
    const a = universe(semis());
    const b = universe(semis({ DDD: { vol: (t) => (t > 65 ? 1e9 : 1000) }, AAA: { vol: (t) => (t > 65 ? 1 : 4000) } }));
    expect(rankPeers(b, "ME", D, 3)).toEqual(rankPeers(a, "ME", D, 3));
    expect(rankPeers(b, "ME", SESSIONS[139], 1)).toEqual(["DDD"]); // later, once the window is past D, the ranking does move
  });
});

// ── Signals ─────────────────────────────────────────────────────────────────────────────────────

describe("23r E12 peer-earnings signals", () => {
  const dates = SESSIONS;
  const E = dates[68]; // AAA's earnings session
  const u = universe(semis({ AAA: { vol: 4000, earnings: [E] }, DDD: { vol: 1000, earnings: [dates[67]] } }));

  it("fires at the close before the peer's earnings session and nowhere else", () => {
    const s = e12TradeSignals(dates, u, "ME", D, 3);
    expect(s(66, 1)).toBeNull();
    expect(s(67, 1)).toEqual(["peer:AAA"]); // dates[68] is AAA's session
    expect(s(68, 1)).toBeNull(); // the session itself is no longer "before"
    expect(s(40, 1)).toBeNull();
  });

  it("protects shorts the same way, and says nothing on the last bar", () => {
    const s = e12TradeSignals(dates, u, "ME", D, 3);
    expect(s(67, -1)).toEqual(["peer:AAA"]);
    expect(s(dates.length - 1, 1)).toBeNull();
  });

  it("only the variant's peers count: DDD reports but isn't a top-3 peer; E12b watches only AAA", () => {
    const sA = e12TradeSignals(dates, u, "ME", D, 3);
    expect(sA(66, 1)).toBeNull(); // DDD's session is dates[67], so the close of 66 would be its day
    expect(e12TradeSignals(dates, u, "ME", D, 4)(66, 1)).toEqual(["peer:DDD"]);
    const b = universe(semis({ AAA: { vol: 4000 }, BBB: { vol: 3000, earnings: [E] } }));
    expect(e12TradeSignals(dates, b, "ME", D, 3)(67, 1)).toEqual(["peer:BBB"]);
    expect(e12TradeSignals(dates, b, "ME", D, 1)(67, 1)).toBeNull(); // BBB isn't the largest
  });

  it("dates at or before D are never used, and the peers are those ranked at D, not at the signal bar", () => {
    const before = universe(semis({ AAA: { vol: 4000, earnings: [dates[64], D] } }));
    const s = e12TradeSignals(dates, before, "ME", D, 3);
    for (let j = 60; j < 69; j++) expect(s(j, 1)).toBeNull();
    // DDD overtakes AAA after D: the trade's peers stay the D ranking; the control re-ranks at j
    const flip = universe(semis({ AAA: { vol: (t) => (t > 65 ? 1 : 4000) }, DDD: { vol: (t) => (t > 65 ? 1e9 : 1000), earnings: [dates[131]] } }));
    expect(rankPeers(flip, "ME", dates[130], 3)).toEqual(["DDD", "BBB", "CCC"]);
    expect(e12TradeSignals(dates, flip, "ME", D, 3)(130, 1)).toBeNull(); // DDD wasn't a top-3 peer at D
    expect(e12ControlSignals(dates, flip, "ME", 3)(130, 1)).toEqual(["peer:DDD"]); // at j it is
  });

  it("uses only the dates of bars j and j + 1: a gap in the stock's own bars still catches a session inside it", () => {
    const gapped = dates.filter((_, i) => i !== 68); // the stock has no bar on E
    const s = e12TradeSignals(gapped, u, "ME", D, 3);
    expect(s(67, 1)).toEqual(["peer:AAA"]); // E falls between gapped[67] and gapped[68]
    expect(s(68, 1)).toBeNull();
    expect(peersReporting(u, ["AAA", "BBB"], dates[67], dates[68])).toEqual(["AAA"]);
    expect(peersReporting(u, ["AAA"], E, dates[69])).toEqual([]); // E itself is not after E
  });

  it("a peer without earnings dates never signals", () => {
    const none = universe(semis());
    const s = e12TradeSignals(dates, none, "ME", D, 3);
    for (let j = 0; j < dates.length; j++) expect(s(j, 1)).toBeNull();
  });
});

// ── Exit rule ───────────────────────────────────────────────────────────────────────────────────

type Q = [number, number, number, number];
const day = (k: number) => Date.UTC(2025, 0, 6 + k) / 1000;
const mkBars = (q: readonly Q[]): DailyBar[] => q.map(([open, high, low, close], k) => ({ open, high, low, close, volume: 1e6, time: day(k) }));
// long: fill on bar 1 at 100, stop 90 (R = 10), ATR14 2, bar-stop fudge 0.22 (as the E11 tests)
const run = (q: readonly Q[], extra?: ExitExtras) => {
  const b = mkBars(q);
  return simulateExitB(b, b.map((x) => x.close), b.map(() => 2), 1, 1, 100, 10, 90, 0.22, "inside", 100, 1000, 3, extra);
};
const TRIG: Q = [99, 100, 98, 99.5];
const FILL: Q = [100, 101, 99.5, 100.5];
const tail: Q[] = [[101.8, 101.9, 99, 99.5], [99.5, 99.5, 85, 86]];
const onBar = (j0: number): ExitExtras => ({ reversal: { signals: (j) => (j === j0 ? ["peer:AAA"] : null) } });

describe("23r E12 through the E11 hook (stp-sim.ts is unchanged)", () => {
  it("a peer report at the close of j on a trade at +1 ATR to +3R sets the bar stop, live from j + 1", () => {
    const q: Q[] = [TRIG, FILL, [101, 102.8, 101.8, 102.5], ...tail]; // profit 2.5 ≥ ATR 2 → stop 101.58
    const x = run(q, onBar(2));
    expect(x).toMatchObject({ reason: "reversal_stop", exitIndex: 3 });
    expect(x.exit).toBeCloseTo(101.58, 9);
    expect(x.reversal).toEqual({ moves: 1, last: ["peer:AAA"] });
    expect(run(q).reason).toBe("stop");
  });

  it("eligibility: below 1 ATR no stop; once 3R is touched no stop; the stop never loosens", () => {
    expect(run([TRIG, FILL, [101, 102.5, 101.8, 101.99], ...tail], onBar(2)).reason).toBe("stop");
    expect(run([TRIG, FILL, [101, 131, 101, 104], [104, 105.5, 103, 105], [105, 105, 60, 61]], onBar(3)).reversal).toEqual({ moves: 0, last: null });
    const q: Q[] = [TRIG, FILL, [101, 102.8, 101.8, 102.5], [102.4, 102.6, 101.7, 102.2], [102.2, 102.3, 101.5, 101.6], [101.6, 101.6, 85, 86]];
    const x = run(q, { reversal: { signals: (j) => (j === 2 || j === 3 ? ["peer:AAA"] : null) } });
    expect(x.exit).toBeCloseTo(101.58, 9); // bar 3's lower bar stop 101.48 didn't loosen it
    expect(x.reversal?.moves).toBe(1);
  });

  it("the real signal function drives it end to end", () => {
    // stock dates are the bars' dates; AAA reports on bar 3's session, so the close of bar 2 sets the stop
    const q: Q[] = [TRIG, FILL, [101, 102.8, 101.8, 102.5], ...tail];
    const dates = SESSIONS.slice(65, 70); // the five bars' sessions; D is the first
    const u = universe(semis({ AAA: { vol: 4000, earnings: [dates[3]] } }));
    expect(u.industry("ME")).toBe("Semis");
    const x = run(q, { reversal: { signals: e12TradeSignals(dates, u, "ME", dates[0], 3) } });
    expect(x).toMatchObject({ reason: "reversal_stop", exitIndex: 3 });
  });
});

describe("23r E12 sim options", () => {
  const u = universe(semis({ AAA: { vol: 4000, earnings: [SESSIONS[68]] } }));
  it("exit B as run returns the base object untouched", () => {
    const base = { size: () => 1 };
    expect(e12SimOptions(base, null, SESSIONS, u, "ME")).toBe(base);
  });
  it("a variant sets the rule per trade (peers at the candidate's D) and on the controls", () => {
    const o = e12SimOptions({}, "E12b", SESSIONS, u, "ME") as unknown as { exit: (c: Candidate) => { reversal: { signals: (j: number, d: 1 | -1) => string[] | null } }; controlExit: { reversal: { signals: (j: number, d: 1 | -1) => string[] | null } } };
    expect(o.exit({ date: D } as Candidate).reversal.signals(67, 1)).toEqual(["peer:AAA"]);
    expect(o.controlExit.reversal.signals(67, 1)).toEqual(["peer:AAA"]);
    expect(o.exit({ date: SESSIONS[68] } as Candidate).reversal.signals(67, 1)).toBeNull(); // E ≤ D: a trade triggered on the session itself is past it
  });
});

// ── Report ──────────────────────────────────────────────────────────────────────────────────────

describe("23r E12 report", () => {
  const t = (over: Partial<FunnelTrade>): FunnelTrade =>
    ({ symbol: "AAA", scanId: "2025-03-03", dir: 1, type: "butn", arm: "stop", netR: 0, controlNetR: 0, reason: "stop", reached3R: false, path: { atrEntry: 2 }, ...over }) as FunnelTrade;

  it("lists the variants and runs, and the stopped table pairs against exit B", () => {
    expect(E12_VARIANTS).toEqual(["E12a", "E12b"]);
    expect(E12_TRIES).toBe(2);
    expect(E12_RUNS.map(([p]) => p)).toEqual(["e12_exitB", "e12_E12a", "e12_E12b"]);
    const base = [t({ population: "e12_exitB", netR: 5, reached3R: true }), t({ population: "e12_exitB", symbol: "BBB", netR: -1 })];
    const v = [t({ population: "e12_E12a", netR: 0.8, reason: "reversal_stop", e11: { moves: 1, last: ["peer:NVDA"] } }), t({ population: "e12_E12a", symbol: "BBB", netR: 0.6, reason: "reversal_stop" })];
    const meta = { date: "d", commit: "c", from: "2025-01-01", to: "2025-12-31", symbols: 2, cuts: { mid: "2025-06-01", heldFrom: null }, coverage: e12CoverageLine({ symbols: 2, withGroup: 2, withPeers: 1, peerSum: 3 }) };
    const md = e12Lines([...base, ...v], meta).join("\n");
    expect(md).toContain("# Exploration E12: sympathetic earnings protection");
    expect(md).toContain("docs/WORKFLOW.md 23r");
    expect(md).toContain("Peer coverage: 2 symbols simulated; 2 in an industry group");
    expect(md).toMatch(/\| E12a \| 2 \| 2 \| 0\.700 \| 2\.000 \| 1 \(50\.0%\) \| 4\.2 \| 1 \(50\.0%\) \| 1\.6 \| -2\.6 \|/);
    expect(md).not.toContain("Exploration E11");
  });

  it("the pre-run experiment row has the log's 14 columns", () => {
    const row = e12ExperimentRow("E12b", { number: 50, date: "2026-12-07", commit: "abc", reportPath: "scripts/output/explore-e12-2026-12-07.md" });
    expect(row.split(" | ")).toHaveLength(14);
    expect(row).toContain("Exploration E12 E12b");
    expect(row).toContain("Tries: 2");
  });
});
