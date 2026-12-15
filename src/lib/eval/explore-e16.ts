/**
 * 23ae Exploration E16: higher-timeframe inside bars and volatility contraction (docs/WORKFLOW.md 23ae;
 * Chris, 2026-12-14). Exploration only, longs only: no default rule, score, stage, label or Pine change.
 * Five tries, logged before the run.
 *
 * To run it alone on the NAS (from the repo root):
 *   docker compose --profile harvest build harvester && docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$(git rev-parse --short HEAD)" harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e16
 *
 * Weekly and monthly bars, inside bars and the MA stack are the 23j ones (htf-features.ts), completed
 * periods only. The trend context of an inside period k: the period before it (the mother bar) has a
 * 20-session daily closing high within the 10 sessions before k began, and the HTF SMAs through k are
 * stacked 10 > 20 > 50 (not the 23j `ma_stack`, which also needs 200). With fewer than 50 periods the flag
 * is null. A stub is not an inside period: k and its mother each need 3 sessions (week) or 15 (month).
 *
 * The HTF trigger candle sets the initial stop and size (existing STP rules); adds and exits are managed on
 * the daily chart (Chris 2026-12-14).
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { sma } from "@/lib/harvester/universe/bar-features";
import { insideAt } from "@/lib/harvester/universe/stp";
import { p3k3Candidates } from "./aligned-v2-sim";
import { p3kCandidates } from "./aligned-sim";
import { e3SymbolRun, type E3SymbolArgs } from "./e3-symbol";
import { promotionBar, slice, type E1Cuts, type Scored } from "./explore-e1";
import { median } from "./explore-e13";
import type { Regime } from "./explore-e15";
import { simulateFunnelSymbol, type Candidate, type FunnelCounts, type FunnelTrade, type Population, type StopRule } from "./funnel-sim";
import { buildTf, completedAt, type TfSeries } from "./htf-features";
import { isHeadline, type Scanned, type Setup } from "./stp-sim";

export const E16_VARIANTS = ["E16a", "E16b", "E16c", "E16d", "E16e"] as const;
export type E16Variant = (typeof E16_VARIANTS)[number];
export const E16_TRIES = E16_VARIANTS.length;
export const E16_BASE: Population = "e16_base";
export const E16_ENTRY = { E16c: { tf: "w", type: "e16c", population: "e16_E16c" }, E16d: { tf: "m", type: "e16d", population: "e16_E16d" } } as const;
export type E16Entry = keyof typeof E16_ENTRY;
const ENTRIES = Object.keys(E16_ENTRY) as E16Entry[];

export const E16_HIGH_SESSIONS = 20;
export const E16_HIGH_WITHIN = 10;
export const E16_TRIGGER_WITHIN = 10;
export const E16_HV_SHORT = 6;
export const E16_HV_LONG = 100;
export const E16_HV_RATIO = 0.5;
export const E16_WIDE_STOP_ATR = 2;
/** The fewest sessions an inside period and its mother period each need (a stub is really an inside day). */
export const E16_MIN_SESSIONS = { w: 3, m: 15 } as const;
export const E16_STACK = [10, 20, 50] as const;

/** The flags of a base trade at D (null: the input can't be computed). */
export interface E16Flags {
  E16a: boolean | null;
  E16b: boolean | null;
  E16e: boolean | null;
}

/** Whether the mother bar of period k has a 20-session daily closing high in the 10 sessions before k began. */
export function motherHighClose(daily: readonly DailyBar[], s: TfSeries, k: number): boolean {
  if (k < 1) return false;
  for (let x = Math.max(s.first[k - 1], s.first[k] - E16_HIGH_WITHIN, E16_HIGH_SESSIONS - 1); x < s.first[k]; x++) {
    let high = true;
    for (let i = x - E16_HIGH_SESSIONS + 1; i < x && high; i++) high = daily[x].close > daily[i].close;
    if (high) return true;
  }
  return false;
}

/** An inside bar at k where k or its mother period is too short to count. */
export function stubInsideAt(s: TfSeries, k: number): boolean {
  if (s.tf === "d" || !insideAt(s.bars, k)) return false;
  const min = E16_MIN_SESSIONS[s.tf];
  return s.last[k] - s.first[k] + 1 < min || s.last[k - 1] - s.first[k - 1] + 1 < min;
}

/**
 * "Inside period k with the trend context", cached by k. It reads only daily bars up to k's last session.
 * Null when the HTF stack can't be computed (fewer than 50 periods), whether or not k is an inside bar.
 */
