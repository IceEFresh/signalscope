/**
 * 23r Exploration E12: sympathetic earnings protection (docs/WORKFLOW.md 23r; Chris, 2026-12-01: "we may
 * also want to consider this for 'sympathetic' earnings, like AMD & NVDA or energy stocks"). Exploration
 * only: exit B is unchanged until E12 passes the promotion bar. Two tries, logged before the run, each
 * paired by trade against exit B on `p3k3_all`.
 *
 * Peers: the 3 largest members of the trade's 23o industry group (the stock's Yahoo industry, a group
 * with at least GROUP_MIN_MEMBERS stocks) by 60-session median dollar volume (close × volume, the window
 * ending at D, bars ≤ D), excluding the stock itself. E12a uses the top 3, E12b only the largest.
 * The group key is `normalizeIndustry` (23o), and peers come only from the stocks in the run (the
 * base-screen research universe).
 *
 * Rule (stp-sim ReversalRule, the E11 hook; stp-sim.ts is unchanged): an eligible trade (at the close of j,
 * open profit between +1 ATR14(j) and +3R, 3R not yet touched) gets the bar stop (low of j − fudge; shorts
 * mirrored) at the close before a peer's earnings reaction session, live from the next bar, never loosening.
 * That is the close of j where the stock's next session is a peer's earnings session E (date[j] < E ≤
 * date[j + 1], which also covers a gap in the stock's own bars). It protects longs and shorts alike.
 *
 * Dates (look-ahead): a peer's session E counts only when E > D, and the rule only ever reads the
 * stock's next session's date, never its prices. The backfill holds realised EDGAR 8-K 2.02 sessions, not
 * announcement dates, so a peer's date is treated as announced in advance, exactly as the stock's own
 * earnings exit does (`earningsAt`).
 *
 * Matched controls use the same variant. A control has no D of its own, so its peers are ranked at the
 * signal bar j (still bars ≤ j); the trade's peers are fixed at D.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { isHeadline, type ReversalRule } from "./stp-sim";
import { GROUP_MIN_MEMBERS } from "./group-index";
import { normalizeIndustry } from "@/lib/harvester/universe/groups";
import { e11Pairs, stoppedSummary, type E11Pair } from "./explore-e11";
import type { Candidate, FunnelTrade, Population } from "./funnel-sim";
import { promotionBar, slice, windowMonths, type E1Cuts, type Scored } from "./explore-e1";

export const E12_VARIANTS = ["E12a", "E12b"] as const;
export type E12Variant = (typeof E12_VARIANTS)[number];
export const E12_TRIES = E12_VARIANTS.length;
export const E12_BASE: Population = "e12_exitB";
export const E12_POP: Record<E12Variant, Population> = { E12a: "e12_E12a", E12b: "e12_E12b" };
export const E12_RUNS: ReadonlyArray<[Population, E12Variant | null]> = [[E12_BASE, null], ...E12_VARIANTS.map((v) => [E12_POP[v], v] as [Population, E12Variant])];
/** How many peers each variant watches. */
export const E12_PEERS: Record<E12Variant, number> = { E12a: 3, E12b: 1 };
/** The dollar-volume window, in sessions. */
export const E12_WINDOW = 60;

const DESC: Record<E12Variant, string> = {
  E12a: "an eligible trade (open profit between +1 ATR14 and +3R, 3R not touched) gets the bar stop (low of j − fudge; shorts mirrored) at the close before an earnings session of any of the 3 largest peers in its industry group (by 60-session median dollar volume at D, the stock excluded), live from the next bar, never loosening",
  E12b: "as E12a, for the single largest peer only",
};

// ── Peers ───────────────────────────────────────────────────────────────────────────────────────

/**
 * The 60-session median of close × volume ending at every bar, from bars ≤ that bar. null until a full
 * window exists, and null when any bar in the window has no usable close or volume (nothing is imputed).
 */
