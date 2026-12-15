/**
 * 23k Exploration E3: trend and context decomposition (docs/WORKFLOW.md 23k; Chris, 2026-12-01; needs
 * 23e and 23j). Base: every BUTN long passing the 23e base screen, with earnings ≤ 5 excluded (the F1
 * rule on the backfill), at a fixed size 1.0, stop entry, exit B. Each test is the base plus one
 * condition, alone, scored against the bare base and against its own matched control, and judged
 * against the PHASE3-PREREG promotion bar. The count of tries is 11, each logged before the run.
 * Descriptive: every 23j column as a split on the base (quintiles or states), written to a CSV.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { sma } from "@/lib/harvester/universe/bar-features";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { insideAt, uturnAt } from "@/lib/harvester/universe/stp";
import { completedAt, mechAt, ROLLING, type TfSeries } from "./htf-features";
import { isHeadline } from "./stp-sim";
import type { Candidate, FunnelTrade } from "./funnel-sim";
import { promotionBar, slice, type E1Cuts, type Scored } from "./explore-e1";

/** The base: BUTN long, no earnings within 5 sessions (unknown earnings kept), as F1. */
export const e3Base = (c: Candidate) => c.setup.type === "butn" && c.dir === 1 && c.earnings5 !== true;

/** The extras the conditions need beyond the 23j columns, computed at D by the runner. */
export interface E3Extras {
  sma20gt50: boolean | null;
  leaderFirst: boolean | null;
  weeklyTrend: boolean | null;
  weeklyTrigger: boolean | null;
  sectorWeeklyTrend: boolean | null;
}

/** The weekly 10 SMA above the weekly 20 SMA, both rising (completed weeks at D). */
export function weeklyTrendAt(weekly: TfSeries, d: number): boolean | null {
  const n = completedAt(weekly, d);
  const closes = weekly.bars.slice(0, n).map((b) => b.close);
  const t = n - 1;
  const s10 = sma(closes, 10, t), s20 = sma(closes, 20, t), p10 = sma(closes, 10, t - 1), p20 = sma(closes, 20, t - 1);
  if (s10 == null || s20 == null || p10 == null || p20 == null) return null;
  return s10 > s20 && s10 > p10 && s20 > p20;
}

/** A weekly BUTN, an inside-week breakout or a weekly mech1 / mech2 (long) in the last `weeks` (default 2; 23ai E17e: 4) completed weeks. */
export function weeklyTriggerAt(weekly: TfSeries, d: number, weeks = 2): boolean | null {
  const n = completedAt(weekly, d);
  if (n < 3) return null;
  const bars = weekly.bars.slice(0, n);
  const closes = bars.map((b) => b.close);
  for (let k = n - 1; k >= n - weeks; k--) {
    if (k < 2) continue;
    if (uturnAt(bars, k, ROLLING.w) === 1) return true;
    if (insideAt(bars, k - 1) && bars[k].close > bars[k - 1].high) return true;
    if (mechAt(closes, bars, k, 1, 1) || mechAt(closes, bars, k, 2, 1)) return true;
  }
  return false;
}

/**
 * Leader first: within the last 20 sessions the RS line vs SPY made a 52-week (252-session) high, and
 * did so before price made its own (or price made none). SPY is matched by date.
 */
export function leaderFirstAt(bars: readonly DailyBar[], spyCloseOn: ReadonlyMap<string, number>, d: number): boolean | null {
  const L = 252;
  if (d < L + 20) return null;
  const rs = (k: number) => {
    const s = spyCloseOn.get(barDateOf(bars[k]) ?? "");
    return s != null && s > 0 ? bars[k].close / s : null;
  };
  const nh = (k: number, val: (i: number) => number | null) => {
    const v = val(k);
    if (v == null) return false;
    for (let i = k - L; i < k; i++) {
      const p = val(i);
      if (p != null && p >= v) return false; // a strict new high: a tie with the prior high doesn't count
    }
    return true;
  };
  let kR: number | null = null;
  let kP: number | null = null;
  for (let k = d - 19; k <= d; k++) {
    if (kR == null && nh(k, rs)) kR = k;
    if (kP == null && nh(k, (i) => bars[i].close)) kP = k;
  }
  return kR != null && (kP == null || kR < kP);
}

