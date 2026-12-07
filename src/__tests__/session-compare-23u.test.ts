import { describe, it, expect } from "vitest";
import { candidateKeys, EXCLUDED_KEYS } from "@/lib/eval/features";
import type { EvalRow } from "@/lib/eval/rules";
import { buildEvalRows, type StoredTickerRow } from "@/lib/eval/dataset";
import { compareScores, dropEarlyAnswers, quintileSpread, sessionCompareLines, sessionStep, SESSION_MIN_ROWS } from "@/lib/eval/session-compare";

const SCAN = new Date("2026-12-08T13:30:00Z");

const row = (i: number, attrs: Record<string, unknown>, excess: EvalRow["excess"] = {}): EvalRow => ({
  scanId: "s1",
  scanStart: SCAN,
  symbol: `S${i}`,
  ret: {},
  excess,
  attrs,
});

const session = (score: number, answeredAt: unknown = "2026-12-09T00:00:00Z") => ({
  session_ai_score: score,
  session_ai_raw_score: score,
  session_ai_sentiment: "bullish",
  session_ai_model: "m",
  session_ai_answered_at: answeredAt,
});

describe("23u candidate keys", () => {
  it("tests the three session keys, not the model or answer date", () => {
    expect(candidateKeys([row(0, session(40))])).toEqual(["session_ai_raw_score", "session_ai_score", "session_ai_sentiment"]);
    expect(EXCLUDED_KEYS.has("session_ai_model")).toBe(true);
    expect(EXCLUDED_KEYS.has("session_ai_answered_at")).toBe(true);
  });
});

