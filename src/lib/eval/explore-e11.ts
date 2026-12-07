/**
 * 23q Exploration E11: market and sector reversal protection (docs/WORKFLOW.md 23q; Chris, 2026-12-01
 * 16:31 "if the market or sector hits a reversal signal - BRUTN, exhaustion candle, distribution, we
 * should set a bar stop, esp if we're more than 1 atr from the pmX. Do this for trades between 1 ATR and
 * 3R", and 16:41 "protect 'small' profits if the market/sector are rolling over or pausing").
 * Exploration only: exit B is unchanged until E11 passes the promotion bar. Four tries, logged before
 * the run, each paired by trade against exit B on `p3k3_all`.
 *
 * Eligible trades (stp-sim ReversalRule): at the close of session j, open profit between +1 ATR14(j)
 * and +3R, and 3R not yet touched (not trailing). On a signal the stop moves to the bar stop (low of j −
 * fudge, long), live from j + 1, never loosening.
 *
 * Signals, on SPY, QQQ, the stock's sector ETF and its industry ETF, each from that series' bars ≤ j
 * (the series' session with the stock's date at j; no bar that day → no signal):
 * - BRUTN: STP-SIGNALS v2058 (`uturnAt`, the rolling 5 / 20 opens trend 3 bars back);
 * - exhaustion candle: `moves.ts` `exhaustionAt` (22u) on a move in the trade's direction, i.e. a
 *   buying climax against a long (the same call that ends a long move in the detector);
 * - distribution: `wyckoff.ts` `wyckoffSeries` with a distribution range at j (pivots k = 2, those
 *   confirmed before j).
 * Shorts mirror: BUTN, a selling climax (`exhaustionAt` dir −1) and accumulation. The report names the
 * kinds by their long-side names ("brutn", "exhaustion", "distribution") for both directions.
 *
 * Variants: E11a market (SPY or QQQ); E11b sector or industry; E11c either; E11d E11c only when the
 * close is more than 1 ATR beyond the 10 SMA (the pmX distance).
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { uturnAt } from "@/lib/harvester/universe/stp";
import { zigzag, type Pivot } from "@/lib/harvester/universe/swings";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { atrSeries, isHeadline, type ReversalRule } from "./stp-sim";
import { exhaustionAt } from "./moves";
import { wyckoffSeries } from "./wyckoff";
import { LEVEL_SWING_K } from "./funnel";
import { pairKey, type FunnelTrade, type Population } from "./funnel-sim";
import { promotionBar, slice, windowMonths, type E1Cuts, type Scored } from "./explore-e1";

export const E11_VARIANTS = ["E11a", "E11b", "E11c", "E11d"] as const;
export type E11Variant = (typeof E11_VARIANTS)[number];
export const E11_TRIES = E11_VARIANTS.length;
export const E11_BASE: Population = "e11_exitB";
export const E11_POP: Record<E11Variant, Population> = { E11a: "e11_E11a", E11b: "e11_E11b", E11c: "e11_E11c", E11d: "e11_E11d" };
export const E11_RUNS: ReadonlyArray<[Population, E11Variant | null]> = [[E11_BASE, null], ...E11_VARIANTS.map((v) => [E11_POP[v], v] as [Population, E11Variant])];

export type E11Scope = "mkt" | "sec" | "ind";
export const E11_SCOPES: readonly E11Scope[] = ["mkt", "sec", "ind"];
export type E11Kind = "brutn" | "exhaustion" | "distribution";
export const E11_KINDS: readonly E11Kind[] = ["brutn", "exhaustion", "distribution"];
/** The market series E11a reads. */
export const E11_MARKET = ["SPY", "QQQ"] as const;

const SCOPES: Record<E11Variant, readonly E11Scope[]> = { E11a: ["mkt"], E11b: ["sec", "ind"], E11c: E11_SCOPES, E11d: E11_SCOPES };

