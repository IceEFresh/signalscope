/**
 * 23h Exploration E5: more adds, and holding capped trades through events (docs/WORKFLOW.md 23h;
 * PHASE3-PREREG "Research protocol"). Exploration on the 5-year backfill; each variant gets a row in
 * scripts/backtesting-experiments.md before the run. Paired by trade against exit B on `p3k3_all`.
 * - E5a: up to 5 adds (+2, +4, +6, +8, +10 ATR), each 50% of the initial shares, the same breakeven
 *   at weighted cost and trail rules.
 * - E5b: once a trade has 3 adds and its stop is at or beyond breakeven, the in-hours event rule and
 *   the earnings exit don't apply; the trail still does.
 * - E5c: both.
 */
import type { ExitExtras, ExitReason } from "./stp-sim";
import { isHeadline } from "./stp-sim";
import { pairKey, type FunnelTrade, type Population } from "./funnel-sim";
import { promotionBar, slice, windowMonths, type E1Cuts, type Scored } from "./explore-e1";

export const E5_VARIANTS = ["E5a", "E5b", "E5c"] as const;
export type E5Variant = (typeof E5_VARIANTS)[number];
export const E5_TRIES = E5_VARIANTS.length;
export const E5_BASE: Population = "e5_exitB";
export const E5_POP: Record<E5Variant, Population> = { E5a: "e5_E5a", E5b: "e5_E5b", E5c: "e5_E5c" };
export const E5_RUNS: ReadonlyArray<[Population, E5Variant | null]> = [[E5_BASE, null], ...E5_VARIANTS.map((v) => [E5_POP[v], v] as [Population, E5Variant])];
export const E5_MAX_ADDS = 5;

const DESC: Record<E5Variant, string> = {
  E5a: "up to 5 adds (+2, +4, +6, +8, +10 ATR), each 50% of the initial shares, the same breakeven-at-weighted-cost and trail rules",
  E5b: "once a trade has 3 adds and its stop is at or beyond breakeven, the in-hours event rule and the earnings exit don't apply (out-of-hours events keep their rule; the trail still applies)",
  E5c: "E5a and E5b together",
};

type E5Extras = Pick<ExitExtras, "maxAdds" | "addFromInitial" | "holdThroughEvents" | "outOfHoursBefore">;

/** The exit extras for a variant; `outOfHoursBefore` is the symbol's bar indices before an out-of-hours event. */
export function e5Extras(v: E5Variant, outOfHoursBefore: ReadonlySet<number>): E5Extras {
  const adds: E5Extras = { maxAdds: E5_MAX_ADDS, addFromInitial: true };
  const hold: E5Extras = { holdThroughEvents: true, outOfHoursBefore };
  return v === "E5a" ? adds : v === "E5b" ? hold : { ...adds, ...hold };
}

/** Exit B as run (null) or a variant, on the trade and its matched controls. */
export function e5SimOptions<O extends object>(base: O, v: E5Variant | null, outOfHoursBefore: ReadonlySet<number>) {
  if (!v) return base;
  const x = e5Extras(v, outOfHoursBefore);
  return { ...base, exit: () => x, controlExit: x };
}

const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
const sum = (xs: readonly number[]) => xs.reduce((s, v) => s + v, 0);
const quant = (xs: readonly number[], q: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 1e-9))];
};
const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (x: number | null) => (x == null ? "–" : `${(x * 100).toFixed(1)}%`);

/** Paired differences (variant − exit B) on the same trade (symbol, trigger date, direction, type). */
export function e5Pairs(variant: readonly FunnelTrade[], base: readonly FunnelTrade[]): Array<{ scanId: string; diff: number }> {
  const b = new Map(base.map((t) => [pairKey(t), t]));
  return variant.filter((t) => b.has(pairKey(t))).map((t) => ({ scanId: t.scanId, diff: t.netR - b.get(pairKey(t))!.netR }));
}

/** Peak position: shares at the peak ÷ initial shares, and the peak dollar cost ÷ the initial risk dollars. */
export function peakSize(t: Pick<FunnelTrade, "sharesAtExit" | "shares" | "peakCost" | "baseRisk">): { shares: number | null; dollars: number | null } {
  return {
    shares: t.shares > 0 ? t.sharesAtExit / t.shares : null,
    dollars: t.peakCost != null && t.baseRisk > 0 ? t.peakCost / t.baseRisk : null,
  };
}

