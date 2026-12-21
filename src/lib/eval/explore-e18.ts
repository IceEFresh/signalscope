/**
 * 23aj Exploration E18: top-down bias, market then sector (Chris, 2026-12-15, respecified 2026-12-21). Log only:
 * no default rule, score, stage, label or Pine change. Every E18 try is a filter on the `p3k3_all` trades (every
 * STP trigger type, both directions, exit B, the p3k3 v2 size, stop entry), headline ATR14 at D >= $1.50, size
 * 1.0, each trade's own matched control. Nothing is simulated differently: the bias is computed at the trigger
 * day's close from bars <= D, and the tries only keep or drop trades.
 *
 * Bias score at D, for SPY and for the stock's sector SPDR (docs/PHASE3-PREP.md "23aj"):
 *   MA score  = the 6 pairwise signs among close, SMA20, SMA50 and SMA200 (daily), each weighted by the longer
 *               period of its pair (20, 50, 200, 50, 200, 200; total 720), / 720; -1 to +1; null < 200 sessions.
 *   HTF score = 2/3 sign(close - month open) + 1/3 sign(close - week open), true Monday-Friday weeks; -1 to +1.
 *   Bias score = 2/3 MA + 1/3 HTF (the tries; the 1/2 + 1/2 blend and the unweighted MA are sensitivity rows);
 *   UP >= +0.5, DOWN <= -0.5, CHOP otherwise.
 *
 * To run it alone on the NAS (from the repo root):
 *   docker compose --profile harvest build harvester && docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$(git rev-parse --short HEAD)" harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e18
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { sma } from "@/lib/harvester/universe/bar-features";
import { periodOpenAt } from "@/lib/harvester/universe/stp";
import { buildTf, completedAt, type TfSeries } from "./htf-features";
import { isHeadline } from "./stp-sim";
import type { FunnelTrade } from "./funnel-sim";
import { promotionBar, slice, type E1Cuts, type Scored } from "./explore-e1";

export type Bias = "UP" | "CHOP" | "DOWN";
export const BIASES: readonly Bias[] = ["UP", "CHOP", "DOWN"];
export const E18_VARIANTS = ["E18a", "E18b", "E18c"] as const;
export type E18Variant = (typeof E18_VARIANTS)[number];
export const E18_TRIES = E18_VARIANTS.length;
/** The bias threshold (the reviewer's assumption) and the two sensitivity thresholds (rows, not tries). */
export const E18_THRESHOLD = 0.5;
/** E18c: skip a trade with less room than this (ATR of the daily chart) to the nearest level. */
export const E18_ROOM_ATR = 1.0;
/** Daily SMA windows of the MA score. */
export const MA_WINDOWS = [20, 50, 200] as const;
/** Weights of the 6 pairs, in the order close>20, close>50, close>200, 20>50, 20>200, 50>200: the longer period of each pair. */
export const MA_WEIGHTS = [20, 50, 200, 50, 200, 200] as const;
export const MA_WEIGHT_TOTAL = 720;

/** How the bias score is made: the MA weight in the blend (2/3 is the tries', 1/2 a sensitivity), weighted or plain MA score, and the UP / DOWN threshold. */
export interface BiasCfg {
  maShare: number;
  weighted: boolean;
  th: number;
}
export const E18_CFG: BiasCfg = { maShare: 2 / 3, weighted: true, th: E18_THRESHOLD };
/** Sensitivity rows (not tries): thresholds 0.33 and 0.67, the 1/2 + 1/2 blend, the unweighted MA score. */
export const E18_SENS: ReadonlyArray<{ label: string; cfg: BiasCfg }> = [
  { label: "threshold 0.33", cfg: { ...E18_CFG, th: 0.33 } },
  { label: "threshold 0.67", cfg: { ...E18_CFG, th: 0.67 } },
  { label: "blend 1/2 MA + 1/2 HTF", cfg: { ...E18_CFG, maShare: 0.5 } },
  { label: "blend 1/2 MA + 1/2 HTF, threshold 0.33", cfg: { ...E18_CFG, maShare: 0.5, th: 0.33 } },
  { label: "unweighted MA score (mean of the 6 signs)", cfg: { ...E18_CFG, weighted: false } },
];
/** MA-score buckets of table 6. */
export const MA_BUCKETS = ["MA >= 0.8", "MA 0.5 to 0.8", "MA < 0.5", "MA n/a"] as const;
export const maBucket = (ma: number | null | undefined): (typeof MA_BUCKETS)[number] => (ma == null ? "MA n/a" : ma >= 0.8 ? "MA >= 0.8" : ma >= 0.5 ? "MA 0.5 to 0.8" : "MA < 0.5");

