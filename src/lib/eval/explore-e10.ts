/**
 * 23p Exploration E10: measuring the macro event rule (docs/WORKFLOW.md 23p). Exit B's default is
 * breakeven at ≥ 1 ATR profit before macro events (Chris, 2026-12-01 17:54; a scope decision:
 * experiment-log row 29). Three tries, logged before the run: `p3k3_all` under that rule, paired by
 * trade against (a) the old P3-0j rule (bar stop at ≥ 2R, breakeven at ≥ 1 ATR), (b) no event rule
 * and (c) breakeven on any profit.
 * Descriptive trend-change study: does SPY's weekly trend state flip within 5 / 20 sessions of a macro
 * event more often than after other sessions, and for each trade the old rule event-stopped, did the
 * stock's HTF state turn or its move end within 10 sessions, and how far did it run?
 */
import type { EventRule } from "./stp-sim";
import { isHeadline } from "./stp-sim";
import { pairKey, type FunnelTrade, type Population } from "./funnel-sim";
import { windowMonths, type E1Cuts } from "./explore-e1";

export const E10_RUNS: ReadonlyArray<[Population, EventRule]> = [
  ["e10_be1atr", "be1atr"],
  ["e10_v1", "v1"],
  ["e10_off", "off"],
  ["e10_beany", "beany"],
];
export const E10_TRIES = 3;
const LABEL: Record<EventRule, string> = { be1atr: "breakeven at ≥ 1 ATR (the new exit B)", v1: "(a) the old P3-0j rule", off: "(b) no event rule", beany: "(c) breakeven on any profit" };

/** Exit B with the given event rule on the trade and its matched controls. */
export function e10SimOptions<O extends object>(base: O, rule: EventRule) {
  return { ...base, exit: () => ({ eventRule: rule }), controlExit: { eventRule: rule } };
}

/** SPY's weekly trend state (htfStateSeries) flipped within n sessions of session t: some state in t..t+n−1 differs from the state at t − 1. */
export function htfFlippedWithin(states: ReadonlyArray<1 | -1 | 0 | null>, t: number, n: number): boolean | null {
  const before = states[t - 1];
  if (t < 1 || before == null || t + n - 1 >= states.length) return null;
  for (let k = t; k < t + n; k++) if (states[k] != null && states[k] !== before) return true;
  return false;
}

export interface FlipCount {
  n: number;
  flipped5: number;
  flipped20: number;
}
export type FlipTable = Record<string, FlipCount>;
export const newFlipTable = (): FlipTable => ({});

/** Adds every in-window SPY session to its class: the event type(s) on that date, or "no event". */
export function addSpyFlips(table: FlipTable, states: ReadonlyArray<1 | -1 | 0 | null>, dates: readonly string[], inWindow: (d: string) => boolean, eventsOn: ReadonlyMap<string, readonly string[]>): void {
  for (let t = 1; t < dates.length; t++) {
    if (!inWindow(dates[t])) continue;
    const f5 = htfFlippedWithin(states, t, 5);
    const f20 = htfFlippedWithin(states, t, 20);
    if (f5 == null || f20 == null) continue;
    const kinds = eventsOn.get(dates[t]) ?? [];
    for (const k of kinds.length ? ["any event", ...new Set(kinds)] : ["no event"]) {
      const c = (table[k] ??= { n: 0, flipped5: 0, flipped20: 0 });
      c.n++;
      if (f5) c.flipped5++;
      if (f20) c.flipped20++;
    }
  }
}

/** After an old-rule event stop: did the stock's HTF state leave the trade's direction, or its move end, within 10 sessions, and how far did it run? */
export interface EventStopFollow {
  htfLeft: boolean | null;
  moveEnded: boolean | null;
  mxEnd: boolean | null;
  runR: number | null;
}

export function eventStopFollow(args: {
  states: ReadonlyArray<1 | -1 | 0 | null>;
  activeAt: ReadonlyArray<{ endBar: number | null; endType: string | null } | null>;
  exitIndex: number;
  dir: 1 | -1;
  runR: number | null;
  sessions?: number;
}): EventStopFollow {
  const n = args.sessions ?? 10;
  const x = args.exitIndex;
  const end = Math.min(args.states.length - 1, x + n);
  let htfLeft: boolean | null = null;
  if (x + n < args.states.length) {
    htfLeft = false;
    for (let k = x + 1; k <= end; k++) if (args.states[k] != null && args.states[k] !== args.dir) htfLeft = true;
  }
  const m = args.activeAt[x];
  const moveEnded = m == null ? null : m.endBar != null && m.endBar > x && m.endBar <= x + n;
  return { htfLeft, moveEnded, mxEnd: m == null ? null : moveEnded === true && m.endType === "mx_break", runR: args.runR };
}

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
const sum = (xs: readonly number[]) => xs.reduce((s, v) => s + v, 0);
const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (x: number | null) => (x == null ? "–" : `${(x * 100).toFixed(1)}%`);
const share = (xs: ReadonlyArray<boolean | null>) => {
  const k = xs.filter((x): x is boolean => x != null);
  return k.length ? k.filter(Boolean).length / k.length : null;
};