describe("dropEarlyAnswers", () => {
  it("strips and counts answers before the scan, and undated ones, keeping the row and aiScore", () => {
    const rows = [
      row(0, { ...session(10, "2026-12-08T13:29:59Z"), aiScore: 1 }),
      row(1, { ...session(10, "2026-12-07T00:00:00Z"), aiScore: 2 }),
      row(2, { ...session(10, "not a date"), aiScore: 3 }),
      row(3, { ...session(10, undefined), session_ai_answered_at: null, aiScore: 4 }),
      row(4, { ...session(10, "2026-12-08T13:30:01Z"), aiScore: 5 }),
      row(5, { aiScore: 6 }),
      row(6, { ...session(10, SCAN.toISOString()), aiScore: 7 }), // not earlier than the scan: kept
    ];
    const out = dropEarlyAnswers(rows);
    expect(out.dropped).toEqual({ early: 2, undated: 2 });
    expect(out.rows).toHaveLength(rows.length);
    for (let i = 0; i < 4; i++) expect(out.rows[i].attrs).toEqual({ aiScore: i + 1 });
    expect(out.rows[4].attrs.session_ai_score).toBe(10);
    expect(out.rows[5]).toBe(rows[5]);
    expect(out.rows[6]).toBe(rows[6]);
    expect(out.rows.map((r) => r.attrs.aiScore)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(rows[0].attrs.session_ai_score).toBe(10); // input untouched
  });
});

describe("quintileSpread", () => {
  it("is the top fifth minus the bottom fifth", () => {
    const pairs = Array.from({ length: 10 }, (_, i) => [i, i / 100] as const);
    const s = quintileSpread(pairs);
    expect(s).toMatchObject({ topN: 2, bottomN: 2 });
    expect(s.spread).toBeCloseTo(0.085 - 0.005, 10);
  });
  it("keeps tied scores together at a capped end", () => {
    const pairs = [[10, 0], [20, 0], [30, 0], [50, 0.1], [50, 0.1], [50, 0.1], [50, 0.1], [50, 0.1], [50, 0.1], [50, 0.1]] as Array<[number, number]>;
    const s = quintileSpread(pairs);
    expect(s).toMatchObject({ topN: 7, bottomN: 2 });
    expect(s.spread).toBeCloseTo(0.1, 10);
  });
  it("is null with no rows or no spread of scores", () => {
    expect(quintileSpread([]).spread).toBeNull();
    expect(quintileSpread([[50, 1], [50, 2], [50, 3]]).spread).toBeNull();
  });
});

describe("compareScores", () => {
  const of = (rows: EvalRow[], h = "1d") => compareScores(rows).find((r) => r.horizon === h)!;
  const score = (h: ReturnType<typeof of>, key: string) => h.scores.find((s) => s.key === key)!;
  const pair = (h: ReturnType<typeof of>, a: string, b: string) => h.between.find((c) => c.a === a && c.b === b)!;

  it("matches a hand-checked fixture", () => {
    // session ranks 1..5 against excess ranks 2,1,4,3,5: sum d^2 = 4, rho = 1 - 6*4/(5*24) = 0.8.
    // aiScore is the reverse of session: rho -0.8, and -1 between the two.
    // Quintiles of 5 rows are one row each: session top - bottom = 0.05 - 0.02.
    const excess = [0.02, 0.01, 0.04, 0.03, 0.05];
    const rows = excess.map((e, i) => row(i, { ...session(i + 1), aiScore: 5 - i }, { "1d": e }));
    const h = of(rows);
    expect(h).toMatchObject({ n: 5, interim: true, from: "2026-12-08", to: "2026-12-08" });
    expect(score(h, "session_ai_score").rho).toBeCloseTo(0.8, 10);
    expect(score(h, "session_ai_score").spread).toBeCloseTo(0.03, 10);
    expect(score(h, "aiScore").rho).toBeCloseTo(-0.8, 10);
    expect(score(h, "aiScore").spread).toBeCloseTo(-0.03, 10);
    expect(pair(h, "session_ai_score", "aiScore").rho).toBeCloseTo(-1, 10);
    expect(score(h, "shadow_ai_score")).toMatchObject({ n: 0, rho: null, spread: null });
  });

  it("skips rows without a session score, or with neither other score, or no outcome", () => {
    const rows = [
      row(0, { ...session(1), aiScore: 1 }, { "1d": 0.1 }),
      row(1, { aiScore: 2, shadow_ai_score: 2 }, { "1d": 0.1 }), // no session score
      row(2, { ...session(3) }, { "1d": 0.1 }), // nothing to compare with
      row(3, { ...session(4), aiScore: 4 }, { "1d": null }),
      row(4, { ...session(5), shadow_ai_score: 5 }, { "1d": 0.1 }),
    ];
    const h = of(rows);
    expect(h.n).toBe(2);
    expect(score(h, "aiScore").n).toBe(1);
    expect(score(h, "shadow_ai_score").n).toBe(1);
    expect(pair(h, "aiScore", "shadow_ai_score").n).toBe(0);
    expect(of(rows, "3d")).toMatchObject({ n: 0, from: null, to: null, interim: true });
  });

  it("labels a horizon interim below 100 rows only", () => {
    const rows = Array.from({ length: SESSION_MIN_ROWS }, (_, i) =>
      row(i, { ...session(i), aiScore: i }, { "1d": i / 1000, "7d": i === 0 ? null : i / 1000 }),
    );
    expect(of(rows, "1d").interim).toBe(false);
    expect(of(rows, "7d")).toMatchObject({ n: 99, interim: true });
    const text = sessionCompareLines(compareScores(rows), { early: 3, undated: 1 }).join("\n");
    expect(text).toContain("3 answered before the scan (data error), 1 with no readable answer date");
    expect(text).toContain("### 1d\n\nn = 100, scans 2026-12-08 to 2026-12-08.");
    expect(text).toContain("### 7d (interim, n < 100)");
  });
});

describe("sessionStep", () => {
  const rows = [row(0, session(10, "2026-12-01T00:00:00Z")), row(1, session(20))];
  it("drops before the feature tests on the signals dataset", () => {
    const out = sessionStep(rows, "signals");
    expect(out.rows[0].attrs).toEqual({});
    expect(out.summary).toBe("Session AI: 1 rows with a score; dropped 1 answered before the scan, 0 undated");
    expect(out.section[0]).toContain("23u");
  });
  it("leaves the other datasets alone", () => {
    expect(sessionStep(rows, "universe")).toEqual({ rows, section: [], summary: null });
  });
  it("reads eligible harness rows and leaves aiScore as stored", () => {
    const stored: StoredTickerRow = {
      scanId: "s1", scanStartedAt: SCAN, symbol: "X", inUniverse: true, stage: "VALIDATED", recommendation: null,
      aiScore: 61, opportunityScore: 50, sourceCount: 1, signalType: null, features: session(30), regimeFeatures: null,
      performance: { corporateActionDetected: false, return1d: null, return3d: null, return7d: null, snapped1dAt: null, snapped3dAt: null, snapped7dAt: null },
    };
    const built = buildEvalRows([stored, { ...stored, symbol: "Y", inUniverse: false }], []);
    const out = sessionStep(built, "signals");
    expect(out.rows.map((r) => r.symbol)).toEqual(["X"]);
    expect(out.rows[0].attrs).toMatchObject({ aiScore: 61, session_ai_score: 30 });
  });
});
