/**
 * 23aj Exploration E18: top-down bias, market then sector (Chris, 2026-12-15). Log only: no default rule,
 * score, stage, label or Pine change. Every E18 try is a filter on the `p3k3_all` trades (every STP trigger
 * type, both directions, exit B, the p3k3 v2 size, stop entry), headline ATR14 at D >= $1.50, with each
 * trade's own matched control. Nothing is simulated differently: the bias state is computed at the trigger
 * day's close from bars <= D, and the tries only keep or drop trades.
 *
 * To run it alone on the NAS (from the repo root):
 *   docker compose --profile harvest build harvester && docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$(git rev-parse --short HEAD)" harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e18
 *
 * Chris: "Use the broader market and sector to set our bias. Start looking short, small size, if SPY closes
 * below the 50; more so with the 20 below the 50. The 200 is often too late. Then look at sectors following
 * through in a similar manner, sectors with an emerging trend. If no clear direction, go very small or not at all."
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { sma } from "@/lib/harvester/universe/bar-features";
import { isHeadline } from "./stp-sim";
import type { FunnelTrade } from "./funnel-sim";
import { promotionBar, slice, type E1Cuts, type Scored } from "./explore-e1";

export type BiasState = "UP" | "EARLY_UP" | "EARLY_DOWN" | "DOWN";
export const BIAS_STATES: readonly BiasState[] = ["UP", "EARLY_UP", "EARLY_DOWN", "DOWN"];
export const E18_VARIANTS = ["E18a", "E18b", "E18c-i", "E18c-ii", "E18d"] as const;
export type E18Variant = (typeof E18_VARIANTS)[number];
export const E18_TRIES = E18_VARIANTS.length;
/** The 20 / 50 SMA windows of the bias state. */
export const BIAS_FAST = 20;
export const BIAS_SLOW = 50;
/** E18c(i): the sector's SMA20 crossed SMA50 in the trade direction within this many sessions up to and including D. */
export const E18_CROSS_SESSIONS = 40;
/** E18c(ii): the sector's 1-month rank must beat its 1-quarter rank by at least this many places. */
export const E18_RANK_GAP = 2;
/** E18d: skip a trade with less room than this (ATR of the daily chart) to the nearest level. */
export const E18_ROOM_ATR = 1.0;
/** E18a: size multiplier in the early states (reported beside the unsized R). */
export const E18_EARLY_SIZE = 0.5;

export const E18_CHRIS_QUOTE =
  "Use the broader market and sector to set our bias. Start looking short, small size, if SPY closes below the 50; more so with the 20 below the 50. The 200 is often too late. Then look at sectors following through in a similar manner, sectors with an emerging trend. If no clear direction, go very small or not at all.";

const DESC: Record<E18Variant, string> = {
  E18a: "market bias: longs only when SPY is UP or EARLY_UP, shorts only when SPY is DOWN or EARLY_DOWN (early states also reported at 0.5x size)",
  E18b: "E18a plus the stock's sector SPDR in the same direction family as SPY (UP / EARLY_UP for longs, DOWN / EARLY_DOWN for shorts)",
  "E18c-i": "E18b plus an emerging sector trend: the sector's SMA20 crossed SMA50 in the trade direction within the prior 40 sessions (D included)",
  "E18c-ii": "E18b plus an emerging sector trend: the sector's 1-month rank (sec_rank_1m) better than its 1-quarter rank (sec_rank_1q) by at least 2 places (shorts mirrored: worse by at least 2)",
  E18d: "E18b plus room: skip longs with d_sr_res_atr < 1.0 and shorts with d_sr_sup_atr < 1.0 (no level above / below counts as room)",
};

/**
 * The bias state at bar i from closes up to i. Null with fewer than 50 bars, and when the close equals the
 * SMA50 exactly (the spec's four states leave that case open; it has no bias, so it is null and counted).
 */
export function biasStateAt(closes: readonly number[], i: number): BiasState | null {
  const slow = sma(closes, BIAS_SLOW, i);
  const fast = sma(closes, BIAS_FAST, i);
  if (slow == null || fast == null) return null;
  const c = closes[i];
  if (c > slow) return fast > slow ? "UP" : "EARLY_UP";
  if (c < slow) return fast < slow ? "DOWN" : "EARLY_DOWN";
  return null;
}