export function insideContext(daily: readonly DailyBar[], s: TfSeries): (k: number) => boolean | null {
  const cache = new Map<number, boolean | null>();
  const closes = s.bars.map((b) => b.close);
  return (k) => {
    let v = cache.get(k);
    if (v === undefined) {
      const [a, b, c] = E16_STACK.map((p) => (k < 0 ? null : sma(closes, p, k)));
      v = a == null || b == null || c == null ? null : a > b && b > c && insideAt(s.bars, k) && !stubInsideAt(s, k) && motherHighClose(daily, s, k);
      cache.set(k, v);
    }
    return v;
  };
}

/** E16a / E16b: the flag of the last completed period at daily bar d. */
export function lastInsideAt(s: TfSeries, ctxAt: (k: number) => boolean | null, d: number): boolean | null {
  const k = completedAt(s, d) - 1;
  return k < 0 ? null : ctxAt(k);
}

const sd = (xs: readonly number[]) => {
  const m = xs.reduce((a, x) => a + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
};

/** E16e: 6-session over 100-session historical volatility (sample stdev of daily log returns) at d. */
export function hvRatioAt(bars: readonly DailyBar[], d: number): number | null {
  if (d < E16_HV_LONG) return null;
  const r: number[] = [];
  for (let i = d - E16_HV_LONG + 1; i <= d; i++) {
    if (!(bars[i].close > 0) || !(bars[i - 1].close > 0)) return null;
    r.push(Math.log(bars[i].close / bars[i - 1].close));
  }
  const long = sd(r);
  return long > 0 ? sd(r.slice(-E16_HV_SHORT)) / long : null;
}

export interface E16Signals {
  setups: Setup[];
  /** The stop rule of the trade and of its controls: the qualifying inside period's low − that bar's fudge. */
  stopRule: StopRule;
  /** Every bar whose close triggered, so controls never use one. */
  fired: Set<number>;
  /** Completed inside periods skipped as stubs, among those ending in the window. */
  stubPeriods: number;
  /** Completed non-stub inside periods whose trend context is null (no HTF stack), among those ending in the window. */
  nullPeriods: number;
  /** nullPeriods by the year of the period's last session. */
  nullByYear: Record<string, number>;
}

/**
 * E16c / E16d: the first daily close above the high of the latest completed inside period with the trend
 * context, within 10 sessions of its completing. Entry: a stop at the trigger day's high + fudge; initial
 * stop: the inside period's low − fudge. Long only.
 */
export function e16Signals(v: E16Entry, symbol: string, daily: readonly DailyBar[], info: Scanned["info"], sessions: ReadonlySet<string>): E16Signals {
  const { tf, type } = E16_ENTRY[v];
  const s = buildTf(daily, tf);
  const ctxAt = insideContext(daily, s);
  const setups: Setup[] = [];
  const fired = new Set<number>();
  /** The latest qualifying period completed before each daily bar. */
  const active: Array<number | null> = [];
  let stubPeriods = 0;
  let nullPeriods = 0;
  const nullByYear: Record<string, number> = {};
  let next = 0;
  let cur: number | null = null;
  let done = false;
  for (let d = 0; d < daily.length; d++) {
    for (; next < completedAt(s, d); next++) {
      const q = ctxAt(next);
      const endDate = barDateOf(daily[s.last[next]]) ?? "";
      if (sessions.has(endDate)) {
        if (stubInsideAt(s, next)) stubPeriods++;
        else if (q === null && insideAt(s.bars, next)) {
          nullPeriods++;
          nullByYear[endDate.slice(0, 4)] = (nullByYear[endDate.slice(0, 4)] ?? 0) + 1;
        }
      }
      if (q === true) {
        cur = next;
        done = false;
      }
    }
    active.push(cur);
    if (cur == null || done || d - s.last[cur] > E16_TRIGGER_WITHIN || !(daily[d].close > s.bars[cur].high)) continue;
    done = true;
    fired.add(d);
    const date = barDateOf(daily[d]) ?? "";
    const fudge = info[d]?.fudge;
    if (!sessions.has(date) || fudge == null) continue;
    setups.push({ variant: "calendar", htf: null, maState: null, sizeFactorAbs: null, symbol, date, i: d, dir: 1, type, firedRules: [type], entry: daily[d].high + fudge, stop: s.bars[cur].low - fudge, fudge });
  }
  const usable = (stop: number, entry: number) => (stop < entry ? stop : null);
  const stopRule: StopRule = {
    trade: (c) => usable(c.setup.stop, c.setup.entry),
    control: (k, dir, entry, fudge) => (dir === 1 && active[k] != null ? usable(s.bars[active[k]!].low - fudge, entry) : null),
  };
  return { setups, stopRule, fired, stubPeriods, nullPeriods, nullByYear };
}

export interface E16Counts extends FunnelCounts {
  triggers: number;
  earningsExcluded: number;
  stubPeriods: number;
  nullPeriods: number;
  nullByYear: Record<string, number>;
  /** The earliest session (over all symbols) with both the weekly and the monthly stack computable. */
  firstStack: string | null;
}
export type E16CountMap = Record<E16Entry, E16Counts>;
const zero = (): E16Counts => ({ candidates: 0, filled: 0, notFilled: 0, skippedOverlap: 0, sizeSkip: 0, noControl: 0, baseSkip: 0, stopSkip: 0, triggers: 0, earningsExcluded: 0, stubPeriods: 0, nullPeriods: 0, nullByYear: {}, firstStack: null });
export const newE16Counts = (): E16CountMap => ({ E16c: zero(), E16d: zero() });

/** The first session in the window at which the weekly and the monthly 10 > 20 > 50 stacks can both be computed, or null. */
export function firstStackSession(daily: readonly DailyBar[], weekly: TfSeries, monthly: TfSeries, sessions: ReadonlySet<string>): string | null {
  const ready = (s: TfSeries, closes: number[], d: number) => {
    const k = completedAt(s, d) - 1;
    return k >= 0 && E16_STACK.every((p) => sma(closes, p, k) != null);
  };
  const wc = weekly.bars.map((b) => b.close);
  const mc = monthly.bars.map((b) => b.close);
  for (let d = 0; d < daily.length; d++) {
    const date = barDateOf(daily[d]) ?? "";
    if (sessions.has(date) && ready(weekly, wc, d) && ready(monthly, mc, d)) return date;
  }
  return null;
}

/** One symbol: the E3 base tagged with the E16a / b / e flags, then the E16c and E16d runs. Adds to `counts`. */
export function e16SymbolTrades(a: Omit<E3SymbolArgs, "run" | "htf" | "secBars">, counts: E16CountMap): FunnelTrade[] {
  const { input, layers, ctx, sessions } = a;
  const bars = input.bars;
  const out: FunnelTrade[] = [];
  const base = e3SymbolRun({ ...a, secBars: null, htf: null, run: { population: E16_BASE } }).trades;
  const weekly = buildTf(bars, "w");
  const monthly = buildTf(bars, "m");
  const w = insideContext(bars, weekly);
  const m = insideContext(bars, monthly);
  const index = new Map(bars.map((b, i) => [barDateOf(b) ?? "", i]));
  for (const t of base) {
    const d = index.get(t.scanId)!;
    const hv = hvRatioAt(bars, d);
    t.e16 = { E16a: lastInsideAt(weekly, w, d), E16b: lastInsideAt(monthly, m, d), E16e: hv == null ? null : hv < E16_HV_RATIO };
  }
  out.push(...base);
  const first = firstStackSession(bars, weekly, monthly, sessions);
  for (const v of ENTRIES) {
    const cf = counts[v];
    if (first != null && (cf.firstStack == null || first < cf.firstStack)) cf.firstStack = first;
  }
  for (const v of ENTRIES) {
    const { type, population } = E16_ENTRY[v];
    const sig = e16Signals(v, input.symbol, bars, input.scanned.info, sessions);
    const c = counts[v];
    c.triggers += sig.setups.length;
    c.stubPeriods += sig.stubPeriods;
    c.nullPeriods += sig.nullPeriods;
    for (const [y, n] of Object.entries(sig.nullByYear)) c.nullByYear[y] = (c.nullByYear[y] ?? 0) + n;
    if (!sig.setups.length) continue;
    const inputX = { ...input, scanned: { ...input.scanned, setups: sig.setups, rollingSetups: [] } };
    const cands = p3k3Candidates(inputX, layers, ctx, p3kCandidates(inputX, layers, ctx, new Set([type])));
    c.earningsExcluded += cands.filter((x: Candidate) => x.earnings5 === true).length;
    const r = simulateFunnelSymbol(input, cands, population, "stop", ctx, { member: (x) => x.earnings5 !== true, size: () => 1, stopRule: sig.stopRule, controlExclude: (k) => sig.fired.has(k) });
    for (const k of Object.keys(r.counts) as Array<keyof FunnelCounts>) c[k] = (c[k] ?? 0) + (r.counts[k] ?? 0);
    out.push(...r.trades);
  }
  return out;
}

// ── Report ──────────────────────────────────────────────────────────────────────────────────────

const DESC: Record<E16Variant, string> = {
  E16a: "the BUTN-long base, kept when the last completed week at D is an inside week with the trend context",
  E16b: "the BUTN-long base, kept when the last completed month at D is an inside month with the trend context",
  E16c: "first daily close above the last completed inside week (trend context) within 10 sessions; stop entry at that day's high + fudge, stop at the week's low − fudge",
  E16d: "as E16c on the monthly chart",
  E16e: "the BUTN-long base, kept when 6-session historical volatility is below 50% of 100-session at D (Raschke)",
};

/** Each try's headline trades (ATR14 at D ≥ $1.50), and the bare base. */
export function e16Sets(all: readonly FunnelTrade[]): { base: FunnelTrade[]; sets: Record<E16Variant, FunnelTrade[]> } {
  const trades = all.filter((t) => t.arm === "stop" && isHeadline(t));
  const base = trades.filter((t) => t.population === E16_BASE);
  const flag = (k: keyof E16Flags) => base.filter((t) => t.e16?.[k] === true);
  const pick = (p: Population) => trades.filter((t) => t.population === p);
  return { base, sets: { E16a: flag("E16a"), E16b: flag("E16b"), E16c: pick(E16_ENTRY.E16c.population), E16d: pick(E16_ENTRY.E16d.population), E16e: flag("E16e") } };
}

const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "–");
const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const vs = (s: ReturnType<typeof slice>) => (s.exp != null && s.control != null ? s.exp - s.control : null);
const head = (cols: readonly string[]) => [`| ${cols.join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`];

