/**
 * 23d Exploration E2: move detector variants (Chris, 2026-11-30; docs/WORKFLOW.md 23d, PHASE3-PREREG
 * "Research protocol"). Exploration on the 5-year backfill only: the six tries (3 variants × 2 bases)
 * are logged in scripts/backtesting-experiments.md before the run. The primary detector, the P3-0k4
 * gate cutoffs, F1 and F2 are unchanged; primary is run beside the variants as the reference.
 *
 * - E2a, pullbacks are pauses (MoveOptions.pullbackPauses).
 * - E2b, confirmed HTF starts (MoveOptions.htfStart = false).
 * - E2c, both.
 * Bases: (1) p3k4, every existing P3-0k4 gate; (2) the move gate alone (an active move, the close
 * outside an active trading range, a profile, pauses so far 1 or 2, move used ≤ 0.5) on every STP
 * trigger (p3k3_all) with earnings ≤ 5 excluded.
 */
import { MOVE_END_TYPES, MOVE_PRIMARY, MOVE_START_TYPES, type MoveOptions } from "./moves";
import { END_LABEL, moveTags, MoveStats, p3k4SimOptions, START_LABEL, type P3k4Candidate, type SpyMoveRow } from "./moves-sim";
import { p3k3SimOptions } from "./aligned-v2-sim";
import { promotionBar, slice, windowMonths, type E1Cuts, type Scored } from "./explore-e1";
import type { Candidate, FunnelTrade, Population } from "./funnel-sim";
import { isHeadline } from "./stp-sim";

export const E2_DETECTORS = {
  primary: MOVE_PRIMARY,
  E2a: { ...MOVE_PRIMARY, pullbackPauses: true },
  E2b: { ...MOVE_PRIMARY, htfStart: false },
  E2c: { ...MOVE_PRIMARY, pullbackPauses: true, htfStart: false },
} as const satisfies Record<string, MoveOptions>;
export type E2Detector = keyof typeof E2_DETECTORS;
export const E2_DETECTOR_NAMES = Object.keys(E2_DETECTORS) as E2Detector[];
export const E2_VARIANTS = ["E2a", "E2b", "E2c"] as const satisfies readonly E2Detector[];
export const E2_BASES = ["p3k4", "move"] as const;
export type E2Base = (typeof E2_BASES)[number];
export const E2_TRIES = E2_VARIANTS.length * E2_BASES.length;

export const e2Pop = (d: E2Detector, b: E2Base) => `e2_${d}_${b}` as Population;

const DETECTOR_DESC: Record<E2Detector, string> = {
  primary: "the primary detector (reference)",
  E2a: "pullbacks are pauses: brutn, saturation, armed mX/pmX, failed breakout, distribution and exhaustion log a pause and never end a move; it ends only on structure (a lower swing high, then a close beyond the last confirmed swing low) or a weekly close with the HTF state false",
  E2b: "confirmed HTF starts: an HTF flip alone doesn't start a move; while the HTF state holds, the first daily start (higher swing low, butn, range breakout) does, anchored as now",
  E2c: "E2a and E2b together",
};
const BASE_DESC: Record<E2Base, string> = {
  p3k4: "base 1, p3k4 with every existing P3-0k4 gate",
  move: "base 2, the move gate alone on every STP trigger (p3k3_all), earnings ≤ 5 excluded",
};

/** Base 2: no earnings ≤ 5, the close outside an active trading range, and the move gate (active, profile, pauses 1–2, used ≤ 0.5). */
export const moveGateOnly = (c: P3k4Candidate) => c.v2.earnings && !c.move.inRange && c.move.pass;

export const E2_MOVE_GATE_STEPS: ReadonlyArray<[string, (c: P3k4Candidate) => boolean]> = [
  ["no earnings ≤ 5 sessions", (c) => c.v2.earnings],
  ["an active move at D", (c) => c.move.active],
  ["close outside an active trading range", (c) => !c.move.inRange],
  ["a move profile (≥ 3 completed moves)", (c) => c.move.profile != null],
  ["pauses so far 1 or 2", (c) => c.move.pausesSoFar === 1 || c.move.pausesSoFar === 2],
  ["move used ≤ 0.5", (c) => c.move.pass],
];

/** simulateFunnelSymbol options for a base: p3k4 as run, or the move gate alone at the P3-0k3 v2 size. */
export function e2SimOptions(b: E2Base) {
  if (b === "p3k4") return p3k4SimOptions();
  const base = p3k3SimOptions("p3k3_all");
  return { ...base, member: (c: Candidate) => moveGateOnly(c as P3k4Candidate), tag: (c: Candidate) => ({ ...base.tag(c), ...moveTags(c) }) };
}