/** A cross of SMA20 through SMA50 at bar j: +1 up (20 above 50 now, not above the bar before), -1 down, 0 none; null without 51 bars. */
export function crossAt(closes: readonly number[], j: number): 1 | -1 | 0 | null {
  const f0 = sma(closes, BIAS_FAST, j - 1);
  const s0 = sma(closes, BIAS_SLOW, j - 1);
  const f1 = sma(closes, BIAS_FAST, j);
  const s1 = sma(closes, BIAS_SLOW, j);
  if (f0 == null || s0 == null || f1 == null || s1 == null) return null;
  if (f1 > s1 && f0 <= s0) return 1;
  if (f1 < s1 && f0 >= s0) return -1;
  return 0;
}

/**
 * Whether SMA20 crossed SMA50 in direction `dir` within the `n` sessions ending at bar i (i included).
 * Null when no bar of that window has a computable cross (insufficient history).
 */
export function crossWithin(closes: readonly number[], i: number, dir: 1 | -1, n = E18_CROSS_SESSIONS): boolean | null {
  let any = false;
  for (let j = Math.max(1, i - n + 1); j <= i; j++) {
    const c = crossAt(closes, j);
    if (c == null) continue;
    any = true;
    if (c === dir) return true;
  }
  return any ? false : null;
}

/** One series' bias by date, with the closes kept so the cross detector can run at any bar. */
export interface BiasSeries {
  states: Map<string, BiasState | null>;
  closes: number[];
  index: Map<string, number>;
}

export function biasSeries(bars: readonly DailyBar[]): BiasSeries {
  const closes = bars.map((b) => b.close);
  const states = new Map<string, BiasState | null>();
  const index = new Map<string, number>();
  bars.forEach((b, i) => {
    const d = barDateOf(b);
    if (!d) return;
    states.set(d, biasStateAt(closes, i));
    index.set(d, i);
  });
  return { states, closes, index };
}

export interface E18Context {
  spy: BiasSeries;
  /** Sector SPDR symbol -> its bias series (an ETF without cached bars is absent). */
  sectors: ReadonlyMap<string, BiasSeries>;
}

/** The family a direction needs: longs UP / EARLY_UP, shorts DOWN / EARLY_DOWN. */
export const inFamily = (s: BiasState | null, dir: 1 | -1): boolean => (dir === 1 ? s === "UP" || s === "EARLY_UP" : s === "DOWN" || s === "EARLY_DOWN");
export const isEarly = (s: BiasState | null): boolean => s === "EARLY_UP" || s === "EARLY_DOWN";

/** A trade with its stock's sector SPDR (null: the stock has no sector profile). */
export interface E18Row {
  t: FunnelTrade;
  sectorEtf: string | null;
}

/** Everything the tries read, from bars <= D. `null` = not computable (insufficient history, no data), never a default. */
export interface E18Tag {
  spy: BiasState | null;
  /** "no-sector": no profile sector or no cached ETF bars. Otherwise the sector's state (null = insufficient history). */
  sector: BiasState | null | "no-sector";
  cross: boolean | null;
  rank: boolean | null;
  room: boolean | null;
}

const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);

export function e18Tag(row: E18Row, ctx: E18Context): E18Tag {
  const { t } = row;
  const dir = t.dir as 1 | -1;
  const spy = ctx.spy.states.get(t.scanId) ?? null;
  const sec = row.sectorEtf ? ctx.sectors.get(row.sectorEtf) : null;
  const sector: E18Tag["sector"] = sec ? sec.states.get(t.scanId) ?? null : "no-sector";
  const si = sec?.index.get(t.scanId);
  const cross = sec && si != null ? crossWithin(sec.closes, si, dir) : null;
  const m = num(t.htf?.sec_rank_1m);
  const q = num(t.htf?.sec_rank_1q);
  const rank = m == null || q == null ? null : dir === 1 ? q - m >= E18_RANK_GAP : m - q >= E18_RANK_GAP;
  const lvl = t.htf ? num(dir === 1 ? t.htf.d_sr_res_atr : t.htf.d_sr_sup_atr) : undefined;
  const room = !t.htf ? null : lvl == null ? true : lvl >= E18_ROOM_ATR;
  return { spy, sector, cross, rank, room };
}

/** Whether a tagged trade is kept by a try. */
export function keeps(v: E18Variant, dir: 1 | -1, g: E18Tag): boolean {
  if (!inFamily(g.spy, dir)) return false;
  if (v === "E18a") return true;
  if (g.sector === "no-sector" || !inFamily(g.sector, dir)) return false;
  if (v === "E18b") return true;
  if (v === "E18c-i") return g.cross === true;
  if (v === "E18c-ii") return g.rank === true;
  return g.room === true;
}

/** The size weight of a trade in the sized R column: 0.5 in SPY's early states, else 1. */
export const sizeWeight = (g: E18Tag): number => (isEarly(g.spy) ? E18_EARLY_SIZE : 1);