/** The E10 report (headline trades: ATR14 at D ≥ $1.50). */
export function e10Lines(all: readonly FunnelTrade[], follows: readonly EventStopFollow[], flips: FlipTable, meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string }): string[] {
  const trades = all.filter(isHeadline);
  const pick = (p: Population) => trades.filter((t) => t.population === p && t.arm === "stop");
  const months = windowMonths(meta.from, meta.to);
  const base = pick("e10_be1atr");
  const out: string[] = [
    `# Exploration E10: macro event rule (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23p). Exit B's default is breakeven at ≥ 1 ATR profit before macro events, a scope decision (experiment-log row 29); this measures it. Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Every \`p3k3_all\` trade, stop entry, exit B, the p3k3 v2 size, headline ATR14 at D ≥ $1.50. Paired by trade (symbol, trigger date, direction, type) against (a), (b) and (c), each logged before this run. Count of tries: ${E10_TRIES}. Matched controls use the same rule.`,
    "",
    "| run | trades | net exp R | control exp R | total R | R per month | paired mean, default − run | half 1 | half 2 | newest 30% |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  const baseMap = new Map(base.map((t) => [pairKey(t), t]));
  for (const [p, rule] of E10_RUNS) {
    const ts = pick(p);
    const withC = ts.filter((t) => t.controlNetR != null);
    const total = sum(ts.map((t) => t.netR));
    const pairs = rule === "be1atr" ? [] : ts.filter((t) => baseMap.has(pairKey(t))).map((t) => ({ scanId: t.scanId, diff: baseMap.get(pairKey(t))!.netR - t.netR }));
    const pm = (ps: typeof pairs) => mean(ps.map((x) => x.diff));
    out.push(
      `| ${LABEL[rule]} | ${ts.length} | ${f(mean(ts.map((t) => t.netR)))} | ${f(mean(withC.map((t) => t.controlNetR!)))} | ${f(total, 1)} | ${months > 0 ? f(total / months, 2) : "–"} | ${rule === "be1atr" ? "–" : `${f(pm(pairs))} (${pairs.length})`} | ${rule === "be1atr" ? "–" : f(pm(pairs.filter((x) => x.scanId < meta.cuts.mid)))} | ${rule === "be1atr" ? "–" : f(pm(pairs.filter((x) => x.scanId >= meta.cuts.mid)))} | ${rule === "be1atr" ? "–" : f(pm(meta.cuts.heldFrom ? pairs.filter((x) => x.scanId >= meta.cuts.heldFrom!) : []))} |`,
    );
  }
  const reasons = [...new Set(trades.map((t) => t.reason))].sort();
  out.push("", "**Exit reasons (share of trades):**", "", `| run | ${reasons.join(" | ")} |`, `|---|${reasons.map(() => "---").join("|")}|`);
  for (const [p, rule] of E10_RUNS) {
    const ts = pick(p);
    out.push(`| ${LABEL[rule]} | ${reasons.map((r) => pct(ts.length ? ts.filter((t) => t.reason === r).length / ts.length : null)).join(" | ")} |`);
  }
  const atWork = (label: string, ts: readonly FunnelTrade[]) => {
    const moved = ts.filter((t) => (t.eventTiers ?? []).includes("event_be"));
    const stopped = moved.filter((t) => t.reason === "event_stop");
    return `**${label} at work:** ${moved.length} of ${ts.length} trades (${pct(ts.length ? moved.length / ts.length : null)}) were moved to breakeven before an event; ${stopped.length} of those (${pct(moved.length ? stopped.length / moved.length : null)}) were then stopped at breakeven (net exp ${f(mean(stopped.map((t) => t.netR)))}R).`;
  };
  out.push(
    "",
    atWork("Breakeven at ≥ 1 ATR (exit B)", base),
    "",
    atWork("(c) Breakeven on any profit", pick("e10_beany")),
    "",
    "## Do events change the trend? (descriptive)",
    "",
    "**SPY's weekly trend state (22u: close vs a rising 20-week SMA plus the monthly / rolling opens) after each session**, by what was released that day. A flip is any later state that differs from the state at the close before.",
    "",
    "| session | sessions | flipped within 5 | flipped within 20 |",
    "|---|---|---|---|",
  );
  const order = ["no event", "any event", "FOMC", "CPI", "NFP", "PPI", ...Object.keys(flips).filter((k) => !["no event", "any event", "FOMC", "CPI", "NFP", "PPI"].includes(k))];
  for (const k of order) {
    const c = flips[k];
    if (!c) continue;
    out.push(`| ${k} | ${c.n} | ${pct(c.n ? c.flipped5 / c.n : null)} | ${pct(c.n ? c.flipped20 / c.n : null)} |`);
  }
  const runs = follows.map((x) => x.runR).filter((x): x is number => x != null).sort((a, b) => a - b);
  const med = runs.length ? (runs.length % 2 ? runs[(runs.length - 1) / 2] : (runs[runs.length / 2 - 1] + runs[runs.length / 2]) / 2) : null;
  out.push(
    "",
    `**Trades the old rule event-stopped** (${follows.length}, all ATR bands): within 10 sessions of the exit, the stock's HTF state left the trade's direction in ${pct(share(follows.map((x) => x.htfLeft)))}; the move active at the exit ended in ${pct(share(follows.map((x) => x.moveEnded)))} (on an mX / pmX break in ${pct(share(follows.map((x) => x.mxEnd)))}). Best excursion from the fill over those 10 sessions: median ${f(med, 2)}R; ≥ 1R in ${pct(runs.length ? runs.filter((x) => x >= 1).length / runs.length : null)}, ≥ 3R in ${pct(runs.length ? runs.filter((x) => x >= 3).length / runs.length : null)}.`,
    "",
    "Hindsight measurements; none feeds a rule.",
    "",
  );
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row for one try ((a) v1, (b) off, (c) beany). */
export function e10ExperimentRow(rule: "v1" | "off" | "beany", meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E10 (23p), 5-year backfill, logged before the run: p3k3_all under exit B with its macro event rule (breakeven at ≥ 1 ATR14 profit, no bar stop), paired by trade against ${LABEL[rule]}. Reports the paired mean, total R, the exit-reason mix and how often the breakeven rules moved a trade to breakeven and stopped it there; plus a descriptive trend-change study. Tries: ${E10_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration E10 be1atr vs ${rule} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}
