/**
 * 22x: RSP/SPY breadth split (docs/PHASE3-PREP.md, "Amendment, RSP/SPY breadth split", Chris
 * 2026-11-30). Descriptive only: no gate, no verdict. Pure; the flag at D uses bars ≤ D only.
 *
 * ratio = RSP close ÷ SPY close. narrow: ratio < its 20-session SMA and that SMA below its value 5
 * sessions earlier (SPY's gains concentrated in a few mega-caps); broad: the mirror; else mixed.
 * A missing RSP (or SPY) close anywhere in the 25 sessions the flag needs → null, not mixed.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { groupMetrics } from "./stp-sim";
import { timeSplit } from "./rules";
import type { FunnelTrade } from "./funnel-sim";

export const BREADTH_ETF = "RSP";
export const BREADTH_SMA = 20;
export const BREADTH_SLOPE = 5;

export type Breadth = "narrow" | "mixed" | "broad";

export interface BreadthAt {
  breadth: Breadth | null;
  ratio: number | null;
}

/** 23o: the 22x rule on any ratio. "above" = the role breadth calls broad, "below" = narrow. */
export type RatioState = "below" | "mixed" | "above";

export interface RatioAt {
  state: RatioState | null;
  /** other close ÷ base close on the date. */
  ratio: number | null;
  /** The ratio's 20-session SMA on the date (null when any of the 20 is missing). */
  sma: number | null;
}

/**
 * 23o: the 22x rule for any pair, on every `base` session (keyed by date): ratio = other close ÷ base
 * close; below = ratio < its 20-session SMA and that SMA below its value 5 sessions earlier; above = the
 * mirror; else mixed. A missing close in the 25 sessions it needs → null. Bars ≤ D only.
 */
export function ratioStateSeries(base: readonly DailyBar[], other: readonly DailyBar[]): Map<string, RatioAt> {
  const otherClose = new Map<string, number>();
  for (const b of other) {
    const d = barDateOf(b);
    if (d && Number.isFinite(b.close)) otherClose.set(d, b.close);
  }
  const dates = base.map((b) => barDateOf(b) ?? "");
  const ratio = base.map((b, j) => {
    const r = otherClose.get(dates[j]);
    return r != null && b.close > 0 && Number.isFinite(b.close) ? r / b.close : null;
  });
  const smaAt = (j: number): number | null => {
    if (j - BREADTH_SMA + 1 < 0) return null;
    let s = 0;
    for (let k = j - BREADTH_SMA + 1; k <= j; k++) {
      const v = ratio[k];
      if (v == null) return null;
      s += v;
    }
    return s / BREADTH_SMA;
  };
  const out = new Map<string, RatioAt>();
  for (let j = 0; j < base.length; j++) {
    if (!dates[j]) continue;
    const r = ratio[j];
    const sma = smaAt(j);
    const prev = smaAt(j - BREADTH_SLOPE);
    let state: RatioState | null = null;
    if (r != null && sma != null && prev != null) state = r < sma && sma < prev ? "below" : r > sma && sma > prev ? "above" : "mixed";
    out.set(dates[j], { state, ratio: r, sma });
  }
  return out;
}

const BREADTH_OF: Record<RatioState, Breadth> = { below: "narrow", mixed: "mixed", above: "broad" };

/** The breadth flag on every SPY session (keyed by date). */
export function breadthSeries(spy: readonly DailyBar[], rsp: readonly DailyBar[]): Map<string, BreadthAt> {
  const out = new Map<string, BreadthAt>();
  for (const [d, r] of ratioStateSeries(spy, rsp)) out.set(d, { breadth: r.state == null ? null : BREADTH_OF[r.state], ratio: r.ratio });
  return out;
}

/** The flag on the last SPY session (live). */
export function breadthToday(spy: readonly DailyBar[], rsp: readonly DailyBar[]): BreadthAt {
  const last = spy.length ? barDateOf(spy[spy.length - 1]) : null;
  return (last && breadthSeries(spy, rsp).get(last)) || { breadth: null, ratio: null };
}

// ── Report ───────────────────────────────────────────────────────────────────────


const r3 = (v: number | null) => (v == null ? "n/a" : v.toFixed(3));
const pct = (v: number | null) => (v == null ? "n/a" : `${(v * 100).toFixed(1)}%`);
const LEVELS: ReadonlyArray<Breadth | null> = ["narrow", "mixed", "broad", null];

/**
 * Every population of each family split by the breadth flag at the trigger (stop entry), long and
 * short, full sample and held out (newest 30% of that family's trades). Descriptive: no verdicts.
 */
export function breadthLines(trades: readonly FunnelTrade[], families: ReadonlyArray<readonly [string, readonly string[]]>, counts: Record<Breadth | "none", number>): string[] {
  const out: string[] = [
    "## RSP/SPY breadth split (descriptive)",
    "",
    `Breadth at the trigger: ratio = RSP close ÷ SPY close; narrow = ratio below its 20-session SMA and that SMA lower than 5 sessions earlier; broad = the mirror; else mixed; n/a = RSP or SPY missing in the 25 sessions it needs. Sessions in the window: narrow ${counts.narrow}, mixed ${counts.mixed}, broad ${counts.broad}, n/a ${counts.none}. No gate and no verdict.`,
    "",
  ];
  for (const [family, pops] of families) {
    const fam = trades.filter((t) => t.arm === "stop" && pops.includes(t.population));
    if (!fam.length) continue;
    const held = new Set(timeSplit(fam).test.map((t) => t.scanId));
    out.push(`**${family}**`, "", "| population | dir | breadth | trades | exp R | win | reached 3R | held-out trades | held-out exp R | held-out win | held-out 3R |", "|---|---|---|---|---|---|---|---|---|---|---|");
    for (const p of pops)
      for (const d of [1, -1] as const)
        for (const lv of LEVELS) {
          const ts = fam.filter((t) => t.population === p && t.dir === d && (t.breadth ?? null) === lv);
          if (!ts.length) continue;
          const a = groupMetrics(ts);
          const h = groupMetrics(ts.filter((t) => held.has(t.scanId)));
          out.push(`| ${p} | ${d === 1 ? "long" : "short"} | ${lv ?? "n/a"} | ${a.trades} | ${r3(a.expectancy)} | ${pct(a.winRate)} | ${pct(a.reached3RRate)} | ${h.trades} | ${r3(h.expectancy)} | ${pct(h.winRate)} | ${pct(h.reached3RRate)} |`);
        }
    out.push("");
  }
  return out;
}