/** Sessions per SPY state and state changes per year (a change = two consecutive non-null states that differ). */
export function spyYearTable(spy: BiasSeries, sessions: readonly string[]): Array<{ year: string; counts: Record<BiasState | "n/a", number>; changes: number }> {
  const byYear = new Map<string, { counts: Record<BiasState | "n/a", number>; changes: number }>();
  let prev: BiasState | null = null;
  for (const d of sessions) {
    const y = d.slice(0, 4);
    const row = byYear.get(y) ?? byYear.set(y, { counts: { UP: 0, EARLY_UP: 0, EARLY_DOWN: 0, DOWN: 0, "n/a": 0 }, changes: 0 }).get(y)!;
    const s = spy.states.get(d) ?? null;
    row.counts[s ?? "n/a"]++;
    if (s != null) {
      if (prev != null && prev !== s) row.changes++;
      prev = s;
    }
  }
  return [...byYear].sort(([a], [b]) => a.localeCompare(b)).map(([year, r]) => ({ year, ...r }));
}

const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "–");
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const head = (cols: readonly string[]) => [`| ${cols.join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`];
const dirName = (d: number) => (d === 1 ? "long" : "short");

interface Tagged {
  row: E18Row;
  g: E18Tag;
}

const scoredOf = (xs: readonly Tagged[], sized: boolean): Scored[] =>
  xs.map(({ row: { t }, g }) => {
    const w = sized ? sizeWeight(g) : 1;
    return { scanId: t.scanId, r: t.netR * w, control: t.controlNetR == null ? null : t.controlNetR * w };
  });
const vs = (s: ReturnType<typeof slice>) => (s.exp != null && s.control != null ? s.exp - s.control : null);
const totalR = (xs: readonly Tagged[], sized: boolean) => scoredOf(xs, sized).reduce((a, s) => a + s.r, 0);

/** Flag text when more than half of the short side's total R falls in 2022 (null when it doesn't, or the shorts lost). */
export function shortsFrom2022(xs: readonly Tagged[]): { total: number; in2022: number; share: number | null; flag: boolean } {
  const shorts = xs.filter((x) => x.row.t.dir === -1);
  const total = shorts.reduce((a, x) => a + x.row.t.netR, 0);
  const in2022 = shorts.filter((x) => x.row.t.scanId.startsWith("2022")).reduce((a, x) => a + x.row.t.netR, 0);
  const share = total > 0 ? in2022 / total : null;
  return { total, in2022, share, flag: share != null && share > 0.5 };
}

const stateLabel = (s: BiasState | null | "no-sector") => (s == null ? "n/a (history)" : s);

