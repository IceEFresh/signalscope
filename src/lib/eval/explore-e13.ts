/**
 * 23t Exploration E13: inside-day stop placement (docs/WORKFLOW.md 23t; Chris, 2026-12-07 09:06, "Proceed").
 * On 2026-12-06 (fcb0b95, `p3k3_all`, ATR14 at D ≥ $1.50) inside longs netted −0.250R against a −0.254R control,
 * 31.9% were stopped within a day (BUTN long 16.2%), the median stop was 0.85 ATR14 (BUTN long 1.22), and 19.3%
 * of the stopped ones ran ≥ 3R from the fill within 10 sessions (BUTN long 11.0%). The question is whether the
 * stop, not the breakout, is the problem. Exploration only: the default inside-day stop is unchanged until E13
 * passes the promotion bar. Two tries, logged before the run, each paired by trade against the default.
 *
 * Base: the inside-day setups (long and short) of `p3k3_all`, with the default entry, size and exit B. The
 * inside bar is the trigger bar D; its own stop is low − fudge (shorts: high + fudge).
 * - E13a: stop at entry − 1.2 × ATR14(D) (shorts: entry + 1.2 × ATR14(D)), ATR14 as of bar D.
 * - E13b: stop at the low of the bar before the inside bar (the mother bar) − fudge (shorts: its high + fudge),
 *   with the trigger bar's fudge.
 * Risk, and so shares and R, use the new stop (a wider stop means fewer shares at the same dollar risk); adds,
 * breakeven and the trail all key off the new initial risk, as exit B does. Matched controls use the same stop
 * rule on their own bar (E13a: ATR14 of the control bar; E13b: the bar before the control bar, the control
 * bar's fudge). A stop that isn't on the losing side of the entry, or has no ATR, skips the trade (counted).
 *
 * stp-sim.ts is unchanged: only the initial stop and the risk it sets differ (funnel-sim `stopRule`).
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { atrSeries, isHeadline, type Dir } from "./stp-sim";
import { pairKey, type Candidate, type FunnelTrade, type Population, type StopRule } from "./funnel-sim";
import { promotionBar, slice, windowMonths, type E1Cuts, type Scored } from "./explore-e1";

export const E13_VARIANTS = ["E13a", "E13b"] as const;
export type E13Variant = (typeof E13_VARIANTS)[number];
export const E13_TRIES = E13_VARIANTS.length;
export const E13_BASE: Population = "e13_exitB";
export const E13_POP: Record<E13Variant, Population> = { E13a: "e13_E13a", E13b: "e13_E13b" };
export const E13_RUNS: ReadonlyArray<[Population, E13Variant | null]> = [[E13_BASE, null], ...E13_VARIANTS.map((v) => [E13_POP[v], v] as [Population, E13Variant])];
/** E13a's stop distance, in ATR14(D). */
export const E13A_ATR = 1.2;
/** The post-stop look: price reaching this many R from the fill ... */
export const POST_STOP_R = 3;
/** ... within this many sessions after the stop-out. */
export const POST_STOP_SESSIONS = 10;
/** "Stopped within a day": a stop or a gap through it, with a holding of at most this many sessions (the fill day is session 1). */
export const STOPPED_FAST_SESSIONS = 1;

const DESC: Record<E13Variant, string> = {
  E13a: "initial stop at entry − 1.2 × ATR14(D) (shorts: entry + 1.2 × ATR14(D)), risk, shares and R from that stop",
  E13b: "initial stop at the low of the bar before the inside bar (the mother bar) − fudge (shorts: its high + fudge), risk, shares and R from that stop",
};

// ── The stop rules ──────────────────────────────────────────────────────────────────────────────

const onLosingSide = (dir: Dir, entry: number, stop: number) => Number.isFinite(stop) && dir * (entry - stop) > 0;

/**
 * The E13 stop rule for one symbol's bars. `trade` is read at the trigger bar D (bars ≤ D only: ATR14 on D, or the
 * bar D − 1); `control` at the control bar k (bars ≤ k only), the same rule on that bar.
 */
