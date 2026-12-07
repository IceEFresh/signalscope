/**
 * 23n Exploration E9: emerging trends vs established (docs/WORKFLOW.md 23n; Chris, 2026-12-01; needs 23e
 * and 23j). The opens (E3-1) confirm a trend that already exists; E9 tests whether the transition into a
 * trend does better. Base: the E3 BUTN-long base (23e base screen, earnings ≤ 5 excluded, size 1.0, exit B).
 * Each test is the base plus one condition, scored against the bare base, against E3-1 (close above the
 * calendar monthly and weekly opens) and against its matched control, with its overlap with E3-1.
 * Count of tries: 7, each logged before the run, judged against the PHASE3-PREREG promotion bar.
 *
 * Every condition reads bars ≤ D only (completed weeks and months plus the current period's open and the
 * close at D), so nothing here looks ahead. Log only: nothing feeds a population, gate or score.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { sma } from "@/lib/harvester/universe/bar-features";
import type { Pivot } from "@/lib/harvester/universe/swings";
import { completedAt, type TfSeries } from "./htf-features";
import { isHeadline } from "./stp-sim";
import type { FunnelTrade } from "./funnel-sim";
import { promotionBar, slice, type E1Cuts, type Scored } from "./explore-e1";
import { e3Base } from "./explore-e3";
import type { E9Cols } from "./e9-cols";
export { E9_COLS, type E9Cols } from "./e9-cols";

/** The base is E3's: BUTN long, earnings ≤ 5 excluded (unknown kept). */
export const e9Base = e3Base;

/** E9-7 thresholds (Chris's TradingView screens): Perf 1W ≥ +0.25% over 5 sessions, Perf 1M ≥ +1% over 21. */
export const E9_PERF_1W = { sessions: 5, min: 0.25 };
export const E9_PERF_1M = { sessions: 21, min: 1 };

const hasVol = (b: DailyBar) => typeof b.volume === "number" && Number.isFinite(b.volume);

/** Close at D vs the open of D's calendar week / month (the first bar of the period), in % and in ATR14 at D. */
export function openDistAt(bars: readonly DailyBar[], weekly: TfSeries, monthly: TfSeries, atr: ReadonlyArray<number | null>, d: number): Pick<E9Cols, "m_open_dist_pct" | "w_open_dist_pct" | "m_open_dist_atr" | "w_open_dist_atr"> {
  const c = bars[d].close;
  const a = atr[d];
  const one = (s: TfSeries): [number | null, number | null] => {
    const o = s.bars[s.of[d]]?.open;
    if (o == null || !(o > 0)) return [null, null];
    return [(100 * (c - o)) / o, a != null && a > 0 ? (c - o) / a : null];
  };
  const [mp, ma] = one(monthly);
  const [wp, wa] = one(weekly);
  return { m_open_dist_pct: mp, w_open_dist_pct: wp, m_open_dist_atr: ma, w_open_dist_atr: wa };
}

/** Percent change of the close at D over `sessions` sessions; null without the history. */
export function perfAt(bars: readonly DailyBar[], d: number, sessions: number): number | null {
  const p = d - sessions >= 0 ? bars[d - sessions].close : null;
  return p != null && p > 0 ? (100 * (bars[d].close - p)) / p : null;
}

/** E9-7: Perf 1W ≥ +0.25% and Perf 1M ≥ +1% (minimums, not a band). */
export function perfPass(perf1w: number | null, perf1m: number | null): boolean | null {
  return perf1w == null || perf1m == null ? null : perf1w >= E9_PERF_1W.min && perf1m >= E9_PERF_1M.min;
}

/**
 * E9-1, Weinstein stage 1 → 2: in the last 2 completed weeks a weekly close above the 30-week SMA with
 * weekly volume ≥ 2 × its 10-week average (the 10 weeks before it), the SMA's 4-week slope ≥ 0 now, and the
 * 4-week slope on each of the 13 weeks before it ≤ +2% (a slope "≤ 0 or within ±2% of flat" is a slope ≤ +2%).
 * Null when the weekly history is too short, or the volume is missing.
 */