export function dollarVolumeMedians(bars: readonly DailyBar[], window = E12_WINDOW): Array<number | null> {
  const dv = bars.map((b) => (Number.isFinite(b.close) && b.close > 0 && Number.isFinite(b.volume) && b.volume >= 0 ? b.close * b.volume : NaN));
  const out: Array<number | null> = [];
  for (let t = 0; t < bars.length; t++) {
    if (t < window - 1) {
      out.push(null);
      continue;
    }
    const w = dv.slice(t - window + 1, t + 1);
    if (w.some((x) => Number.isNaN(x))) {
      out.push(null);
      continue;
    }
    w.sort((a, b) => a - b);
    const m = w.length >> 1;
    out.push(w.length % 2 ? w[m] : (w[m - 1] + w[m]) / 2);
  }
  return out;
}

/** One symbol: its median dollar volume on each session of the run (NaN: none that day) and its earnings sessions. */
export interface PeerSeries {
  med: Float64Array;
  earnings: readonly string[];
}

/** Every symbol's peer series, its industry, and each industry's members. Built once before the per-symbol runs. */
export class PeerUniverse {
  readonly index: ReadonlyMap<string, number>;
  readonly series = new Map<string, PeerSeries>();
  readonly industryOf = new Map<string, string>();
  readonly members = new Map<string, string[]>();
  constructor(readonly sessions: readonly string[]) {
    this.index = new Map(sessions.map((d, i) => [d, i]));
  }
  /** `earnings` null/undefined: no EDGAR dates for the symbol (it can't be a source of signals). */
  add(symbol: string, industry: string | null | undefined, bars: readonly DailyBar[], earnings: ReadonlySet<string> | null | undefined): void {
    const med = new Float64Array(this.sessions.length).fill(NaN);
    const m = dollarVolumeMedians(bars);
    bars.forEach((b, t) => {
      const i = this.index.get(barDateOf(b) ?? "");
      const v = m[t];
      if (i != null && v != null) med[i] = v;
    });
    this.series.set(symbol, { med, earnings: [...(earnings ?? [])].sort() });
    // Key on the 23o group key: Yahoo spells one industry with an em dash, an en dash or a spaced hyphen.
    const key = industry ? normalizeIndustry(industry) : "";
    if (key) {
      this.industryOf.set(symbol, key);
      const l = this.members.get(key) ?? [];
      l.push(symbol);
      this.members.set(key, l);
    }
  }
  /** The industry group when it has at least GROUP_MIN_MEMBERS stocks (the 23o rule), else null. */
  industry(symbol: string): string | null {
    const g = this.industryOf.get(symbol);
    return g && (this.members.get(g)?.length ?? 0) >= GROUP_MIN_MEMBERS ? g : null;
  }
}

/**
 * The `n` largest peers of `symbol` on `date` by 60-session median dollar volume (bars ≤ date). A peer with
 * no median that day is left out; ties break by symbol. Empty when the stock has no group.
 */
export function rankPeers(u: PeerUniverse, symbol: string, date: string, n: number): string[] {
  const g = u.industry(symbol);
  const i = u.index.get(date);
  if (!g || i == null) return [];
  const ranked: Array<[string, number]> = [];
  for (const m of u.members.get(g) ?? []) {
    if (m === symbol) continue;
    const v = u.series.get(m)?.med[i];
    if (v != null && Number.isFinite(v) && v > 0) ranked.push([m, v]);
  }
  ranked.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return ranked.slice(0, n).map(([s]) => s);
}

/** The peers (of `peers`) with an earnings session E where `after` < E ≤ `upto`, in the order given. */
export function peersReporting(u: PeerUniverse, peers: readonly string[], after: string, upto: string): string[] {
  return peers.filter((p) => (u.series.get(p)?.earnings ?? []).some((e) => e > after && e <= upto));
}

/**
 * The signal function for one trade: at the close of bar j, `peer:<SYMBOL>` for each of the trade's peers (ranked
 * at `dSession`) whose earnings session falls after j and no later than the stock's next session, and after D.
 * Reads only the dates of bars j and j + 1. null on the last bar and when no peer reports.
 */
export function e12TradeSignals(stockDates: readonly string[], u: PeerUniverse, symbol: string, dSession: string, n: number): ReversalRule["signals"] {
  const peers = rankPeers(u, symbol, dSession, n);
  return (j) => {
    const prev = stockDates[j];
    const next = stockDates[j + 1];
    if (!prev || !next || peers.length === 0) return null;
    const hit = peersReporting(u, peers, prev > dSession ? prev : dSession, next);
    return hit.length ? hit.map((p) => `peer:${p}`) : null;
  };
}

