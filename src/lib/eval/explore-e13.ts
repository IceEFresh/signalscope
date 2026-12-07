/**
 * 23t Exploration E13: inside-day stop placement (docs/WORKFLOW.md 23t; Chris, 2026-12-07 09:06). On
 * 2026-12-06 (fcb0b95, `p3k3_all`, ATR14 at D ≥ $1.50) inside longs were stopped out within a day far
 * more often than BUTN longs, on a tighter stop, and many stopped ones then ran ≥ 3R. Is the stop, not the
 * breakout, the problem? Exploration only: the inside-day stop is unchanged until E13 passes the promotion bar.
 *
 * Base: `p3k3_all` as it runs (P3-0k3 triggers and v2 size, stop entry, exit B with the event and earnings
 * rules). An inside setup's stop is the inside bar's own low − fudge (shorts: high + fudge). Two tries,
 * logged before the run, change only the inside setups' initial stop:
 * - E13a: entry − 1.2 × ATR14(D) (shorts: entry + 1.2 × ATR14(D)); `entry` is the stop-entry level.
 * - E13b: the mother bar's (D − 1) low − fudge (shorts: its high + fudge), fudge = the inside bar's.
 * Risk, so shares and R, come from the new stop: a wider stop is fewer shares at the same dollar risk, and
 * adds, breakeven and the trail key off the new initial risk, as exit B does. The candidates (membership,
 * R/R and room gates, size) are unchanged. Matched controls of an inside trade use the same rule at their
 * own bar k (E13a: ATR14(k); E13b: bar k − 1). Every type runs in each population, so one position per
 * ticker still applies; the report reads the inside trades.
 */
import { isHeadline, stoppedEarly } from "./stp-sim";
import type { Candidate, FunnelTrade, Population, StopRule } from "./funnel-sim";
import { pairKey } from "./funnel-sim";
import { promotionBar, slice, windowMonths, type E1Cuts, type Scored } from "./explore-e1";

export const E13_VARIANTS = ["E13a", "E13b"] as const;
export type E13Variant = (typeof E13_VARIANTS)[number];
export const E13_TRIES = E13_VARIANTS.length;
export const E13_BASE: Population = "e13_base";
export const E13_POP: Record<E13Variant, Population> = { E13a: "e13_E13a", E13b: "e13_E13b" };
export const E13_RUNS: ReadonlyArray<[Population, E13Variant | null]> = [[E13_BASE, null], ...E13_VARIANTS.map((v) => [E13_POP[v], v] as [Population, E13Variant])];
/** E13a's stop distance from the entry, in ATR14(D). */
export const E13A_ATR = 1.2;
/** The setup type E13 changes. */
export const E13_TYPE = "inside";

const DESC: Record<E13Variant, string> = {
  E13a: `an inside setup's initial stop at entry − ${E13A_ATR} × ATR14(D) (shorts: entry + ${E13A_ATR} × ATR14(D)) instead of the inside bar's low − fudge`,
  E13b: "an inside setup's initial stop at the mother bar's (D − 1) low − fudge (shorts: its high + fudge) instead of the inside bar's own",
};

/** E13a at bar i: entry ∓ 1.2 × ATR14(i); null without an ATR (the default stop is kept). */
export const e13aStop: StopRule = (_bars, atr, i, dir, entry) => {
  const a = atr[i];
  return a != null && a > 0 ? entry - dir * E13A_ATR * a : null;
};

/** E13b at bar i: bar i − 1's low − fudge (shorts: high + fudge); null at the first bar. */
export const e13bStop: StopRule = (bars, _atr, i, dir, _entry, fudge) => {
  const m = bars[i - 1];
  if (i < 1 || !m) return null;
  return dir === 1 ? m.low - fudge : m.high + fudge;
};

export const E13_STOP: Record<E13Variant, StopRule> = { E13a: e13aStop, E13b: e13bStop };

/** The base as run (null) or a variant: the variant's stop rule on inside setups and their matched controls. */
export function e13SimOptions<O extends object>(base: O, v: E13Variant | null) {
  if (!v) return base;
  const rule = E13_STOP[v];
  return { ...base, stopRule: (c: Candidate) => (c.setup.type === E13_TYPE ? rule : null) };
}

// ── Report ──────────────────────────────────────────────────────────────────────────────────────

