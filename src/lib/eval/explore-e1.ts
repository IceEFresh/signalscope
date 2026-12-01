/**
 * 23c Exploration E1: an earlier breakeven + one re-entry (Chris, 2026-11-30; docs/WORKFLOW.md 23c,
 * PHASE3-PREREG "Research protocol"). Exploration on the 5-year backfill only: each variant gets a
 * row in scripts/backtesting-experiments.md before the run, and nothing here changes exit B, F1, F2
 * or any other population.
 *
 * Variants: BE1 / BE2 / BE3 move the stop to the entry (stp-sim ExitExtras.be); BE1R / BE2R / BE3R
 * add one re-entry after a be_stop / stop / stop_gap exit: the first STP trigger in the same direction
 * within 10 sessions of the exit bar whose HTF state (P3-0k4 htf_long / htf_short) still agrees and
 * whose close is beyond the first trade's original initial stop. Same sizing, same BE rule.
 *
 * Scoring is per setup: setup R = the first trade + its re-entry, paired with exit B's trade on the
 * same setup (symbol, trigger date, direction, trigger type).
 */
import { isHeadline, type Dir, type ExitExtras, type BeRule } from "./stp-sim";
import { funnelTradesCsv } from "./funnel-report";
import { pairKey, REENTRY_EXITS, type Candidate, type FunnelTrade, type Population } from "./funnel-sim";

export const E1_VARIANTS = ["BE1", "BE2", "BE3", "BE1R", "BE2R", "BE3R"] as const;
export type E1Variant = (typeof E1_VARIANTS)[number];
export const E1_TRIES = E1_VARIANTS.length;
export const E1_REENTRY_SESSIONS = 10;
export const E1_BASE: Population = "e1_exitB";
export const E1_POP: Record<E1Variant, Population> = { BE1: "e1_BE1", BE2: "e1_BE2", BE3: "e1_BE3", BE1R: "e1_BE1R", BE2R: "e1_BE2R", BE3R: "e1_BE3R" };
export const E1_RUNS: ReadonlyArray<[Population, E1Variant | null]> = [[E1_BASE, null], ...E1_VARIANTS.map((v) => [E1_POP[v], v] as [Population, E1Variant])];

const DESC: Record<BeRule, string> = {
  BE1: "a close ≥ entry + 1R",
  BE2: "a high ≥ entry + 1 × ATR14(D)",
  BE3: "the close of the 3rd session after the fill beyond the entry",
};
export const beRuleOf = (v: E1Variant): BeRule => v.slice(0, 3) as BeRule;
export const hasReentry = (v: E1Variant) => v.endsWith("R");
export const e1Description = (v: E1Variant) =>
  `stop to the entry on ${DESC[beRuleOf(v)]} (shorts mirrored), live from the next bar, never loosening` +
  (hasReentry(v) ? `; one re-entry after a be_stop / stop / stop_gap exit on the first same-direction trigger within ${E1_REENTRY_SESSIONS} sessions with the HTF state agreeing and the close beyond the original initial stop` : "");

/** The re-entry conditions: the HTF state at the trigger agrees, and the close is beyond the original initial stop. */
export function reentryOk(htf: ReadonlyArray<1 | -1 | 0 | null>, closes: readonly number[]) {
  return (c: Candidate, first: { dir: Dir; stop: number }) => htf[c.setup.i] === c.dir && first.dir * (closes[c.setup.i] - first.stop) > 0;
}

type SimOpts = {
  exit?: (c: Candidate) => Pick<ExitExtras, "moveEndAt" | "moveEndStop" | "noTrail" | "trailRisk" | "be"> | null;
  [k: string]: unknown;
};

/** Exit B as run (null variant) or a variant: the BE rule on the trade and its matched controls, plus the re-entry hook. */
export function e1SimOptions<O extends SimOpts>(base: O, v: E1Variant | null, ok: (c: Candidate, first: { dir: Dir; stop: number }) => boolean) {
  if (!v) return base;
  const be = beRuleOf(v);
  return {
    ...base,
    exit: (c: Candidate) => ({ ...(base.exit?.(c) ?? {}), be }),
    controlExit: { be },
    ...(hasReentry(v) ? { reentry: { within: E1_REENTRY_SESSIONS, ok } } : {}),
  };
}

export interface E1Setup {
  key: string;
  scanId: string;
  dir: Dir;
  type: string;
  r: number;
  /** The first trade's control + the re-entry's control; null when either is missing. */
  control: number | null;
  first: FunnelTrade;
  reentry: FunnelTrade | null;
}

