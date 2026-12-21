/**
 * 23al Exploration E20: E15b (sector dispersion) combined with E17e (an HTF trigger in the last 4 completed 23j
 * weeks) on the BUTN-long base (docs/WORKFLOW.md 23al; Chris, 2026-12-21). Log only: no default rule, score,
 * stage, label, live code or Pine change. Two tries, each logged as a row in scripts/backtesting-experiments.md
 * before the run.
 *
 * To run it alone on the NAS (from the repo root):
 *   docker compose --profile harvest build harvester && docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$(git rev-parse --short HEAD)" harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e20
 *
 * Nothing new is computed: the base is E17's (`e17BaseTrades`, the E3 base: BUTN long, 23e base screen, earnings
 * <= 5 excluded, size 1.0, stop entry, exit B, matched control), the E17e flag is `t.e17.E17e`, the E15b regime is
 * `dispersionRegime` from explore-e15. Headline ATR14 at D >= $1.50, the cuts and the promotion bar as E15 / E17.
 *
 * A trade is E15b-in when the E15b regime at its trigger date D is true, E17e-yes when its E17e flag is true. A
 * trade where either input is null (no regime value at D, or no weekly history for E17e) is in neither try and in
 * no cell of the 2x2 table; it is counted by year (the "both or either" of a null is not guessed).
 */
import { promotionBar, slice, type E1Cuts, type Scored } from "./explore-e1";
import type { Regime } from "./explore-e15";
import { E17_BASE, E17_WEEKS } from "./explore-e17";
import type { FunnelTrade } from "./funnel-sim";
import { isHeadline } from "./stp-sim";

export const E20_VARIANTS = ["E20a", "E20b"] as const;
export type E20Variant = (typeof E20_VARIANTS)[number];
export const E20_TRIES = E20_VARIANTS.length;

export const E20_SENTENCE =
  "Both parents (E15b and E17e) were chosen after exploration, so any PASS here is weak: forward test first, vault only with a new quarter's slot and Chris's OK.";

const DESC: Record<E20Variant, string> = {
  E20a: `both: E15b-in (the sector ETFs' 21-session return dispersion at D above its own median over the 252 sessions to D) AND E17e-yes (an HTF trigger in the last ${E17_WEEKS} completed 23j weeks)`,
  E20b: "either: E15b-in OR E17e-yes (null in either input is excluded and counted)",
};

/** The four cells of the 2x2 table, in report order. */
export const E20_CELLS = [
  { key: "in_yes", name: "E15b in, E17e yes", e15b: true, e17e: true },
  { key: "in_no", name: "E15b in, E17e no", e15b: true, e17e: false },
  { key: "out_yes", name: "E15b out, E17e yes", e15b: false, e17e: true },
  { key: "out_no", name: "E15b out, E17e no", e15b: false, e17e: false },
] as const;
export type E20Cell = (typeof E20_CELLS)[number]["key"];

/** A trade's two inputs: the E15b regime at its trigger date and its E17e flag (null: can't be computed). */
export function e20Inputs(t: Pick<FunnelTrade, "scanId" | "e17">, regime: Regime): { e15b: boolean | null; e17e: boolean | null } {
  return { e15b: regime.get(t.scanId) ?? null, e17e: t.e17?.E17e ?? null };
}

/** Whether a try keeps a trade with these inputs; a null input is never kept. */
export function e20Keeps(v: E20Variant, i: { e15b: boolean | null; e17e: boolean | null }): boolean {
  if (i.e15b == null || i.e17e == null) return false;
  return v === "E20a" ? i.e15b && i.e17e : i.e15b || i.e17e;
}

export interface E20Sets {
  /** The headline BUTN-long base. */
  base: FunnelTrade[];
  sets: Record<E20Variant, FunnelTrade[]>;
  cells: Record<E20Cell, FunnelTrade[]>;
  /** Trades with a null input, by which input: E15b null, E17e null, either. */
  nulls: { e15b: FunnelTrade[]; e17e: FunnelTrade[]; either: FunnelTrade[] };
}

/** Splits the headline base (ATR14 at D >= $1.50) into the tries, the 2x2 cells and the null counts. */
export function e20Sets(all: readonly FunnelTrade[], regime: Regime): E20Sets {
  const base = all.filter((t) => t.arm === "stop" && t.population === E17_BASE && isHeadline(t));
  const tagged = base.map((t) => ({ t, i: e20Inputs(t, regime) }));
  const cells = Object.fromEntries(E20_CELLS.map((c) => [c.key, tagged.filter(({ i }) => i.e15b === c.e15b && i.e17e === c.e17e).map(({ t }) => t)])) as Record<E20Cell, FunnelTrade[]>;
  return {
    base,
    sets: { E20a: tagged.filter(({ i }) => e20Keeps("E20a", i)).map(({ t }) => t), E20b: tagged.filter(({ i }) => e20Keeps("E20b", i)).map(({ t }) => t) },
    cells,
    nulls: {
      e15b: tagged.filter(({ i }) => i.e15b == null).map(({ t }) => t),
      e17e: tagged.filter(({ i }) => i.e17e == null).map(({ t }) => t),
      either: tagged.filter(({ i }) => i.e15b == null || i.e17e == null).map(({ t }) => t),
    },
  };
}

const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "–");
const scored = (ts: readonly FunnelTrade[]): Scored[] => ts.map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
const vs = (s: ReturnType<typeof slice>) => (s.exp != null && s.control != null ? s.exp - s.control : null);
const head = (cols: readonly string[]) => [`| ${cols.join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`];
const sum = (xs: readonly number[]) => xs.reduce((a, x) => a + x, 0);

