/**
 * 22w descriptive (docs/PHASE3-PREP.md, "U-turn trend check on rolling opens only", Chris 2026-11-30,
 * STP v2058): U-turns the old "calendar OR rolling" trend rule admitted that the rolling-only rule
 * rejects, i.e. the calendar-only ones, as STP-style setups, flagged when the trend bar (3 sessions
 * back, where the calendar trend is read) is the 1st or 2nd session of its calendar week or month,
 * so a calendar open is that bar's own or the day before's (the SPY 7 May 2026 case: Mon 4 May).
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { weekStart } from "@/lib/harvester/universe/bar-features";
import { htfOpensAt, uturnAt, uturnShapeAt, uturnWithTrend } from "@/lib/harvester/universe/stp";
import { barFudge, groupMetrics, type Setup } from "./stp-sim";
import type { FunnelTrade } from "./funnel-sim";

/** computeStp needs 51 bars, so the old calendar U-turn could fire from bar 50. */
const MIN_BAR = 50;

export interface RemovedUturn {
  i: number;
  dir: 1 | -1;
  /** The trend bar (i − 3) is the 1st or 2nd session of its calendar week or month. */
  firstSessions: boolean;
}

/** Calendar-trend U-turns that the v2058 rolling-only rule rejects. */
export function removedUturns(bars: readonly DailyBar[]): RemovedUturn[] {
  const dates = bars.map((b) => barDateOf(b) ?? "");
  const out: RemovedUturn[] = [];
  for (let i = MIN_BAR; i < bars.length; i++) {
    if (!uturnShapeAt(bars, i)) continue;
    const cal = uturnWithTrend(bars, i, htfOpensAt(bars, i - 3));
    if (!cal || uturnAt(bars, i) === cal) continue;
    const t3 = i - 3;
    const nthIn = (key: (d: string) => string) => {
      let n = 0;
      for (let k = t3 - 1; k >= 0 && dates[k] && key(dates[k]) === key(dates[t3]); k--) n++;
      return n; // 0 = the first session
    };
    const firstSessions = !!dates[t3] && (nthIn(weekStart) < 2 || nthIn((d) => d.slice(0, 7)) < 2);
    out.push({ i, dir: cal, firstSessions });
  }
  return out;
}

/** The removed U-turns as setups (entry high + fudge, stop low − fudge; shorts mirrored), inside `sessions`. */
export function removedUturnSetups(symbol: string, bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, removed: readonly RemovedUturn[], sessions?: ReadonlySet<string>): Setup[] {
  const out: Setup[] = [];
  for (const r of removed) {
    const date = barDateOf(bars[r.i]) ?? "";
    const fudge = barFudge(atr[r.i]);
    if (!date || fudge == null || (sessions && !sessions.has(date))) continue;
    const b = bars[r.i];
    out.push({ variant: "calendar", htf: null, maState: null, sizeFactorAbs: null, symbol, date, i: r.i, dir: r.dir, type: r.dir === 1 ? "butn" : "brutn", firedRules: [], entry: r.dir === 1 ? b.high + fudge : b.low - fudge, stop: r.dir === 1 ? b.low - fudge : b.high + fudge, fudge });
  }
  return out;
}

export interface RemovedUturnStats {
  removed: number;
  long: number;
  short: number;
  firstSessions: number;
}

export const newRemovedUturnStats = (): RemovedUturnStats => ({ removed: 0, long: 0, short: 0, firstSessions: 0 });

export function addRemoved(stats: RemovedUturnStats, removed: readonly RemovedUturn[]): void {
  stats.removed += removed.length;
  stats.long += removed.filter((r) => r.dir === 1).length;
  stats.short += removed.filter((r) => r.dir === -1).length;
  stats.firstSessions += removed.filter((r) => r.firstSessions).length;
}

const r3 = (v: number | null) => (v == null ? "n/a" : v.toFixed(3));
const pct = (v: number | null) => (v == null ? "n/a" : `${(v * 100).toFixed(1)}%`);

export function removedUturnLines(trades: readonly FunnelTrade[], stats: RemovedUturnStats): string[] {
  const row = (label: string, ts: readonly FunnelTrade[]) => {
    const m = groupMetrics(ts);
    return `| ${label} | ${m.trades} | ${r3(m.expectancy)} | ${pct(m.winRate)} | ${pct(m.reached3RRate)} | ${m.controls} | ${r3(m.controlExpectancy)} |`;
  };
  const pick = (p: string) => trades.filter((t) => t.population === p && t.arm === "stop");
  const gated = pick("p3k3_uturn_removed");
  const all = pick("p3k3_uturn_removed_all");
  return [
    "## U-turns removed by the v2058 rolling-only trend rule (descriptive)",
    "",
    `The U-turn trend 3 bars back now uses only the rolling 5/20 opens (Chris, 2026-11-30, STP v2058); the calendar week/month condition is dropped. U-turns the old "calendar OR rolling" rule admitted that this rule rejects (the calendar-only ones): ${stats.removed} (${stats.long} butn, ${stats.short} brutn); for ${stats.firstSessions} the trend bar 3 sessions back was the 1st or 2nd session of a calendar week or month.`,
    "",
    "| group | trades | net exp R | win | reached 3R | controls | control exp R |",
    "|---|---|---|---|---|---|---|",
    row("removed U-turns under the P3-0k3 gates", gated),
    row("removed U-turns, no gates", all),
    row("removed, no gates, trend bar on the 1st or 2nd session of a week or month", all.filter((t) => t.uturnFirstSessions === true)),
    row("removed, no gates, trend bar later in the week and month", all.filter((t) => t.uturnFirstSessions === false)),
    "",
  ];
}