export function e1Setups(trades: readonly FunnelTrade[]): E1Setup[] {
  const byKey = new Map<string, E1Setup>();
  for (const t of trades) if (!t.reentryOf) byKey.set(pairKey(t), { key: pairKey(t), scanId: t.scanId, dir: t.dir, type: t.type, r: t.netR, control: t.controlNetR, first: t, reentry: null });
  for (const t of trades) {
    if (!t.reentryOf) continue;
    const s = byKey.get(t.reentryOf);
    if (!s) continue;
    s.reentry = t;
    s.r += t.netR;
    s.control = s.control == null || t.controlNetR == null ? null : s.control + t.controlNetR;
  }
  return [...byKey.values()].sort((a, b) => a.scanId.localeCompare(b.scanId) || a.key.localeCompare(b.key));
}

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
const sum = (xs: readonly number[]) => xs.reduce((s, v) => s + v, 0);

export interface E1Slice {
  n: number;
  exp: number | null;
  control: number | null;
  nControl: number;
}

/** What the slices and the promotion bar read: a trigger date, the R and the matched control (setups or single trades). */
export type Scored = Pick<E1Setup, "scanId" | "r" | "control">;

export function slice(ss: readonly Scored[]): E1Slice {
  const withC = ss.filter((s) => s.control != null);
  return { n: ss.length, exp: mean(ss.map((s) => s.r)), control: mean(withC.map((s) => s.control!)), nControl: withC.length };
}

export interface E1Cuts {
  /** First trigger date of the second half of the window. */
  mid: string;
  /** First trigger date of the newest 30% (the same cut for every variant). */
  heldFrom: string | null;
}

export interface E1Bar {
  pass: boolean;
  checks: Array<{ label: string; ok: boolean }>;
}

/** PHASE3-PREREG promotion bar from exploration to the vault, in R after costs, per setup. */
export function promotionBar(ss: readonly Scored[], cuts: E1Cuts): E1Bar {
  const whole = slice(ss);
  const h1 = slice(ss.filter((s) => s.scanId < cuts.mid));
  const h2 = slice(ss.filter((s) => s.scanId >= cuts.mid));
  const held = slice(cuts.heldFrom ? ss.filter((s) => s.scanId >= cuts.heldFrom!) : []);
  const above = (x: E1Slice, by = 0) => x.exp != null && x.control != null && x.exp - x.control > by;
  const byYear = new Map<string, number>();
  for (const s of ss) byYear.set(s.scanId.slice(0, 4), (byYear.get(s.scanId.slice(0, 4)) ?? 0) + s.r);
  const total = sum(ss.map((s) => s.r));
  const maxYear = Math.max(0, ...byYear.values());
  const checks = [
    { label: "≥ 300 trades", ok: whole.n >= 300 },
    { label: "net exp > 0", ok: (whole.exp ?? 0) > 0 },
    { label: "≥ 0.15R above control", ok: whole.exp != null && whole.control != null && whole.exp - whole.control >= 0.15 },
    { label: "half 1 > 0 and above control", ok: (h1.exp ?? 0) > 0 && above(h1) },
    { label: "half 2 > 0 and above control", ok: (h2.exp ?? 0) > 0 && above(h2) },
    { label: "newest 30% > 0 and above control", ok: (held.exp ?? 0) > 0 && above(held) },
    { label: "no year > half the total R", ok: total > 0 && maxYear <= total / 2 },
  ];
  return { pass: checks.every((c) => c.ok), checks };
}

export interface E1Row {
  variant: string;
  setups: number;
  exp: number | null;
  control: number | null;
  pairs: number;
  pairedMean: number | null;
  pairedH1: number | null;
  pairedH2: number | null;
  pairedHeld: number | null;
  beShare: number | null;
  reentryRate: number | null;
  reentries: number;
  reentryExp: number | null;
  beRan3: number | null;
  beWithPath: number;
  bar: E1Bar;
  /** Paired setups whose re-entry trigger exit B also traded as its own setup (both trades in exit B's side). */
  pairsWithBaseReentry: number;
  /** System level: total R over all the variant's trades, and per month of the window. */
  totalR: number;
  rPerMonth: number | null;
}