const DESC: Record<E11Variant, string> = {
  E11a: "a market reversal signal (SPY or QQQ: BRUTN, exhaustion candle or distribution against the trade) at the close of j, on a trade between +1 ATR14 and +3R that hasn't touched 3R, moves the stop to the bar stop (low of j − fudge; shorts mirrored), live from j + 1, never loosening",
  E11b: "as E11a, on a sector or industry ETF signal (the stock's sector ETF and industry ETF)",
  E11c: "as E11a, on a market, sector or industry signal",
  E11d: "E11c, only when the close is more than 1 ATR14 beyond the 10 SMA (the pmX distance)",
};

/** Reversal kinds against a long (`long`) and against a short (`short`) at every bar of one series. */
export interface ReversalKinds {
  long: E11Kind[][];
  short: E11Kind[][];
}

/**
 * The reversal kinds at every bar of a series, each from bars ≤ that bar: BRUTN / BUTN (uturnAt),
 * exhaustion (exhaustionAt in the trade's direction), distribution / accumulation (wyckoffSeries; its
 * pivots are only those confirmed before the bar). zigzag and Wilder ATR stream forward, so a whole-series
 * pass gives the same value at j as a pass over bars ≤ j.
 */
export function reversalKinds(bars: readonly DailyBar[], atr: ReadonlyArray<number | null> = atrSeries(bars), pivots: readonly Pivot[] = zigzag(bars, LEVEL_SWING_K, atr)): ReversalKinds {
  const closes = bars.map((b) => b.close);
  const wyk = wyckoffSeries(bars, atr, pivots);
  const long: E11Kind[][] = [];
  const short: E11Kind[][] = [];
  for (let t = 0; t < bars.length; t++) {
    const u = uturnAt(bars, t);
    const l: E11Kind[] = [];
    const s: E11Kind[] = [];
    if (u === -1) l.push("brutn");
    if (u === 1) s.push("brutn");
    if (exhaustionAt(bars, closes, atr, t, 1)) l.push("exhaustion");
    if (exhaustionAt(bars, closes, atr, t, -1)) s.push("exhaustion");
    if (wyk[t].dist) l.push("distribution");
    if (wyk[t].acc) s.push("distribution");
    long.push(l);
    short.push(s);
  }
  return { long, short };
}

/** One context series' kinds by date. */
export interface DatedKinds {
  long: Map<string, E11Kind[]>;
  short: Map<string, E11Kind[]>;
}

export function datedKinds(bars: readonly DailyBar[], k: ReversalKinds = reversalKinds(bars)): DatedKinds {
  const long = new Map<string, E11Kind[]>();
  const short = new Map<string, E11Kind[]>();
  bars.forEach((b, t) => {
    const d = barDateOf(b);
    if (!d) return;
    if (k.long[t].length) long.set(d, k.long[t]);
    if (k.short[t].length) short.set(d, k.short[t]);
  });
  return { long, short };
}

/** Context series for one stock: SPY and QQQ (market), its sector ETF and its industry ETF; null where missing. */
export type E11Context = ReadonlyArray<readonly [E11Scope, DatedKinds | null]>;

/**
 * The signal function for one stock and a set of scopes: at bar j, every `scope:kind` firing on that
 * date against `dir`, deduplicated, in scope then kind order. null when none.
 */
export function e11Signals(stockDates: readonly string[], ctx: E11Context, scopes: readonly E11Scope[]): ReversalRule["signals"] {
  const on = ctx.filter(([s, k]) => k != null && scopes.includes(s)) as ReadonlyArray<readonly [E11Scope, DatedKinds]>;
  return (j, dir) => {
    const d = stockDates[j];
    if (!d) return null;
    const out: string[] = [];
    for (const [scope, k] of on)
      for (const kind of (dir === 1 ? k.long : k.short).get(d) ?? []) {
        const label = `${scope}:${kind}`;
        if (!out.includes(label)) out.push(label);
      }
    return out.length ? out : null;
  };
}