export function e13StopRule(v: E13Variant, bars: readonly DailyBar[], atr: ReadonlyArray<number | null> = atrSeries(bars)): StopRule {
  if (v === "E13a") {
    const at = (i: number, dir: Dir, entry: number) => {
      const a = atr[i];
      if (a == null || !(a > 0)) return null;
      const stop = entry - dir * E13A_ATR * a;
      return onLosingSide(dir, entry, stop) ? stop : null;
    };
    return { trade: (c) => at(c.setup.i, c.dir, c.setup.entry), control: (k, dir, entry) => at(k, dir, entry) };
  }
  const mother = (i: number, dir: Dir, entry: number, fudge: number) => {
    const m = bars[i - 1];
    if (!m) return null;
    const stop = dir === 1 ? m.low - fudge : m.high + fudge;
    return onLosingSide(dir, entry, stop) ? stop : null;
  };
  return { trade: (c) => mother(c.setup.i, c.dir, c.setup.entry, c.setup.fudge), control: (k, dir, entry, fudge) => mother(k, dir, entry, fudge) };
}

/**
 * The simulateFunnelSymbol options for one run: the inside-day setups of `base` (p3k3_all: its member rule, size and
 * tags), with the default stop (v null) or an E13 stop. With v null nothing but the inside filter differs from `base`.
 */
export function e13SimOptions<O extends { member: (c: Candidate) => boolean }>(base: O, v: E13Variant | null, bars: readonly DailyBar[]) {
  const member = (c: Candidate) => c.setup.type === "inside" && base.member(c);
  return v ? { ...base, member, stopRule: e13StopRule(v, bars) } : { ...base, member };
}

// ── Post-stop look ──────────────────────────────────────────────────────────────────────────────

const STOP_REASONS = new Set(["stop", "stop_gap"]);
const isStop = (t: FunnelTrade) => STOP_REASONS.has(t.reason);

/**
 * Marks every trade of one symbol with `e13.post3R`: for a trade that was stopped (a stop or a gap through it), did a
 * later bar reach fill + 3 × risk (shorts: fill − 3 × risk) within 10 sessions after the exit bar; null when it wasn't
 * stopped or fewer than 10 bars follow the exit. Reads only bars after the exit, for the report; it never feeds a rule.
 */
export function annotatePostStop(trades: FunnelTrade[], bars: readonly DailyBar[]): void {
  const idx = new Map(bars.map((b, i) => [barDateOf(b) ?? "", i]));
  for (const t of trades) {
    const x = idx.get(t.exitDate);
    if (!isStop(t) || x == null || x + POST_STOP_SESSIONS >= bars.length || !(t.risk > 0)) {
      t.e13 = { post3R: null };
      continue;
    }
    const target = t.fill + t.dir * POST_STOP_R * t.risk;
    let hit = false;
    for (let k = x + 1; k <= x + POST_STOP_SESSIONS && !hit; k++) hit = t.dir === 1 ? bars[k].high >= target : bars[k].low <= target;
    t.e13 = { post3R: hit };
  }
}

// ── Report ──────────────────────────────────────────────────────────────────────────────────────

export const e13Scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
const sum = (xs: readonly number[]) => xs.reduce((s, v) => s + v, 0);
const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (x: number | null) => (x == null ? "–" : `${(x * 100).toFixed(1)}%`);
const share = (n: number, d: number) => (d ? n / d : null);
export function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface E13Pair {
  v: FunnelTrade;
  b: FunnelTrade;
}
/** The variant's trades that have a twin in the base (symbol, trigger date, direction, type). */
export function e13Pairs(variant: readonly FunnelTrade[], base: readonly FunnelTrade[]): E13Pair[] {
  const m = new Map(base.map((t) => [pairKey(t), t]));
  return variant.filter((t) => m.has(pairKey(t))).map((t) => ({ v: t, b: m.get(pairKey(t))! }));
}