export function stage12At(weekly: TfSeries, d: number): boolean | null {
  const n = completedAt(weekly, d);
  const bars = weekly.bars.slice(0, n);
  const closes = bars.map((b) => b.close);
  let judged = false;
  for (const k of [n - 1, n - 2]) {
    const slope = (j: number) => {
      const a = sma(closes, 30, j);
      const b = sma(closes, 30, j - 4);
      return a == null || b == null || !(b > 0) ? null : a / b - 1;
    };
    if (k - 13 - 4 - 29 < 0 || k < 10) continue;
    const s30 = sma(closes, 30, k);
    const now = slope(k);
    if (s30 == null || now == null) continue;
    const vols = bars.slice(k - 10, k + 1).map((b) => b.volume);
    if (vols.some((v) => v == null || !Number.isFinite(v))) continue;
    judged = true;
    const avg10 = vols.slice(0, 10).reduce((x, v) => x + (v as number), 0) / 10;
    if (!(bars[k].close > s30) || !(avg10 > 0) || (vols[10] as number) < 2 * avg10 || now < 0) continue;
    let flat = true;
    for (let j = k - 13; j < k && flat; j++) {
      const s = slope(j);
      if (s == null || s > 0.02) flat = false;
    }
    if (flat) return true;
  }
  return judged ? false : null;
}

/**
 * E9-2, change of character: in the last 10 sessions the first close above (a cross from at or below) the last
 * confirmed lower swing high (zigzag k = 2, pivots known by that session), after a higher swing low formed
 * below it. It is the break that counts: a stock that stays above the level stops counting 10 sessions later. `pivots` is the
 * symbol's k = 2 zigzag; each session uses only the pivots with confirmedAt ≤ that session.
 */
export function changeOfCharacterAt(bars: readonly DailyBar[], pivots: readonly Pivot[], d: number): boolean | null {
  if (d < 30) return null;
  for (let j = d; j > d - 10; j--) {
    const known = pivots.filter((p) => p.confirmedAt <= j);
    const highs = known.filter((p) => p.kind === "high");
    const lows = known.filter((p) => p.kind === "low");
    // the last confirmed high that is lower than the high before it
    let lh: Pivot | null = null;
    for (let h = highs.length - 1; h >= 1; h--)
      if (highs[h].price < highs[h - 1].price) {
        lh = highs[h];
        break;
      }
    if (!lh) continue;
    // a higher swing low after that lower high, below it
    let higherLow = false;
    for (let l = 1; l < lows.length; l++) if (lows[l].i > lh.i && lows[l].price > lows[l - 1].price && lows[l].price < lh.price) higherLow = true;
    if (higherLow && bars[j].close > lh.price && j > 0 && bars[j - 1].close <= lh.price) return true;
  }
  return false;
}

/**
 * E9-3, 50 SMA turning: its 10-session slope turned from ≤ 0 to > 0 within the last 20 sessions, the close
 * is above the 50, and the 200 SMA's 20-session change is within ±0.5% (flattening).
 */
export function sma50TurnAt(bars: readonly DailyBar[], d: number): boolean | null {
  if (d < 200 + 20) return null;
  const closes = bars.slice(0, d + 1).map((b) => b.close);
  const slope = (j: number) => {
    const a = sma(closes, 50, j);
    const b = sma(closes, 50, j - 10);
    return a == null || b == null ? null : a - b;
  };
  const s50 = sma(closes, 50, d);
  const s200 = sma(closes, 200, d);
  const s200p = sma(closes, 200, d - 20);
  if (s50 == null || s200 == null || s200p == null || !(s200p > 0)) return null;
  if (!(closes[d] > s50) || Math.abs(s200 / s200p - 1) > 0.005) return false;
  for (let j = d - 19; j <= d; j++) {
    const a = slope(j - 1);
    const b = slope(j);
    if (a != null && b != null && a <= 0 && b > 0) return true;
  }
  return false;
}

/** E9-4, accumulation while flat: 50-session up-volume ÷ down-volume ≥ 1.5, the close within ±10% of 50 sessions ago. */
export function accumulationAt(bars: readonly DailyBar[], d: number): boolean | null {
  if (d < 50) return null;
  let up = 0;
  let down = 0;
  for (let k = d - 49; k <= d; k++) {
    if (!hasVol(bars[k]) || !hasVol(bars[k - 1])) return null;
    if (bars[k].close > bars[k - 1].close) up += bars[k].volume;
    else if (bars[k].close < bars[k - 1].close) down += bars[k].volume;
  }
  const p = bars[d - 50].close;
  if (!(p > 0)) return null;
  const flat = Math.abs(bars[d].close / p - 1) <= 0.1;
  return flat && up > 0 && (down === 0 || up / down >= 1.5);
}

/**
 * E9-5, RS turning: the 26-week RS percentile rose from < 50 to ≥ 80 within the last 40 sessions. `pcts` is
 * the percentile at each session d−40 … d (null where unknown); it is read at D = the last entry, and some
 * entry before it was < 50.
 */