/** The same for a matched control: peers are ranked at the signal bar j itself (a control has no D of its own). */
export function e12ControlSignals(stockDates: readonly string[], u: PeerUniverse, symbol: string, n: number): ReversalRule["signals"] {
  const cache = new Map<string, string[]>();
  return (j) => {
    const prev = stockDates[j];
    const next = stockDates[j + 1];
    if (!prev || !next) return null;
    let peers = cache.get(prev);
    if (!peers) cache.set(prev, (peers = rankPeers(u, symbol, prev, n)));
    const hit = peersReporting(u, peers, prev, next);
    return hit.length ? hit.map((p) => `peer:${p}`) : null;
  };
}

/** Exit B as run (null) or a variant, on the trade (peers at D) and its matched controls (peers at j). */
export function e12SimOptions<O extends object>(base: O, v: E12Variant | null, stockDates: readonly string[], u: PeerUniverse, symbol: string) {
  if (!v) return base;
  const n = E12_PEERS[v];
  const control = { reversal: { signals: e12ControlSignals(stockDates, u, symbol, n) } };
  return { ...base, exit: (c: Candidate) => ({ reversal: { signals: e12TradeSignals(stockDates, u, symbol, c.date, n) } }), controlExit: control };
}

// ── Report ──────────────────────────────────────────────────────────────────────────────────────

const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
const sum = (xs: readonly number[]) => xs.reduce((s, v) => s + v, 0);
const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (x: number | null) => (x == null ? "–" : `${(x * 100).toFixed(1)}%`);
const share = (n: number, d: number) => (d ? n / d : null);

/** Peer coverage of a run: how many simulated stocks had a group with peers, and the peers per stock at the end of the window. */
export interface E12Coverage {
  symbols: number;
  withGroup: number;
  withPeers: number;
  peerSum: number;
}

export const e12CoverageLine = (c: E12Coverage) =>
  `Peer coverage: ${c.symbols} symbols simulated; ${c.withGroup} in an industry group of at least ${GROUP_MIN_MEMBERS} stocks; ${c.withPeers} with at least one ranked peer at the end of the window (${c.withPeers ? (c.peerSum / c.withPeers).toFixed(2) : "–"} peers each, of at most 3). A stock without a group or a peer gets no signal.`;

const isStopped = (t: FunnelTrade) => t.reason === "reversal_stop";