export const E18_CHRIS_QUOTE =
  "Use the broader market and sector to set our bias. Start looking short, small size, if SPY closes below the 50; more so with the 20 below the 50. The 200 is often too late. Then look at sectors following through in a similar manner, sectors with an emerging trend. If no clear direction, go very small or not at all.";
export const E18_CHRIS_QUOTE_2 =
  "50 day test... this is where my bias begins to get short, in small size. It's not where I'm 100% short. I'd probably be looking 75% long, 25% short. And we want to be looking in sectors that are lining up the same way.";
export const E18_CHRIS_QUOTE_3 = "At DOWN, our MAs are in bearish alignment so I would be 75% bearish in bias. For EARLY_UP, I'd be 25% long.";
export const E18_CHRIS_QUOTE_5 =
  "Can we weight the MAs too? More days = more weight. ... Our criteria should be able to capture a strong stock subject to short term weakness. BUTN and mechanical are both meant to capture these opportunities. Both need trending markets tho.";
export const E18_CHRIS_QUOTE_4 =
  "the 75/25 mix is more of a mental positioning than a clear set of rules, so let's drop this for now. what we really need to do is set a criteria for our overall market bias... are we in an uptrend, a downtrend or sideways chop? We want to use the STP MA and HTF open criteria to determine the bias of the market and then the sector. We only want to be taking trades that are following the market and ideally the sector. That means we take no shorts in an obvious bull market. That means we don't trade sectors without a clear direction established by the STP criteria. Our HTF criteria should weight the monthly more than the weekly, say 66/33. Our MAs should range from -1 to 1 based on the 20/50/200 and current close on the daily. We should also track performance based on the 20/50 on the weekly and monthly.";

const DESC: Record<E18Variant, string> = {
  E18a: "market only: longs when SPY's bias is UP, shorts when SPY's bias is DOWN, nothing when SPY is CHOP or has no score (size 1.0)",
  E18b: "market and sector: E18a plus the stock's sector SPDR in the same bias (UP for a long, DOWN for a short); a sector in CHOP or the opposite bias, with no score, or a stock with no sector profile, is no trade (the no-sector row is reported, never dropped silently)",
  E18c: "E18b plus room: skip longs with d_sr_res_atr < 1.0 and shorts with d_sr_sup_atr < 1.0 (no level in the way counts as room; no HTF row is no trade, counted)",
};

const sign = (x: number): number => (x > 0 ? 1 : x < 0 ? -1 : 0);

/** The 6 pairwise signs at bar i, in `MA_WEIGHTS` order (close>20, close>50, close>200, 20>50, 20>200, 50>200); null without 200 closes. */
export function maSignsAt(closes: readonly number[], i: number): number[] | null {
  const [s20, s50, s200] = MA_WINDOWS.map((w) => sma(closes, w, i));
  if (s20 == null || s50 == null || s200 == null) return null;
  const c = closes[i];
  return [sign(c - s20), sign(c - s50), sign(c - s200), sign(s20 - s50), sign(s20 - s200), sign(s50 - s200)];
}

/** Sum of the 6 signs (-6 to +6), the unweighted MA score x 6. */
export const maSumAt = (closes: readonly number[], i: number): number | null => maSignsAt(closes, i)?.reduce((a, x) => a + x, 0) ?? null;

/** Weighted sum (-720 to +720): each sign times the longer period of its pair. */
export const maWeightedAt = (closes: readonly number[], i: number): number | null => {
  const g = maSignsAt(closes, i);
  return g == null ? null : g.reduce((a, x, k) => a + x * MA_WEIGHTS[k], 0);
};

/** The weighted MA score, -1 to +1 (sum / 720). */
export const maScore = (weighted: number | null): number | null => (weighted == null ? null : weighted / MA_WEIGHT_TOTAL);
/** The unweighted MA score, -1 to +1 (mean of the 6 signs). */
export const maScorePlain = (sum: number | null): number | null => (sum == null ? null : sum / 6);

