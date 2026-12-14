/**
 * 23x: the promotion bar (PHASE3-PREREG) for one registry population on the 5-year backfill, ahead of its
 * vault run. `simulate-aligned --bar <population>` (scripts/bar-run.ts) calls runBar; the NAS script gates the
 * vault run on the report's `BAR_VERDICT` line. It reads only the root it is given (scripts/output) and only
 * triggers after the vault window. Same per-symbol code as the exploration and the vault (e3BaseTrades).
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { backfillSessions, barDateOf } from "@/lib/harvester/universe/backfill";
import { parseChartBars } from "@/lib/harvester/universe/bar-metrics";
import { loadResearchUniverse, universeLine } from "@/lib/harvester/universe/research-universe";
import { BENCHMARK_SYMBOL } from "@/lib/harvester/universe/snapshot";
import type { UniverseProfiles } from "@/lib/harvester/universe/store";
import type { MacroEvent } from "@/lib/harvester/macro-calendar";
import { promotionBar, slice, type E1Cuts, type Scored } from "./explore-e1";
import { heldOutFrom } from "./fudge-sweep";
import { lastExperimentNumber } from "./report";
import { assertBarNotRun, ledgerLine, resolvePopulation, VAULT_TO } from "./vault";
import { appendLedger, dirsOf, e3BaseTrades, readLedger } from "./vault-run";

export const BAR_YEARS = 5;
/** Populations with a registered count of tries. 23x: the bare base only. */
const BAR_POPULATIONS: ReadonlyMap<string, { tries: number; note: string }> = new Map([
  ["e3:base", { tries: 1, note: "The base was first seen in the 2026-12-06 results, so this isn't a blind test." }],
]);
const FORBIDDEN = ["--from", "--to", "--vault", "--candidates", "--explore", "--forward", "--stop05-backfill", "--years", "--live-layers", "--groups", "--htf-csv", "--dry-run", "--tag"];

/** `--bar <population>`, alone. Throws, before anything is read, on a vault window or any other mode flag. */
export function barArgs(argv: readonly string[]): { population: string; tries: number; note: string } {
  const bad = FORBIDDEN.filter((f) => argv.includes(f));
  if (bad.length) throw new Error(`--bar runs alone, on the ${BAR_YEARS}-year backfill only (never the vault window): remove ${bad.join(", ")}. Nothing was read.`);
  const population = argv[argv.indexOf("--bar") + 1] ?? "";
  resolvePopulation(population);
  const info = BAR_POPULATIONS.get(population);
  if (!info) throw new Error(`--bar ${population}: no count of tries registered (known: ${[...BAR_POPULATIONS.keys()].join(", ")}). Nothing was read.`);
  return { population, ...info };
}

export const barReportName = (population: string, date: string) => `bar-${population.replace(/:/g, "-")}-${date}.md`;

/** The verdict from a bar report: its single `BAR_VERDICT: PASS|FAIL` line, else null. */
export function barVerdict(md: string): "PASS" | "FAIL" | null {
  const m = [...md.matchAll(/^BAR_VERDICT: (PASS|FAIL)\r?$/gm)];
  return m.length === 1 ? (m[0][1] as "PASS" | "FAIL") : null;
}

const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));

export function barReportLines(
  ss: readonly Scored[],
  meta: { population: string; label: string; tries: number; note: string; date: string; commit: string; from: string; to: string; cuts: E1Cuts; universe: string },
): string[] {
  const bar = promotionBar(ss, meta.cuts);
  const row = (name: string, x: readonly Scored[]) => {
    const s = slice(x);
    return `| ${name} | ${s.n} | ${f(s.exp)} | ${f(s.control)} | ${s.exp != null && s.control != null ? f(s.exp - s.control) : "–"} |`;
  };
  const { mid, heldFrom } = meta.cuts;
  const years = [...new Set(ss.map((s) => s.scanId.slice(0, 4)))].sort();
  return [
    `# Promotion bar: ${meta.population} (${meta.date}, ${meta.commit})`,
    "",
    meta.universe,
    "",
    `Population: ${meta.label} (BUTN long, 23e base screen, earnings ≤ 5 excluded, size 1.0, stop entry, exit B; headline ATR14 at D ≥ $1.50; matched control as E3). 5-year backfill, triggers ${meta.from} to ${meta.to}. Halves split at ${mid}; the newest 30% starts ${heldFrom ?? "–"}. Count of tries: ${meta.tries}. ${meta.note}`,
    "",
    "| slice | trades | net exp R | control exp R | vs control R |",
    "|---|---|---|---|---|",
    row("whole", ss),
    row("half 1", ss.filter((s) => s.scanId < mid)),
    row("half 2", ss.filter((s) => s.scanId >= mid)),
    row("newest 30%", heldFrom ? ss.filter((s) => s.scanId >= heldFrom) : []),
    "",
    "| year | trades | total R |",
    "|---|---|---|",
    ...years.map((y) => {
      const x = ss.filter((s) => s.scanId.startsWith(y));
      return `| ${y} | ${x.length} | ${f(x.reduce((a, s) => a + s.r, 0), 1)} |`;
    }),
    "",
    "| check | ok |",
    "|---|---|",
    ...bar.checks.map((c) => `| ${c.label} | ${c.ok ? "yes" : "no"} |`),
    "",
    `BAR_VERDICT: ${bar.pass ? "PASS" : "FAIL"}`,
    "",
  ];
}