/** The E12 report (headline trades: ATR14 at D ≥ $1.50). Same layout as E11's, without a signal-type split. */
export function e12Lines(all: readonly FunnelTrade[], meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string; coverage?: string }): string[] {
  const trades = all.filter(isHeadline);
  const months = windowMonths(meta.from, meta.to);
  const pick = (p: Population) => trades.filter((t) => t.population === p && t.arm === "stop");
  const base = pick(E12_BASE);
  const out: string[] = [
    `# Exploration E12: sympathetic earnings protection (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23r). Exit B is unchanged until E12 passes the promotion bar. Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Every \`p3k3_all\` trade (P3-0k3 triggers and v2 size, stop entry, exit B with the event and earnings rules), headline subset ATR14 at D ≥ $1.50 (${all.length - trades.length} trades in the $1.00–$1.50 split left out). The ${E12_TRIES} variants were logged before this run. Count of tries: ${E12_TRIES}.`,
    "",
    "Eligible: at the close of session j, open profit between +1 ATR14(j) and +3R, and 3R not touched yet. At the close before a peer's earnings reaction session the stop moves to the bar stop (low of j − fudge, long; shorts mirror it), live from the next bar, never loosening. Peers are the largest members of the stock's industry group by 60-session median dollar volume at D (bars ≤ D), the stock excluded. Peers are drawn only from stocks in this run (the base-screen research universe), so a larger company that fails the base screen is never a peer. A peer's date is the realised EDGAR 8-K 2.02 session, treated as announced in advance like the stock's own earnings exit. Matched controls use the same variant, with peers ranked at the signal bar. The stopped trades carry the exit reason `reversal_stop` (the E11 hook).",
    "",
    ...E12_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
    "",
    ...(meta.coverage ? [meta.coverage, ""] : []),
    `Paired by trade against exit B (symbol, trigger date, direction, type). Halves split at ${meta.cuts.mid}; the newest 30% starts ${meta.cuts.heldFrom ?? "–"}.`,
    "",
    "| run | trades | net exp R | control exp R | win rate | ≥ 3R | total R | R per month | pairs | paired mean R | half 1 | half 2 | newest 30% | promotion bar |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  const bars: Array<[E12Variant, ReturnType<typeof promotionBar>]> = [];
  const pairsOf = new Map<E12Variant, E11Pair[]>();
  for (const [p, v] of E12_RUNS) {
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
    "## The trades E12 stopped, against exit B",
    "",
    "Every trade whose exit was the peer-earnings bar stop (`reversal_stop`), paired with exit B's trade on the same setup. **Tail given up:** exit B's trade touched 3R; R given up is Σ (exit B − E12) over those. **Reversed:** exit B's trade ended below the E12 exit; R saved is Σ (E12 − exit B) over those. Net is Σ (E12 − exit B) over every pair.",
    "",
    "| variant | stopped | paired | mean R, E12 | mean R, exit B | exit B reached 3R | R given up | reversed | R saved | net R |",
    "|---|---|---|---|---|---|---|---|---|---|",
  );
  for (const v of E12_VARIANTS) {
    const ps = pairsOf.get(v) ?? [];
    const s = stoppedSummary(ps.filter((p) => isStopped(p.v)), pick(E12_POP[v]).filter(isStopped).length);
    out.push(`| ${v} | ${s.stopped} | ${s.paired} | ${f(s.meanV)} | ${f(s.meanB)} | ${s.bReached3R} (${pct(share(s.bReached3R, s.paired))}) | ${f(s.rGivenUp, 1)} | ${s.reversed} (${pct(share(s.reversed, s.paired))}) | ${f(s.rSaved, 1)} | ${f(s.net, 1)} |`);
  }
  out.push("", "**By half and the newest 30%** (stopped trades only: net R, E12 − exit B, and the share whose exit B twin reached 3R):", "", "| variant | half 1 | half 2 | newest 30% |", "|---|---|---|---|");
  for (const v of E12_VARIANTS) {
    const ps = (pairsOf.get(v) ?? []).filter((p) => isStopped(p.v));
    const cell2 = (xs: readonly E11Pair[]) => {
      const s = stoppedSummary(xs, xs.length);
      return `${f(s.net, 1)} R over ${s.paired}; 3R ${pct(share(s.bReached3R, s.paired))}`;
    };
    out.push(`| ${v} | ${cell2(ps.filter((p) => p.v.scanId < meta.cuts.mid))} | ${cell2(ps.filter((p) => p.v.scanId >= meta.cuts.mid))} | ${meta.cuts.heldFrom ? cell2(ps.filter((p) => p.v.scanId >= meta.cuts.heldFrom!)) : "–"} |`);
  }

  const reasons = [...new Set(trades.map((t) => t.reason))].sort();
  out.push("", "**Exit reasons (share of trades):**", "", `| run | ${reasons.join(" | ")} |`, `|---|${reasons.map(() => "---").join("|")}|`);
  for (const [p, v] of E12_RUNS) {
    const ts = pick(p);
    out.push(`| ${v ?? "exit B"} | ${reasons.map((r) => pct(share(ts.filter((t) => t.reason === r).length, ts.length))).join(" | ")} |`);
  }
  out.push("", `A PASS is a candidate for one vault run (23b), not a result. Count of tries: ${E12_TRIES}.`, "");
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row for one variant. */
export function e12ExperimentRow(v: E12Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E12 (23r), 5-year backfill, p3k3_all paired by trade against exit B, logged before the run: ${v}: ${DESC[v]}. Peers by 60-session median dollar volume at D within the stock's industry group; peer dates are realised EDGAR 8-K 2.02 sessions treated as announced in advance (as the own-earnings exit does). Judged against the PHASE3-PREREG promotion bar. Tries: ${E12_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration E12 ${v} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}
