/**
 * 23ak Exploration E19: the entry gate of the inside and U-turn triggers moves from the week open to the month
 * open (docs/WORKFLOW.md 23ak; Chris, 2026-12-21 09:52 ET: "Let's tweak the entry rule. Monthly open is more
 * significant than the weekly. HTF opens still affect position size."). Exploration only: no default rule, score,
 * stage, label, live code or Pine change. Three tries (E19a, E19b, E19c), each logged as a row in
 * scripts/backtesting-experiments.md before the run; E19-current is the reference, not a try.
 *
 * To run it alone on the NAS (from the repo root):
 *   docker compose --profile harvest build harvester && docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$(git rev-parse --short HEAD)" harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e19
 *
 * The population is `p3k3_all` (every STP trigger as it fires, the same run E17 table 2 and E18 use) with the
 * rolling inside, BUTN (long) and BRUTN (short) triggers reported; the Mechanicals take their trend from the MAs, are
 * never gated and stay in the simulation (one position per ticker), so E19-current is the `p3k3_all` run trade for
 * trade. 23ak2 (Chris approved 2026-12-24): 23ak used the gated `p3k3` population (the six v2 gates), which is empty
 * on the 5-year backfill (PHASE3-PREREG "5-year run result": `p3k3` had 0 trades), so every variant came out with
 * 0 to 2 trades. Two inputs change by variant, both of which exist today in aligned-v2.ts and stay as they are there
 * (live uses them):
 *   - the opens gate on the four trigger types: none for E19-current (the trigger's own rolling-opens trend, as
 *     `p3k3_all` trades it), the month / week opens for E19a / b / c;
 *   - the size input (`monthlyAndRolling20Green`: the monthly AND the rolling-20 open both green, else one halving).
 * Every other size layer (sector, market, industry) and the 0.25 floor come from `p3k3Size`, as in p3k3. Headline:
 * ATR14 at D ≥ $1.50, 23e screen, exit B with the event and earnings rules, the matched control, halves and the
 * newest-30% rule, and the PHASE3-PREREG promotion bar, as E16 / E17. Shorts are mirrored (`green` is directional).
 * The NAS run stops (throws) when E19-current's headline count of the four types differs from an independent
 * `p3k3_all` run's by more than 0.5% (`e19Sanity`).
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { periodOpenAt } from "@/lib/harvester/universe/stp";
import { ROLLING_WINDOWS, type RollingWindows } from "@/lib/harvester/universe/stp-rolling";
import { monthlyAndRolling20Green, p3k3Size } from "./aligned-v2";
import { P3K3_GATE_STEPS, p3k3Candidates, p3k3SimOptions, type P3k3Candidate } from "./aligned-v2-sim";
import { promotionBar, slice, type E1Cuts, type Scored } from "./explore-e1";
import { pairKey, simulateFunnelSymbol, type Candidate, type FunnelTrade, type Population } from "./funnel-sim";
import { BASE_RISK_DOLLARS, isHeadline, type Dir } from "./stp-sim";
import type { E3SymbolArgs } from "./e3-symbol";

export const E19_VARIANTS = ["E19a", "E19b", "E19c"] as const;
export type E19Variant = (typeof E19_VARIANTS)[number];
/** The reference (the existing rule) followed by the three tries. */
export const E19_ALL = ["current", ...E19_VARIANTS] as const;
export type E19Key = (typeof E19_ALL)[number];
export const E19_TRIES = E19_VARIANTS.length;
export const E19_POP: Record<E19Key, Population> = { current: "e19_current", E19a: "e19_E19a", E19b: "e19_E19b", E19c: "e19_E19c" };
/** The triggers whose trend gate is the opens gate; mech1 / mech2 take their trend from the MAs. */
export const E19_TYPES: ReadonlySet<string> = new Set(["inside", "butn", "brutn"]);

const green = (close: number, open: number | null | undefined, dir: Dir) => open != null && dir * (close - open) > 0;
const rollingOpen = (bars: readonly DailyBar[], i: number, n: number) => (i - (n - 1) >= 0 ? bars[i - (n - 1)].open ?? null : null);