export function barExperimentRow(population: string, tries: number, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `PROMOTION BAR (23x), 5-year backfill, logged before the run: population ${population}, judged by the PHASE3-PREREG promotion bar ahead of a vault run. Tries: ${tries}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Promotion bar ${population} | pending | n/a | n/a | n/a | n/a | ${desc} |`;
}

export interface BarRun {
  argv: readonly string[];
  /** The 5-year backfill root (scripts/output). */
  root: string;
  logPath: string;
  /** The vault and bar ledger (scripts/output/vault/ledger.jsonl). */
  ledgerPath: string;
  profiles: () => Promise<UniverseProfiles>;
  events: readonly MacroEvent[];
  commit: string;
  now?: Date;
  progress?: (n: number, of: number) => void;
}

/** Refuses a second bar run of the population, then logs the ledger line and the experiment row, then simulates, then writes the report. Returns its path and verdict. */
export async function runBar(o: BarRun): Promise<{ reportPath: string; verdict: "PASS" | "FAIL" }> {
  const { population, tries, note } = barArgs(o.argv);
  const pop = resolvePopulation(population);
  // one bar run per population (23x review): the log and the ledger, before anything is read
  assertBarNotRun(readFileSync(o.logPath, "utf8"), population, readLedger(o.ledgerPath));
  const now = o.now ?? new Date();
  const date = now.toISOString().slice(0, 10);
  if (!o.events.length) throw new Error("macro calendar is empty: the event size and stop rules need it");
  const spy = parseChartBars(JSON.parse(readFileSync(join(dirsOf(o.root).bars, `${BENCHMARK_SYMBOL}.json`), "utf8")), now);
  if (!loadResearchUniverse(o.root)) throw new Error(`${o.root}/research-universe.json not found (23e)`);
  // as --explore e3 --years 5, and never a session inside the vault window
  const start = new Date(now.getTime() - BAR_YEARS * 365 * 86_400_000).toISOString().slice(0, 10);
  const sessionList = backfillSessions(spy, start > VAULT_TO ? start : VAULT_TO, date);
  if (!sessionList.length || !spy.some((b) => barDateOf(b) === sessionList[0])) throw new Error(`no ${BAR_YEARS}-year sessions under ${o.root}`);
  const profiles = await o.profiles();

  const reportPath = join(o.root, barReportName(population, date));
  const md = readFileSync(o.logPath, "utf8");
  const n = lastExperimentNumber(md) + 1;
  appendLedger(ledgerLine({ kind: "bar", population, date, commit: o.commit, report: reportPath }), o.ledgerPath);
  appendFileSync(o.logPath, (md.endsWith("\n") ? "" : "\n") + barExperimentRow(population, tries, { number: n, date, commit: o.commit, reportPath }) + "\n");

  const { trades, used, research } = e3BaseTrades({ root: o.root, sessionList, profiles, events: o.events, now, progress: o.progress });
  const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(trades.map((t) => t.scanId)) };
  const ss = trades.filter(pop.keep).map((t) => ({ scanId: t.scanId, r: t.netR, control: t.controlNetR }));
  const text = barReportLines(ss, { population, label: pop.label, tries, note, date, commit: o.commit, from: sessionList[0], to: sessionList.at(-1)!, cuts, universe: universeLine(research, used) }).join("\n");
  mkdirSync(o.root, { recursive: true });
  writeFileSync(reportPath, text);
  return { reportPath, verdict: barVerdict(text)! };
}