/** The weighted MA score at every date of a stock's bars (table 6's "own MA score at D"). */
export function maScoreByDate(bars: readonly DailyBar[]): Map<string, number | null> {
  const closes = bars.map((b) => b.close);
  const m = new Map<string, number | null>();
  bars.forEach((b, i) => {
    const d = barDateOf(b);
    if (d) m.set(d, maScore(maWeightedAt(closes, i)));
  });
  return m;
}

/**
 * The HTF score in thirds (-3 to +3): 2 x sign(close - current calendar month open) + sign(close - current
 * calendar week open), weeks Monday to Friday. Null when either open may start before the window.
 */
export function htfThirdsAt(bars: readonly DailyBar[], i: number): number | null {
  const m = periodOpenAt(bars, i, "month");
  const w = periodOpenAt(bars, i, "week");
  if (m == null || w == null || i < 0 || i >= bars.length) return null;
  const c = bars[i].close;
  return 2 * sign(c - m) + sign(c - w);
}

/** The HTF score, -1 to +1: 2/3 monthly + 1/3 weekly. */
export const htfScore = (thirds: number | null): number | null => (thirds == null ? null : thirds / 3);

/**
 * The bias score: maShare x MA score + (1 - maShare) x HTF score. `ma` is the MA score and `htfThirds` the
 * HTF score in thirds; null when either is missing. The tries use maShare 2/3.
 */
export const biasScore = (ma: number | null, htfThirds: number | null, maShare: number = E18_CFG.maShare): number | null =>
  ma == null || htfThirds == null ? null : maShare * ma + (1 - maShare) * (htfThirds / 3);

/** UP at or above +th, DOWN at or below -th, CHOP between; null without a score. */
export function biasOf(score: number | null, th: number = E18_THRESHOLD): Bias | null {
  if (score == null) return null;
  if (score >= th - 1e-9) return "UP";
  if (score <= -th + 1e-9) return "DOWN";
  return "CHOP";
}

/** SMA20 against SMA50 of the last completed weekly (or monthly) bars at daily bar d; null with fewer than 50 completed periods. */
export type PairState = "above" | "below" | "equal";
export function tfSmaState(s: TfSeries, d: number): PairState | null {
  const k = completedAt(s, d) - 1;
  if (k < 0) return null;
  const closes = s.bars.map((b) => b.close);
  const fast = sma(closes, 20, k);
  const slow = sma(closes, 50, k);
  if (fast == null || slow == null) return null;
  return fast > slow ? "above" : fast < slow ? "below" : "equal";
}

/** One series' scores at one date. */
export interface BiasPoint {
  /** Sum of the 6 signs (-6..+6), the unweighted MA score x 6. */
  maSum: number | null;
  /** Weighted sum of the 6 signs (-720..+720). */
  maW: number | null;
  /** HTF score in thirds (-3..+3). */
  htf: number | null;
  /** Weekly / monthly SMA20 vs SMA50 over completed calendar weeks / months. */
  wk: PairState | null;
  mo: PairState | null;
}

export interface BiasSeries {
  points: Map<string, BiasPoint>;
}

export function biasSeries(bars: readonly DailyBar[]): BiasSeries {
  const closes = bars.map((b) => b.close);
  const wk = buildTf(bars, "w", { calendarWeeks: true });
  const mo = buildTf(bars, "m");
  const points = new Map<string, BiasPoint>();
  bars.forEach((b, i) => {
    const d = barDateOf(b);
    if (!d) return;
    points.set(d, { maSum: maSumAt(closes, i), maW: maWeightedAt(closes, i), htf: htfThirdsAt(bars, i), wk: tfSmaState(wk, i), mo: tfSmaState(mo, i) });
  });
  return { points };
}

/** A point's bias score under a config (weighted or plain MA score, blend). */
export const pointScore = (p: BiasPoint | null | undefined, cfg: BiasCfg = E18_CFG): number | null =>
  p == null ? null : biasScore(cfg.weighted ? maScore(p.maW) : maScorePlain(p.maSum), p.htf, cfg.maShare);