export function e16Lines(
  all: readonly FunnelTrade[],
  dispersion: Regime,
  meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; counts: E16CountMap; universe?: string },
): string[] {
  const { base, sets } = e16Sets(all);
  const { mid, heldFrom } = meta.cuts;
  const rows: Array<[string, readonly FunnelTrade[]]> = [["base", base], ...E16_VARIANTS.map((v) => [v, sets[v]] as [string, FunnelTrade[]])];
  const years = [...new Set(rows.flatMap(([, ts]) => ts.map((t) => t.scanId.slice(0, 4))))].sort();
  const part = (ts: readonly FunnelTrade[]) => {
    const s = slice(scored(ts));
    return `${f(s.exp)} (${f(vs(s))})`;
  };
  const stop = (ts: readonly FunnelTrade[]) => {
    const m = median(ts.map((t) => t.stopAtr).filter((x): x is number => x != null));
    return `${f(m, 2)}${m != null && m > E16_WIDE_STOP_ATR ? " (above 2 ATR)" : ""}`;
  };
  const out: string[] = [
    `# Exploration E16: higher-timeframe inside bars and volatility contraction (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23ae). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Longs only, 23e base screen, earnings ≤ 5 excluded, size 1.0, exit B; headline ATR14 at D ≥ $1.50. The ${E16_TRIES} tries were logged before this run. Count of tries: ${E16_TRIES}. Halves split at ${mid}; the newest 30% starts ${heldFrom ?? "–"} (the base's cuts, as E3). "base" is the bare BUTN-long base, for reference.`,
    "",
    ...E16_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
    "",
    "Trend context: the period before the inside bar has a 20-session daily closing high within the 10 sessions before the inside bar began, and that timeframe's SMAs through the inside bar are stacked 10 > 20 > 50 (decided before any run; the 23j ma_stack also needs 200 periods, which the 5-year cache does not have). With fewer than 50 completed weeks or months the flag is null and the trade or period is not taken (see the null counts).",
    "",
    "E16b / E16d can only take trades once 50 completed months exist; read them as a 2025-26 sample.",
    "",
    "Weeks are the 23j ones, cut at month starts. An inside week counts only when it and the week before it each have at least 3 sessions, an inside month only when both have at least 15 (see the stub counts).",
    "",
    "E16c / d: the HTF trigger candle sets the initial stop and size (existing STP rules); adds and exits are managed on the daily chart.",
    "",
    "Half and newest-30% cells are net exp R (vs control R).",
    "",
    ...head(["try", "trades", "net exp R", "control exp R", "vs control R", "win rate", "≥ 3R", "total R", "half 1", "half 2", "newest 30%", "median stop (ATR14)", "in E15b high dispersion"]),
    ...rows.map(([name, ts]) => {
      const s = slice(scored(ts));
      return `| ${name} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${f(vs(s))} | ${pct(ts.filter((t) => t.netR > 0).length, ts.length)} | ${pct(ts.filter((t) => t.netR >= 3).length, ts.length)} | ${f(ts.reduce((a, t) => a + t.netR, 0), 1)} | ${part(ts.filter((t) => t.scanId < mid))} | ${part(ts.filter((t) => t.scanId >= mid))} | ${part(heldFrom ? ts.filter((t) => t.scanId >= heldFrom) : [])} | ${stop(ts)} | ${pct(ts.filter((t) => dispersion.get(t.scanId) === true).length, ts.length)} |`;
    }),
    "",
    "The E15b share is descriptive; a null regime counts as not high.",
    "",
    "**R by year (total net R):**",
    "",
    ...head(["try", ...years]),
    ...rows.map(([name, ts]) => `| ${name} | ${years.map((y) => f(ts.filter((t) => t.scanId.startsWith(y)).reduce((a, t) => a + t.netR, 0), 1)).join(" | ")} |`),
    "",
  ];
  const bars = E16_VARIANTS.map((v) => [v, promotionBar(scored(sets[v]), meta.cuts)] as const);
  out.push("**Promotion bar:**", "", ...head(["try", ...bars[0][1].checks.map((c) => c.label), "verdict"]));
  for (const [v, bar] of bars) out.push(`| ${v} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} | ${bar.pass ? "PASS" : "fail"} |`);
  out.push("", "**Null flags among the base trades:**", "", ...head(["try", "null", "of"]));
  for (const k of ["E16a", "E16b", "E16e"] as const) out.push(`| ${k} | ${base.filter((t) => (t.e16?.[k] ?? null) === null).length} | ${base.length} |`);
  const nullYears = [...new Set([...years, ...Object.keys(meta.counts.E16c.nullByYear), ...Object.keys(meta.counts.E16d.nullByYear)])].sort();
  const baseNulls = (k: keyof E16Flags) => {
    const byYear: Record<string, number> = {};
    for (const t of base) if ((t.e16?.[k] ?? null) === null) byYear[t.scanId.slice(0, 4)] = (byYear[t.scanId.slice(0, 4)] ?? 0) + 1;
    return byYear;
  };
  const nullRow = (name: string, byYear: Record<string, number>) => `| ${name} | ${nullYears.map((y) => byYear[y] ?? 0).join(" | ")} | ${nullYears.reduce((a, y) => a + (byYear[y] ?? 0), 0)} |`;
  out.push(
    "",
    "**Null stacks by year (a null trade or period is not taken):**",
    "",
    ...head(["try", ...nullYears, "total"]),
    nullRow("E16a (weekly stack null)", baseNulls("E16a")),
    nullRow("E16b (monthly stack null)", baseNulls("E16b")),
    nullRow("E16c (inside weeks, stack null)", meta.counts.E16c.nullByYear),
    nullRow("E16d (inside months, stack null)", meta.counts.E16d.nullByYear),
    nullRow("E16e (no stack: volatility null)", baseNulls("E16e")),
    "",
    `First session with both the weekly and the monthly stack non-null: ${meta.counts.E16c.firstStack ?? "–"}.`,
  );
  out.push("", "**E16c / E16d triggers and skips (before the headline ATR cut):**", "", ...head(["try", "stub inside periods skipped", "inside periods with a null stack", "triggers", "earnings ≤ 5", "base screen", "overlap", "not filled", "size", "unusable stop", "filled", "no control"]));
  for (const v of ENTRIES) {
    const c = meta.counts[v];
    out.push(`| ${v} | ${c.stubPeriods} | ${c.nullPeriods} | ${c.triggers} | ${c.earningsExcluded} | ${c.baseSkip ?? 0} | ${c.skippedOverlap} | ${c.notFilled} | ${c.sizeSkip} | ${c.stopSkip ?? 0} | ${c.filled} | ${c.noControl} |`);
  }
  out.push("", `A PASS is a candidate for one vault run (23b), not a result. Count of tries: ${E16_TRIES}.`, "");
  return out;
}

/** The pre-run experiment-log row for one try. */
export function e16ExperimentRow(v: E16Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E16 (23ae), 5-year backfill, long only (23e base screen, earnings ≤ 5 excluded, size 1.0, exit B), logged before the run: ${v}: ${DESC[v]}. Judged against the PHASE3-PREREG promotion bar. Tries: ${E16_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration ${v} | pending | n/a | n/a | n/a | n/a | ${desc.replace(/\|/g, "/")} |`;
}