export function rsTurnFrom(pcts: ReadonlyArray<number | null>): boolean | null {
  const last = pcts.at(-1);
  if (last == null) return null;
  const earlier = pcts.slice(0, -1).filter((p): p is number => p != null);
  if (!earlier.length) return null;
  return last >= 80 && earlier.some((p) => p < 50);
}

/**
 * E9-6, HTF open turn: the current or the previous calendar month is the first to close above its open after
 * ≥ 3 consecutive red months (red = close < open). The current month's close is the close at D.
 */
export function openTurnAt(monthly: TfSeries, bars: readonly DailyBar[], d: number): boolean | null {
  const cur = monthly.of[d];
  if (cur < 4) return null;
  const close = (m: number) => (m === cur ? bars[d].close : monthly.bars[m].close);
  const open = (m: number) => monthly.bars[m].open;
  if (open(cur) == null || open(cur - 1) == null) return null;
  const red = (m: number) => close(m) < open(m)!;
  for (const m of [cur, cur - 1]) {
    if (m < 3 || open(m) == null || !(close(m) > open(m)!)) continue;
    if (red(m - 1) && red(m - 2) && red(m - 3)) return true;
  }
  return false;
}

type T = FunnelTrade;
const col = (t: T, k: keyof E9Cols) => t.htf?.[k] ?? null;
const e31 = (t: T) => (t.htf?.d_opens_cal ?? null) === "up";

export const E9_TESTS: ReadonlyArray<{ id: string; label: string; pass: (t: T) => boolean }> = [
  { id: "E9-1", label: "stage 1 → 2 (Weinstein): weekly close above the 30-week SMA on ≥ 2 × volume, SMA slope turning up after 13 flat weeks", pass: (t) => col(t, "e9_1") === true },
  { id: "E9-2", label: "change of character: close above the last lower swing high (k = 2) after a higher swing low, last 10 sessions", pass: (t) => col(t, "e9_2") === true },
  { id: "E9-3", label: "50 SMA turning: 10-session slope turned > 0 in the last 20 sessions, close above it, 200 SMA flat (±0.5% over 20)", pass: (t) => col(t, "e9_3") === true },
  { id: "E9-4", label: "accumulation while flat: 50-session up ÷ down volume ≥ 1.5, close within ±10% of 50 sessions ago", pass: (t) => col(t, "e9_4") === true },
  { id: "E9-5", label: "RS turning: 26-week RS percentile rose from < 50 to ≥ 80 within the last 40 sessions", pass: (t) => col(t, "e9_5") === true },
  { id: "E9-6", label: "HTF open turn: this or last month is the first to close above its open after ≥ 3 red months", pass: (t) => col(t, "e9_6") === true },
  { id: "E9-7", label: "TradingView screen: Perf 1W ≥ +0.25% and Perf 1M ≥ +1%", pass: (t) => col(t, "e9_7") === true },
];
export const E9_TRIES = E9_TESTS.length;

/** Open-distance bands (descriptive): % and ATR14. */
export const PCT_BANDS: ReadonlyArray<[string, number, number]> = [["< 0", -Infinity, 0], ["0–0.25", 0, 0.25], ["0.25–1", 0.25, 1], ["1–3", 1, 3], ["3–6", 3, 6], ["≥ 6", 6, Infinity]];
export const ATR_BANDS: ReadonlyArray<[string, number, number]> = [["< 0", -Infinity, 0], ["0–0.25", 0, 0.25], ["0.25–0.5", 0.25, 0.5], ["0.5–1", 0.5, 1], ["1–2", 1, 2], ["≥ 2", 2, Infinity]];

const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const row = (label: string, ts: readonly FunnelTrade[]) => {
  const s = slice(scored(ts));
  return `| ${label} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${s.exp != null && s.control != null ? f(s.exp - s.control) : "–"} |`;
};