/** The four opens at bar i: calendar week and month, rolling 5 and 20 (stocks); null when an open can't be read. */
function opens(bars: readonly DailyBar[], i: number, w: RollingWindows) {
  return { week: periodOpenAt(bars, i, "week"), month: periodOpenAt(bars, i, "month"), r5: rollingOpen(bars, i, w.week), r20: rollingOpen(bars, i, w.month) };
}

/**
 * The entry gate of a variant at bar i (bars ≤ i only; a null open is not green).
 * current: no gate beyond the trigger's own rolling-opens trend (23ak2: E19-current is the `p3k3_all` run); E19a: the
 * calendar month OR the rolling-20 open; E19b: the calendar month open only; E19c: the calendar month AND the calendar
 * week open. The old p3k3 opens gate (`opensV2`, the weekly OR the rolling-5 open) is counted, not applied
 * (`E19GateCounts`).
 */
export function e19Gate(bars: readonly DailyBar[], i: number, dir: Dir, key: E19Key, w: RollingWindows = ROLLING_WINDOWS.stock): boolean {
  if (key === "current") return true;
  const c = bars[i].close;
  const o = opens(bars, i, w);
  if (key === "E19a") return green(c, o.month, dir) || green(c, o.r20, dir);
  if (key === "E19b") return green(c, o.month, dir);
  return green(c, o.month, dir) && green(c, o.week, dir);
}

/**
 * The size input of a variant at bar i: true = no halving from the opens. current and E19c: the monthly AND the
 * rolling-20 open both green (= `monthlyAndRolling20Green`); E19a and E19b: the calendar week AND the rolling-5 open
 * both green.
 */
export function e19SizeGreen(bars: readonly DailyBar[], i: number, dir: Dir, key: E19Key, w: RollingWindows = ROLLING_WINDOWS.stock): boolean {
  if (key === "current" || key === "E19c") return monthlyAndRolling20Green(bars, i, dir, w);
  const c = bars[i].close;
  const o = opens(bars, i, w);
  return green(c, o.week, dir) && green(c, o.r5, dir);
}

/** The v2 layer size of a variant: p3k3Size with the variant's size input in place of the monthly / rolling-20 one. */
export const e19Size = (c: P3k3Candidate, sizeGreen: boolean) => p3k3Size({ monthlyR20Green: sizeGreen, sector: c.sector, market: c.market, industry: c.industryV2 });

/**
 * Descriptive (23ak2): the four-type candidates left after each cumulative p3k3 gate (P3K3_GATE_STEPS), before the
 * 23e base screen and the headline cut. It shows which gate empties the gated `p3k3` population 23ak used.
 */
export type E19GateCounts = Map<string, number>;
export const newE19GateCounts = (): E19GateCounts => new Map([["STP triggers", 0], ...P3K3_GATE_STEPS.map(([s]) => [s, 0] as [string, number])]);
function countGates(cands: readonly P3k3Candidate[], counts: E19GateCounts) {
  let xs = cands;
  counts.set("STP triggers", (counts.get("STP triggers") ?? 0) + xs.length);
  for (const [step, f] of P3K3_GATE_STEPS) {
    xs = xs.filter(f);
    counts.set(step, (counts.get(step) ?? 0) + xs.length);
  }
}

/**
 * One symbol: the four runs (current, E19a, E19b, E19c) on the `p3k3_all` candidates, all stop entry, exit B, with
 * controls. The Mechanicals are members of every run with their own p3k3 size (they hold the ticker's one position as
 * in `p3k3_all`) and are dropped from the output; only the four E19 types are returned.
 */
