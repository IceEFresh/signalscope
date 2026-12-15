/**
 * 23aj Exploration E18: top-down bias, market then sector (Chris, 2026-12-15). Log only: no default rule,
 * score, stage, label or Pine change. Every E18 try is a filter on the `p3k3_all` trades (every STP trigger
 * type, both directions, exit B, the p3k3 v2 size, stop entry), headline ATR14 at D >= $1.50, with each
 * trade's own matched control. Nothing is simulated differently: the bias state is computed at the trigger
 * day's close from bars <= D, and the tries only size (ladder, sector multiplier) or drop trades. Since the
 * 2026-12-15 amendment both directions are always allowed; SPY's state sets a size per direction.
 *
 * To run it alone on the NAS (from the repo root):
 *   docker compose --profile harvest build harvester && docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$(git rev-parse --short HEAD)" harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e18
 *
 * Chris: "Use the broader market and sector to set our bias. Start looking short, small size, if SPY closes
 * below the 50; more so with the 20 below the 50. The 200 is often too late. Then look at sectors following
 * through in a similar manner, sectors with an emerging trend. If no clear direction, go very small or not at all."
 * Amendment, 2026-12-15 (see E18_CHRIS_QUOTE_2): the on/off gate became a size ladder.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { sma } from "@/lib/harvester/universe/bar-features";
import { htfOpensAt, maState } from "@/lib/harvester/universe/stp";
import { isHeadline } from "./stp-sim";
import type { FunnelTrade } from "./funnel-sim";
import { promotionBar, slice, type E1Cuts, type Scored } from "./explore-e1";


export type BiasState = "UP" | "EARLY_UP" | "EARLY_DOWN" | "DOWN";
export const BIAS_STATES: readonly BiasState[] = ["UP", "EARLY_UP", "EARLY_DOWN", "DOWN"];
export const E18_VARIANTS = ["E18a", "E18b", "E18b-halve", "E18c-i", "E18c-ii", "E18d", "E18-stp-ma", "E18-stp-htf"] as const;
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
/** Size of a trade (either direction) in an STP state with no direction (stp_ma_state 0, stp_htf_opens +-0.5 or 0). */
export const E18_NEUTRAL_SIZE = 0.5;
/** Sector layer: multiplier when the sector SPDR's state is not in SPY's family. */
export const E18_SECTOR_DISAGREE = 0.5;

/**
 * Chris's size ladder (2026-12-15 amendment): size per trade by SPY state, both directions always allowed.
 * EARLY_UP short = 0.75 is the reviewer's mirror assumption, not Chris's number.
 */
export const E18_LADDER: Record<BiasState, { long: number; short: number }> = {
  UP: { long: 1.0, short: 0.25 },
  EARLY_DOWN: { long: 0.75, short: 0.25 },
  DOWN: { long: 0.25, short: 0.75 },
  EARLY_UP: { long: 0.25, short: 0.75 },
};
export const ladderSize = (s: BiasState | null, dir: 1 | -1): number => (s == null ? 0 : dir === 1 ? E18_LADDER[s].long : E18_LADDER[s].short);

export const E18_CHRIS_QUOTE =
  "Use the broader market and sector to set our bias. Start looking short, small size, if SPY closes below the 50; more so with the 20 below the 50. The 200 is often too late. Then look at sectors following through in a similar manner, sectors with an emerging trend. If no clear direction, go very small or not at all.";
export const E18_CHRIS_QUOTE_2 =
  "50 day test... this is where my bias begins to get short, in small size. It's not where I'm 100% short. I'd probably be looking 75% long, 25% short. And we want to be looking in sectors that are lining up the same way.";
export const E18_CHRIS_QUOTE_3 = "At DOWN, our MAs are in bearish alignment so I would be 75% bearish in bias. For EARLY_UP, I'd be 25% long.";