/** The E5 report (headline trades: ATR14 at D ≥ $1.50). */
export function e5Lines(all: readonly FunnelTrade[], meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string }): string[] {
  const trades = all.filter(isHeadline);
  const months = windowMonths(meta.from, meta.to);
  const pick = (p: Population) => trades.filter((t) => t.population === p && t.arm === "stop");
  const base = pick(E5_BASE);
  const out: string[] = [
    `# Exploration E5: more adds, and holding capped trades through events (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23h). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Every \`p3k3_all\` trade (P3-0k3 triggers and v2 size, stop entry, exit B with the event and earnings rules), headline subset ATR14 at D ≥ $1.50 (${all.length - trades.length} trades in the $1.00–$1.50 split left out). The ${E5_TRIES} variants were logged before this run. Count of tries: ${E5_TRIES}.`,
    "",
    ...E5_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
    "",
    `Paired by trade against exit B (symbol, trigger date, direction, type). Matched controls use the same variant. Halves split at ${meta.cuts.mid}; the newest 30% starts ${meta.cuts.heldFrom ?? "–"}.`,
    "",
    "| run | trades | net exp R | control exp R | pairs | paired mean R | half 1 | half 2 | newest 30% | total R | R per month | promotion bar |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  const bars: Array<[E5Variant, ReturnType<typeof promotionBar>]> = [];
  for (const [p, v] of E5_RUNS) {
    const ts = pick(p);
    const w = slice(scored(ts));
    const total = sum(ts.map((t) => t.netR));
    const pairs = v ? e5Pairs(ts, base) : [];
    const pm = (ps: typeof pairs) => mean(ps.map((x) => x.diff));
    const bar = promotionBar(scored(ts), meta.cuts);
    if (v) bars.push([v, bar]);
    out.push(
      `| ${v ?? "exit B"} | ${w.n} | ${f(w.exp)} | ${f(w.control)} | ${v ? pairs.length : "–"} | ${v ? f(pm(pairs)) : "–"} | ${v ? f(pm(pairs.filter((x) => x.scanId < meta.cuts.mid))) : "–"} | ${v ? f(pm(pairs.filter((x) => x.scanId >= meta.cuts.mid))) : "–"} | ${v ? f(pm(meta.cuts.heldFrom ? pairs.filter((x) => x.scanId >= meta.cuts.heldFrom!) : [])) : "–"} | ${f(total, 1)} | ${months > 0 ? f(total / months, 2) : "–"} | ${v ? (bar.pass ? "PASS" : "fail") : "reference"} |`,
    );
  }
  out.push("", `| variant | ${bars[0][1].checks.map((c) => c.label).join(" | ")} |`, `|---|${bars[0][1].checks.map(() => "---").join("|")}|`);
  for (const [v, bar] of bars) out.push(`| ${v} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} |`);

  out.push("", "**Adds filled (share of trades):**", "", `| run | ${Array.from({ length: E5_MAX_ADDS + 1 }, (_, k) => `${k} adds`).join(" | ")} |`, `|---|${Array.from({ length: E5_MAX_ADDS + 1 }, () => "---").join("|")}|`);
  for (const [p, v] of E5_RUNS) {
    const ts = pick(p);
    out.push(`| ${v ?? "exit B"} | ${Array.from({ length: E5_MAX_ADDS + 1 }, (_, k) => `${ts.filter((t) => t.adds === k).length} (${pct(ts.length ? ts.filter((t) => t.adds === k).length / ts.length : null)})`).join(" | ")} |`);
  }

  const reasons = [...new Set(trades.map((t) => t.reason))].sort() as ExitReason[];
  out.push("", "**Exit reasons (share of trades):**", "", `| run | ${reasons.join(" | ")} |`, `|---|${reasons.map(() => "---").join("|")}|`);
  for (const [p, v] of E5_RUNS) {
    const ts = pick(p);
    out.push(`| ${v ?? "exit B"} | ${reasons.map((r) => pct(ts.length ? ts.filter((t) => t.reason === r).length / ts.length : null)).join(" | ")} |`);
  }

  out.push("", "**Peak position** (shares ÷ initial shares; dollar cost ÷ initial risk dollars):", "", "| run | median × shares | 90th × shares | max × shares | median × risk $ | 90th × risk $ | max × risk $ |", "|---|---|---|---|---|---|---|");
  for (const [p, v] of E5_RUNS) {
    const ps = pick(p).map(peakSize);
    const sh = ps.map((x) => x.shares).filter((x): x is number => x != null);
    const dl = ps.map((x) => x.dollars).filter((x): x is number => x != null);
    out.push(`| ${v ?? "exit B"} | ${f(quant(sh, 0.5), 2)} | ${f(quant(sh, 0.9), 2)} | ${f(sh.length ? Math.max(...sh) : null, 2)} | ${f(quant(dl, 0.5), 1)} | ${f(quant(dl, 0.9), 1)} | ${f(dl.length ? Math.max(...dl) : null, 1)} |`);
  }
  out.push("", `A PASS is a candidate for one vault run (23b), not a result. Count of tries: ${E5_TRIES}.`, "");
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row for one variant. */
export function e5ExperimentRow(v: E5Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E5 (23h), 5-year backfill, p3k3_all paired by trade against exit B, logged before the run: ${v}: ${DESC[v]}. Judged against the PHASE3-PREREG promotion bar. Tries: ${E5_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration E5 ${v} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}