export function e19SymbolTrades(a: Pick<E3SymbolArgs, "input" | "layers" | "ctx">, gates?: E19GateCounts): FunnelTrade[] {
  const { input, layers, ctx } = a;
  const bars = input.bars;
  const c3 = p3k3Candidates(input, layers, ctx);
  if (gates) countGates(c3.filter((c) => E19_TYPES.has(c.setup.type)), gates);
  const state = new Map<Candidate, Record<E19Key, { gate: boolean; size: number }>>();
  for (const c of c3) {
    if (!E19_TYPES.has(c.setup.type)) continue;
    const i = c.setup.i;
    const rec = {} as Record<E19Key, { gate: boolean; size: number }>;
    for (const k of E19_ALL) rec[k] = { gate: e19Gate(bars, i, c.dir, k), size: e19Size(c, e19SizeGreen(bars, i, c.dir, k)) };
    state.set(c, rec);
  }
  const base = p3k3SimOptions("p3k3_all");
  const out: FunnelTrade[] = [];
  for (const k of E19_ALL) {
    const r = simulateFunnelSymbol(input, c3, E19_POP[k], "stop", ctx, {
      ...base,
      member: (c: Candidate) => state.get(c)?.[k].gate ?? true,
      size: (c: Candidate) => state.get(c)?.[k].size ?? base.size(c),
    });
    out.push(...r.trades.filter((t) => E19_TYPES.has(t.type)));
  }
  return out;
}

/** The independent reference for `e19Sanity`: the plain `p3k3_all` run's trades of the four E19 types. */
export function e19Reference(a: Pick<E3SymbolArgs, "input" | "layers" | "ctx">): FunnelTrade[] {
  const c3 = p3k3Candidates(a.input, a.layers, a.ctx);
  return simulateFunnelSymbol(a.input, c3, "p3k3_all", "stop", a.ctx, p3k3SimOptions("p3k3_all")).trades.filter((t) => E19_TYPES.has(t.type));
}

/** Headline (ATR14 at D ≥ $1.50) stop-entry trades of the four E19 types. */
export const e19HeadlineCount = (ts: readonly FunnelTrade[]) => ts.filter((t) => t.arm === "stop" && isHeadline(t) && E19_TYPES.has(t.type)).length;

/**
 * 23ak2 run-time check: E19-current must reproduce the `p3k3_all` headline count of the four types within 0.5%.
 * Returns the line to print; throws (the NAS step prints FAIL) when it doesn't, or when the reference is empty.
 */
export function e19Sanity(current: number, reference: number, tolerance = 0.005): string {
  const line = `[explore e19] sanity: E19-current ${current} vs p3k3_all ${reference} headline trades of the four types`;
  if (reference === 0 || Math.abs(current - reference) > tolerance * reference) throw new Error(`${line}: differs by more than ${(tolerance * 100).toFixed(1)}% (or the reference is empty); E19 is not on the p3k3_all population. No report written.`);
  return `${line}: OK`;
}

// ── Report ──────────────────────────────────────────────────────────────────────────────────────

const DESC: Record<E19Key, string> = {
  current: "the existing rule as p3k3_all trades it: no opens gate beyond the trigger's own rolling-opens trend; size halved once if the monthly AND the rolling-20 open are not both green",
  E19a: "the gate becomes close beyond the calendar month open OR the rolling-20 open; the size input becomes the calendar week AND the rolling-5 open both green (one halving if not); every other size layer and the 0.25 floor unchanged",
  E19b: "the gate becomes close beyond the calendar month open only; the size input as E19a",
  E19c: "the gate becomes close beyond the calendar month open AND the week open (both); the size input unchanged from current",
};

/** The groups of the report: all four types together, then each type and direction. */
export const E19_GROUPS: ReadonlyArray<{ name: string; type: string | null; dir: Dir | null }> = [
  { name: "all four", type: null, dir: null },
  { name: "inside long", type: "inside", dir: 1 },
  { name: "inside short", type: "inside", dir: -1 },
  { name: "BUTN long", type: "butn", dir: 1 },
  { name: "BRUTN short", type: "brutn", dir: -1 },
];
const inGroup = (t: FunnelTrade, g: (typeof E19_GROUPS)[number]) => (g.type == null ? E19_TYPES.has(t.type) : t.type === g.type && t.dir === g.dir);

/** Headline trades (ATR14 at D ≥ $1.50) of each run. */
export function e19Sets(all: readonly FunnelTrade[]): Record<E19Key, FunnelTrade[]> {
  const ts = all.filter((t) => t.arm === "stop" && isHeadline(t));
  const out = {} as Record<E19Key, FunnelTrade[]>;
  for (const k of E19_ALL) out[k] = ts.filter((t) => t.population === E19_POP[k]);
  return out;
}