export type GateCounts = Array<{ step: string; calendar: number; rolling: number }>;
export type E2Gates = Record<E2Detector, Record<E2Base, Record<"long" | "short", GateCounts | null>>>;
export type E2Stats = Record<E2Detector, Record<"long" | "short", MoveStats>>;
export const newE2Stats = (): E2Stats => Object.fromEntries(E2_DETECTOR_NAMES.map((d) => [d, { long: new MoveStats(), short: new MoveStats() }])) as E2Stats;
export const newE2Gates = (): E2Gates =>
  Object.fromEntries(E2_DETECTOR_NAMES.map((d) => [d, Object.fromEntries(E2_BASES.map((b) => [b, { long: null, short: null }]))])) as E2Gates;

const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const f = (x: number | null | undefined, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (x: number | null) => (x == null ? "–" : `${(x * 100).toFixed(1)}%`);
const sum = (xs: readonly number[]) => xs.reduce((s, v) => s + v, 0);
const side = (d: 1 | -1) => (d === 1 ? "long" : "short");

function sliceCell(ts: readonly FunnelTrade[]): string {
  const s = slice(scored(ts));
  return `${f(s.exp)} / ${f(s.control)} (n ${s.n})`;
}

/** The E2 report (markdown lines). */
export function e2Lines(
  trades: readonly FunnelTrade[],
  stats: E2Stats,
  gates: E2Gates,
  spy: Record<E2Detector, readonly SpyMoveRow[] | undefined>,
  meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string },
): string[] {
  const months = windowMonths(meta.from, meta.to);
  // Headline: ATR14 at D ≥ $1.50 (23e); the $1.00–$1.50 slice is reported as a split below each base
  const pickAll = (d: E2Detector, b: E2Base) => trades.filter((t) => t.population === e2Pop(d, b) && t.arm === "stop");
  const pick = (d: E2Detector, b: E2Base, dir?: 1 | -1) => pickAll(d, b).filter((t) => isHeadline(t) && (dir == null || t.dir === dir));
  const out: string[] = [
    `# Exploration E2: move detector variants (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (PHASE3-PREREG "Research protocol"; docs/WORKFLOW.md 23d). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. The ${E2_TRIES} tries (${E2_VARIANTS.length} variants × ${E2_BASES.length} bases) were logged in scripts/backtesting-experiments.md before this run. Count of tries: ${E2_TRIES}. Primary is the reference, not a try.`,
    "",
    ...E2_DETECTOR_NAMES.map((d) => `- **${d}:** ${DETECTOR_DESC[d]}.`),
    "",
    `Bases: ${BASE_DESC.p3k4}; ${BASE_DESC.move}. The gate cutoffs (pauses so far 1 or 2, move used ≤ 0.5, profile rules) are unchanged. Stop entry, exit B with the event and earnings rules, the P3-0k3 v2 size, after-trigger matched controls. Survivorship-biased (current members only).`,
    "",
    `Halves split at ${meta.cuts.mid}; the newest 30% starts ${meta.cuts.heldFrom ?? "–"} (the same session cut for every detector and base). Cells read net exp R / control exp R (n).`,
    "",
    "## 1. Move profile",
    "",
    "| detector | dir | completed moves | failed starts | chop | pause warnings | open at the end | median size ATR | median legs | mean legs | median duration | median pause depth ATR |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const d of E2_DETECTOR_NAMES)
    for (const k of ["long", "short"] as const) {
      const s = stats[d][k].summary();
      out.push(
        `| ${d} | ${k} | ${s.moves} | ${s.failed} (${pct(s.moves ? s.failed / s.moves : null)}) | ${s.chop} | ${s.pauseWarnings} | ${s.open} | ${f(s.medianSize, 2)} | ${f(s.medianLegs, 2)} | ${f(s.meanLegs, 2)} | ${f(s.medianDuration, 2)} | ${f(s.medianPauseDepth, 2)} |`,
      );
    }
  out.push("", "| detector | dir | start types | end types | failed-start rate by start |", "|---|---|---|---|---|");
  for (const d of E2_DETECTOR_NAMES)
    for (const k of ["long", "short"] as const) {
      const s = stats[d][k].summary();
      const fr = (x: keyof typeof s.failedByStart) => pct(s.failedByStart[x].n ? s.failedByStart[x].failed / s.failedByStart[x].n : null);
      out.push(
        `| ${d} | ${k} | ${MOVE_START_TYPES.map((x) => `${START_LABEL[x]} ${s.startMix[x]}`).join(", ")} | ${MOVE_END_TYPES.map((x) => `${END_LABEL[x]} ${s.endMix[x]}`).join(", ")} | ${MOVE_START_TYPES.map((x) => `${START_LABEL[x]} ${fr(x)}`).join(", ")} |`,
      );
    }
  out.push("", "## 2. Gate-by-gate counts (candidates left after each gate, calendar + rolling)", "");
  for (const b of E2_BASES)
    for (const k of ["long", "short"] as const) {
      const ref = E2_DETECTOR_NAMES.map((d) => gates[d][b][k]).find((g) => g != null);
      out.push(`**${BASE_DESC[b]}, ${k}**`, "", `| gate | ${E2_DETECTOR_NAMES.join(" | ")} |`, `|---|${E2_DETECTOR_NAMES.map(() => "---").join("|")}|`);
      if (ref)
        ref.forEach((r, i) => out.push(`| ${r.step} | ${E2_DETECTOR_NAMES.map((d) => { const g = gates[d][b][k]?.[i]; return g ? g.calendar + g.rolling : "–"; }).join(" | ")} |`));
      out.push("");
    }
  out.push("## 3. SPY moves with an extreme from 2025-11", "");
  for (const d of E2_DETECTOR_NAMES) {
    const rows = spy[d];
    out.push(`**${d}**`, "");
    if (!rows) {
      out.push("No SPY bars in this run.", "");
      continue;
    }
    out.push("| dir | start | start type | extreme | end known | end type | size ATR | pause warnings | note |", "|---|---|---|---|---|---|---|---|---|");
    for (const r of rows)
      out.push(`| ${side(r.dir)} | ${r.start} | ${START_LABEL[r.startType]} | ${r.extreme} | ${r.end ?? "open"} | ${r.endType ? END_LABEL[r.endType] : "–"} | ${f(r.size, 2)} | ${r.pauseWarnings} | ${r.failed ? "failed start" : r.chop ? "chop" : ""} |`);
    out.push("");
  }
  out.push("## 4. Trades and matched controls", "");
  for (const b of E2_BASES) {
    out.push(
      `### ${BASE_DESC[b]} (headline: ATR14 at D ≥ $1.50)`,
      "",
      "| detector | trades | net exp R | control exp R | half 1 | half 2 | newest 30% | long | short | total R | R per month | promotion bar |",
      "|---|---|---|---|---|---|---|---|---|---|---|---|",
    );
    const bars: Array<[E2Detector, ReturnType<typeof promotionBar>]> = [];
    for (const d of E2_DETECTOR_NAMES) {
      const ts = pick(d, b);
      const w = slice(scored(ts));
      const bar = promotionBar(scored(ts), meta.cuts);
      if (d !== "primary") bars.push([d, bar]);
      const total = sum(ts.map((t) => t.netR));
      out.push(
        `| ${d} | ${w.n} | ${f(w.exp)} | ${f(w.control)} | ${sliceCell(ts.filter((t) => t.scanId < meta.cuts.mid))} | ${sliceCell(ts.filter((t) => t.scanId >= meta.cuts.mid))} | ${sliceCell(meta.cuts.heldFrom ? ts.filter((t) => t.scanId >= meta.cuts.heldFrom!) : [])} | ${sliceCell(pick(d, b, 1))} | ${sliceCell(pick(d, b, -1))} | ${f(total, 1)} | ${months > 0 ? f(total / months, 2) : "–"} | ${d === "primary" ? "reference" : bar.pass ? "PASS" : "fail"} |`,
      );
    }
    out.push("", `| detector | ${bars[0][1].checks.map((c) => c.label).join(" | ")} |`, `|---|${bars[0][1].checks.map(() => "---").join("|")}|`);
    for (const [d, bar] of bars) out.push(`| ${d} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} |`);
    out.push("", "Breakdowns (net exp R / control exp R (n)):", "", "| detector | pauses so far 1 | pauses so far 2 | move used ≤ 0.25 | move used 0.25–0.5 |", "|---|---|---|---|---|");
    for (const d of E2_DETECTOR_NAMES) {
      const ts = pick(d, b);
      out.push(
        `| ${d} | ${sliceCell(ts.filter((t) => t.movePauses === 1))} | ${sliceCell(ts.filter((t) => t.movePauses === 2))} | ${sliceCell(ts.filter((t) => t.moveUsed != null && t.moveUsed <= 0.25))} | ${sliceCell(ts.filter((t) => t.moveUsed != null && t.moveUsed > 0.25))} |`,
      );
    }
    out.push("", "Split, ATR14 at D $1.00–$1.50 (net exp R / control exp R (n)):", "", "| detector | whole | half 1 | half 2 | newest 30% |", "|---|---|---|---|---|");
    for (const d of E2_DETECTOR_NAMES) {
      const ts = pickAll(d, b).filter((t) => !isHeadline(t));
      out.push(
        `| ${d} | ${sliceCell(ts)} | ${sliceCell(ts.filter((t) => t.scanId < meta.cuts.mid))} | ${sliceCell(ts.filter((t) => t.scanId >= meta.cuts.mid))} | ${sliceCell(meta.cuts.heldFrom ? ts.filter((t) => t.scanId >= meta.cuts.heldFrom!) : [])} |`,
      );
    }
    out.push("");
  }
  out.push(`A PASS is a candidate for one vault run (23b), not a result. Count of tries: ${E2_TRIES}.`, "");
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row for one try (written before any result is read). */
export function e2ExperimentRow(v: (typeof E2_VARIANTS)[number], b: E2Base, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E2 (23d, Chris 2026-11-30), 5-year backfill, logged before the run: detector ${v} (${DETECTOR_DESC[v]}) on ${BASE_DESC[b]}. Gate cutoffs unchanged; judged against the PHASE3-PREREG promotion bar beside primary. Tries: ${E2_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration E2 ${v} × ${b} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}