/** Stop diagnostics of one set of trades: the three numbers behind the question. */
export interface StopStats {
  trades: number;
  /** stopped (a stop or a gap through it) with a holding of at most 1 session, of all trades */
  fastStopped: number;
  medianStopAtr: number | null;
  /** stopped trades with a known post-stop look, and how many of them reached 3R from the fill within 10 sessions */
  stopped: number;
  looked: number;
  post3R: number;
}
export function stopStats(ts: readonly FunnelTrade[]): StopStats {
  const stopped = ts.filter(isStop);
  const looked = stopped.filter((t) => t.e13?.post3R != null);
  return {
    trades: ts.length,
    fastStopped: stopped.filter((t) => t.holding <= STOPPED_FAST_SESSIONS).length,
    medianStopAtr: median(ts.map((t) => t.stopAtr).filter((x): x is number => x != null)),
    stopped: stopped.length,
    looked: looked.length,
    post3R: looked.filter((t) => t.e13!.post3R).length,
  };
}

/** One direction's table rows for a run, the base's columns (trades … promotion bar) and the three stop numbers. */
export function e13RunRow(label: string, ts: readonly FunnelTrade[], pairs: readonly E13Pair[] | null, bar: ReturnType<typeof promotionBar> | null, cuts: E1Cuts, months: number): string {
  const w = slice(e13Scored(ts));
  const total = sum(ts.map((t) => t.netR));
  const s = stopStats(ts);
  const pm = (ps: readonly E13Pair[]) => mean(ps.map((x) => x.v.netR - x.b.netR));
  const heldPairs = pairs && cuts.heldFrom ? pairs.filter((x) => x.v.scanId >= cuts.heldFrom!) : [];
  return `| ${label} | ${w.n} | ${f(w.exp)} | ${f(w.control)} | ${pct(share(ts.filter((t) => t.netR > 0).length, ts.length))} | ${pct(share(ts.filter((t) => t.netR >= 3).length, ts.length))} | ${f(total, 1)} | ${months > 0 ? f(total / months, 2) : "–"} | ${pct(share(s.fastStopped, s.trades))} | ${f(s.medianStopAtr, 2)} | ${pct(share(s.post3R, s.looked))} (${s.post3R}/${s.looked}) | ${pairs ? pairs.length : "–"} | ${pairs ? f(pm(pairs)) : "–"} | ${pairs ? f(pm(pairs.filter((x) => x.v.scanId < cuts.mid))) : "–"} | ${pairs ? f(pm(pairs.filter((x) => x.v.scanId >= cuts.mid))) : "–"} | ${pairs ? f(pm(heldPairs)) : "–"} | ${bar ? (bar.pass ? "PASS" : "fail") : "reference"} |`;
}