const DESC: Record<E18Variant, string> = {
  E18a: "market bias as a size ladder, no gate: every trade, both directions, sized by SPY's state (UP 1.0 long / 0.25 short, EARLY_DOWN 0.75 / 0.25, DOWN 0.25 / 0.75, EARLY_UP 0.25 / 0.75, the last a mirror assumption); no SPY state, size 0",
  E18b: "E18a plus the stock's sector SPDR in the same family as SPY (UP / EARLY_UP vs DOWN / EARLY_DOWN); trades whose sector disagrees with SPY, has no profile or has no state are dropped",
  "E18b-halve": "E18a with the sector as a multiplier instead of a drop: x1.0 when the sector SPDR is in SPY's family, x0.5 when not; no sector profile or no sector state, x1.0 (counted in its own row)",
  "E18c-i": "E18b-halve sizing on trades whose sector SMA20 crossed SMA50 in the trade direction within the prior 40 sessions (D included); others dropped",
  "E18c-ii": "E18b-halve sizing on trades whose sector 1-month rank (sec_rank_1m) is better than its 1-quarter rank (sec_rank_1q) by at least 2 places (shorts mirrored: worse by at least 2); others dropped",
  E18d: "E18b-halve sizing on trades with room: skip longs with d_sr_res_atr < 1.0 and shorts with d_sr_sup_atr < 1.0 (no level above / below counts as room)",
  "E18-stp-ma": "the E18b-halve ladder driven by Chris's stp_ma_state on SPY (+1 uses the UP weights, -1 the DOWN weights, 0 its own row at 0.5 / 0.5) and on the sector (multiplier x1.0 in the same sign family, x0.5 otherwise)",
  "E18-stp-htf": "the same driven by stp_htf_opens (+1 UP weights, -1 DOWN weights; +0.5, -0.5 and 0 each their own row at 0.5 / 0.5; the sector multiplier by sign)",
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
  /** stp_ma_state (docs/STP-SIGNALS.md) at each date's close; null without 50 bars. */
  ma: Map<string, number | null>;
  /** stp_htf_opens at each date's close; null when the week or month open may start before the window. */
  htf: Map<string, number | null>;
  closes: number[];
  index: Map<string, number>;
}

export function biasSeries(bars: readonly DailyBar[]): BiasSeries {
  const closes = bars.map((b) => b.close);
  const states = new Map<string, BiasState | null>();
  const ma = new Map<string, number | null>();
  const htf = new Map<string, number | null>();
  const index = new Map<string, number>();
  bars.forEach((b, i) => {
    const d = barDateOf(b);
    if (!d) return;
    states.set(d, biasStateAt(closes, i));
    ma.set(d, maState(b.close, sma(closes, BIAS_FAST, i), sma(closes, BIAS_SLOW, i)));
    htf.set(d, htfOpensAt(bars, i));
    index.set(d, i);
  });
  return { states, ma, htf, closes, index };
}

export interface E18Context {
  spy: BiasSeries;
  /** Sector SPDR symbol -> its bias series (an ETF without cached bars is absent). */
  sectors: ReadonlyMap<string, BiasSeries>;
}

/** The family a direction needs: longs UP / EARLY_UP, shorts DOWN / EARLY_DOWN. */
export const inFamily = (s: BiasState | null, dir: 1 | -1): boolean => (dir === 1 ? s === "UP" || s === "EARLY_UP" : s === "DOWN" || s === "EARLY_DOWN");
export const isEarly = (s: BiasState | null): boolean => s === "EARLY_UP" || s === "EARLY_DOWN";
/** A state's family regardless of direction: "up" (UP, EARLY_UP) or "down" (DOWN, EARLY_DOWN). */
export const familyOf = (s: BiasState | null): "up" | "down" | null => (s === "UP" || s === "EARLY_UP" ? "up" : s === "DOWN" || s === "EARLY_DOWN" ? "down" : null);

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
  /** STP script states of SPY and the sector at D (stp_ma_state, stp_htf_opens). */
  spyMa: number | null;
  secMa: number | null | "no-sector";
  spyHtf: number | null;
  secHtf: number | null | "no-sector";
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
  const spyMa = ctx.spy.ma.get(t.scanId) ?? null;
  const spyHtf = ctx.spy.htf.get(t.scanId) ?? null;
  const secMa: E18Tag["secMa"] = sec ? sec.ma.get(t.scanId) ?? null : "no-sector";
  const secHtf: E18Tag["secHtf"] = sec ? sec.htf.get(t.scanId) ?? null : "no-sector";
  return { spy, sector, cross, rank, room, spyMa, secMa, spyHtf, secHtf };
}

/** How the sector SPDR relates to SPY at D (the sector layer's row). */
export type SectorRel = "same" | "different" | "no-sector" | "sector n/a" | "SPY n/a";
export const SECTOR_RELS: readonly SectorRel[] = ["same", "different", "no-sector", "sector n/a", "SPY n/a"];