/** The E18 report (headline trades: ATR14 at D >= $1.50). */
export function e18Lines(
  all: readonly E18Row[],
  ctx: E18Context,
  meta: { date: string; commit: string; from: string; to: string; symbols: number; sessions: readonly string[]; cuts: E1Cuts; universe?: string; spot?: string[] },
): string[] {
  const base: Tagged[] = all.filter((r) => r.t.arm === "stop" && isHeadline(r.t)).map((row) => ({ row, g: e18Tag(row, ctx) }));
  const { mid, heldFrom } = meta.cuts;
  const years = [...new Set(base.map((x) => x.row.t.scanId.slice(0, 4)))].sort();
  const types = [...new Set(base.map((x) => x.row.t.type))].sort();
  const sets: Array<[string, Tagged[]]> = [["base (no filter)", base], ...E18_VARIANTS.map((v) => [v, base.filter((x) => keeps(v, x.row.t.dir as 1 | -1, x.g))] as [string, Tagged[]])];
  const out: string[] = [
    `# Exploration E18: top-down bias, market then sector (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23aj). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Every \`p3k3_all\` trade (every STP trigger type, both directions, P3-0k3 v2 size, stop entry, exit B with the event and earnings rules), headline subset ATR14 at D >= $1.50, each trade's own matched control. The ${E18_TRIES} tries were logged before this run. Count of tries: ${E18_TRIES}. Halves split at ${mid}; the newest 30% starts ${heldFrom ?? "–"}.`,
    "",
    `Chris, 2026-12-15: "${E18_CHRIS_QUOTE}"`,
    "",
    "Bias state at the trigger day's close, bars <= D only: UP = close > SMA50 and SMA20 > SMA50; EARLY_UP = close > SMA50 and SMA20 <= SMA50; EARLY_DOWN = close < SMA50 and SMA20 >= SMA50; DOWN = close < SMA50 and SMA20 < SMA50. Fewer than 50 bars, or a close exactly at the SMA50, gives no state (n/a). A try drops a trade whose state it needs and can't compute; those are counted below.",
    "",
    ...E18_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
    "",
    `The sized columns weigh a trade ${E18_EARLY_SIZE}x when SPY is in an early state (any try; the spec asks for it on E18a). Sector state uses the stock's profile sector SPDR (live profile, then the 23o research cache). Stocks with no sector profile or no cached sector ETF bars form the "no-sector" row; E18b to E18d can't confirm a sector for them and drop them.`,
    "",
    "Cells in the half and newest-30% columns are net exp R (vs control R).",
    "",
    "## Tries against the base",
    "",
    ...head(["set", "trades", "net exp R", "control exp R", "vs control R", "win rate", ">= 3R", "total R", `sized exp R (${E18_EARLY_SIZE}x early)`, "sized total R", "half 1", "half 2", "newest 30%"]),
  ];
  const part = (xs: readonly Tagged[], sized = false) => {
    const s = slice(scoredOf(xs, sized));
    return `${f(s.exp)} (${f(vs(s))})`;
  };
  for (const [name, xs] of sets) {
    const s = slice(scoredOf(xs, false));
    const sz = slice(scoredOf(xs, true));
    const rs = xs.map((x) => x.row.t.netR);
    out.push(
      `| ${name} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${f(vs(s))} | ${pct(rs.filter((r) => r > 0).length, rs.length)} | ${pct(rs.filter((r) => r >= 3).length, rs.length)} | ${f(totalR(xs, false), 1)} | ${f(sz.exp)} | ${f(totalR(xs, true), 1)} | ${part(xs.filter((x) => x.row.t.scanId < mid))} | ${part(xs.filter((x) => x.row.t.scanId >= mid))} | ${part(heldFrom ? xs.filter((x) => x.row.t.scanId >= heldFrom) : [])} |`,
    );
  }
  out.push("", "## Each try by type and direction (net exp R, control exp R, trades)", "", ...head(["set", "type", "direction", "trades", "net exp R", "control exp R", "vs control R"]));
  for (const [name, xs] of sets)
    for (const dir of [1, -1] as const) {
      const rowsFor = (label: string, ys: readonly Tagged[]) => {
        const s = slice(scoredOf(ys, false));
        if (s.n) out.push(`| ${name} | ${label} | ${dirName(dir)} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${f(vs(s))} |`);
      };
      const d = xs.filter((x) => x.row.t.dir === dir);
      rowsFor("all types", d);
      for (const ty of types) rowsFor(ty, d.filter((x) => x.row.t.type === ty));
    }
  out.push("", "## R by year (total net R, unsized)", "", ...head(["set", ...years]));
  for (const [name, xs] of sets) out.push(`| ${name} | ${years.map((y) => f(totalR(xs.filter((x) => x.row.t.scanId.startsWith(y)), false), 1)).join(" | ")} |`);
  out.push("", "## Short side and 2022", "", "Share of each set's short-side total net R that falls in 2022. A flag means more than half of a positive short total comes from that one year.", "", ...head(["set", "short trades", "short total R", "of which 2022", "2022 share", "flag"]));
  for (const [name, xs] of sets) {
    const sh = shortsFrom2022(xs);
    out.push(`| ${name} | ${xs.filter((x) => x.row.t.dir === -1).length} | ${f(sh.total, 1)} | ${f(sh.in2022, 1)} | ${sh.share == null ? "–" : pct(sh.in2022, sh.total)} | ${sh.flag ? "SHORT R MOSTLY FROM 2022" : sh.share == null ? "no (shorts net <= 0)" : "no"} |`);
  }
  out.push("", "## Promotion bar", "", "Unsized R, each try against its matched control; the sized E18a row weighs early-state trades 0.5x.", "");
  const bars: Array<[string, ReturnType<typeof promotionBar>]> = [...E18_VARIANTS.map((v, k) => [v, promotionBar(scoredOf(sets[k + 1][1], false), meta.cuts)] as [string, ReturnType<typeof promotionBar>]), ["E18a sized", promotionBar(scoredOf(sets[1][1], true), meta.cuts)]];
  out.push(...head(["try", ...bars[0][1].checks.map((c) => c.label), "verdict"]));
  for (const [v, bar] of bars) out.push(`| ${v} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} | ${bar.pass ? "PASS" : "fail"} |`);

  out.push("", "## Table 1: SPY state x direction x type (unsized, every base trade)", "", ...head(["SPY state", "direction", "type", "trades", "mean net R", "mean control R"]));
  const cell = (xs: readonly Tagged[]) => {
    const r = xs.map((x) => x.row.t.netR);
    const c = xs.map((x) => x.row.t.controlNetR).filter((x): x is number => x != null);
    return [r.length, f(mean(r)), f(mean(c))] as const;
  };
  const stateRows = (key: (g: E18Tag) => BiasState | null | "no-sector", states: ReadonlyArray<BiasState | null | "no-sector">) => {
    for (const s of states)
      for (const dir of [1, -1] as const) {
        const d = base.filter((x) => key(x.g) === s && x.row.t.dir === dir);
        if (d.length) out.push(`| ${stateLabel(s)} | ${dirName(dir)} | all types | ${cell(d).join(" | ")} |`);
        for (const ty of types) {
          const e = d.filter((x) => x.row.t.type === ty);
          if (e.length) out.push(`| ${stateLabel(s)} | ${dirName(dir)} | ${ty} | ${cell(e).join(" | ")} |`);
        }
      }
  };
  stateRows((g) => g.spy, [...BIAS_STATES, null]);
  out.push("", "## Table 2: sector state x direction x type (unsized, every base trade)", "", ...head(["sector state", "direction", "type", "trades", "mean net R", "mean control R"]));
  stateRows((g) => g.sector, [...BIAS_STATES, null, "no-sector"]);

  out.push("", "## Table 3: SPY sessions in each state, and state changes (whipsaw), by year", "", ...head(["year", ...BIAS_STATES, "n/a", "sessions", "state changes"]));
  for (const r of spyYearTable(ctx.spy, meta.sessions)) {
    const n = BIAS_STATES.reduce((a, s) => a + r.counts[s], 0) + r.counts["n/a"];
    out.push(`| ${r.year} | ${BIAS_STATES.map((s) => r.counts[s]).join(" | ")} | ${r.counts["n/a"]} | ${n} | ${r.changes} |`);
  }

  const nulls = (name: string, pick: (g: E18Tag) => boolean) => `| ${name} | ${base.filter((x) => pick(x.g)).length} |`;
  out.push("", "## Trades a try can't place (counted, never dropped silently)", "", ...head(["reason", "base trades"]));
  out.push(
    nulls("SPY state n/a (history or close at SMA50)", (g) => g.spy == null),
    nulls("no-sector (no profile sector or no cached sector ETF bars)", (g) => g.sector === "no-sector"),
    nulls("sector state n/a (history or close at SMA50)", (g) => g.sector == null),
    nulls("E18c-i cross not computable", (g) => g.cross == null),
    nulls("E18c-ii rank missing", (g) => g.rank == null),
    nulls("E18d no HTF row", (g) => g.room == null),
  );
  if (meta.spot?.length) out.push("", "## Spot check", "", ...meta.spot);
  out.push("", `Count of tries: ${E18_TRIES}.`, "");
  return out;
}