/** The exit extras for a variant on one stock. */
export function e11Rule(v: E11Variant, stockDates: readonly string[], ctx: E11Context): ReversalRule {
  return { signals: e11Signals(stockDates, ctx, SCOPES[v]), ...(v === "E11d" ? { pmxAtr: true } : {}) };
}

/** Exit B as run (null) or a variant, on the trade and its matched controls. */
export function e11SimOptions<O extends object>(base: O, v: E11Variant | null, stockDates: readonly string[], ctx: E11Context) {
  if (!v) return base;
  const x = { reversal: e11Rule(v, stockDates, ctx) };
  return { ...base, exit: () => x, controlExit: x };
}

// ── Report ──────────────────────────────────────────────────────────────────────────────────────

const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
const sum = (xs: readonly number[]) => xs.reduce((s, v) => s + v, 0);
const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (x: number | null) => (x == null ? "–" : `${(x * 100).toFixed(1)}%`);
const share = (n: number, d: number) => (d ? n / d : null);

/** A variant's trade paired with exit B's trade on the same setup (symbol, trigger date, direction, type). */
export interface E11Pair {
  v: FunnelTrade;
  b: FunnelTrade;
}

export function e11Pairs(variant: readonly FunnelTrade[], base: readonly FunnelTrade[]): E11Pair[] {
  const m = new Map(base.map((t) => [pairKey(t), t]));
  return variant.filter((t) => m.has(pairKey(t))).map((t) => ({ v: t, b: m.get(pairKey(t))! }));
}

/** What the E11 stops did, against exit B on the same trades: the tail given up and the R saved. */
export interface StoppedSummary {
  stopped: number;
  paired: number;
  meanV: number | null;
  meanB: number | null;
  /** Exit B's twin touched 3R (the trade would have gone on to trail). */
  bReached3R: number;
  /** Σ (exit B − E11) over twins that reached 3R. */
  rGivenUp: number;
  /** Exit B's twin ended below the E11 exit. */
  reversed: number;
  /** Σ (E11 − exit B) over those. */
  rSaved: number;
  net: number;
}

export function stoppedSummary(pairs: readonly E11Pair[], stoppedCount: number): StoppedSummary {
  const up = pairs.filter((p) => p.b.reached3R);
  const rev = pairs.filter((p) => p.b.netR < p.v.netR);
  return {
    stopped: stoppedCount,
    paired: pairs.length,
    meanV: mean(pairs.map((p) => p.v.netR)),
    meanB: mean(pairs.map((p) => p.b.netR)),
    bReached3R: up.length,
    rGivenUp: sum(up.map((p) => p.b.netR - p.v.netR)),
    reversed: rev.length,
    rSaved: sum(rev.map((p) => p.v.netR - p.b.netR)),
    net: sum(pairs.map((p) => p.v.netR - p.b.netR)),
  };
}

const isStopped = (t: FunnelTrade) => t.reason === "reversal_stop";

