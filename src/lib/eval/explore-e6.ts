/**
 * 23i Exploration E6: structural breakeven (Order Flow Masterclass module 3; docs/WORKFLOW.md 23i).
 * Exploration on the 5-year backfill; each variant gets a row in scripts/backtesting-experiments.md
 * before the run. The stop moves to the entry once the trade has (1) reached entry + 1 ATR14(D) and
 * then (2) printed a confirmed 3-bar fractal low above the entry (ExitExtras.structuralBe). E6R adds
 * E1's single re-entry rule. Scored per setup and paired against exit B, as 23c.
 */
import type { Dir } from "./stp-sim";
import type { Candidate, Population } from "./funnel-sim";
import { E1_REENTRY_SESSIONS, type SetupExploration } from "./explore-e1";

export const E6_VARIANTS = ["E6", "E6R"] as const;
export type E6Variant = (typeof E6_VARIANTS)[number];
export const E6_TRIES = E6_VARIANTS.length;
export const E6_BASE: Population = "e6_exitB";
export const E6_POP: Record<E6Variant, Population> = { E6: "e6_E6", E6R: "e6_E6R" };
export const E6_RUNS: ReadonlyArray<[Population, E6Variant | null]> = [[E6_BASE, null], ...E6_VARIANTS.map((v) => [E6_POP[v], v] as [Population, E6Variant])];

const DESC: Record<E6Variant, string> = {
  E6: "stop to the entry once the trade has reached entry + 1 ATR14(D) and then printed a confirmed 3-bar fractal low above the entry (low below both neighbours, confirmed on the next close; shorts mirrored), live from the bar after confirmation, never loosening",
  E6R: `E6 plus E1's single re-entry (after a be_stop / stop / stop_gap exit, the first same-direction trigger within ${E1_REENTRY_SESSIONS} sessions with the HTF state agreeing and the close beyond the original initial stop)`,
};

export const E6_SPEC: SetupExploration = {
  title: "Exploration E6: structural breakeven",
  item: "23i",
  tries: E6_TRIES,
  base: E6_BASE,
  variants: E6_VARIANTS.map((v) => [v, E6_POP[v]] as const),
  notes: E6_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
};

/** Exit B as run (null) or a variant: the structural breakeven on the trade and its controls, plus E1's re-entry for E6R. */
export function e6SimOptions<O extends object>(base: O, v: E6Variant | null, ok: (c: Candidate, first: { dir: Dir; stop: number }) => boolean) {
  if (!v) return base;
  return {
    ...base,
    exit: () => ({ structuralBe: true }),
    controlExit: { structuralBe: true },
    ...(v === "E6R" ? { reentry: { within: E1_REENTRY_SESSIONS, ok } } : {}),
  };
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row for one variant. */
export function e6ExperimentRow(v: E6Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E6 (23i), 5-year backfill, p3k3_all and its butn long subset, logged before the run: ${v}: ${DESC[v]}. Scored per setup, paired against exit B as 23c; judged against the PHASE3-PREREG promotion bar. Tries: ${E6_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration E6 ${v} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}