/** Daily 20 SMA above the 50 SMA at D. */
export function sma20gt50At(bars: readonly DailyBar[], d: number): boolean | null {
  const closes = bars.slice(0, d + 1).map((b) => b.close);
  const s20 = sma(closes, 20, d);
  const s50 = sma(closes, 50, d);
  return s20 == null || s50 == null ? null : s20 > s50;
}

type T = FunnelTrade & { e3?: E3Extras };
const h = (t: T, k: string) => t.htf?.[k] ?? null;

export const E3_TESTS: ReadonlyArray<{ id: string; label: string; pass: (t: T) => boolean }> = [
  { id: "E3-1", label: "close above the calendar monthly and weekly opens", pass: (t) => h(t, "d_opens_cal") === "up" },
  { id: "E3-2", label: "close above the rolling 20 and 5 opens", pass: (t) => h(t, "d_opens_roll") === "up" },
  { id: "E3-3", label: "daily 20 SMA > 50 SMA", pass: (t) => t.e3?.sma20gt50 === true },
  { id: "E3-4", label: "market: SPY, QQQ and DIA above their daily 50 SMA, SPY above its 200", pass: (t) => h(t, "mkt_spy_d_c_vs_sma50") === 1 && h(t, "mkt_qqq_d_c_vs_sma50") === 1 && h(t, "mkt_dia_d_c_vs_sma50") === 1 && h(t, "mkt_spy_d_c_vs_sma200") === 1 },
  { id: "E3-5", label: "sector in the top 3 of 11 on ≥ 2 of 1 week / 1 month / 1 quarter", pass: (t) => ["sec_rank_1w", "sec_rank_1m", "sec_rank_1q"].filter((k) => { const r = h(t, k); return typeof r === "number" && r <= 3; }).length >= 2 },
  { id: "E3-6", label: "leader: 26-week RS percentile ≥ 80", pass: (t) => { const p = h(t, "rs26_pct"); return typeof p === "number" && p >= 80; } },
  { id: "E3-7", label: "leader first: RS line vs SPY at a 52-week high in the last 20 sessions, before price", pass: (t) => t.e3?.leaderFirst === true },
  { id: "E3-8", label: "weekly trend: weekly 10 SMA above the 20, both rising", pass: (t) => t.e3?.weeklyTrend === true },
  { id: "E3-9", label: "HTF trigger: weekly BUTN, inside-week breakout or weekly mech1 / mech2 in the last 2 completed weeks", pass: (t) => t.e3?.weeklyTrigger === true },
  { id: "E3-10", label: "sector in sync: the sector ETF passes E3-1 and E3-8 on its own bars", pass: (t) => h(t, "sec_d_opens_cal") === "up" && t.e3?.sectorWeeklyTrend === true },
  { id: "E3-11", label: "fair value gap hold: fvg_hold_bull on the daily or weekly series", pass: (t) => h(t, "d_fvg_hold_bull") === true || h(t, "w_fvg_hold_bull") === true },
];
export const E3_TRIES = E3_TESTS.length;

const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));

