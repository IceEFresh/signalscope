/**
 * 23y Exploration E14: a wider initial stop on the BUTN-long base (docs/WORKFLOW.md 23y; Chris, 2026-12-14).
 * On inside days E13's 1.2 ATR stop gave a positive paired difference in every period; on the BUTN-long base,
 * which is positive, a wider stop could matter. Exploration only: exit B is unchanged until E14 passes the
 * promotion bar. Two tries, logged before the run, each paired by trade against the default stop.
 *
 * Base: the E3 base (`e3Base`, built by `e3SymbolTrades`: BUTN long, earnings ≤ 5 excluded, size 1.0).
 * - E14a: stop at entry − 1.2 × ATR14(D) (E13a's rule).
 * - E14b: the default stop (D's low − fudge) moved 0.5 × ATR14(D) further away (F2's distance). Unlike F2, the
 *   3R trail trigger keys off the new, wider risk, as adds and breakeven do (23y spec).
 * Matched controls use the same rule on their own bar. Long only.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { atrSeries, isHeadline } from "./stp-sim";
import type { FunnelTrade, Population, StopRule } from "./funnel-sim";
import { promotionBar, windowMonths, type E1Cuts } from "./explore-e1";
import { e13Pairs, e13RunRow, e13Scored, e13StopRule } from "./explore-e13";
import { STOP05_ATR } from "./forward-sim";

export const E14_VARIANTS = ["E14a", "E14b"] as const;
export type E14Variant = (typeof E14_VARIANTS)[number];
export const E14_TRIES = E14_VARIANTS.length;
export const E14_BASE: Population = "e14_exitB";
export const E14_POP: Record<E14Variant, Population> = { E14a: "e14_E14a", E14b: "e14_E14b" };
export const E14_RUNS: ReadonlyArray<[Population, E14Variant | null]> = [[E14_BASE, null], ...E14_VARIANTS.map((v) => [E14_POP[v], v] as [Population, E14Variant])];

const DESC: Record<E14Variant, string> = {
  E14a: "initial stop at entry − 1.2 × ATR14(D), risk, shares and R from that stop",
  E14b: "the default stop (D's low − fudge) moved 0.5 × ATR14(D) further from the entry, risk, shares and R from that stop",
};

/** The E14 stop rule for one symbol's bars (long only). `trade` reads bars ≤ D, `control` bars ≤ k. */
export function e14StopRule(v: E14Variant, bars: readonly DailyBar[], atr: ReadonlyArray<number | null> = atrSeries(bars)): StopRule {
  if (v === "E14a") return e13StopRule("E13a", bars, atr);
  const wider = (i: number, entry: number, stop: number) => {
    const a = atr[i];
    if (a == null || !(a > 0)) return null;
    const s = stop - STOP05_ATR * a;
    return Number.isFinite(s) && s < entry ? s : null;
  };
  return {
    trade: (c) => (c.dir === 1 ? wider(c.setup.i, c.setup.entry, c.setup.stop) : null),
    control: (k, dir, entry, fudge) => (dir === 1 ? wider(k, entry, bars[k].low - fudge) : null),
  };
}

const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "–");

/** The E14 report in E13's layout (headline trades: ATR14 at D ≥ $1.50). */
export function e14Lines(all: readonly FunnelTrade[], meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string; skipped?: Record<E14Variant, number> }): string[] {
  const trades = all.filter((t) => t.arm === "stop" && isHeadline(t));
  const months = windowMonths(meta.from, meta.to);
  const pick = (p: Population) => trades.filter((t) => t.population === p);
  const base = pick(E14_BASE);
  const out: string[] = [
    `# Exploration E14: wider initial stop on BUTN longs (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23y). Exit B is unchanged until E14 passes the promotion bar. Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. The E3 base (BUTN long, 23e base screen, earnings ≤ 5 excluded, size 1.0, stop entry, exit B with the event and earnings rules), headline subset ATR14 at D ≥ $1.50 (${all.length - trades.length} trades across the three runs left out). The ${E14_TRIES} tries were logged before this run. Count of tries: ${E14_TRIES}.`,
    "",
    ...E14_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
    "",
    `Risk, shares and R use the new stop; adds, breakeven and the trail key off the new initial risk; matched controls use the same stop rule on their own bar. Trades are paired by (symbol, trigger date, direction, type) against the default. Halves split at ${meta.cuts.mid}; the newest 30% starts ${meta.cuts.heldFrom ?? "–"}. Columns are as in E13; post-stop ≥ 3R uses each run's own risk, so the paired net R is the verdict.`,
    "",
    "## Long",
    "",
    "| run | trades | net exp R | control exp R | win rate | ≥ 3R | total R | R per month | stopped ≤ 1 day | median stop (ATR14) | post-stop ≥ 3R | pairs | paired mean R | half 1 | half 2 | newest 30% | promotion bar |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  const bars: Array<[E14Variant, ReturnType<typeof promotionBar>]> = [];
  const unpaired: string[] = [];
  for (const [p, v] of E14_RUNS) {
    const ts = pick(p);
    const pairs = v ? e13Pairs(ts, base) : null;
    const bar = v ? promotionBar(e13Scored(ts), meta.cuts) : null;
    if (v && bar) {
      bars.push([v, bar]);
      unpaired.push(`${v}: ${ts.length - pairs!.length} only in ${v}, ${base.length - pairs!.length} only in the default${meta.skipped ? `, ${meta.skipped[v]} triggers skipped for an unusable stop` : ""}`);
    }
    out.push(e13RunRow(v ?? "default", ts, pairs, bar, meta.cuts, months));
  }
  out.push("", `| variant | ${bars[0][1].checks.map((c) => c.label).join(" | ")} |`, `|---|${bars[0][1].checks.map(() => "---").join("|")}|`);
  for (const [v, bar] of bars) out.push(`| ${v} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} |`);
  out.push("", `Unpaired: ${unpaired.join("; ")}.`, "");
  const reasons = [...new Set(trades.map((t) => t.reason))].sort();
  out.push("**Exit reasons (share of trades):**", "", `| run | ${reasons.join(" | ")} |`, `|---|${reasons.map(() => "---").join("|")}|`);
  for (const [p, v] of E14_RUNS) {
    const ts = pick(p);
    out.push(`| ${v ?? "default"} | ${reasons.map((r) => pct(ts.filter((t) => t.reason === r).length, ts.length)).join(" | ")} |`);
  }
  out.push("", `A PASS is a candidate for one vault run (23b), not a result. Count of tries: ${E14_TRIES}.`, "");
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row for one variant. */
export function e14ExperimentRow(v: E14Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E14 (23y), 5-year backfill, the E3 base (BUTN long, 23e base screen, earnings ≤ 5 excluded, size 1.0, exit B), paired by trade against the default stop, logged before the run: ${v}: ${DESC[v]}. Matched controls use the same stop rule. Judged against the PHASE3-PREREG promotion bar. Tries: ${E14_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration ${v} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}