/** R after sizing: dollars net ÷ the base risk dollars. Unsized R is `netR` (R of that trade's own risk, as every exploration). */
export const sizedR = (t: FunnelTrade) => t.dollarNet / BASE_RISK_DOLLARS;

/** Added, dropped and shared trades of a variant against current, matched by symbol, trigger date, direction and type. */
export function e19Diff(current: readonly FunnelTrade[], variant: readonly FunnelTrade[]): { added: FunnelTrade[]; dropped: FunnelTrade[]; kept: FunnelTrade[] } {
  const cur = new Set(current.map(pairKey));
  const var_ = new Set(variant.map(pairKey));
  return { added: variant.filter((t) => !cur.has(pairKey(t))), dropped: current.filter((t) => !var_.has(pairKey(t))), kept: variant.filter((t) => cur.has(pairKey(t))) };
}

const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "–");
const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const vs = (s: ReturnType<typeof slice>) => (s.exp != null && s.control != null ? s.exp - s.control : null);
const head = (cols: readonly string[]) => [`| ${cols.join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`];
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : null);
const sum = (xs: readonly number[]) => xs.reduce((a, x) => a + x, 0);

export function e19Lines(all: readonly FunnelTrade[], meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string; gates?: E19GateCounts; sanity?: string }): string[] {
  const sets = e19Sets(all);
  const { mid, heldFrom } = meta.cuts;
  const years = [...new Set(E19_ALL.flatMap((k) => sets[k].map((t) => t.scanId.slice(0, 4))))].sort();
  const part = (ts: readonly FunnelTrade[]) => {
    const s = slice(scored(ts));
    return `${f(s.exp)} (${f(vs(s))})`;
  };
  const rows: Array<{ key: E19Key; g: (typeof E19_GROUPS)[number]; ts: FunnelTrade[] }> = E19_ALL.flatMap((key) => E19_GROUPS.map((g) => ({ key, g, ts: sets[key].filter((t) => inGroup(t, g)) })));
  const label = (key: E19Key) => (key === "current" ? "E19-current" : key);
  const out: string[] = [
    `# Exploration E19: the entry gate from the week open to the month open (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23ak). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. The p3k3_all population (every STP trigger as it fires, as E17 table 2 and E18) on the rolling inside, BUTN-long and BRUTN-short triggers; the Mechanicals are never gated, stay in the simulation (one position per ticker) and aren't reported, so E19-current is the p3k3_all run of these types trade for trade. 23ak2: the first E19 run used the gated p3k3 population, which is empty on this backfill (see the gate table below). 23e base screen, exit B with the event and earnings rules, stop entry, matched after-trigger control; headline ATR14 at D ≥ $1.50. The ${E19_TRIES} tries were logged before this run. Count of tries: ${E19_TRIES} (E19-current is the reference, not a try). Halves split at ${mid}; the newest 30% starts ${heldFrom ?? "–"} (E19-current's cuts, for every variant).`,
    "",
    ...E19_ALL.map((k) => `- **${label(k)}:** ${DESC[k]}.`),
    "",
    ...(meta.sanity ? [meta.sanity.replace(/^\[explore e19\] /, "Check: "), ""] : []),
    "A null open (the first partial week or month of the data) is not green. Calendar week and month are the sessions' calendar week and month (`periodOpenAt`); the rolling opens are open[i−4] and open[i−19]. Shorts mirror every comparison. A rolling inside trigger already requires the close beyond both the rolling-5 and the rolling-20 open (stp-rolling.ts), so for inside trades E19a's gate always passes and E19a differs there by size only; a BUTN / BRUTN's trend test is on the bar 3 sessions back, so the gates can drop U-turns either way. \"Net R\" is R of the trade's own risk (unsized, the exploration unit); \"sized R\" is net dollars ÷ the base risk dollars, so it carries the variant's size (1, 0.5 or 0.25). Half and newest-30% cells are net exp R (vs control R).",
    "",
    ...head(["variant", "group", "trades", "net exp R", "control exp R", "vs control R", "win rate", "≥ 3R", "total R (unsized)", "total R (sized)", "mean sized R", "half 1", "half 2", "newest 30%"]),
    ...rows.map(({ key, g, ts }) => {
      const s = slice(scored(ts));
      return `| ${label(key)} | ${g.name} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${f(vs(s))} | ${pct(ts.filter((t) => t.netR > 0).length, ts.length)} | ${pct(ts.filter((t) => t.netR >= 3).length, ts.length)} | ${f(sum(ts.map((t) => t.netR)), 1)} | ${f(sum(ts.map(sizedR)), 1)} | ${f(mean(ts.map(sizedR)))} | ${part(ts.filter((t) => t.scanId < mid))} | ${part(ts.filter((t) => t.scanId >= mid))} | ${part(heldFrom ? ts.filter((t) => t.scanId >= heldFrom) : [])} |`;
    }),
    "",
    "**Total sized R by year:**",
    "",
    ...head(["variant", "group", ...years]),
    ...rows.map(({ key, g, ts }) => `| ${label(key)} | ${g.name} | ${years.map((y) => f(sum(ts.filter((t) => t.scanId.startsWith(y)).map(sizedR)), 1)).join(" | ")} |`),
    "",
    "**Total net R (unsized) by year:**",
    "",
    ...head(["variant", "group", ...years]),
    ...rows.map(({ key, g, ts }) => `| ${label(key)} | ${g.name} | ${years.map((y) => f(sum(ts.filter((t) => t.scanId.startsWith(y)).map((t) => t.netR)), 1)).join(" | ")} |`),
    "",
  ];
  const labels = promotionBar([], meta.cuts).checks.map((c) => c.label);
  out.push("**Promotion bar** (per variant and group; E19-current is shown for reference and is not a try):", "", ...head(["variant", "group", ...labels, "verdict"]));
  for (const { key, g, ts } of rows) {
    const bar = promotionBar(scored(ts), meta.cuts);
    out.push(`| ${label(key)} | ${g.name} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} | ${key === "current" ? "reference" : bar.pass ? "PASS" : "fail"} |`);
  }
  out.push("", "**Trades each variant adds and drops against E19-current** (matched by symbol, trigger date, direction and type; \"kept\" is in both). One position per ticker at a time, so a change in the earlier trades can move later ones into or out of the sets; those show up here as adds or drops.", "", ...head(["variant", "group", "added", "added mean R", "added mean sized R", "dropped", "dropped mean R", "dropped mean sized R", "kept", "kept mean R"]));
  for (const k of E19_VARIANTS) {
    for (const g of E19_GROUPS) {
      const d = e19Diff(sets.current.filter((t) => inGroup(t, g)), sets[k].filter((t) => inGroup(t, g)));
      out.push(`| ${k} | ${g.name} | ${d.added.length} | ${f(mean(d.added.map((t) => t.netR)))} | ${f(mean(d.added.map(sizedR)))} | ${d.dropped.length} | ${f(mean(d.dropped.map((t) => t.netR)))} | ${f(mean(d.dropped.map(sizedR)))} | ${d.kept.length} | ${f(mean(d.kept.map((t) => t.netR)))} |`);
    }
  }
  if (meta.gates) {
    out.push(
      "",
      "**The gated p3k3 population, descriptive (23ak2):** candidates of the four types left after each cumulative p3k3 gate, before the 23e base screen and the headline cut. 23ak ran E19 on the last row.",
      "",
      ...head(["gate", "candidates left"]),
      ...[...meta.gates].map(([step, n]) => `| ${step} | ${n} |`),
    );
  }
  out.push("", `A PASS is a candidate for one vault run (23b), not a result. Count of tries: ${E19_TRIES}.`, "");
  return out;
}

/** The pre-run experiment-log row for one try. */
export function e19ExperimentRow(v: E19Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E19 (23ak, population fixed in 23ak2), 5-year backfill, the p3k3_all population on the inside, BUTN-long and BRUTN-short triggers (exit B, stop entry, matched control, headline ATR14 ≥ $1.50), logged before the run: ${v}: ${DESC[v]}. Reference: E19-current. Chris, 2026-12-21: "Let's tweak the entry rule. Monthly open is more significant than the weekly. HTF opens still affect position size." Judged against the PHASE3-PREREG promotion bar. Tries: ${E19_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration ${v} | pending | n/a | n/a | n/a | n/a | ${desc.replace(/\|/g, "/")} |`;
}