/** The E9 report (headline trades, ATR14 at D ≥ $1.50). */
export function e9Lines(all: readonly T[], meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string }): string[] {
  const base = all.filter((t) => t.arm === "stop" && isHeadline(t));
  const b = slice(scored(base));
  const ref = base.filter(e31);
  const r = slice(scored(ref));
  const out: string[] = [
    `# Exploration E9: emerging trends vs established (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23n). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Base: the E3 BUTN-long base (23e base screen, earnings ≤ 5 excluded, size 1.0, stop entry, exit B); headline ATR14 at D ≥ $1.50. Each test is the base plus one condition, logged before this run, scored against the bare base, against E3-1 (close above the calendar monthly and weekly opens) and against its matched control. Count of tries: ${E9_TRIES}. Halves split at ${meta.cuts.mid}; the newest 30% starts ${meta.cuts.heldFrom ?? "–"}.`,
    "",
    "Readings used where the spec leaves room: E9-1 takes \"≤ 0 or within ±2% of flat\" as a 4-week SMA slope ≤ +2% on each of the 13 weeks before the signal week, and the 10-week volume average as the 10 weeks before the signal week. E9-2 uses the k = 2 ATR zigzag with only the pivots confirmed by each session, and counts the cross (the first close above the lower high) in the last 10 sessions, not every later close above it. E9-3 needs the slope to have turned within the window; it doesn't require it still to be up at D. E9-5 needs the percentile ≥ 80 at D and < 50 on some session in the 40 before. E9-6 counts the current month on its close at D. A test is null (not false) where its history is too short, and a null trade is not in the test's count.",
    "",
    `**Bare base:** ${b.n} trades, net exp ${f(b.exp)}R, control ${f(b.control)}R (n ${b.nControl}). **E3-1 reference** (close above the calendar monthly and weekly opens): ${r.n} trades, net exp ${f(r.exp)}R, control ${f(r.control)}R.`,
    "",
    "| test | condition | trades | share of base | overlap with E3-1 | net exp R | control exp R | vs bare base R | vs E3-1 R | vs control R | promotion bar |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  const bars: Array<[string, ReturnType<typeof promotionBar>]> = [];
  for (const test of E9_TESTS) {
    const ts = base.filter(test.pass);
    const s = slice(scored(ts));
    const bar = promotionBar(scored(ts), meta.cuts);
    bars.push([test.id, bar]);
    const overlap = ts.length ? `${((100 * ts.filter(e31).length) / ts.length).toFixed(1)}%` : "–";
    out.push(
      `| ${test.id} | ${test.label} | ${s.n} | ${base.length ? `${((100 * s.n) / base.length).toFixed(1)}%` : "–"} | ${overlap} | ${f(s.exp)} | ${f(s.control)} | ${s.exp != null && b.exp != null ? f(s.exp - b.exp) : "–"} | ${s.exp != null && r.exp != null ? f(s.exp - r.exp) : "–"} | ${s.exp != null && s.control != null ? f(s.exp - s.control) : "–"} | ${bar.pass ? "PASS" : "fail"} |`,
    );
  }
  out.push("", `| test | ${bars[0][1].checks.map((c) => c.label).join(" | ")} |`, `|---|${bars[0][1].checks.map(() => "---").join("|")}|`);
  for (const [id, bar] of bars) out.push(`| ${id} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} |`);
  const cal = base.filter((t) => (col(t, "w_open_dist_pct") as number | null) != null && (col(t, "m_open_dist_pct") as number | null) != null);
  out.push(
    "",
    "**E9-7 calendar-open version (split, not a try):**",
    "",
    "| split | trades | net exp R | control exp R | vs control R |",
    "|---|---|---|---|---|",
    row("≥ +0.25% above the weekly open and ≥ +1% above the monthly open", cal.filter((t) => (col(t, "w_open_dist_pct") as number) >= 0.25 && (col(t, "m_open_dist_pct") as number) >= 1)),
    "",
    "**Open distance, full curve (descriptive):** the close at D vs the calendar open, in bands.",
  );
  for (const [name, key, bands] of [["monthly, %", "m_open_dist_pct", PCT_BANDS], ["weekly, %", "w_open_dist_pct", PCT_BANDS], ["monthly, ATR14", "m_open_dist_atr", ATR_BANDS], ["weekly, ATR14", "w_open_dist_atr", ATR_BANDS]] as const) {
    out.push("", `${name}:`, "", "| band | trades | net exp R | control exp R | vs control R |", "|---|---|---|---|---|");
    for (const [label, lo, hi] of bands) out.push(row(label, base.filter((t) => { const v = col(t, key) as number | null; return v != null && v >= lo && v < hi; })));
  }
  out.push("", `A PASS is a candidate for one vault run (23b), not a result. Count of tries: ${E9_TRIES}. E8 (23m) covers the short-interest test.`, "");
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row for one test. */
export function e9ExperimentRow(test: (typeof E9_TESTS)[number], meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E9 (23n), 5-year backfill, logged before the run: ${test.id}, ${test.label}, on the E3 base (BUTN long, 23e base screen, earnings ≤ 5 excluded, size 1.0, exit B), scored against the bare base, against E3-1 and against its matched control; judged against the PHASE3-PREREG promotion bar. Tries: ${E9_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration ${test.id} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}