/** The E13 report (headline trades: ATR14 at D ≥ $1.50), long and short separately. */
export function e13Lines(all: readonly FunnelTrade[], meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string; skipped?: Record<E13Variant, number> }): string[] {
  const trades = all.filter(isHeadline);
  const months = windowMonths(meta.from, meta.to);
  const pick = (p: Population, dir: Dir) => trades.filter((t) => t.population === p && t.arm === "stop" && t.dir === dir);
  const out: string[] = [
    `# Exploration E13: inside-day stop placement (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23t). The default inside-day stop is unchanged until E13 passes the promotion bar. Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. The inside-day setups of \`p3k3_all\` (P3-0k3 triggers and v2 size, stop entry, exit B with the event and earnings rules), headline subset ATR14 at D ≥ $1.50 (${all.length - trades.length} trades in the $1.00–$1.50 split left out). The ${E13_TRIES} tries were logged before this run. Count of tries: ${E13_TRIES}.`,
    "",
    "The 2026-12-06 numbers behind it: inside longs −0.250R against a −0.254R control; 31.9% stopped within a day (BUTN long 16.2%); median stop 0.85 ATR14 (BUTN long 1.22); 19.3% of the stopped ones ran ≥ 3R from the fill within 10 sessions (BUTN long 11.0%).",
    "",
    ...E13_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
    "",
    `Risk, shares and R use the new stop; adds, breakeven and the trail key off the new initial risk, as exit B does; matched controls use the same stop rule on their own bar. Trades are paired by (symbol, trigger date, direction, type) against the default; a wider stop can change which triggers fill, size to at least 1 share or overlap an open position, so a trade can exist on one side only (the unpaired counts are listed). Halves split at ${meta.cuts.mid}; the newest 30% starts ${meta.cuts.heldFrom ?? "–"}.`,
    "",
    "Post-stop ≥ 3R uses each trade's own risk, so a wider stop puts 3R further from the fill; the paired net R is the verdict.",
    "",
    `**Columns.** *stopped ≤ 1 day*: a stop or a gap through it with a holding of at most ${STOPPED_FAST_SESSIONS} session (fill day = session 1), of all the run's trades. *median stop (ATR14)*: |entry − initial stop| over ATR14(D), median over the run's trades. *post-stop ≥ 3R*: of the stopped trades with ${POST_STOP_SESSIONS} bars after the exit, the share where a later bar reached fill ± ${POST_STOP_R} × the trade's own risk within ${POST_STOP_SESSIONS} sessions after the stop-out (R is each run's own initial risk, so it is a higher bar for a wider stop). *paired mean R*: the variant's net R minus the default's, over trades that exist in both.`,
    "",
  ];
  for (const dir of [1, -1] as const) {
    const base = pick(E13_BASE, dir);
    out.push(
      `## ${dir === 1 ? "Long" : "Short"}`,
      "",
      "| run | trades | net exp R | control exp R | win rate | ≥ 3R | total R | R per month | stopped ≤ 1 day | median stop (ATR14) | post-stop ≥ 3R | pairs | paired mean R | half 1 | half 2 | newest 30% | promotion bar |",
      "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    );
    const bars: Array<[E13Variant, ReturnType<typeof promotionBar>]> = [];
    const unpaired: string[] = [];
    for (const [p, v] of E13_RUNS) {
      const ts = pick(p, dir);
      const pairs = v ? e13Pairs(ts, base) : null;
      const bar = v ? promotionBar(e13Scored(ts), meta.cuts) : null;
      if (v && bar) {
        bars.push([v, bar]);
        unpaired.push(`${v}: ${ts.length - pairs!.length} only in ${v}, ${base.length - pairs!.length} only in the default${meta.skipped ? `, ${meta.skipped[v]} triggers skipped for an unusable stop (both directions)` : ""}`);
      }
      out.push(e13RunRow(v ?? "default", ts, pairs, bar, meta.cuts, months));
    }
    if (bars.length) {
      out.push("", `| variant | ${bars[0][1].checks.map((c) => c.label).join(" | ")} |`, `|---|${bars[0][1].checks.map(() => "---").join("|")}|`);
      for (const [v, bar] of bars) out.push(`| ${v} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} |`);
    }
    out.push("", `Unpaired: ${unpaired.join("; ")}.`, "");
    const reasons = [...new Set(trades.filter((t) => t.dir === dir).map((t) => t.reason))].sort();
    out.push("**Exit reasons (share of trades):**", "", `| run | ${reasons.join(" | ")} |`, `|---|${reasons.map(() => "---").join("|")}|`);
    for (const [p, v] of E13_RUNS) {
      const ts = pick(p, dir);
      out.push(`| ${v ?? "default"} | ${reasons.map((r) => pct(share(ts.filter((t) => t.reason === r).length, ts.length))).join(" | ")} |`);
    }
    out.push("");
  }
  out.push(`A PASS is a candidate for one vault run (23b), not a result. Count of tries: ${E13_TRIES}.`, "");
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row for one variant. */
export function e13ExperimentRow(v: E13Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E13 (23t), 5-year backfill, inside-day setups of p3k3_all, long and short reported separately, paired by trade against the default inside-day stop, logged before the run: ${v}: ${DESC[v]}. Matched controls use the same stop rule. Judged against the PHASE3-PREREG promotion bar. Tries: ${E13_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration E13 ${v} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}