/** Calendar months between two YYYY-MM-DD dates (average month length). */
export function windowMonths(from: string, to: string): number {
  const d = (Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000;
  return Number.isFinite(d) && d > 0 ? d / (365.25 / 12) : 0;
}

/**
 * Exit B's side of a pair: its trade on the setup's first trigger, plus, when the variant re-entered,
 * exit B's own trade on that re-entry trigger (same symbol, trigger date, direction, type) if exit B
 * took it. Null when exit B didn't trade the first trigger.
 */
export function baseSideR(s: E1Setup, base: ReadonlyMap<string, E1Setup>): { r: number; withReentry: boolean } | null {
  const first = base.get(s.key);
  if (!first) return null;
  const re = s.reentry ? base.get(pairKey(s.reentry)) : undefined;
  return { r: first.r + (re?.r ?? 0), withReentry: re != null };
}

/** One variant's row against exit B on the same setups (the setups only exit B traded, or only the variant traded, are unpaired). */
export function e1Row(variant: string, vs: readonly E1Setup[], base: readonly E1Setup[], cuts: E1Cuts, months = 0): E1Row {
  // Every exit-B setup is looked up, so a re-entry of another trigger type still finds exit B's trade
  const b = new Map(base.map((s) => [s.key, s]));
  const sides = vs.map((s) => ({ s, side: baseSideR(s, b) })).filter((x) => x.side != null);
  const pairs = sides.map(({ s, side }) => ({ scanId: s.scanId, diff: s.r - side!.r }));
  const pm = (ps: typeof pairs) => mean(ps.map((p) => p.diff));
  const trades = vs.flatMap((s) => (s.reentry ? [s.first, s.reentry] : [s.first]));
  const be = trades.filter((t) => t.reason === "be_stop");
  const beP = be.filter((t) => t.path?.postStopMfeR10 != null);
  const eligible = vs.filter((s) => REENTRY_EXITS.has(s.first.reason));
  const re = vs.filter((s) => s.reentry).map((s) => s.reentry!);
  const whole = slice(vs);
  return {
    variant,
    setups: vs.length,
    exp: whole.exp,
    control: whole.control,
    pairs: pairs.length,
    pairedMean: pm(pairs),
    pairedH1: pm(pairs.filter((p) => p.scanId < cuts.mid)),
    pairedH2: pm(pairs.filter((p) => p.scanId >= cuts.mid)),
    pairedHeld: pm(cuts.heldFrom ? pairs.filter((p) => p.scanId >= cuts.heldFrom!) : []),
    beShare: trades.length ? be.length / trades.length : null,
    reentryRate: variant.endsWith("R") && eligible.length ? re.length / eligible.length : null,
    reentries: re.length,
    reentryExp: mean(re.map((t) => t.netR)),
    beRan3: beP.length ? beP.filter((t) => t.path!.postStopMfeR10! >= 3).length / beP.length : null,
    beWithPath: beP.length,
    bar: promotionBar(vs, cuts),
    pairsWithBaseReentry: sides.filter((x) => x.side!.withReentry).length,
    totalR: sum(vs.map((s) => s.r)),
    rPerMonth: months > 0 ? sum(vs.map((s) => s.r)) / months : null,
  };
}

export const isButnLong = (t: Pick<FunnelTrade, "type" | "dir">) => t.type === "butn" && t.dir === 1;

const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (x: number | null) => (x == null ? "–" : `${(x * 100).toFixed(1)}%`);

/** The E1 report (markdown lines). */
/** A per-setup exploration scored like E1 (23c): its title, plan item, base run and variants. */
export interface SetupExploration {
  title: string;
  item: string;
  tries: number;
  base: Population;
  variants: ReadonlyArray<readonly [string, Population]>;
  /** Variant descriptions printed under the intro. */
  notes?: readonly string[];
}

export const E1_SPEC: SetupExploration = {
  title: "Exploration E1: earlier breakeven + one re-entry",
  item: "23c",
  tries: E1_TRIES,
  base: E1_BASE,
  variants: E1_VARIANTS.map((v) => [v, E1_POP[v]] as const),
};

export function e1Lines(
  trades: readonly FunnelTrade[],
  meta: { date: string; commit: string; from: string; to: string; symbols: number; cuts: E1Cuts; logRows: string; universe?: string },
  spec: SetupExploration = E1_SPEC,
): string[] {
  const out: string[] = [
    `# ${spec.title} (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (PHASE3-PREREG "Research protocol"; docs/WORKFLOW.md ${spec.item}). Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. The ${spec.tries} variants were logged in scripts/backtesting-experiments.md before this run (${meta.logRows}). Count of tries: ${spec.tries}.`,
    ...(spec.notes?.length ? ["", ...spec.notes] : []),
    "",
    "Every P3-0k3 STP trigger (`p3k3_all`: rolling inside / U-turn, calendar mech1 / mech2), the P3-0k3 v2 size, stop entry, exit B with the event and earnings rules. Matched controls (after-trigger) use the same exit variant. Survivorship-biased (current members only).",
    "",
    `Setup R = the first trade + its re-entry. Paired against exit B's trade on the same first trigger (symbol, trigger date, direction, trigger type) plus, for a setup with a re-entry, exit B's own trade on the re-entry trigger when exit B took it. Total R and R per month sum every trade of the run over the same window and candidate set (the system-level comparison). Halves split at ${meta.cuts.mid}; the newest 30% starts ${meta.cuts.heldFrom ?? "–"}.`,
    "",
    "Columns: BE exits = share of the variant's trades (re-entries included) that exited at breakeven; re-entry rate = re-entries / first trades that ended be_stop, stop or stop_gap; BE ran 3R = share of BE exits whose post_stop_mfe_r_10 (23a, hindsight) reached 3R.",
    "",
  ];
  for (const [label, pick] of [
    ["p3k3_all (headline: ATR14 at D ≥ $1.50)", (t: FunnelTrade) => isHeadline(t)],
    ["p3k3_all, butn long (headline: ATR14 at D ≥ $1.50)", (t: FunnelTrade) => isHeadline(t) && isButnLong(t)],
    ["split: p3k3_all, ATR14 at D $1.00–$1.50", (t: FunnelTrade) => !isHeadline(t)],
  ] as const) {
    // A setup belongs to the subset by its first trade; its re-entry can be any trigger type
    const all = (p: Population) => e1Setups(trades.filter((t) => t.population === p && t.arm === "stop"));
    const sub = (p: Population) => all(p).filter((x) => pick(x.first));
    const baseAll = all(spec.base);
    const base = baseAll.filter((x) => pick(x.first));
    const bs = slice(base);
    const months = windowMonths(meta.from, meta.to);
    const baseTotal = sum(base.map((s) => s.r));
    out.push(
      `## ${label}`,
      "",
      `Exit B as run: ${bs.n} setups, net exp ${f(bs.exp)}R, control ${f(bs.control)}R (n ${bs.nControl}); total R ${f(baseTotal, 1)} over ${months.toFixed(1)} months, ${months > 0 ? f(baseTotal / months, 2) : "–"} R per month. A setup with a re-entry is paired with exit B's first trade plus exit B's own trade on the re-entry trigger, when exit B took it. Unpaired setups: a variant's shorter holds free triggers exit B skipped as overlapping, and a re-entry uses a trigger exit B trades as its own setup.`,
      "",
      "| variant | setups | net exp R | control R | total R | R per month | pairs | pairs with exit B's re-entry trade | paired mean R | half 1 | half 2 | newest 30% | BE exits | re-entry rate | re-entries | re-entry exp R | BE ran 3R (n) | promotion bar |",
      "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    );
    const rows = spec.variants.map(([v, p]) => e1Row(v, sub(p), baseAll, meta.cuts, months));
    for (const r of rows)
      out.push(
        `| ${r.variant} | ${r.setups} | ${f(r.exp)} | ${f(r.control)} | ${f(r.totalR, 1)} | ${f(r.rPerMonth, 2)} | ${r.pairs} | ${r.pairsWithBaseReentry} | ${f(r.pairedMean)} | ${f(r.pairedH1)} | ${f(r.pairedH2)} | ${f(r.pairedHeld)} | ${pct(r.beShare)} | ${pct(r.reentryRate)} | ${r.reentries} | ${f(r.reentryExp)} | ${pct(r.beRan3)} (${r.beWithPath}) | ${r.bar.pass ? "PASS" : "fail"} |`,
      );
    out.push("", "| variant | " + rows[0].bar.checks.map((c) => c.label).join(" | ") + " |", "|---|" + rows[0].bar.checks.map(() => "---").join("|") + "|");
    for (const r of rows) out.push(`| ${r.variant} | ${r.bar.checks.map((c) => (c.ok ? "yes" : "no")).join(" | ")} |`);
    out.push("");
  }
  out.push(`A PASS is a candidate for one vault run (23b), not a result. Count of tries: ${spec.tries}.`, "");
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row for one variant (written before any result is read). */
export function e1ExperimentRow(v: E1Variant, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E1 (23c, Chris 2026-11-30), 5-year backfill, p3k3_all and its butn long subset, logged before the run: ${v}: ${e1Description(v)}. Scored per setup, paired against exit B; judged against the PHASE3-PREREG promotion bar. Tries: ${E1_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration E1 ${v} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}

/** The trades CSV (funnel columns) plus reentry_of: the setup key a re-entry belongs to, empty for first trades. */
export function e1TradesCsv(trades: readonly FunnelTrade[]): string {
  const lines = funnelTradesCsv(trades).trimEnd().split("\n");
  return [`${lines[0]},reentry_of`, ...lines.slice(1).map((l, k) => `${l},${trades[k].reentryOf ? `"${trades[k].reentryOf!.replace(/"/g, '""')}"` : ""}`)].join("\n") + "\n";
}