const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
const sum = (xs: readonly number[]) => xs.reduce((s, v) => s + v, 0);
const median = (xs: readonly number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (x: number | null) => (x == null ? "–" : `${(x * 100).toFixed(1)}%`);
const share = (n: number, d: number) => (d ? n / d : null);

/** Exited at the initial stop (stop or a gap through it). */
export const atInitialStop = (t: Pick<FunnelTrade, "reason">) => t.reason === "stop" || t.reason === "stop_gap";

/** The stop diagnostics behind the 23t question, for one set of trades. */
export interface StopStats {
  n: number;
  /** At the initial stop on the fill day (holding 0). */
  fillDay: number;
  /** At the initial stop on the fill day or the next session (holding ≤ 1). */
  within1: number;
  /** At the initial stop within 3 sessions (P3-0k2's stoppedEarly). */
  within3: number;
  /** Median initial risk in ATR14(D). */
  medianStopAtr: number | null;
  /** Exits at the initial stop, any day. */
  stopped: number;
  /** Of those with 10 sessions after the exit, how many ran ≥ 3R from the fill (in the trade's own R). */
  postKnown: number;
  post3R: number;
}

export function stopStats(ts: readonly FunnelTrade[]): StopStats {
  const st = ts.filter(atInitialStop);
  const post = st.map((t) => t.path?.postStopMfeR10).filter((x): x is number => x != null);
  return {
    n: ts.length,
    fillDay: st.filter((t) => t.holding === 0).length,
    within1: st.filter((t) => t.holding <= 1).length,
    within3: ts.filter(stoppedEarly).length,
    medianStopAtr: median(ts.map((t) => t.path?.riskAtr).filter((x): x is number => x != null)),
    stopped: st.length,
    postKnown: post.length,
    post3R: post.filter((x) => x >= 3).length,
  };
}

interface E13Pair {
  v: FunnelTrade;
  b: FunnelTrade;
}
const pairsOf = (variant: readonly FunnelTrade[], base: readonly FunnelTrade[]): E13Pair[] => {
  const m = new Map(base.map((t) => [pairKey(t), t]));
  return variant.filter((t) => m.has(pairKey(t))).map((t) => ({ v: t, b: m.get(pairKey(t))! }));
};

/** One block (all, long or short) of the report. */
function block(label: string, pick: (p: Population) => FunnelTrade[], months: number, cuts: E1Cuts): string[] {
  const base = pick(E13_BASE);
  const out = [
    `### ${label}`,
    "",
    "| run | trades | net exp R | control exp R | win rate | ≥ 3R | total R | R per month | pairs | paired mean R | half 1 | half 2 | newest 30% | promotion bar |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  const bars: Array<[E13Variant, ReturnType<typeof promotionBar>]> = [];
  for (const [p, v] of E13_RUNS) {
    const ts = pick(p);
    const w = slice(scored(ts));
    const total = sum(ts.map((t) => t.netR));
    const pairs = v ? pairsOf(ts, base) : [];
    const pm = (ps: readonly E13Pair[]) => mean(ps.map((x) => x.v.netR - x.b.netR));
    const bar = promotionBar(scored(ts), cuts);
    if (v) bars.push([v, bar]);
    out.push(
      `| ${v ?? "base (inside bar's stop)"} | ${w.n} | ${f(w.exp)} | ${f(w.control)} | ${pct(share(ts.filter((t) => t.netR > 0).length, ts.length))} | ${pct(share(ts.filter((t) => t.netR >= 3).length, ts.length))} | ${f(total, 1)} | ${months > 0 ? f(total / months, 2) : "–"} | ${v ? pairs.length : "–"} | ${v ? f(pm(pairs)) : "–"} | ${v ? f(pm(pairs.filter((x) => x.v.scanId < cuts.mid))) : "–"} | ${v ? f(pm(pairs.filter((x) => x.v.scanId >= cuts.mid))) : "–"} | ${v ? f(pm(cuts.heldFrom ? pairs.filter((x) => x.v.scanId >= cuts.heldFrom!) : [])) : "–"} | ${v ? (bar.pass ? "PASS" : "fail") : "reference"} |`,
    );
  }
  if (bars.length) {
    out.push("", `| variant | ${bars[0][1].checks.map((c) => c.label).join(" | ")} |`, `|---|${bars[0][1].checks.map(() => "---").join("|")}|`);
    for (const [v, bar] of bars) out.push(`| ${v} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} |`);
  }
  out.push(
    "",
    "| run | trades | median stop (ATR14 at D) | stopped on the fill day | stopped within 1 day | stopped within 3 sessions | stopped at the initial stop | of those, ran ≥ 3R within 10 sessions |",
    "|---|---|---|---|---|---|---|---|",
  );
  for (const [p, v] of E13_RUNS) {
    const s = stopStats(pick(p));
    out.push(
      `| ${v ?? "base"} | ${s.n} | ${f(s.medianStopAtr, 2)} | ${pct(share(s.fillDay, s.n))} | ${pct(share(s.within1, s.n))} | ${pct(share(s.within3, s.n))} | ${s.stopped} (${pct(share(s.stopped, s.n))}) | ${s.post3R} of ${s.postKnown} (${pct(share(s.post3R, s.postKnown))}) |`,
    );
  }
  return [...out, ""];
}

/** The E13 report (headline trades: ATR14 at D ≥ $1.50; inside setups, long and short separately). */
export function e13Lines(all: readonly FunnelTrade[], meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string }): string[] {
  const trades = all.filter(isHeadline);
  const months = windowMonths(meta.from, meta.to);
  const inside = trades.filter((t) => t.type === E13_TYPE && t.arm === "stop");
  const pickBy = (dir: 1 | -1 | null) => (p: Population) => inside.filter((t) => t.population === p && (dir == null || t.dir === dir));
  const out: string[] = [
    `# Exploration E13: inside-day stop placement (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23t). The inside-day stop is unchanged until E13 passes the promotion bar. Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Every \`p3k3_all\` trade (P3-0k3 triggers and v2 size, stop entry, exit B with the event and earnings rules) runs in each population; only inside setups' initial stops differ, and the tables read the inside trades, headline subset ATR14 at D ≥ $1.50 (${all.length - trades.length} trades in the $1.00–$1.50 split left out). The ${E13_TRIES} variants were logged before this run. Count of tries: ${E13_TRIES}.`,
    "",
    "The base stop is the inside bar's low − fudge (shorts: high + fudge). Risk, and so shares and R, come from each run's own stop: a wider stop is fewer shares at the same dollar risk, and adds, breakeven and the trail key off the new initial risk. Candidates, gates and size are unchanged. Matched controls of an inside trade use the same rule at their own bar.",
    "",
    ...E13_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
    "",
    `Paired by trade against the base (symbol, trigger date, direction, type), variant − base. Halves split at ${meta.cuts.mid}; the newest 30% starts ${meta.cuts.heldFrom ?? "–"}. "Stopped" is an exit at the initial stop or a gap through it (\`stop\`, \`stop_gap\`); the fill day is day 0. The ≥ 3R run is the best excursion from the fill over the 10 sessions after the exit, in that trade's own R (so a wider stop needs a larger move for 3R).`,
    "",
    ...block("Inside setups, long and short", pickBy(null), months, meta.cuts),
    ...block("Inside longs", pickBy(1), months, meta.cuts),
    ...block("Inside shorts", pickBy(-1), months, meta.cuts),
  ];
  // One position per ticker: a longer inside trade can block a later setup of another type
  const allTypes = (p: Population) => trades.filter((t) => t.population === p && t.arm === "stop");
  out.push("**Whole `p3k3_all` (every type; a wider inside stop can hold a position longer and block a later setup):**", "", "| run | trades | total R | net exp R |", "|---|---|---|---|");
  for (const [p, v] of E13_RUNS) {
    const ts = allTypes(p);
    out.push(`| ${v ?? "base"} | ${ts.length} | ${f(sum(ts.map((t) => t.netR)), 1)} | ${f(mean(ts.map((t) => t.netR)))} |`);
  }
  const reasons = [...new Set(inside.map((t) => t.reason))].sort();
  out.push("", "**Exit reasons, inside trades (share of trades):**", "", `| run | ${reasons.join(" | ")} |`, `|---|${reasons.map(() => "---").join("|")}|`);
  for (const [p, v] of E13_RUNS) {
    const ts = pickBy(null)(p);
    out.push(`| ${v ?? "base"} | ${reasons.map((r) => pct(share(ts.filter((t) => t.reason === r).length, ts.length))).join(" | ")} |`);
  }
  out.push("", `A PASS is a candidate for one vault run (23b), not a result. Count of tries: ${E13_TRIES}.`, "");
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row for one variant. */
export function e13ExperimentRow(v: E13Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E13 (23t), 5-year backfill, p3k3_all inside setups (long and short) paired by trade against the inside bar's own stop, logged before the run: ${v}: ${DESC[v]}. Risk, shares and R from the new stop; adds, breakeven and the trail key off the new risk; matched controls use the same rule. Judged against the PHASE3-PREREG promotion bar. Tries: ${E13_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration E13 ${v} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}