/** The E11 report (headline trades: ATR14 at D ≥ $1.50). */
export function e11Lines(all: readonly FunnelTrade[], meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string; coverage?: string }): string[] {
  const trades = all.filter(isHeadline);
  const months = windowMonths(meta.from, meta.to);
  const pick = (p: Population) => trades.filter((t) => t.population === p && t.arm === "stop");
  const base = pick(E11_BASE);
  const out: string[] = [
    `# Exploration E11: market and sector reversal protection (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23q). Exit B is unchanged until E11 passes the promotion bar. Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Every \`p3k3_all\` trade (P3-0k3 triggers and v2 size, stop entry, exit B with the event and earnings rules), headline subset ATR14 at D ≥ $1.50 (${all.length - trades.length} trades in the $1.00–$1.50 split left out). The ${E11_TRIES} variants were logged before this run. Count of tries: ${E11_TRIES}.`,
    "",
    "Eligible: at the close of session j, open profit between +1 ATR14(j) and +3R, and 3R not touched yet. On a signal the stop moves to the bar stop (low of j − fudge, long), live from j + 1, never loosening. Signals come from SPY, QQQ, the stock's sector ETF and its industry ETF on the same session, from bars up to j: BRUTN (v2058, rolling 5 / 20 opens), an exhaustion candle (22u `exhaustionAt`, a climax in the trade's direction) and a Wyckoff distribution range. Shorts mirror them (BUTN, selling climax, accumulation) under the same names.",
    "",
    ...E11_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
    "",
    ...(meta.coverage ? [meta.coverage, ""] : []),
    `Paired by trade against exit B (symbol, trigger date, direction, type). Matched controls use the same variant. Halves split at ${meta.cuts.mid}; the newest 30% starts ${meta.cuts.heldFrom ?? "–"}.`,
    "",
    "| run | trades | net exp R | control exp R | win rate | ≥ 3R | total R | R per month | pairs | paired mean R | half 1 | half 2 | newest 30% | promotion bar |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  const bars: Array<[E11Variant, ReturnType<typeof promotionBar>]> = [];
  const pairsOf = new Map<E11Variant, E11Pair[]>();
  for (const [p, v] of E11_RUNS) {
    const ts = pick(p);
    const w = slice(scored(ts));
    const total = sum(ts.map((t) => t.netR));
    const pairs = v ? e11Pairs(ts, base) : [];
    if (v) pairsOf.set(v, pairs);
    const pm = (ps: readonly E11Pair[]) => mean(ps.map((x) => x.v.netR - x.b.netR));
    const bar = promotionBar(scored(ts), meta.cuts);
    if (v) bars.push([v, bar]);
    out.push(
      `| ${v ?? "exit B"} | ${w.n} | ${f(w.exp)} | ${f(w.control)} | ${pct(share(ts.filter((t) => t.netR > 0).length, ts.length))} | ${pct(share(ts.filter((t) => t.netR >= 3).length, ts.length))} | ${f(total, 1)} | ${months > 0 ? f(total / months, 2) : "–"} | ${v ? pairs.length : "–"} | ${v ? f(pm(pairs)) : "–"} | ${v ? f(pm(pairs.filter((x) => x.v.scanId < meta.cuts.mid))) : "–"} | ${v ? f(pm(pairs.filter((x) => x.v.scanId >= meta.cuts.mid))) : "–"} | ${v ? f(pm(meta.cuts.heldFrom ? pairs.filter((x) => x.v.scanId >= meta.cuts.heldFrom!) : [])) : "–"} | ${v ? (bar.pass ? "PASS" : "fail") : "reference"} |`,
    );
  }
  if (bars.length) {
    out.push("", `| variant | ${bars[0][1].checks.map((c) => c.label).join(" | ")} |`, `|---|${bars[0][1].checks.map(() => "---").join("|")}|`);
    for (const [v, bar] of bars) out.push(`| ${v} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} |`);
  }

  out.push(
    "",
    "## The trades E11 stopped, against exit B",
    "",
    "Every trade whose exit was the E11 bar stop (`reversal_stop`), paired with exit B's trade on the same setup. **Tail given up:** exit B's trade touched 3R; R given up is Σ (exit B − E11) over those. **Reversed:** exit B's trade ended below the E11 exit; R saved is Σ (E11 − exit B) over those. Net is Σ (E11 − exit B) over every pair.",
    "",
    "| variant | stopped | paired | mean R, E11 | mean R, exit B | exit B reached 3R | R given up | reversed | R saved | net R |",
    "|---|---|---|---|---|---|---|---|---|---|",
  );
  for (const v of E11_VARIANTS) {
    const ps = pairsOf.get(v) ?? [];
    const s = stoppedSummary(ps.filter((p) => isStopped(p.v)), pick(E11_POP[v]).filter(isStopped).length);
    out.push(`| ${v} | ${s.stopped} | ${s.paired} | ${f(s.meanV)} | ${f(s.meanB)} | ${s.bReached3R} (${pct(share(s.bReached3R, s.paired))}) | ${f(s.rGivenUp, 1)} | ${s.reversed} (${pct(share(s.reversed, s.paired))}) | ${f(s.rSaved, 1)} | ${f(s.net, 1)} |`);
  }
  out.push("", "**By half and the newest 30%** (stopped trades only: net R, E11 − exit B, and the share whose exit B twin reached 3R):", "", "| variant | half 1 | half 2 | newest 30% |", "|---|---|---|---|");
  for (const v of E11_VARIANTS) {
    const ps = (pairsOf.get(v) ?? []).filter((p) => isStopped(p.v));
    const cell2 = (xs: readonly E11Pair[]) => {
      const s = stoppedSummary(xs, xs.length);
      return `${f(s.net, 1)} R over ${s.paired}; 3R ${pct(share(s.bReached3R, s.paired))}`;
    };
    out.push(`| ${v} | ${cell2(ps.filter((p) => p.v.scanId < meta.cuts.mid))} | ${cell2(ps.filter((p) => p.v.scanId >= meta.cuts.mid))} | ${meta.cuts.heldFrom ? cell2(ps.filter((p) => p.v.scanId >= meta.cuts.heldFrom!)) : "–"} |`);
  }

  out.push(
    "",
    "## By signal type",
    "",
    "The signals that set the stop the last time it was moved (a stop moved by two series on the same bar counts under each). **Moved:** trades whose stop E11 moved at least once, with this signal among the last move's signals. **Stopped:** those that then exited on that stop.",
    "",
    "| variant | signal | moved | stopped | paired | net R, E11 − exit B | mean R, E11 − exit B | exit B reached 3R |",
    "|---|---|---|---|---|---|---|---|",
  );
  for (const v of E11_VARIANTS) {
    const ts = pick(E11_POP[v]);
    const ps = (pairsOf.get(v) ?? []).filter((p) => isStopped(p.v));
    for (const scope of SCOPES[v])
      for (const kind of E11_KINDS) {
        const label = `${scope}:${kind}`;
        const has = (t: FunnelTrade) => (t.e11?.last ?? []).includes(label);
        const moved = ts.filter((t) => (t.e11?.moves ?? 0) > 0 && has(t)).length;
        const stopped = ts.filter((t) => isStopped(t) && has(t)).length;
        const sp = ps.filter((p) => has(p.v));
        const s = stoppedSummary(sp, stopped);
        out.push(`| ${v} | ${label} | ${moved} | ${stopped} | ${s.paired} | ${f(s.net, 1)} | ${f(mean(sp.map((p) => p.v.netR - p.b.netR)))} | ${pct(share(s.bReached3R, s.paired))} |`);
      }
  }

  const reasons = [...new Set(trades.map((t) => t.reason))].sort();
  out.push("", "**Exit reasons (share of trades):**", "", `| run | ${reasons.join(" | ")} |`, `|---|${reasons.map(() => "---").join("|")}|`);
  for (const [p, v] of E11_RUNS) {
    const ts = pick(p);
    out.push(`| ${v ?? "exit B"} | ${reasons.map((r) => pct(share(ts.filter((t) => t.reason === r).length, ts.length))).join(" | ")} |`);
  }
  out.push("", `"Moved" counts only the last move's signals: an earlier move by another signal is in the stop's history, not its label. A PASS is a candidate for one vault run (23b), not a result. Count of tries: ${E11_TRIES}.`, "");
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row for one variant. */
export function e11ExperimentRow(v: E11Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E11 (23q), 5-year backfill, p3k3_all paired by trade against exit B, logged before the run: ${v}: ${DESC[v]}. Signals on SPY / QQQ / the sector ETF / the industry ETF from bars up to j: BRUTN (v2058), exhaustion candle (22u exhaustionAt), Wyckoff distribution; shorts mirrored. Judged against the PHASE3-PREREG promotion bar. Tries: ${E11_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration E11 ${v} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}