export function sectorRel(g: Pick<E18Tag, "spy" | "sector">): SectorRel {
  if (g.sector === "no-sector") return "no-sector";
  if (g.sector == null) return "sector n/a";
  if (g.spy == null) return "SPY n/a";
  return familyOf(g.spy) === familyOf(g.sector) ? "same" : "different";
}

/** Sector multiplier: x1.0 in SPY's family, x0.5 when not. No sector profile, no sector state or no SPY state: x1.0. */
export const sectorMult = (g: Pick<E18Tag, "spy" | "sector">): number => (sectorRel(g) === "different" ? E18_SECTOR_DISAGREE : 1);

/** STP ladder weights: +1 uses the UP weights, -1 the DOWN weights, any other state (0, +-0.5) 0.5; null (not computable) 0. */
export function stpLadderSize(v: number | null, dir: 1 | -1): number {
  if (v == null) return 0;
  if (v === 1) return ladderSize("UP", dir);
  if (v === -1) return ladderSize("DOWN", dir);
  return E18_NEUTRAL_SIZE;
}
const stpFamily = (v: number): "up" | "down" | "flat" => (v > 0 ? "up" : v < 0 ? "down" : "flat");
/** STP sector multiplier by sign family (up, down, flat); a missing sector or SPY state is x1.0. */
export const stpSectorMult = (spy: number | null, sec: number | null | "no-sector"): number => (spy == null || sec == null || sec === "no-sector" ? 1 : stpFamily(spy) === stpFamily(sec) ? 1 : E18_SECTOR_DISAGREE);

/** The size a try gives a tagged trade (0: dropped). */
export function sizeOf(v: E18Variant, dir: 1 | -1, g: E18Tag): number {
  const lad = ladderSize(g.spy, dir);
  const mult = sectorMult(g);
  switch (v) {
    case "E18a":
      return lad;
    case "E18b": {
      const r = sectorRel(g);
      return r === "same" ? lad : 0;
    }
    case "E18b-halve":
      return lad * mult;
    case "E18c-i":
      return g.cross === true ? lad * mult : 0;
    case "E18c-ii":
      return g.rank === true ? lad * mult : 0;
    case "E18d":
      return g.room === true ? lad * mult : 0;
    case "E18-stp-ma":
      return stpLadderSize(g.spyMa, dir) * stpSectorMult(g.spyMa, g.secMa);
    case "E18-stp-htf":
      return stpLadderSize(g.spyHtf, dir) * stpSectorMult(g.spyHtf, g.secHtf);
  }
}

/** Whether a tagged trade is in a try's set (its size is above 0). */
export const keeps = (v: E18Variant, dir: 1 | -1, g: E18Tag): boolean => sizeOf(v, dir, g) > 0;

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
  /** The try's size for this trade (1 in the base set). */
  w: number;
}

/** R and matched control scaled by the size (the sized series the slices and the promotion bar read). */
const scoredOf = (xs: readonly Tagged[], sized: boolean): Scored[] =>
  xs.map(({ row: { t }, w: size }) => {
    const w = sized ? size : 1;
    return { scanId: t.scanId, r: t.netR * w, control: t.controlNetR == null ? null : t.controlNetR * w };
  });
const vs = (s: ReturnType<typeof slice>) => (s.exp != null && s.control != null ? s.exp - s.control : null);
const totalR = (xs: readonly Tagged[], sized: boolean) => scoredOf(xs, sized).reduce((a, s) => a + s.r, 0);

/** Sized-weighted statistics: sum(size x R) / sum(size) is R per unit of risk deployed. */
export interface Weighted {
  n: number;
  /** Sum of sizes: the risk deployed, in units of one full-size trade's risk. */
  risk: number;
  /** Sum of size x R. */
  sizedR: number;
  /** sum(size x R) / sum(size), the sized-weighted R per trade and R per unit of risk deployed. */
  perRisk: number | null;
  /** sum(size x R) / n. */
  perTrade: number | null;
  /** Same weighting on the matched control (trades with a control only). */
  control: number | null;
}

