/**
 * 23u (docs/WORKFLOW.md): the offline session score (23s) in the Phase 3 harness. Pure, log only.
 *
 * - An answer dated at or before its scan's start (or with no readable date) can't be that scan's answer:
 *   its `session_ai_*` keys are removed before anything reads them, and counted. The ticker row stays, so
 *   the other pre-registered comparisons are unchanged.
 * - A descriptive comparison per horizon of `session_ai_score`, `aiScore` and `shadow_ai_score`, one pair
 *   at a time on the rows that have both scores and an excess return. No verdict.
 */
import { spearman } from "./explore-e4";
import type { DatasetName } from "./report";
import { HORIZONS, type EvalRow, type Horizon } from "./rules";

/** Below this many paired rows a result is labelled interim. */
export const SESSION_MIN_ROWS = 100;

export type ScoreKey = "session_ai_score" | "aiScore" | "shadow_ai_score";
export const SCORE_PAIRS: ReadonlyArray<readonly [ScoreKey, ScoreKey]> = [
  ["session_ai_score", "aiScore"],
  ["session_ai_score", "shadow_ai_score"],
  ["shadow_ai_score", "aiScore"],
];

export interface DroppedAnswers {
  /** Answered at or before the scan started. */
  early: number;
  /** No readable `session_ai_answered_at`. */
  undated: number;
}

export function dropEarlyAnswers(rows: readonly EvalRow[]): { rows: EvalRow[]; dropped: DroppedAnswers } {
  const dropped: DroppedAnswers = { early: 0, undated: 0 };
  const out = rows.map((r) => {
    if (r.attrs.session_ai_score === undefined) return r;
    const at = r.attrs.session_ai_answered_at;
    const t = typeof at === "string" ? Date.parse(at) : NaN;
    if (t > r.scanStart.getTime()) return r;
    if (Number.isNaN(t)) dropped.undated++;
    else dropped.early++;
    return { ...r, attrs: Object.fromEntries(Object.entries(r.attrs).filter(([k]) => !k.startsWith("session_ai_"))) };
  });
  return { rows: out, dropped };
}

export interface Spread {
  /** Mean excess of the top fifth by score minus that of the bottom fifth; null when the two overlap. */
  spread: number | null;
  topN: number;
  bottomN: number;
}

/**
 * The ends are cut by score value (nearest rank), so tied scores are never split between buckets:
 * capped and rounded scores tie often, and either end can hold more than a fifth of the rows.
 */
export function quintileSpread(pairs: ReadonlyArray<readonly [score: number, excess: number]>): Spread {
  const sorted = pairs.map((p) => p[0]).sort((a, b) => a - b);
  const k = Math.ceil(sorted.length / 5);
  const lo = sorted[k - 1];
  const hi = sorted[sorted.length - k];
  if (!(hi > lo)) return { spread: null, topN: 0, bottomN: 0 };
  const top = pairs.filter((p) => p[0] >= hi);
  const bottom = pairs.filter((p) => p[0] <= lo);
  const mean = (a: typeof pairs) => a.reduce((s, p) => s + p[1], 0) / a.length;
  return { spread: mean(top) - mean(bottom), topN: top.length, bottomN: bottom.length };
}

export interface ScoreStats extends Spread {
  /** Spearman of the score with excess vs SPY. */
  rho: number | null;
}

export interface PairResult {
  horizon: Horizon;
  a: ScoreKey;
  b: ScoreKey;
  n: number;
  interim: boolean;
  statsA: ScoreStats;
  statsB: ScoreStats;
  /** Spearman between the two scores on the same rows. */
  between: number | null;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function compareScores(rows: readonly EvalRow[]): PairResult[] {
  return HORIZONS.flatMap((horizon) =>
    SCORE_PAIRS.map(([a, b]): PairResult => {
      const paired = rows.flatMap((r) => {
        const x = r.attrs[a];
        const y = r.attrs[b];
        const e = r.excess[horizon];
        return finite(x) && finite(y) && finite(e) ? [{ x, y, e }] : [];
      });
      const excess = paired.map((p) => p.e);
      const stats = (scores: number[]): ScoreStats => ({
        rho: spearman(scores, excess),
        ...quintileSpread(scores.map((s, i) => [s, excess[i]] as const)),
      });
      const xs = paired.map((p) => p.x);
      const ys = paired.map((p) => p.y);
      return { horizon, a, b, n: paired.length, interim: paired.length < SESSION_MIN_ROWS, statsA: stats(xs), statsB: stats(ys), between: spearman(xs, ys) };
    }),
  );
}

const num = (v: number | null) => (v == null ? "n/a" : v.toFixed(3));
const pct = (v: number | null) => (v == null ? "n/a" : `${(v * 100).toFixed(2)}%`);
const spreadCell = (s: Spread) => (s.spread == null ? "n/a" : `${pct(s.spread)} (${s.topN}/${s.bottomN})`);

export function sessionCompareLines(results: readonly PairResult[], dropped: DroppedAnswers): string[] {
  return [
    "## Session AI score vs aiScore vs shadow_ai_score (23u, descriptive)",
    "",
    `Dropped session answers: ${dropped.early} answered at or before the scan, ${dropped.undated} with no readable answer date.`,
    `Each line is one pair (A, B) on the rows that have both scores and an excess return. "interim" means n < ${SESSION_MIN_ROWS}. No verdict.`,
    "Rank columns are Spearman. Top − bottom is mean excess of the top fifth by score minus the bottom fifth (rows in each; tied scores stay together).",
    "",
    "| horizon | A | B | n | A vs excess | B vs excess | A top − bottom | B top − bottom | A vs B | status |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...results.map(
      (r) =>
        `| ${r.horizon} | ${r.a} | ${r.b} | ${r.n} | ${num(r.statsA.rho)} | ${num(r.statsB.rho)} | ${spreadCell(r.statsA)} | ${spreadCell(r.statsB)} | ${num(r.between)} | ${r.interim ? "interim" : ""} |`,
    ),
    "",
  ];
}

/**
 * What validate-features does with session answers. Only the signals dataset has them; other datasets
 * come back untouched with no section.
 */
export function sessionStep(rows: EvalRow[], dataset: DatasetName): { rows: EvalRow[]; section: string[]; summary: string | null } {
  if (dataset !== "signals") return { rows, section: [], summary: null };
  const { rows: kept, dropped } = dropEarlyAnswers(rows);
  const scored = kept.filter((r) => finite(r.attrs.session_ai_score)).length;
  return {
    rows: kept,
    section: sessionCompareLines(compareScores(kept), dropped),
    summary: `Session AI: ${scored} rows with a score; dropped ${dropped.early} answered at or before the scan, ${dropped.undated} undated`,
  };
}