export interface E18Context {
  spy: BiasSeries;
  /** Sector SPDR symbol -> its bias series (an ETF without cached bars is absent). */
  sectors: ReadonlyMap<string, BiasSeries>;
}

/** A trade with its stock's sector SPDR (null: the stock has no sector profile). */
export interface E18Row {
  t: FunnelTrade;
  sectorEtf: string | null;
  /** The stock's own weighted MA score at D (table 6); null / absent: not computable. */
  stockMa?: number | null;
}

/** Everything the tries read, from bars <= D. `null` = not computable (insufficient history, no data), never a default. */
export interface E18Tag {
  spy: BiasPoint | null;
  /** "no-sector": no profile sector or no cached ETF bars. Otherwise the sector's point (null: no bar on D). */
  sector: BiasPoint | null | "no-sector";
  /** E18c: room to the nearest level in the trade direction (null: no HTF row). */
  room: boolean | null;
}

const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);

export function e18Tag(row: E18Row, ctx: E18Context): E18Tag {
  const { t } = row;
  const dir = t.dir as 1 | -1;
  const spy = ctx.spy.points.get(t.scanId) ?? null;
  const sec = row.sectorEtf ? ctx.sectors.get(row.sectorEtf) : null;
  const sector: E18Tag["sector"] = sec ? sec.points.get(t.scanId) ?? null : "no-sector";
  const lvl = t.htf ? num(dir === 1 ? t.htf.d_sr_res_atr : t.htf.d_sr_sup_atr) : undefined;
  const room = !t.htf ? null : lvl == null ? true : lvl >= E18_ROOM_ATR;
  return { spy, sector, room };
}

export const spyBias = (g: Pick<E18Tag, "spy">, cfg: BiasCfg = E18_CFG): Bias | null => biasOf(pointScore(g.spy, cfg), cfg.th);
/** The sector's bias; "no-sector" when the stock has no sector series, null when it has no score. */
export const sectorBias = (g: Pick<E18Tag, "sector">, cfg: BiasCfg = E18_CFG): Bias | "no-sector" | null =>
  g.sector === "no-sector" ? "no-sector" : biasOf(pointScore(g.sector, cfg), cfg.th);

/** Whether a try keeps a tagged trade (every kept trade is size 1.0). `cfg` differs from the default in sensitivity rows only. */
export function keeps(v: E18Variant, dir: 1 | -1, g: E18Tag, cfg: BiasCfg = E18_CFG): boolean {
  const want: Bias = dir === 1 ? "UP" : "DOWN";
  if (spyBias(g, cfg) !== want) return false;
  if (v === "E18a") return true;
  if (sectorBias(g, cfg) !== want) return false;
  if (v === "E18b") return true;
  return g.room === true;
}