export function weighted(xs: ReadonlyArray<{ t: FunnelTrade; w: number }>): Weighted {
  const risk = xs.reduce((a, x) => a + x.w, 0);
  const sizedR = xs.reduce((a, x) => a + x.w * x.t.netR, 0);
  const wc = xs.filter((x) => x.t.controlNetR != null);
  const cRisk = wc.reduce((a, x) => a + x.w, 0);
  const cR = wc.reduce((a, x) => a + x.w * (x.t.controlNetR as number), 0);
  return { n: xs.length, risk, sizedR, perRisk: risk > 0 ? sizedR / risk : null, perTrade: xs.length ? sizedR / xs.length : null, control: cRisk > 0 ? cR / cRisk : null };
}
const wOf = (xs: readonly Tagged[]) => weighted(xs.map((x) => ({ t: x.row.t, w: x.w })));

/** Flag text when more than half of the short side's total R falls in 2022 (null when it doesn't, or the shorts lost). */
export function shortsFrom2022(xs: ReadonlyArray<{ row: E18Row }>): { total: number; in2022: number; share: number | null; flag: boolean } {
  const shorts = xs.filter((x) => x.row.t.dir === -1);
  const total = shorts.reduce((a, x) => a + x.row.t.netR, 0);
  const in2022 = shorts.filter((x) => x.row.t.scanId.startsWith("2022")).reduce((a, x) => a + x.row.t.netR, 0);
  const share = total > 0 ? in2022 / total : null;
  return { total, in2022, share, flag: share != null && share > 0.5 };
}

const stateLabel = (s: BiasState | null | "no-sector") => (s == null ? "n/a (history)" : s);
const numLabel = (v: number | null | "no-sector") => (v === "no-sector" ? "no-sector" : v == null ? "n/a" : v > 0 ? `+${v}` : `${v}`);

