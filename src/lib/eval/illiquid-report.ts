/**
 * 23f: illiquid vs universe report (log only; docs/WORKFLOW.md 23f). From the live DB: every ticker
 * surfaced by social, insider, congressional or volume-spike sources, split into FILTERED / illiquid
 * (PR 1-0 dropped it) vs in-universe, with forward 5-, 10- and 20-session returns from the next open.
 * Answers whether the PR 1-0 universe filtered out real opportunities. Live rows only, no backfill.
 *
 * Entry: the open of the first session that opens after the row was created (a scan before 09:30 ET
 * enters at that day's open). Return over k sessions: close of the k-th session counting the entry
 * session as 1, ÷ the entry open − 1. A window that hasn't finished is "maturing" and not averaged.
 * SPY over the same window is the benchmark (excess = return − SPY's).
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";

export const FORWARD_SESSIONS = [5, 10, 20] as const;
export type Horizon = (typeof FORWARD_SESSIONS)[number];

export const SOURCE_GROUPS = {
  social: ["REDDIT", "STOCKTWITS", "TWITTER"],
  insider: ["SEC_INSIDER"],
  congressional: ["CONGRESS"],
  "volume spike": ["VOLUME_SPIKE"],
} as const;
export type SourceGroup = keyof typeof SOURCE_GROUPS;
export const GROUP_NAMES = Object.keys(SOURCE_GROUPS) as SourceGroup[];

export function groupsOf(sources: Iterable<string>): SourceGroup[] {
  const s = new Set(sources);
  return GROUP_NAMES.filter((g) => SOURCE_GROUPS[g].some((x) => s.has(x)));
}

export type Side = "illiquid" | "universe";

/** FILTERED with filterReason "illiquid" → illiquid; inUniverse true → universe; anything else isn't in the report. */
export function sideOf(row: { stage: string; filterReason: string | null; inUniverse: boolean | null }): Side | null {
  if (row.stage === "FILTERED" && row.filterReason === "illiquid") return "illiquid";
  if (row.inUniverse === true) return "universe";
  return null;
}

/** ET date and minutes after midnight for an instant (EST/EDT by the US rule). */
function etClock(d: Date): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

/** Index of the entry bar: the first session whose 09:30 ET open is after `at`; -1 when the bars end first. */
export function entryIndex(bars: readonly DailyBar[], at: Date): number {
  const { date, minutes } = etClock(at);
  for (let i = 0; i < bars.length; i++) {
    const d = barDateOf(bars[i]);
    if (!d) continue;
    if (d > date || (d === date && minutes < 9 * 60 + 30)) return i;
  }
  return -1;
}

/** Forward returns at each horizon from the entry open; null where the window hasn't finished or a price is missing. */
export function forwardReturns(bars: readonly DailyBar[], e: number): Record<Horizon, number | null> {
  const out = {} as Record<Horizon, number | null>;
  const open = e >= 0 ? bars[e]?.open : null;
  for (const k of FORWARD_SESSIONS) {
    const x = e >= 0 ? bars[e + k - 1] : undefined;
    out[k] = open != null && open > 0 && x != null && x.close > 0 ? x.close / open - 1 : null;
  }
  return out;
}

export interface Observation {
  symbol: string;
  createdAt: string;
  side: Side;
  groups: SourceGroup[];
  /** First appearance of the symbol in the window (the de-duplicated view). */
  first: boolean;
  ret: Record<Horizon, number | null>;
  spy: Record<Horizon, number | null>;
}

interface Stat {
  n: number;
  maturing: number;
  mean: number | null;
  median: number | null;
  hit: number | null;
  excess: number | null;
}

function stat(obs: readonly Observation[], k: Horizon): Stat {
  const done = obs.filter((o) => o.ret[k] != null);
  const xs = done.map((o) => o.ret[k]!).sort((a, b) => a - b);
  const ex = done.filter((o) => o.spy[k] != null).map((o) => o.ret[k]! - o.spy[k]!);
  const mean = (v: readonly number[]) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : null);
  return {
    n: done.length,
    maturing: obs.length - done.length,
    mean: mean(xs),
    median: xs.length ? (xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2) : null,
    hit: xs.length ? xs.filter((x) => x > 0).length / xs.length : null,
    excess: mean(ex),
  };
}

const pct = (x: number | null) => (x == null ? "–" : `${(x * 100).toFixed(2)}%`);

/** The report (markdown lines). */
export function illiquidLines(obs: readonly Observation[], meta: { date: string; commit: string; from: string | null; to: string | null; rows: number; skipped: { noSide: number; noGroup: number; noBars: number } }): string[] {
  const out: string[] = [
    `# Illiquid vs universe (${meta.date}, ${meta.commit})`,
    "",
    `Live ValidatedTicker rows ${meta.from ?? "–"} to ${meta.to ?? "–"} (PR 1-0 rows only, where inUniverse is set). No backfill. ${meta.rows} rows read; ${obs.length} in the report.`,
    `Not in the report: ${meta.skipped.noSide} rows neither FILTERED/illiquid nor in-universe (P&D filters and the like), ${meta.skipped.noGroup} surfaced by no social, insider, congressional or volume-spike signal, ${meta.skipped.noBars} without bars.`,
    "",
    "Entry at the next session open after the row was created; a k-session return is the close of the k-th session (the entry session counts as 1) ÷ the entry open − 1. Excess is against SPY over the same window. Maturing windows aren't averaged. A symbol with several sources counts once in each.",
    "",
  ];
  for (const [title, pick] of [
    ["Every row (a symbol surfaced on several days counts each day)", (_: Observation) => true],
    ["First appearance per symbol only", (o: Observation) => o.first],
  ] as const) {
    out.push(`## ${title}`, "", "| source | side | horizon | n | maturing | mean | median | hit rate | mean excess vs SPY |", "|---|---|---|---|---|---|---|---|---|");
    for (const g of ["all", ...GROUP_NAMES] as const)
      for (const side of ["illiquid", "universe"] as const) {
        const os = obs.filter((o) => pick(o) && o.side === side && (g === "all" || o.groups.includes(g)));
        for (const k of FORWARD_SESSIONS) {
          const s = stat(os, k);
          out.push(`| ${g} | ${side} | ${k} | ${s.n} | ${s.maturing} | ${pct(s.mean)} | ${pct(s.median)} | ${pct(s.hit)} | ${pct(s.excess)} |`);
        }
      }
    out.push("");
  }
  out.push("Log only: no stage, score or label changes. A rule change from this needs its own pre-registration.", "");
  return out;
}