/** Spot-check lines for one trade (symbol, trigger date, type, direction): its SPY and sector states, or a note that it isn't in the run. */
export function e18Spot(all: readonly E18Row[], ctx: E18Context, q: { symbol: string; date: string; type: string; dir: 1 | -1 }): string[] {
  const hits = all.filter((r) => r.t.arm === "stop" && r.t.symbol === q.symbol && r.t.scanId === q.date && r.t.type === q.type && r.t.dir === q.dir);
  if (!hits.length) return [`- ${q.symbol} ${q.type} ${dirName(q.dir)} triggered ${q.date}: not in this run's trades.`];
  return hits.map((r) => {
    const g = e18Tag(r, ctx);
    return `- ${q.symbol} ${q.type} ${dirName(q.dir)} triggered ${q.date} (${r.t.population}${isHeadline(r.t) ? "" : ", ATR14 < $1.50 split"}): SPY ${stateLabel(g.spy)}, sector ${r.sectorEtf ?? "none"} ${stateLabel(g.sector)}; net R ${f(r.t.netR)}; kept by ${E18_VARIANTS.filter((v) => keeps(v, q.dir, g)).join(", ") || "no try"}.`;
  });
}

/** The pre-run experiment-log row for one try. */
export function e18ExperimentRow(v: E18Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E18 (23aj), 5-year backfill, a bias filter on p3k3_all (every STP trigger, both directions, headline ATR14 >= $1.50, exit B, matched controls), logged before the run: ${v}: ${DESC[v]}. State from SPY / sector SPDR bars up to D. Chris 2026-12-15, quoted in docs/DECISIONS.md. Judged against the PHASE3-PREREG promotion bar. Tries: ${E18_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration ${v} | pending | n/a | n/a | n/a | n/a | ${desc.replace(/\|/g, "/")} |`;
}
