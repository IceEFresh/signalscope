import { describe, it, expect } from "vitest";
import { candidateKeys, EXCLUDED_KEYS } from "@/lib/eval/features";
import type { EvalRow } from "@/lib/eval/rules";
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
  it("strips and counts answers at or before the scan, and undated ones, keeping the row", () => {
    const rows = [
      row(0, { ...session(10, "2026-12-08T13:29:59Z"), aiScore: 1 }),
      row(1, { ...session(10, SCAN.toISOString()), aiScore: 2 }),
      row(2, { ...session(10, "not a date"), aiScore: 3 }),
      row(3, { ...session(10, undefined), session_ai_answered_at: null, aiScore: 4 }),
      row(4, { ...session(10, "2026-12-08T13:30:01Z"), aiScore: 5 }),
      row(5, { aiScore: 6 }),
    ];
    const out = dropEarlyAnswers(rows);
    expect(out.dropped).toEqual({ early: 2, undated: 2 });
    expect(out.rows).toHaveLength(rows.length);
    for (let i = 0; i < 4; i++) expect(out.rows[i].attrs).toEqual({ aiScore: i + 1 });
    expect(out.rows[4].attrs.session_ai_score).toBe(10);
    expect(out.rows[5]).toBe(rows[5]);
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
  // Session ranks with the outcome, aiScore against it; shadow only on the first 5 rows.
  const rows = Array.from({ length: SESSION_MIN_ROWS }, (_, i) =>
    row(i, { ...session(i), aiScore: SESSION_MIN_ROWS - i, shadow_ai_score: i < 5 ? i : null }, { "1d": i / 1000, "7d": i === 0 ? null : i / 1000 }),
  );
  const get = (h: string, a: string, b: string) => compareScores(rows).find((r) => r.horizon === h && r.a === a && r.b === b)!;

  it("compares each pair on the rows that have both scores and the outcome", () => {
    const r = get("1d", "session_ai_score", "aiScore");
    expect(r).toMatchObject({ n: 100, interim: false });
    expect(r.statsA.rho).toBeCloseTo(1, 10);
    expect(r.statsB.rho).toBeCloseTo(-1, 10);
    expect(r.between).toBeCloseTo(-1, 10);
    expect(r.statsA.spread).toBeCloseTo(0.08, 10);
    expect(r.statsB.spread).toBeCloseTo(-0.08, 10);
    expect(get("1d", "session_ai_score", "shadow_ai_score")).toMatchObject({ n: 5, interim: true });
    expect(get("1d", "shadow_ai_score", "aiScore")).toMatchObject({ n: 5, interim: true });
  });

  it("is interim below 100 rows, and empty with no outcome", () => {
    expect(get("7d", "session_ai_score", "aiScore")).toMatchObject({ n: 99, interim: true });
    const none = get("3d", "session_ai_score", "aiScore");
    expect(none).toMatchObject({ n: 0, interim: true, between: null });
    expect(none.statsA).toMatchObject({ rho: null, spread: null });
  });

  it("renders one line per horizon and pair, with the dropped counts", () => {
    const lines = sessionCompareLines(compareScores(rows), { early: 3, undated: 1 });
    expect(lines.join("\n")).toContain("3 answered at or before the scan, 1 with no readable answer date");
    const table = lines.filter((l) => /^\| (1d|3d|7d) \|/.test(l));
    expect(table).toHaveLength(9);
    for (const l of table) expect(l.split("|")).toHaveLength(12);
    expect(table.filter((l) => l.endsWith("| interim |"))).toHaveLength(8);
  });
});

describe("sessionStep", () => {
  const rows = [row(0, session(10, "2026-12-01T00:00:00Z")), row(1, session(20))];
  it("drops before the feature tests on the signals dataset", () => {
    const out = sessionStep(rows, "signals");
    expect(out.rows[0].attrs).toEqual({});
    expect(out.summary).toBe("Session AI: 1 rows with a score; dropped 1 answered at or before the scan, 0 undated");
    expect(out.section[0]).toContain("23u");
  });
  it("leaves the other datasets alone", () => {
    expect(sessionStep(rows, "universe")).toEqual({ rows, section: [], summary: null });
  });
});