/** Sessions per SPY bias and bias changes per year (a change = two consecutive scored sessions with different biases). */
export function spyYearTable(spy: BiasSeries, sessions: readonly string[], cfg: BiasCfg = E18_CFG): Array<{ year: string; counts: Record<Bias | "n/a", number>; changes: number }> {
  const byYear = new Map<string, { counts: Record<Bias | "n/a", number>; changes: number }>();
  let prev: Bias | null = null;
  for (const d of sessions) {
    const y = d.slice(0, 4);
    const row = byYear.get(y) ?? byYear.set(y, { counts: { UP: 0, CHOP: 0, DOWN: 0, "n/a": 0 }, changes: 0 }).get(y)!;
    const s = biasOf(pointScore(spy.points.get(d), cfg), cfg.th);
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

const scoredOf = (xs: readonly Tagged[]): Scored[] => xs.map(({ row: { t } }) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const vs = (s: ReturnType<typeof slice>) => (s.exp != null && s.control != null ? s.exp - s.control : null);
const totalR = (xs: readonly Tagged[]) => xs.reduce((a, x) => a + x.row.t.netR, 0);

/** Flag text when more than half of the short side's total R falls in 2022 (null share when the shorts lost). */
export function shortsFrom2022(xs: ReadonlyArray<{ row: E18Row }>): { total: number; in2022: number; share: number | null; flag: boolean } {
  const shorts = xs.filter((x) => x.row.t.dir === -1);
  const total = shorts.reduce((a, x) => a + x.row.t.netR, 0);
  const in2022 = shorts.filter((x) => x.row.t.scanId.startsWith("2022")).reduce((a, x) => a + x.row.t.netR, 0);
  const share = total > 0 ? in2022 / total : null;
  return { total, in2022, share, flag: share != null && share > 0.5 };
}

const biasLabel = (b: Bias | "no-sector" | null) => (b == null ? "n/a" : b);
const pairLabel = (p: PairState | null) => (p == null ? "n/a (< 50 periods)" : p);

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
  const setOf = (v: E18Variant, cfg: BiasCfg = E18_CFG): Tagged[] => base.filter((x) => keeps(v, x.row.t.dir as 1 | -1, x.g, cfg));
  const sets: Array<[string, Tagged[]]> = [["base (no filter)", base], ...E18_VARIANTS.map((v) => [v, setOf(v)] as [string, Tagged[]])];
  const cell = (xs: readonly Tagged[]) => {
    const s = slice(scoredOf(xs));
    return `${s.n} / ${f(s.exp)} (${f(vs(s))})`;
  };
  const out: string[] = [
    `# Exploration E18: top-down bias, market then sector (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23aj). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Every \`p3k3_all\` trade (every STP trigger type, both directions, P3-0k3 v2 size, stop entry, exit B with the event and earnings rules), headline subset ATR14 at D >= $1.50, size 1.0, each trade's own matched control. The ${E18_TRIES} tries were logged before this run. Count of tries: ${E18_TRIES}. The threshold, blend and unweighted-MA rows are sensitivity rows, not tries. Halves split at ${mid}; the newest 30% starts ${heldFrom ?? "–"}.`,
    "",
    `Chris, 2026-12-15: "${E18_CHRIS_QUOTE}"`,
    "",
    `Chris, 2026-12-15 (10:05 PT, superseded 2026-12-21): "${E18_CHRIS_QUOTE_2}"`,
    "",
    `Chris, 2026-12-15 (11:13 PT, superseded 2026-12-21): "${E18_CHRIS_QUOTE_3}"`,
    "",
    `Chris, 2026-12-21: "${E18_CHRIS_QUOTE_4}"`,
    "",
    `Chris, 2026-12-21 (09:44 ET addendum): "${E18_CHRIS_QUOTE_5}"`,
    "",
    "Scores at the trigger day's close from bars <= D, for SPY and for the stock's sector SPDR:",
    "",
    "- **MA score (weighted):** the 6 pairwise signs among the daily close, SMA20, SMA50 and SMA200 (+1 if true, -1 if false, 0 if equal), each weighted by the longer period of its pair: close>20 = 20, close>50 = 50, close>200 = 200, 20>50 = 50, 20>200 = 200, 50>200 = 200 (total 720). Score = sum(weight x sign) / 720, -1 to +1; close > 20 > 50 > 200 is +1. Null with fewer than 200 sessions. The unweighted mean of the 6 signs is a sensitivity row.",
    "- **HTF score:** 2/3 x sign(close - current calendar month open) + 1/3 x sign(close - current calendar week open), true Monday to Friday weeks. -1 to +1. Null when the week or month open may start before the data.",
    `- **Bias score** = 2/3 MA score + 1/3 HTF score (the MAs define the trend; the opens are short-term flow that dips on every pullback: the reviewer's choice). **UP** at or above +${E18_THRESHOLD}, **DOWN** at or below -${E18_THRESHOLD}, **CHOP** otherwise (the ${E18_THRESHOLD} threshold is the reviewer's assumption). Sensitivity rows: thresholds 0.33 and 0.67, the 1/2 + 1/2 blend, the unweighted MA score. No score: n/a.`,
    "",
    ...E18_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
    "",
    "Cell format in the tables below, where marked: trades / mean net R (mean net R minus mean control R).",
    "",
    "## Tries against the base",
    "",
    ...head(["set", "trades", "exp R", "control exp R", "vs control R", "win rate", ">= 3R", "total R", "half 1", "half 2", "newest 30%"]),
  ];
  for (const [name, xs] of sets) {
    const s = slice(scoredOf(xs));
    const rs = xs.map((x) => x.row.t.netR);
    out.push(
      `| ${name} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${f(vs(s))} | ${pct(rs.filter((r) => r > 0).length, rs.length)} | ${pct(rs.filter((r) => r >= 3).length, rs.length)} | ${f(totalR(xs), 1)} | ${cell(xs.filter((x) => x.row.t.scanId < mid))} | ${cell(xs.filter((x) => x.row.t.scanId >= mid))} | ${cell(heldFrom ? xs.filter((x) => x.row.t.scanId >= heldFrom) : [])} |`,
    );
  }
  out.push("", "## Sensitivity: threshold, blend and MA weighting (rows, not tries)", "", ...head(["try", "variant", "trades", "exp R", "control exp R", "vs control R"]));
  for (const v of E18_VARIANTS)
    for (const { label, cfg } of [{ label: "as specified (2/3 MA + 1/3 HTF, weighted MA, threshold 0.5)", cfg: E18_CFG }, ...E18_SENS]) {
      const s = slice(scoredOf(setOf(v, cfg)));
      out.push(`| ${v} | ${label} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${f(vs(s))} |`);
    }
  out.push("", "## Each try by type and direction", "", ...head(["set", "type", "direction", "trades", "exp R", "control exp R", "vs control R"]));
  for (const [name, xs] of sets)
    for (const dir of [1, -1] as const) {
      const rowsFor = (label: string, ys: readonly Tagged[]) => {
        const s = slice(scoredOf(ys));
        if (s.n) out.push(`| ${name} | ${label} | ${dirName(dir)} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${f(vs(s))} |`);
      };
      const d = xs.filter((x) => x.row.t.dir === dir);
      rowsFor("all types", d);
      for (const ty of types) rowsFor(ty, d.filter((x) => x.row.t.type === ty));
    }
  out.push("", "## Table 4: each try by year (trades / exp R (vs control)) and total R", "", ...head(["set", ...years]));
  for (const [name, xs] of sets) out.push(`| ${name} | ${years.map((y) => cell(xs.filter((x) => x.row.t.scanId.startsWith(y)))).join(" | ")} |`);
  out.push("", "Total net R by year:", "", ...head(["set", ...years]));
  for (const [name, xs] of sets) out.push(`| ${name} | ${years.map((y) => f(totalR(xs.filter((x) => x.row.t.scanId.startsWith(y))), 1)).join(" | ")} |`);
  out.push("", "### Short side and 2022", "", "Share of each set's short-side total net R that falls in 2022. A flag means more than half of a positive short total comes from that one year.", "", ...head(["set", "short trades", "short total R", "of which 2022", "2022 share", "flag"]));
  for (const [name, xs] of sets) {
    const sh = shortsFrom2022(xs);
    out.push(`| ${name} | ${xs.filter((x) => x.row.t.dir === -1).length} | ${f(sh.total, 1)} | ${f(sh.in2022, 1)} | ${sh.share == null ? "–" : pct(sh.in2022, sh.total)} | ${sh.flag ? "SHORT R MOSTLY FROM 2022" : sh.share == null ? "no (shorts net <= 0)" : "no"} |`);
  }
  out.push("", "### Promotion bar", "", "Each try against its matched control, size 1.0.", "");
  const bars: Array<[string, ReturnType<typeof promotionBar>]> = sets.map(([name, xs]) => [name, promotionBar(scoredOf(xs), meta.cuts)]);
  out.push(...head(["try", ...bars[0][1].checks.map((c) => c.label), "verdict"]));
  for (const [v, bar] of bars) out.push(`| ${v} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} | ${bar.pass ? "PASS" : "fail"} |`);

  const stat = (xs: readonly Tagged[]) => {
    const r = xs.map((x) => x.row.t.netR);
    const c = xs.map((x) => x.row.t.controlNetR).filter((x): x is number => x != null);
    const mr = mean(r);
    const mc = mean(c);
    return [r.length, f(mr), f(mc), f(mr != null && mc != null ? mr - mc : null)] as const;
  };
  const byBias = <S>(key: (g: E18Tag) => S, states: readonly S[], label: (s: S) => string) => {
    for (const s of states)
      for (const dir of [1, -1] as const) {
        const d = base.filter((x) => key(x.g) === s && x.row.t.dir === dir);
        if (d.length) out.push(`| ${label(s)} | ${dirName(dir)} | all types | ${stat(d).join(" | ")} |`);
        for (const ty of types) {
          const e = d.filter((x) => x.row.t.type === ty);
          if (e.length) out.push(`| ${label(s)} | ${dirName(dir)} | ${ty} | ${stat(e).join(" | ")} |`);
        }
      }
  };
  out.push("", "## Table 1a: SPY bias x direction x type (every base trade, unfiltered)", "", ...head(["SPY bias", "direction", "type", "trades", "mean net R", "mean control R", "vs control R"]));
  byBias<Bias | null>((g) => spyBias(g), [...BIASES, null], biasLabel);
  out.push("", "## Table 1b: sector bias x direction x type (every base trade, unfiltered)", "", ...head(["sector bias", "direction", "type", "trades", "mean net R", "mean control R", "vs control R"]));
  byBias<Bias | "no-sector" | null>((g) => sectorBias(g), [...BIASES, null, "no-sector"], biasLabel);

  const pairs: ReadonlyArray<PairState | null> = ["above", "below", "equal", null];
  const pairTable = (title: string, pick: (g: E18Tag) => { wk: PairState | null; mo: PairState | null } | "no-sector" | null) => {
    out.push("", title, "", ...head(["weekly SMA20 vs SMA50", "monthly SMA20 vs SMA50", "direction", "trades", "mean net R", "mean control R", "vs control R"]));
    const key = (g: E18Tag): [string, string] => {
      const p = pick(g);
      return p === "no-sector" ? ["no-sector", "no-sector"] : p == null ? ["n/a (no bar on D)", "n/a (no bar on D)"] : [pairLabel(p.wk), pairLabel(p.mo)];
    };
    const labels = [...pairs.map(pairLabel), "no-sector", "n/a (no bar on D)"];
    for (const w of labels)
      for (const m of labels)
        for (const dir of [1, -1] as const) {
          const d = base.filter((x) => x.row.t.dir === dir && key(x.g)[0] === w && key(x.g)[1] === m);
          if (d.length) out.push(`| ${w} | ${m} | ${dirName(dir)} | ${stat(d).join(" | ")} |`);
        }
  };
  pairTable("## Table 2a: SPY weekly and monthly SMA20 vs SMA50 x direction (completed calendar weeks and months only)", (g) => g.spy);
  pairTable("## Table 2b: sector SPDR weekly and monthly SMA20 vs SMA50 x direction (completed calendar weeks and months only)", (g) => g.sector);

  out.push("", "## Table 3: SPY sessions in each bias state, and bias changes (whipsaw), by year", "", ...head(["year", ...BIASES, "n/a", "sessions", "bias changes"]));
  for (const r of spyYearTable(ctx.spy, meta.sessions)) {
    const n = BIASES.reduce((a, s) => a + r.counts[s], 0) + r.counts["n/a"];
    out.push(`| ${r.year} | ${BIASES.map((s) => r.counts[s]).join(" | ")} | ${r.counts["n/a"]} | ${n} | ${r.changes} |`);
  }

  out.push("", "## Table 6: BUTN long and Mechanical I / II long, by SPY bias and the stock's own MA score at D", "", "Mean net R by SPY bias x the stock's weighted MA score bucket (>= 0.8, 0.5 to 0.8, < 0.5), to show whether a strong stock in short-term weakness inside a trending market carries the edge. Longs only; unfiltered base trades.", "", ...head(["setup", "SPY bias", "stock MA score", "trades", "mean net R", "mean control R", "vs control R"]));
  const t6: Array<[string, (ty: string) => boolean]> = [["butn", (ty) => ty === "butn"], ["mech1", (ty) => ty === "mech1"], ["mech2", (ty) => ty === "mech2"], ["mechanical I + II", (ty) => ty === "mech1" || ty === "mech2"]];
  for (const [label, is] of t6)
    for (const b of [...BIASES, null] as const)
      for (const bucket of MA_BUCKETS) {
        const d = base.filter((x) => x.row.t.dir === 1 && is(x.row.t.type) && spyBias(x.g) === b && maBucket(x.row.stockMa) === bucket);
        if (d.length) out.push(`| ${label} | ${biasLabel(b)} | ${bucket} | ${stat(d).join(" | ")} |`);
      }

  const cnt = (name: string, pick: (g: E18Tag) => boolean) => `| ${name} | ${base.filter((x) => pick(x.g)).length} |`;
  out.push("", "## Trades a try can't place (counted, never dropped silently)", "", ...head(["reason", "base trades"]));
  out.push(
    cnt("SPY bias n/a (fewer than 200 sessions, or a week or month open before the data): no trade in every try", (g) => spyBias(g) == null),
    cnt("SPY CHOP: no trade in every try", (g) => spyBias(g) === "CHOP"),
    cnt("no-sector (no profile sector or no cached sector ETF bars): no trade in E18b and E18c", (g) => g.sector === "no-sector"),
    cnt("sector bias n/a (no bar on D, or no score): no trade in E18b and E18c", (g) => g.sector !== "no-sector" && sectorBias(g) == null),
    cnt("sector CHOP: no trade in E18b and E18c", (g) => sectorBias(g) === "CHOP"),
    cnt("E18c no HTF row: no trade", (g) => g.room == null),
  );
  if (meta.spot?.length) out.push("", "## Spot check", "", ...meta.spot);
  out.push("", `Count of tries: ${E18_TRIES}.`, "");
  return out;
}

const scoreText = (name: string, p: BiasPoint | null | undefined) =>
  p == null
    ? `${name}: no bar on that date`
    : `${name}: MA score ${f(maScore(p.maW), 3)} (unweighted ${f(maScorePlain(p.maSum), 3)}), HTF score ${f(htfScore(p.htf), 3)}, bias score ${f(pointScore(p), 3)}, bias ${biasLabel(biasOf(pointScore(p)))}`;

/**
 * Spot-check lines: SPY's and the sector SPDR's scores and bias on one date, then every trade of `symbol` that
 * triggered that date (or a note that none is in the run).
 */
export function e18Spot(all: readonly E18Row[], ctx: E18Context, q: { symbol: string; date: string; etf: string }): string[] {
  const out = [`- ${q.date}: ${scoreText("SPY", ctx.spy.points.get(q.date))}.`, `- ${q.date}: ${scoreText(q.etf, ctx.sectors.get(q.etf)?.points.get(q.date))}.`];
  const hits = all.filter((r) => r.t.arm === "stop" && r.t.symbol === q.symbol && r.t.scanId === q.date);
  if (!hits.length) return [...out, `- ${q.symbol} triggered ${q.date}: no trade in this run.`];
  return [
    ...out,
    ...hits.map((r) => {
      const g = e18Tag(r, ctx);
      const kept = E18_VARIANTS.filter((v) => keeps(v, r.t.dir as 1 | -1, g));
      return `- ${q.symbol} ${r.t.type} ${dirName(r.t.dir)} triggered ${q.date} (${r.t.population}${isHeadline(r.t) ? "" : ", ATR14 < $1.50 split"}): SPY ${biasLabel(spyBias(g))}, sector ${r.sectorEtf ?? "none"} ${biasLabel(sectorBias(g))}; net R ${f(r.t.netR)}; kept by ${kept.join(", ") || "no try"}.`;
    }),
  ];
}

/** The pre-run experiment-log row for one try. */
export function e18ExperimentRow(v: E18Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E18 (23aj), 5-year backfill, a market then sector bias filter on p3k3_all (every STP trigger, both directions, headline ATR14 >= $1.50, size 1.0, exit B, matched controls), logged before the run: ${v}: ${DESC[v]}. Bias at D from SPY / sector SPDR bars up to D: score = 2/3 MA score + 1/3 HTF score, MA score = 6 pairwise signs among close, SMA20, SMA50, SMA200 weighted by the longer period of each pair (/ 720), HTF score = 2/3 month open + 1/3 week open; UP >= +0.5, DOWN <= -0.5, else CHOP; thresholds 0.33 / 0.67, the 1/2 + 1/2 blend and the unweighted MA score are sensitivity rows, not tries. Chris 2026-12-21 and addendum 09:44 ET (supersedes the 2026-12-15 size ladder; row 35 never ran), quoted in docs/DECISIONS.md. Judged against the PHASE3-PREREG promotion bar. Tries: ${E18_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration ${v} | pending | n/a | n/a | n/a | n/a | ${desc.replace(/\|/g, "/")} |`;
}