/** The E18 report (headline trades: ATR14 at D >= $1.50). */
export function e18Lines(
  all: readonly E18Row[],
  ctx: E18Context,
  meta: { date: string; commit: string; from: string; to: string; symbols: number; sessions: readonly string[]; cuts: E1Cuts; universe?: string; spot?: string[] },
): string[] {
  const tagged = all.filter((r) => r.t.arm === "stop" && isHeadline(r.t)).map((row) => ({ row, g: e18Tag(row, ctx) }));
  const base: Tagged[] = tagged.map((x) => ({ ...x, w: 1 }));
  const { mid, heldFrom } = meta.cuts;
  const years = [...new Set(base.map((x) => x.row.t.scanId.slice(0, 4)))].sort();
  const types = [...new Set(base.map((x) => x.row.t.type))].sort();
  const setOf = (v: E18Variant): Tagged[] =>
    tagged.map((x) => ({ ...x, w: sizeOf(v, x.row.t.dir as 1 | -1, x.g) })).filter((x) => x.w > 0);
  const sets: Array<[string, Tagged[]]> = [["base (no filter)", base], ...E18_VARIANTS.map((v) => [v, setOf(v)] as [string, Tagged[]])];
  const out: string[] = [
    `# Exploration E18: top-down bias, market then sector (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23aj). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Every \`p3k3_all\` trade (every STP trigger type, both directions, P3-0k3 v2 size, stop entry, exit B with the event and earnings rules), headline subset ATR14 at D >= $1.50, each trade's own matched control. The ${E18_TRIES} tries were logged before this run. Count of tries: ${E18_TRIES}. Halves split at ${mid}; the newest 30% starts ${heldFrom ?? "–"}.`,
    "",
    `Chris, 2026-12-15: "${E18_CHRIS_QUOTE}"`,
    "",
    `Chris, 2026-12-15 (10:05 PT): "${E18_CHRIS_QUOTE_2}"`,
    "",
    `Chris, 2026-12-15 (11:13 PT): "${E18_CHRIS_QUOTE_3}"`,
    "",
    "Bias state at the trigger day's close, bars <= D only: UP = close > SMA50 and SMA20 > SMA50; EARLY_UP = close > SMA50 and SMA20 <= SMA50; EARLY_DOWN = close < SMA50 and SMA20 >= SMA50; DOWN = close < SMA50 and SMA20 < SMA50. Fewer than 50 bars, or a close exactly at the SMA50, gives no state (n/a). A try gives a trade with no SPY state size 0 (dropped, counted below).",
    "",
    "Size ladder (a size factor per trade; both directions are always allowed):",
    "",
    ...head(["SPY state", "long size", "short size"]),
    ...BIAS_STATES.map((s) => `| ${s} | ${E18_LADDER[s].long} | ${E18_LADDER[s].short}${s === "EARLY_UP" ? " (reviewer's mirror assumption, not Chris's number)" : ""} |`),
    "",
    ...E18_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
    "",
    `Sector layer: x1.0 when the stock's profile sector SPDR is in the same family as SPY (UP / EARLY_UP vs DOWN / EARLY_DOWN), x${E18_SECTOR_DISAGREE} when not. A stock with no sector profile or no cached sector ETF bars gets x1.0 and forms the "no-sector" row; so does one whose sector state isn't computable. The sector comes from the live profile, then the 23o research cache.`,
    "",
    `Reading the columns: **unsized exp R** is the mean net R per trade. **Risk deployed** is the sum of sizes (one full-size trade = 1). **Sized total R** is the sum of size x R. **R per unit risk** (the sized-weighted R) is sized total R / risk deployed. **Sized R per trade** is sized total R / trades. The matched control gets the same weights. Cells in the half and newest-30% columns are R per unit risk (vs control). The promotion bar runs on size x R, each try against its control scaled the same way.`,
    "",
    "## Tries against the base",
    "",
    ...head(["set", "trades", "unsized exp R", "control exp R", "vs control R", "win rate", ">= 3R", "unsized total R", "risk deployed", "sized total R", "R per unit risk", "control per unit risk", "sized R per trade", "half 1", "half 2", "newest 30%"]),
  ];
  const part = (xs: readonly Tagged[]) => {
    const w = wOf(xs);
    return `${f(w.perRisk)} (${f(w.perRisk != null && w.control != null ? w.perRisk - w.control : null)})`;
  };
  for (const [name, xs] of sets) {
    const s = slice(scoredOf(xs, false));
    const w = wOf(xs);
    const rs = xs.map((x) => x.row.t.netR);
    out.push(
      `| ${name} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${f(vs(s))} | ${pct(rs.filter((r) => r > 0).length, rs.length)} | ${pct(rs.filter((r) => r >= 3).length, rs.length)} | ${f(totalR(xs, false), 1)} | ${f(w.risk, 1)} | ${f(w.sizedR, 1)} | ${f(w.perRisk)} | ${f(w.control)} | ${f(w.perTrade)} | ${part(xs.filter((x) => x.row.t.scanId < mid))} | ${part(xs.filter((x) => x.row.t.scanId >= mid))} | ${part(heldFrom ? xs.filter((x) => x.row.t.scanId >= heldFrom) : [])} |`,
    );
  }
  out.push("", "## Each try by type and direction", "", ...head(["set", "type", "direction", "trades", "unsized exp R", "control exp R", "vs control R", "risk deployed", "R per unit risk"]));
  for (const [name, xs] of sets)
    for (const dir of [1, -1] as const) {
      const rowsFor = (label: string, ys: readonly Tagged[]) => {
        const s = slice(scoredOf(ys, false));
        const w = wOf(ys);
        if (s.n) out.push(`| ${name} | ${label} | ${dirName(dir)} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${f(vs(s))} | ${f(w.risk, 1)} | ${f(w.perRisk)} |`);
      };
      const d = xs.filter((x) => x.row.t.dir === dir);
      rowsFor("all types", d);
      for (const ty of types) rowsFor(ty, d.filter((x) => x.row.t.type === ty));
    }
  out.push("", "## R by year (total net R, unsized)", "", ...head(["set", ...years]));
  for (const [name, xs] of sets) out.push(`| ${name} | ${years.map((y) => f(totalR(xs.filter((x) => x.row.t.scanId.startsWith(y)), false), 1)).join(" | ")} |`);
  out.push("", "## R by year (sized total R, sum of size x R)", "", ...head(["set", ...years]));
  for (const [name, xs] of sets) out.push(`| ${name} | ${years.map((y) => f(totalR(xs.filter((x) => x.row.t.scanId.startsWith(y)), true), 1)).join(" | ")} |`);
  out.push("", "## Short side and 2022", "", "Share of each set's short-side total net R (unsized) that falls in 2022. A flag means more than half of a positive short total comes from that one year.", "", ...head(["set", "short trades", "short total R", "of which 2022", "2022 share", "flag"]));
  for (const [name, xs] of sets) {
    const sh = shortsFrom2022(xs);
    out.push(`| ${name} | ${xs.filter((x) => x.row.t.dir === -1).length} | ${f(sh.total, 1)} | ${f(sh.in2022, 1)} | ${sh.share == null ? "–" : pct(sh.in2022, sh.total)} | ${sh.flag ? "SHORT R MOSTLY FROM 2022" : sh.share == null ? "no (shorts net <= 0)" : "no"} |`);
  }
  out.push("", "## Promotion bar", "", "Size x R for each try against its matched control scaled by the same size; the base row is unsized.", "");
  const bars: Array<[string, ReturnType<typeof promotionBar>]> = sets.map(([name, xs]) => [name, promotionBar(scoredOf(xs, name !== "base (no filter)"), meta.cuts)]);
  out.push(...head(["try", ...bars[0][1].checks.map((c) => c.label), "verdict"]));
  for (const [v, bar] of bars) out.push(`| ${v} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} | ${bar.pass ? "PASS" : "fail"} |`);

  out.push("", "## Table 1: SPY state x direction x type (unsized, every base trade)", "", ...head(["SPY state", "direction", "type", "trades", "mean net R", "mean control R", "ladder size"]));
  const cell = (xs: readonly Tagged[]) => {
    const r = xs.map((x) => x.row.t.netR);
    const c = xs.map((x) => x.row.t.controlNetR).filter((x): x is number => x != null);
    return [r.length, f(mean(r)), f(mean(c))] as const;
  };
  const stateRows = <S>(key: (g: E18Tag) => S, states: readonly S[], label: (s: S) => string, size?: (s: S, dir: 1 | -1) => string) => {
    for (const s of states)
      for (const dir of [1, -1] as const) {
        const d = base.filter((x) => key(x.g) === s && x.row.t.dir === dir);
        const sz = size ? ` | ${size(s, dir)}` : "";
        if (d.length) out.push(`| ${label(s)} | ${dirName(dir)} | all types | ${cell(d).join(" | ")}${sz} |`);
        for (const ty of types) {
          const e = d.filter((x) => x.row.t.type === ty);
          if (e.length) out.push(`| ${label(s)} | ${dirName(dir)} | ${ty} | ${cell(e).join(" | ")}${sz} |`);
        }
      }
  };
  stateRows<BiasState | null>((g) => g.spy, [...BIAS_STATES, null], stateLabel, (s, dir) => String(ladderSize(s, dir)));
  out.push("", "## Table 2: sector state x direction x type (unsized, every base trade)", "", ...head(["sector state", "direction", "type", "trades", "mean net R", "mean control R"]));
  stateRows<BiasState | null | "no-sector">((g) => g.sector, [...BIAS_STATES, null, "no-sector"], stateLabel);

  out.push("", "## Table 3: SPY sessions in each state, and state changes (whipsaw), by year", "", ...head(["year", ...BIAS_STATES, "n/a", "sessions", "state changes"]));
  for (const r of spyYearTable(ctx.spy, meta.sessions)) {
    const n = BIAS_STATES.reduce((a, s) => a + r.counts[s], 0) + r.counts["n/a"];
    out.push(`| ${r.year} | ${BIAS_STATES.map((s) => r.counts[s]).join(" | ")} | ${r.counts["n/a"]} | ${n} | ${r.changes} |`);
  }

  out.push("", "## Table 4: sector layer, sector against SPY (E18b-halve)", "", "Mean net R by how the sector SPDR relates to SPY, with the multiplier, the ladder size and the final size (ladder x multiplier) averaged over the row. The no-sector row is the stocks with no profile sector or no cached sector ETF bars (multiplier 1.0).", "", ...head(["sector vs SPY", "direction", "trades", "mean net R", "mean control R", "multiplier", "mean ladder size", "mean final size"]));
  for (const rel of SECTOR_RELS)
    for (const dir of [1, -1] as const) {
      const d = tagged.filter((x) => sectorRel(x.g) === rel && x.row.t.dir === dir);
      if (!d.length) continue;
      const r = d.map((x) => x.row.t.netR);
      const c = d.map((x) => x.row.t.controlNetR).filter((x): x is number => x != null);
      const lad = d.map((x) => ladderSize(x.g.spy, dir));
      const fin = d.map((x) => sizeOf("E18b-halve", dir, x.g));
      out.push(`| ${rel} | ${dirName(dir)} | ${d.length} | ${f(mean(r))} | ${f(mean(c))} | ${rel === "different" ? E18_SECTOR_DISAGREE : 1} | ${f(mean(lad), 2)} | ${f(mean(fin), 2)} |`);
    }

  const numStates: ReadonlyArray<number | null> = [1, 0.5, 0, -0.5, -1, null];
  const maStates: ReadonlyArray<number | null> = [1, 0, -1, null];
  const stpSize = (fn: typeof stpLadderSize) => (s: number | null, dir: 1 | -1) => String(fn(s, dir));
  out.push("", "## Table 5: SPY stp_ma_state x direction x type (unsized, every base trade)", "", "+1 uses the UP weights, -1 the DOWN weights, 0 is its own row at 0.5 / 0.5.", "", ...head(["stp_ma_state", "direction", "type", "trades", "mean net R", "mean control R", "size"]));
  stateRows<number | null>((g) => g.spyMa, maStates, numLabel, stpSize(stpLadderSize));
  out.push("", "## Table 6: sector stp_ma_state x direction x type (unsized, every base trade)", "", ...head(["stp_ma_state", "direction", "type", "trades", "mean net R", "mean control R"]));
  stateRows<number | null | "no-sector">((g) => g.secMa, [...maStates, "no-sector"], numLabel);
  out.push("", "## Table 7: SPY stp_htf_opens x direction x type (unsized, every base trade)", "", "+1 uses the UP weights, -1 the DOWN weights; +0.5, -0.5 and 0 are separate rows at 0.5 / 0.5.", "", ...head(["stp_htf_opens", "direction", "type", "trades", "mean net R", "mean control R", "size"]));
  stateRows<number | null>((g) => g.spyHtf, numStates, numLabel, stpSize(stpLadderSize));
  out.push("", "## Table 8: sector stp_htf_opens x direction x type (unsized, every base trade)", "", ...head(["stp_htf_opens", "direction", "type", "trades", "mean net R", "mean control R"]));
  stateRows<number | null | "no-sector">((g) => g.secHtf, [...numStates, "no-sector"], numLabel);

  const nulls = (name: string, pick: (g: E18Tag) => boolean) => `| ${name} | ${base.filter((x) => pick(x.g)).length} |`;
  out.push("", "## Trades a try can't place (counted, never dropped silently)", "", ...head(["reason", "base trades"]));
  out.push(
    nulls("SPY state n/a (history or close at SMA50): size 0 in every ladder try", (g) => g.spy == null),
    nulls("no-sector (no profile sector or no cached sector ETF bars): x1.0, dropped by E18b", (g) => g.sector === "no-sector"),
    nulls("sector state n/a (history or close at SMA50): x1.0, dropped by E18b", (g) => g.sector == null),
    nulls("E18c-i cross not computable", (g) => g.cross == null),
    nulls("E18c-ii rank missing", (g) => g.rank == null),
    nulls("E18d no HTF row", (g) => g.room == null),
    nulls("stp_ma_state n/a on SPY: size 0 in E18-stp-ma", (g) => g.spyMa == null),
    nulls("stp_htf_opens n/a on SPY: size 0 in E18-stp-htf", (g) => g.spyHtf == null),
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
    const sizes = E18_VARIANTS.map((v) => [v, sizeOf(v, q.dir, g)] as const).filter(([, s]) => s > 0);
    return `- ${q.symbol} ${q.type} ${dirName(q.dir)} triggered ${q.date} (${r.t.population}${isHeadline(r.t) ? "" : ", ATR14 < $1.50 split"}): SPY ${stateLabel(g.spy)}, sector ${r.sectorEtf ?? "none"} ${stateLabel(g.sector)}; net R ${f(r.t.netR)}; sized by ${sizes.map(([v, s]) => `${v} ${s}`).join(", ") || "no try"}.`;
  });
}

/** The pre-run experiment-log row for one try. */
export function e18ExperimentRow(v: E18Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E18 (23aj), 5-year backfill, a bias size ladder and filters on p3k3_all (every STP trigger, both directions, headline ATR14 >= $1.50, exit B, matched controls), logged before the run: ${v}: ${DESC[v]}. State from SPY / sector SPDR bars up to D. Chris 2026-12-15 (amendment of 10:05 and 11:13 PT), quoted in docs/DECISIONS.md. Judged against the PHASE3-PREREG promotion bar. Tries: ${E18_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration ${v} | pending | n/a | n/a | n/a | n/a | ${desc.replace(/\|/g, "/")} |`;
}
