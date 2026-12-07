/**
 * 23u (docs/WORKFLOW.md): the offline session score (23s) in the Phase 3 harness. Pure, log only.
 *
 * - An answer dated before its scan's start is a data error (and one with no readable date can't be
 *   checked): its `session_ai_*` keys are removed before anything reads them, and counted. The ticker row
 *   stays, so the other pre-registered comparisons are unchanged.
 * - A descriptive paired comparison per horizon of `session_ai_score`, `aiScore` and `shadow_ai_score`, on
 *   rows with a session score and at least one of the other two. No verdict and no ranking of the scores.
 */
import { etParts } from "@/lib/harvester/universe/bar-metrics";
import { spearman } from "./explore-e4";
import type { DatasetName } from "./report";
import { HORIZONS, type EvalRow, type Horizon } from "./rules";

/** Below this many paired rows a result is labelled interim. */
export const SESSION_MIN_ROWS = 100;

export const SCORE_KEYS = ["session_ai_score", "aiScore", "shadow_ai_score"] as const;
export type ScoreKey = (typeof SCORE_KEYS)[number];

export interface DroppedAnswers {
  /** Answered before the scan started. */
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
    if (t >= r.scanStart.getTime()) return r;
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
  key: ScoreKey;
  /** The horizon's rows that have this score. */
  n: number;
  /** Spearman of the score with excess vs SPY. */
  rho: number | null;
}

export interface Correlation {
  a: ScoreKey;
  b: ScoreKey;
  n: number;
  rho: number | null;
}

export interface HorizonResult {
  horizon: Horizon;
  /** Rows with a session score, at least one other score and an excess return. */
  n: number;
  /** ET dates of the first and last scan among those rows. */
  from: string | null;
  to: string | null;
  interim: boolean;
  scores: ScoreStats[];
  between: Correlation[];
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function compareScores(rows: readonly EvalRow[]): HorizonResult[] {
  return HORIZONS.map((horizon) => {
    const paired = rows.filter(
      (r) => finite(r.attrs.session_ai_score) && (finite(r.attrs.aiScore) || finite(r.attrs.shadow_ai_score)) && finite(r.excess[horizon]),
    );
    const dates = paired.map((r) => etParts(r.scanStart).date).sort();
    const scores = SCORE_KEYS.map((key): ScoreStats => {
      const pairs = paired.flatMap((r) => {
        const v = r.attrs[key];
        return finite(v) ? [[v, r.excess[horizon] as number] as const] : [];
      });
      return { key, n: pairs.length, rho: spearman(pairs.map((p) => p[0]), pairs.map((p) => p[1])), ...quintileSpread(pairs) };
    });
    const between = SCORE_KEYS.flatMap((a, i) =>
      SCORE_KEYS.slice(i + 1).map((b): Correlation => {
        const both = paired.flatMap((r) => {
          const x = r.attrs[a];
          const y = r.attrs[b];
          return finite(x) && finite(y) ? [[x, y] as const] : [];
        });
        return { a, b, n: both.length, rho: spearman(both.map((p) => p[0]), both.map((p) => p[1])) };
      }),
    );
    return { horizon, n: paired.length, from: dates[0] ?? null, to: dates.at(-1) ?? null, interim: paired.length < SESSION_MIN_ROWS, scores, between };
  });
}

const INTERIM = `interim, n < ${SESSION_MIN_ROWS}`;
const num = (v: number | null) => (v == null ? "n/a" : v.toFixed(3));
const pct = (v: number | null) => (v == null ? "n/a" : `${(v * 100).toFixed(2)}%`);
const spreadCell = (s: Spread) => (s.spread == null ? "n/a" : `${pct(s.spread)} (${s.topN}/${s.bottomN})`);
const nCell = (n: number) => (n < SESSION_MIN_ROWS ? `${n} (${INTERIM})` : `${n}`);

export function sessionCompareLines(results: readonly HorizonResult[], dropped: DroppedAnswers): string[] {
  return [
    "## Session AI score comparison (23u, descriptive)",
    "",
    `Dropped session answers: ${dropped.early} answered before the scan (data error), ${dropped.undated} with no readable answer date.`,
    "Rows: a session score, at least one of aiScore / shadow_ai_score, and an excess return vs SPY. No verdict; scores are listed in a fixed order, not ranked.",
    "Top − bottom is the mean excess of the top quintile by score minus the bottom quintile (rows in each; tied scores stay together).",
    "",
    ...results.flatMap((h) => [
      `### ${h.horizon}${h.interim ? ` (${INTERIM})` : ""}`,
      "",
      `n = ${h.n}${h.from ? `, scans ${h.from} to ${h.to}` : ""}.`,
      "",
      "| score | n | Spearman vs excess | top − bottom |",
      "|---|---|---|---|",
      ...h.scores.map((s) => `| ${s.key} | ${nCell(s.n)} | ${num(s.rho)} | ${spreadCell(s)} |`),
      "",
      "| pair | n | Spearman between scores |",
      "|---|---|---|",
      ...h.between.map((c) => `| ${c.a} / ${c.b} | ${nCell(c.n)} | ${num(c.rho)} |`),
      "",
    ]),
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
    summary: `Session AI: ${scored} rows with a score; dropped ${dropped.early} answered before the scan, ${dropped.undated} undated`,
  };
}