/** The E20 report (headline trades: ATR14 at D >= $1.50). */
export function e20Lines(
  all: readonly FunnelTrade[],
  regime: Regime,
  meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; universe?: string },
): string[] {
  const { base, sets, cells, nulls } = e20Sets(all, regime);
  const { mid, heldFrom } = meta.cuts;
  const years = [...new Set(base.map((t) => t.scanId.slice(0, 4)))].sort();
  const inYear = (ts: readonly FunnelTrade[], y: string) => ts.filter((t) => t.scanId.startsWith(y));
  const part = (ts: readonly FunnelTrade[]) => {
    const s = slice(scored(ts));
    return `${f(s.exp)} (${f(vs(s))})`;
  };
  const rows: Array<[string, readonly FunnelTrade[]]> = [["base", base], ...E20_VARIANTS.map((v) => [v, sets[v]] as [string, FunnelTrade[]]), ...E20_CELLS.map((c) => [c.name, cells[c.key]] as [string, FunnelTrade[]])];
  const out: string[] = [
    `# Exploration E20: E15b and E17e combined on the BUTN-long base (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23al). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. The E3 base as E15 and E17 run it (BUTN long, 23e base screen, earnings <= 5 excluded, size 1.0, stop entry, exit B), headline subset ATR14 at D >= $1.50, each trade's matched control. Halves split at ${mid}; the newest 30% starts ${heldFrom ?? "–"}. The ${E20_TRIES} tries were logged before this run. Count of tries: ${E20_TRIES}.`,
    "",
    E20_SENTENCE,
    "",
    ...E20_VARIANTS.map((v) => `- **${v}:** ${DESC[v]}.`),
    "",
    "A trade with a null E15b regime value or a null E17e flag is in neither try and in no cell of the 2x2 table; it is counted below. Half and newest-30% cells are net exp R (vs control R).",
    "",
    ...head(["set", "trades", "net exp R", "control exp R", "vs control R", "win rate", ">= 3R", "total R", "half 1", "half 2", "newest 30%"]),
    ...rows.map(([name, ts]) => {
      const s = slice(scored(ts));
      return `| ${name} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${f(vs(s))} | ${pct(ts.filter((t) => t.netR > 0).length, ts.length)} | ${pct(ts.filter((t) => t.netR >= 3).length, ts.length)} | ${f(sum(ts.map((t) => t.netR)), 1)} | ${part(ts.filter((t) => t.scanId < mid))} | ${part(ts.filter((t) => t.scanId >= mid))} | ${part(heldFrom ? ts.filter((t) => t.scanId >= heldFrom) : [])} |`;
    }),
    "",
    "**2x2 (E15b in / out x E17e yes / no), trades by year:**",
    "",
    ...head(["cell", ...years]),
    ...E20_CELLS.map((c) => `| ${c.name} | ${years.map((y) => String(inYear(cells[c.key], y).length)).join(" | ")} |`),
    "",
    "**Total net R by year (base, tries, cells):**",
    "",
    ...head(["set", ...years]),
    ...rows.map(([name, ts]) => `| ${name} | ${years.map((y) => f(sum(inYear(ts, y).map((t) => t.netR)), 1)).join(" | ")} |`),
    "",
    "**Mean net R by year (vs control R):**",
    "",
    ...head(["set", ...years]),
    ...rows.map(([name, ts]) => `| ${name} | ${years.map((y) => part(inYear(ts, y))).join(" | ")} |`),
    "",
  ];
  const bars = E20_VARIANTS.map((v) => [v, promotionBar(scored(sets[v]), meta.cuts)] as const);
  out.push("**Promotion bar:**", "", ...head(["try", ...bars[0][1].checks.map((c) => c.label), "verdict"]));
  for (const [v, bar] of bars) out.push(`| ${v} | ${bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} | ${bar.pass ? "PASS" : "fail"} |`);
  const both = cells.in_yes.length;
  const in15 = cells.in_yes.length + cells.in_no.length;
  const yes17 = cells.in_yes.length + cells.out_yes.length;
  out.push(
    "",
    "**Overlap** (trades with both inputs known):",
    "",
    ...head(["E15b in", "E17e yes", "both", "either", "share of E15b-in that is E17e-yes", "share of E17e-yes that is E15b-in"]),
    `| ${in15} | ${yes17} | ${both} | ${in15 + yes17 - both} | ${pct(both, in15)} | ${pct(both, yes17)} |`,
    "",
    "**Trades with a null input (excluded from the tries and the 2x2):**",
    "",
    ...head(["input", "trades", ...years]),
    ...(
      [
        ["E15b regime null", nulls.e15b],
        ["E17e flag null", nulls.e17e],
        ["either null (excluded)", nulls.either],
      ] as const
    ).map(([name, ts]) => `| ${name} | ${ts.length} | ${years.map((y) => String(inYear(ts, y).length)).join(" | ")} |`),
    "",
    `Count of tries: ${E20_TRIES}.`,
    "",
  );
  return out;
}

/** The pre-run experiment-log row for one try. */
export function e20ExperimentRow(v: E20Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E20 (23al), 5-year backfill, E15b and E17e combined on the E3 base (BUTN long, 23e base screen, earnings <= 5 excluded, size 1.0, stop entry, exit B, matched controls, headline ATR14 >= $1.50), logged before the run: ${v}: ${DESC[v]}. A trade with a null input is excluded and counted. Reuses dispersionRegime (explore-e15) and the E17e flag (explore-e17), no copied logic. Judged against the PHASE3-PREREG promotion bar. Both parents were chosen after exploration, so a PASS is weak. Tries: ${E20_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration ${v} | pending | n/a | n/a | n/a | n/a | ${desc.replace(/\|/g, "/")} |`;
}