/** The E3 report (headline trades, ATR14 at D ≥ $1.50). */
export function e3Lines(all: readonly T[], meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string }): string[] {
  const base = all.filter((t) => t.arm === "stop" && isHeadline(t));
  const b = slice(scored(base));
  const out: string[] = [
    `# Exploration E3: trend and context decomposition (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23k). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Base: every BUTN long passing the 23e base screen with earnings ≤ 5 excluded (the F1 rule), size 1.0, stop entry, exit B; headline ATR14 at D ≥ $1.50. Each test is the base plus one condition, logged before this run. Count of tries: ${E3_TRIES}. Halves split at ${meta.cuts.mid}; the newest 30% starts ${meta.cuts.heldFrom ?? "–"}.`,
    "",
    "Note on E3-7 (leader first): it looks only inside the 20-session window ending at D. A stock whose price set its 52-week high 25 sessions ago and whose RS line follows 10 sessions ago counts as leader first, because the earlier price high is outside the window.",
    "",
    `**Bare base:** ${b.n} trades, net exp ${f(b.exp)}R, control ${f(b.control)}R (n ${b.nControl}).`,
    "",
    "| test | condition | trades | share of base | net exp R | control exp R | vs bare base R | vs control R | promotion bar |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  const bars: Array<[string, ReturnType<typeof promotionBar>]> = [];
  for (const test of E3_TESTS) {
    const ts = base.filter(test.pass);
    const s = slice(scored(ts));
    const bar = promotionBar(scored(ts), meta.cuts);
    bars.push([test.id, bar]);
    out.push(
      `| ${test.id} | ${test.label} | ${s.n} | ${base.length ? `${((100 * s.n) / base.length).toFixed(1)}%` : "–"} | ${f(s.exp)} | ${f(s.control)} | ${s.exp != null && b.exp != null ? f(s.exp - b.exp) : "–"} | ${s.exp != null && s.control != null ? f(s.exp - s.control) : "–"} | ${bar.pass ? "PASS" : "fail"} |`,
    );
  }
  out.push("", `| test | ${bars[0][1].checks.map((c) => c.label).join(" | ")} |`, `|---|${bars[0][1].checks.map(() => "---").join("|")}|`);
  for (const [id, bar] of bars) out.push(`| ${id} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} |`);
  out.push("", "Every 23j column as a split on the base (descriptive): see the `-splits.csv` file beside this report.", "", `A PASS is a candidate for one vault run (23b), not a result. Count of tries: ${E3_TRIES}.`, "");
  return out;
}

/** Descriptive splits: every 23j column on the base, numeric columns by quintile, others by state. CSV text. */
export function e3SplitsCsv(all: readonly FunnelTrade[], cols: readonly string[]): string {
  const base = all.filter((t) => t.arm === "stop" && isHeadline(t));
  const rows = ["column,bucket,trades,net_exp_r,control_exp_r"];
  const stat = (ts: readonly FunnelTrade[]) => {
    const s = slice(scored(ts));
    return `${s.n},${s.exp ?? ""},${s.control ?? ""}`;
  };
  for (const c of cols) {
    const vals = base.map((t) => t.htf?.[c] ?? null).filter((v) => v != null);
    if (!vals.length) continue;
    // Numeric columns with more than 6 distinct values by quintile; the rest (states, flags, −1 / 0 / 1) by value
    if (vals.every((v) => typeof v === "number") && new Set(vals).size > 6) {
      const sorted = (vals as number[]).slice().sort((a, b) => a - b);
      const cut = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
      const edges = [cut(0.2), cut(0.4), cut(0.6), cut(0.8)];
      const q = (v: number) => edges.filter((e) => v >= e).length;
      for (let k = 0; k < 5; k++) rows.push(`${c},Q${k + 1},${stat(base.filter((t) => typeof t.htf?.[c] === "number" && q(t.htf![c] as number) === k))}`);
    } else for (const v of [...new Set(vals.map(String))].sort()) rows.push(`${c},${v},${stat(base.filter((t) => String(t.htf?.[c]) === v))}`);
    rows.push(`${c},n/a,${stat(base.filter((t) => t.htf?.[c] == null))}`);
  }
  return rows.join("\n") + "\n";
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row for one test. */
export function e3ExperimentRow(test: (typeof E3_TESTS)[number], meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E3 (23k), 5-year backfill, logged before the run: ${test.id}, ${test.label}, on the base (BUTN long, 23e base screen, earnings ≤ 5 excluded, size 1.0, exit B), scored against the bare base and its matched control; judged against the PHASE3-PREREG promotion bar. Tries: ${E3_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration ${test.id} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}
