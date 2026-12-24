// P3-0k: aligned-trend setups on the backfill (docs/PHASE3-PREP.md §P3-0k), under the rules
// pre-registered in docs/PHASE3-PREREG.md "Aligned-trend setups (P3-0k)". Inputs (read only):
//   - scripts/output/backfill-bars/        (P3-0g chart cache, SPY included)
//   - scripts/output/backfill-etf-bars/    (layer ETFs incl. QQQ and DIA; run simulate-stp once first)
//   - scripts/output/backfill-earnings/    (P3-0i3 EDGAR earnings sessions)
//   - src/lib/harvester/macro-calendar.json
//   - the latest universe's sector/industry profiles (read-only DB query)
//
// On the NAS:
//   docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" \
//     -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
//     -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT=$(git rev-parse --short HEAD) \
//     harvester npx tsx scripts/simulate-aligned.ts
// 23c exploration E1 (writes its 6 experiment rows before simulating): the same command with --years 5 --explore e1
// Options: --years 2, --dry-run (summary only), --htf-csv (23j: only the trades CSV with the HTF assessment columns), --portfolio (23ag: the portfolio simulation of E15b and the BUTN base, descriptive; writes scripts/output/portfolio-<date>.md only), --explore e1 … e20 (23c–23al explorations only, e18 = 23aj top-down bias, SPY then sector SPDR daily MA, HTF MA and opens bias score filter on p3k3_all (reads scripts/output/backfill-etf-bars-long when scripts/backfill-etf-long.ts has run), e20 = 23al E15b and E17e combined on the BUTN-long base, e19 = 23ak the entry gate from the week open to the month open, e17 = 23ai U-turn quality and the course Mechanical, e16 = 23ae higher-timeframe inside bars and volatility contraction, e15 = 23ab market-regime filters on the BUTN-long base, e14 = 23y wider initial stop on BUTN longs, e11 = 23q market / sector reversal protection, e12 = 23r sympathetic earnings protection, e13 = 23t inside-day stop placement: each logs its 6 experiment rows first, then writes scripts/output/explore-e1|e2-<date>.md and nothing else), --forward (22z forward tests F1 / F2 on the live bar store), --stop05-backfill (the one descriptive F2 run; see scripts/forward-run.ts), --vault --candidates <file> (23v: the vault run, window 2016-12-01 to 2021-11-30, only the candidates in the file; see scripts/vault-run.ts), --bar <population> (23x: the promotion bar on the 5-year backfill, alone; e3:base only; logs its row, writes scripts/output/bar-<population, colon as hyphen>-<date>.md), --from / --to (23b vault window: refused unless --vault --candidates is given), --tag <t> (23o2: -<t> on the exploration file names), --live-layers (23o2: the P3-0k layers use the live universe's profiles only, the pre-23o2 basis; by default they use the live universe, then the 23o research profile cache), --groups (23o: only the groups report, tradable-member coverage and descriptive splits, and the trades CSV with the HTF and group columns; no log rows). The plain run also carries the 23o columns and sections.

import "dotenv/config";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { prisma } from "@/lib/prisma";
import { parseChartBars, etParts, type DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { BENCHMARK_SYMBOL } from "@/lib/harvester/universe/snapshot";
import { backfillSessions, barDateOf, vaultWindowArg } from "@/lib/harvester/universe/backfill";
import { SECTOR_ETFS, industryEtfFor } from "@/lib/harvester/universe/sector-rotation";
import { loadUniverse, loadUniverseProfiles, type UniverseProfiles } from "@/lib/harvester/universe/store";
import { MARKET_ETFS } from "@/lib/harvester/universe/pyramid";
import { zigzag } from "@/lib/harvester/universe/swings";
import { earningsSessionsFromFile } from "@/lib/harvester/edgar-earnings";
import { calendarCoverage, calendarExpiry, macroCalendar, type MacroEvent } from "@/lib/harvester/macro-calendar";
import { commitId } from "@/lib/eval/commit";
import { runForward } from "./forward-run";
import { runVault } from "./vault-run";
import { runBarCli } from "./bar-run";
import { vaultMode } from "@/lib/eval/vault";
import { baseScreenOn, RESEARCH_SCREEN_BASE } from "@/lib/harvester/universe/finviz-screens";
import { loadResearchUniverse, universeLine } from "@/lib/harvester/universe/research-universe";
import { atrSplitLines } from "@/lib/eval/funnel-report";
import { isHeadline } from "@/lib/eval/stp-sim";
import { E2_BASES, E2_DETECTOR_NAMES, E2_DETECTORS, E2_MOVE_GATE_STEPS, E2_VARIANTS, e2ExperimentRow, e2Lines, e2Pop, e2SimOptions, newE2Gates, newE2Stats } from "@/lib/eval/explore-e2";
import { newHtfTagger } from "@/lib/eval/htf-tagger";
import { CoverageCounter, EwIndexBuilder, groupCoverageLines, groupExclusions, groupSplitLines, newGroupTagger, sectorKey } from "@/lib/eval/group-context";
import { normalizeIndustry } from "@/lib/harvester/universe/groups";
import { groupProfiles, loadProfileCache, PROFILE_CACHE_FILE, researchLayers } from "@/lib/harvester/universe/profile-cache";
import { buildTf, fvgNearSides, HTF_COLS } from "@/lib/eval/htf-features";
import { E7_TYPE, e7ExperimentRow, e7Lines, retestOf, wellBidFvgSetups } from "@/lib/eval/explore-e7";
import { E8_F19, E8_SIZE, e8ExperimentRow, e8Lines, f19Setups } from "@/lib/eval/explore-e8";
import { isSqueezeDay, squeezeColsAt, squeezeSeries } from "@/lib/eval/squeeze";
import type { SiRow } from "@/lib/harvester/finra";
import type { SharesRow } from "@/lib/harvester/shares-outstanding";
import type { SplitEvent } from "@/lib/harvester/splits";
import { E9_TESTS, e9Base, e9ExperimentRow, e9Lines, accumulationAt, changeOfCharacterAt, E9_PERF_1M, E9_PERF_1W, openDistAt, openTurnAt, perfAt, perfPass, rsTurnFrom, sma50TurnAt, stage12At } from "@/lib/eval/explore-e9";
import { E3_TESTS, e3ExperimentRow, e3Lines, e3SplitsCsv } from "@/lib/eval/explore-e3";
import { e3SymbolRun, e3SymbolTrades, layersFor, symbolInputFor } from "@/lib/eval/e3-symbol";
import { addSpyFlips, E10_ALTS, E10_DEFAULT, E10_RUNS, e10ExperimentRow, e10Lines, e10SimOptions, eventStopFollow, newFlipTable, type EventStopFollow } from "@/lib/eval/explore-e10";
import { E6_RUNS, E6_SPEC, E6_VARIANTS, e6ExperimentRow, e6SimOptions } from "@/lib/eval/explore-e6";
import { E13_RUNS, E13_VARIANTS, annotatePostStop, e13ExperimentRow, e13Lines, e13SimOptions, type E13Variant } from "@/lib/eval/explore-e13";
import { E14_RUNS, E14_VARIANTS, e14ExperimentRow, e14Lines, e14StopRule, type E14Variant } from "@/lib/eval/explore-e14";
import { PORTFOLIO_RULES, pfControls, pfTrades, portfolioLines } from "@/lib/eval/portfolio-sim";
import { BreadthCounter, E15_VARIANTS, dispersionRegime, e15ExperimentRow, e15Lines, e15Split, volatilityRegime, type E15Regimes, type Regime } from "@/lib/eval/explore-e15";
import { E19_TRIES, E19_VARIANTS, e19ExperimentRow, e19HeadlineCount, e19Lines, e19Reference, e19Sanity, e19Sets, e19SymbolTrades, newE19GateCounts } from "@/lib/eval/explore-e19";
import { E17_TRIES, E17_VARIANTS, e17BaseTrades, e17ExperimentRow, e17Lines, e17Sets, e17SymbolTrades } from "@/lib/eval/explore-e17";
import { E20_TRIES, E20_VARIANTS, e20ExperimentRow, e20Lines, e20Sets } from "@/lib/eval/explore-e20";
import { E16_TRIES, E16_VARIANTS, e16ExperimentRow, e16Lines, e16Sets, e16SymbolTrades, newE16Counts } from "@/lib/eval/explore-e16";
import { E18_VARIANTS, biasSeries, maScoreByDate, opensPosByDate, e18ExperimentRow, e18Lines, e18Spot, type E18Context, type E18Row } from "@/lib/eval/explore-e18";
import { E12_PEERS, E12_RUNS, E12_VARIANTS, PeerUniverse, e12CoverageLine, e12ExperimentRow, e12Lines, e12SimOptions, rankPeers, type E12Coverage } from "@/lib/eval/explore-e12";
import { datedKinds, E11_MARKET, E11_RUNS, E11_VARIANTS, e11ExperimentRow, e11Lines, e11SimOptions, type DatedKinds, type E11Context } from "@/lib/eval/explore-e11";
import { addTrendHazard, E5_RUNS, E5_VARIANTS, e5ExperimentRow, e5Lines, e5SimOptions, newTrendHazard, postExitMfeR } from "@/lib/eval/explore-e5";
import { E4_ESTIMATORS, e4ExperimentRow, e4Lines, e4Rooms, e4TradesCsv } from "@/lib/eval/explore-e4";
import { usualMoveRR } from "@/lib/eval/watch-entries";
import { E1_RUNS, E1_VARIANTS, e1ExperimentRow, e1Lines, e1SimOptions, e1TradesCsv, reentryOk } from "@/lib/eval/explore-e1";
import { lastExperimentNumber } from "@/lib/eval/report";
import { spyRegimeByDate } from "@/lib/eval/stp-sim";
import { LEVEL_SWING_K } from "@/lib/eval/funnel";
import { alignmentSeries, type Alignment } from "@/lib/eval/aligned";
import { evaluateFunnel, simulateFunnelSymbol, type FunnelContext, type FunnelCounts, type FunnelTrade, type SymbolInput } from "@/lib/eval/funnel-sim";
import { gateCounts, P3K_COMPARISONS, P3K_RUNS, p3kCandidates, p3kMember, p3kSimOptions, type P3kCandidate } from "@/lib/eval/aligned-sim";
import { alignedExperimentRow, alignedMarkdownReport, alignedTradesCsv } from "@/lib/eval/aligned-report";
import { volumeSpikes, watchMember, watchVolumeLines } from "@/lib/eval/watch-backfill";
import { groupMetrics } from "@/lib/eval/stp-sim";
import { extrasFor } from "@/lib/eval/funnel-sim";
import { eventBeforeIndices } from "@/lib/harvester/macro-calendar";
import { applySurvivorshipCheck, survivorshipLines } from "@/lib/eval/survivorship";
import { MOVE_VARIANTS } from "@/lib/eval/moves";
import { P3K4_WYK_COMPARISONS, P3K4_WYK_GATE_STEPS, p3k4WykSimOptions, wyckoffLines, wyckoffSetups, WyckoffStats } from "@/lib/eval/moves-sim";
import { sectorMoving } from "@/lib/eval/wyckoff";
import { breakoutSetups, P3K4_BRK_GATE_STEPS, P3K4_EXTRA_RUNS, P3K4_LIVERMORE_COMPARISONS, p3k4ExtraSimOptions } from "@/lib/eval/moves-sim";
import { datedCloses, leaderSummary, retN, rsVsEtf, RS_SHORT, SectorLeaders, type DatedCloses, type LeaderMember } from "@/lib/eval/livermore";
import { moveInputs, newMoveStatsTable, P3K4_COMPARISONS, P3K4_GATE_STEPS, p3k3SimOptionsWithMoves, p3k4ExperimentRow, p3k4Lines, p3k4SimOptions, spyMoveRows, symbolMoves, withMoves } from "@/lib/eval/moves-sim";
import { atrSeries } from "@/lib/eval/stp-sim";
import { calendarInsideUturn, p3k3Trigger, P3K3_CAL_RUN, gateCountsByVariant, gateTable, p3k3ExperimentRow, P3K3_COMPARISONS, P3K3_GATE_STEPS, P3K3_RUNS, P3K_GATE_STEPS, p3k3Candidates, p3k3Lines, p3k3Member, p3k3SimOptions } from "@/lib/eval/aligned-v2-sim";
import { CHOP_BRK, chopBreakoutSetups, congressWindows, insiderWindows, sectorRsPoint, volspikeWindows, type WatchSrc, type WatchWindow } from "@/lib/eval/watch-entries";
import { addAdmissions, breakoutSplitLines, breakoutSplitTags, newWatchStats, WATCH_COMPARISONS, watchCache, watchCandidates, watchEntryLines, watchExperimentRow, WATCH_EXITD_POPS, WATCH_POPS, WATCH_SOURCES_BACKFILLED, watchSimOptions, type WatchCtx } from "@/lib/eval/watch-sim";
import { htfStateSeries } from "@/lib/eval/moves";
import { BREADTH_ETF, breadthLines, breadthSeries, type Breadth, type BreadthAt } from "@/lib/eval/breadth";
import { addRemoved, newRemovedUturnStats, removedUturnLines, removedUturns, removedUturnSetups } from "@/lib/eval/uturn-v2058";
import type { InsiderEvent } from "@/lib/harvester/form4-history";
import type { Candidate, Population } from "@/lib/eval/funnel-sim";
import type { P3k4Candidate } from "@/lib/eval/moves-sim";
import type { CongressEvent } from "@/lib/harvester/house-ptr";
import { FUDGE_VARIANTS, heldOutFrom, sweepRow, sweepSymbol, sweepTable, type SweepOutcome } from "@/lib/eval/fudge-sweep";

const P3K_POPS = new Set(["p3k", "p3k_all", "p3k_noopt", "p3k_opens", "p3k_mas"]);
type GateRows = ReturnType<typeof gateCountsByVariant>;
const addGates = (acc: GateRows | null, g: GateRows): GateRows => (acc ? acc.map((r, k) => ({ ...r, calendar: r.calendar + g[k].calendar, rolling: r.rolling + g[k].rolling })) : g);



const BARS_DIR = "scripts/output/backfill-bars";
const FORM4_DIR = "scripts/output/backfill-form4";
const HOUSE_EVENTS = "scripts/output/backfill-house-ptr/events.json";
const ETF_DIR = "scripts/output/backfill-etf-bars";
/** 23aj E18: SPY and the sector SPDRs from 2010-01 (scripts/backfill-etf-long.ts), for the HTF MA score's monthly SMA50. */
const E18_LONG_DIR = "scripts/output/backfill-etf-bars-long";
const EARNINGS_DIR = "scripts/output/backfill-earnings";
const FINRA_DIR = "scripts/output/backfill-finra";
const SHARES_DIR = "scripts/output/backfill-shares";
const SPLITS_DIR = "scripts/output/backfill-splits";
const LOG_PATH = "scripts/backtesting-experiments.md";
const DAY = 86_400_000;

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

/**
 * P3-0k5: each history source's first covered date, printed in the report. A source's keys are
 * null before its first date, never 0.
 */
function historyCoverageLines(windowStart: string, events: readonly MacroEvent[]): string[] {
  const firstOf = (dir: string, pick: (j: Record<string, unknown>) => string | null, sample = 400): string | null => {
    if (!existsSync(dir)) return null;
    let best: string | null = null;
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).slice(0, sample)) {
      try {
        const d = pick(JSON.parse(readFileSync(join(dir, f), "utf8")) as Record<string, unknown>);
        if (d && (best == null || d < best)) best = d;
      } catch {
        /* skip an unreadable file */
      }
    }
    return best;
  };
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const cal = calendarCoverage(events, windowStart);
  const rows: Array<[string, string | null]> = [
    ["bars (SPY, window start)", windowStart],
    ["macro calendar (first event)", cal.first],
    ["ETF bars (earliest cached)", firstOf(ETF_DIR, (j) => {
      const ts = (j as { chart?: { result?: Array<{ timestamp?: number[] }> } }).chart?.result?.[0]?.timestamp?.[0];
      return typeof ts === "number" ? new Date(ts * 1000).toISOString().slice(0, 10) : null;
    }, 200)],
    ["EDGAR earnings (from)", firstOf(EARNINGS_DIR, (j) => str(j.from))],
    ["EDGAR Form 4 (from)", firstOf("scripts/output/backfill-form4", (j) => str(j.from))],
    ["FINRA short interest (first settlement)", firstOf("scripts/output/backfill-finra", (j) => str((j.si as Array<{ settlement?: string }> | undefined)?.[0]?.settlement))],
    ["FINRA short volume (first session)", firstOf("scripts/output/backfill-finra", (j) => Object.entries((j.sv as Record<string, number | null>) ?? {}).find(([, v]) => v != null)?.[0] ?? null)],
    ["House PTRs (from)", existsSync("scripts/output/backfill-house-ptr/events.json") ? str((JSON.parse(readFileSync("scripts/output/backfill-house-ptr/events.json", "utf8")) as { from?: unknown }).from) : null],
  ];
  return [
    "**History sources (P3-0k5): first covered date. Keys are null before it, never 0.**",
    "",
    "| source | first date | covers the window |",
    "|---|---|---|",
    ...rows.map(([name, d]) => `| ${name} | ${d ?? "not built"} | ${d == null ? "n/a" : d <= windowStart ? "yes" : "no (null before " + d + ")"} |`),
    "",
    ...(cal.warning ? [`**${cal.warning}**`, ""] : []),
  ];
}

async function main() {
  // 23x: the promotion bar for one population on the 5-year backfill; refuses vault windows and every other mode
  if (process.argv.includes("--bar")) return runBarCli(process.argv);
  // 22z: forward tests F1 / F2 and the one descriptive F2 run on the backfill; nothing below runs
  if (process.argv.includes("--forward") || process.argv.includes("--stop05-backfill")) return runForward(process.argv);
  // (--forward handles its own --from for dry looks, so the vault check comes after it)
  // 23v: the vault run (--vault --candidates <file>) prints only the candidates in its file; nothing below runs
  // 23b: a vault window (--from / --to) may only be simulated by that vault run (PHASE3-PREREG
  // "Research protocol"); vaultMode refuses it, before any vault data is read, without --vault.
  if (vaultMode(process.argv, vaultWindowArg(process.argv) != null)) return runVault(process.argv);
  const years = Number(arg("--years") ?? 2);
  const dryRun = process.argv.includes("--dry-run");
  // 23ag: --portfolio is its own mode (descriptive, no experiment-log rows); it runs the E3 base once and splits it by E15b
  const portfolioMode = process.argv.includes("--portfolio");
  if (portfolioMode && arg("--explore") != null) throw new Error("--portfolio can't be combined with --explore");
  const explore = portfolioMode ? "portfolio" : arg("--explore");
  // 23o2: --tag <t> adds -<t> to the exploration report and CSV names (the NAS -layers re-runs), so a re-run never overwrites a report
  const tagArg = arg("--tag");
  if (tagArg != null && !/^[a-z0-9-]+$/.test(tagArg)) throw new Error(`--tag ${tagArg}: lower-case letters, digits and hyphens only`);
  const runTag = tagArg ? `-${tagArg}` : "";
  // 23o group context (log only): on the plain run and --groups; not on explorations or --htf-csv
  const groupsOn = explore == null && !process.argv.includes("--htf-csv");
  if (explore != null && !["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "e9", "e10", "e11", "e12", "e13", "e14", "e15", "e16", "e17", "e18", "e19", "e20", "portfolio"].includes(explore)) throw new Error(`--explore ${explore}: only e1, e2, e3, e4, e5, e6, e7, e8, e9, e10, e11, e12, e13, e14, e15, e16, e17, e18, e19 and e20 exist`);
  if (!existsSync(BARS_DIR)) throw new Error(`${BARS_DIR} not found: run scripts/backfill-snapshot.ts first`);
  const now = new Date();
  const load = (dir: string, f: string): DailyBar[] => parseChartBars(JSON.parse(readFileSync(join(dir, f), "utf8")), now);
  const spy = load(BARS_DIR, `${BENCHMARK_SYMBOL}.json`);
  const allSessions = [...new Set(spy.map(barDateOf).filter((d): d is string => d != null))].sort();
  const spyCloseOn = new Map(spy.map((b) => [barDateOf(b) ?? "", b.close]));
  const sessionList = backfillSessions(spy, etParts(new Date(now.getTime() - years * 365 * DAY)).date, etParts(now).date);
  const sessions = new Set(sessionList);
  // 23c: the six E1 variants are logged before the run, so no result is read first
  const e1 = explore === "e1" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e1) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e1-${e1.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E1_VARIANTS.map((v, k) => e1ExperimentRow(v, { number: n0 + k, date: e1.date, commit: e1.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e1] logged experiment rows ${n0}-${n0 + E1_VARIANTS.length - 1} in ${LOG_PATH}`);
  }
  // 23d: the six E2 tries (3 detector variants × 2 bases) are logged before the run
  const e2 = explore === "e2" ? { trades: [] as FunnelTrade[], stats: newE2Stats(), gates: newE2Gates(), date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e2) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e2-${e2.date}${runTag}.md`;
    const rows = E2_VARIANTS.flatMap((v) => E2_BASES.map((b) => [v, b] as const));
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + rows.map(([v, b], k) => e2ExperimentRow(v, b, { number: n0 + k, date: e2.date, commit: e2.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e2] logged experiment rows ${n0}-${n0 + rows.length - 1} in ${LOG_PATH}`);
  }
  // 23g: the five E4 estimators are logged before the run ((e), the fair value gaps, since 23j)
  const e4 = explore === "e4" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e4) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e4-${e4.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E4_ESTIMATORS.map((e, k) => e4ExperimentRow(e, { number: n0 + k, date: e4.date, commit: e4.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e4] logged experiment rows ${n0}-${n0 + E4_ESTIMATORS.length - 1} in ${LOG_PATH}`);
  }
  // 23h: the three E5 variants are logged before the run
  const e5 = explore === "e5" ? { trades: [] as FunnelTrade[], hazard: newTrendHazard(), date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e5) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e5-${e5.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E5_VARIANTS.map((v, k) => e5ExperimentRow(v, { number: n0 + k, date: e5.date, commit: e5.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e5] logged experiment rows ${n0}-${n0 + E5_VARIANTS.length - 1} in ${LOG_PATH}`);
  }
  // 23l: E7's one try is logged before the run
  const e7 = explore === "e7" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e7) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + e7ExperimentRow({ number: n0, date: e7.date, commit: e7.commit, reportPath: `scripts/output/explore-e7-${e7.date}${runTag}.md` }) + "\n");
    console.log(`[explore e7] logged experiment row ${n0} in ${LOG_PATH}`);
  }
  // 23m: E8's one try is logged before the run
  const e8 = explore === "e8" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId(), cov: { symbols: 0, si: 0, shares: 0, noSplits: 0, candidateDays: 0 } } : null;
  if (e8) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + e8ExperimentRow({ number: n0, date: e8.date, commit: e8.commit, reportPath: `scripts/output/explore-e8-${e8.date}${runTag}.md` }) + "\n");
    console.log(`[explore e8] logged experiment row ${n0} in ${LOG_PATH}`);
  }
  // 23k: the eleven E3 tests are logged before the run
  const e3 = explore === "e3" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e3) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e3-${e3.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E3_TESTS.map((x, k) => e3ExperimentRow(x, { number: n0 + k, date: e3.date, commit: e3.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e3] logged experiment rows ${n0}-${n0 + E3_TESTS.length - 1} in ${LOG_PATH}`);
  }
  // 23n: the seven E9 tests are logged before the run
  const e9 = explore === "e9" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e9) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e9-${e9.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E9_TESTS.map((x, k) => e9ExperimentRow(x, { number: n0 + k, date: e9.date, commit: e9.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e9] logged experiment rows ${n0}-${n0 + E9_TESTS.length - 1} in ${LOG_PATH}`);
  }
  // 23p / 23p2: the three E10 tries (the default v1 vs the 23p rule be1atr, vs no rule, vs breakeven on any profit) are logged before the run
  const e10 = explore === "e10" ? { trades: [] as FunnelTrade[], follows: [] as EventStopFollow[], flips: newFlipTable(), date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e10) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e10-${e10.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E10_ALTS.map((r, k) => e10ExperimentRow(r, { number: n0 + k, date: e10.date, commit: e10.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e10] logged experiment rows ${n0}-${n0 + 2} in ${LOG_PATH}`);
  }
  // 23i: the two E6 variants are logged before the run
  const e6 = explore === "e6" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e6) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e6-${e6.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E6_VARIANTS.map((v, k) => e6ExperimentRow(v, { number: n0 + k, date: e6.date, commit: e6.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e6] logged experiment rows ${n0}-${n0 + E6_VARIANTS.length - 1} in ${LOG_PATH}`);
  }
  // 23q: the four E11 variants are logged before the run
  const e11 = explore === "e11" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId(), cov: { symbols: 0, sector: 0, industry: 0 } } : null;
  if (e11) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e11-${e11.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E11_VARIANTS.map((v, k) => e11ExperimentRow(v, { number: n0 + k, date: e11.date, commit: e11.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e11] logged experiment rows ${n0}-${n0 + E11_VARIANTS.length - 1} in ${LOG_PATH}`);
  }

  // 23r: the two E12 variants are logged before the run
  const e12 = explore === "e12" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId(), cov: { symbols: 0, withGroup: 0, withPeers: 0, peerSum: 0 } as E12Coverage } : null;
  if (e12) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e12-${e12.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E12_VARIANTS.map((v, k) => e12ExperimentRow(v, { number: n0 + k, date: e12.date, commit: e12.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e12] logged experiment rows ${n0}-${n0 + E12_VARIANTS.length - 1} in ${LOG_PATH}`);
  }

  // 23t: the two E13 tries are logged before the run
  const e13 = explore === "e13" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId(), skipped: { E13a: 0, E13b: 0 } as Record<E13Variant, number> } : null;
  if (e13) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e13-${e13.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E13_VARIANTS.map((v, k) => e13ExperimentRow(v, { number: n0 + k, date: e13.date, commit: e13.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e13] logged experiment rows ${n0}-${n0 + E13_VARIANTS.length - 1} in ${LOG_PATH}`);
  }
  // 23y: the two E14 tries are logged before the run
  const e14 = explore === "e14" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId(), skipped: { E14a: 0, E14b: 0 } as Record<E14Variant, number> } : null;
  if (e14) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e14-${e14.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E14_VARIANTS.map((v, k) => e14ExperimentRow(v, { number: n0 + k, date: e14.date, commit: e14.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e14] logged experiment rows ${n0}-${n0 + E14_VARIANTS.length - 1} in ${LOG_PATH}`);
  }
  // 23ab: the three E15 tries are logged before the run
  const e15 = explore === "e15" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e15) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e15-${e15.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E15_VARIANTS.map((v, k) => e15ExperimentRow(v, { number: n0 + k, date: e15.date, commit: e15.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e15] logged experiment rows ${n0}-${n0 + E15_VARIANTS.length - 1} in ${LOG_PATH}`);
  }

  // 23aj: the three E18 tries are logged before the run
  const e18 = explore === "e18" ? { rows: [] as E18Row[], date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e18) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e18-${e18.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E18_VARIANTS.map((v, k) => e18ExperimentRow(v, { number: n0 + k, date: e18.date, commit: e18.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e18] logged experiment rows ${n0}-${n0 + E18_VARIANTS.length - 1} in ${LOG_PATH}`);
  }

  // 23ag: the portfolio simulation of E15b and the BUTN base (no experiment row: descriptive, not a try)
  const pf = explore === "portfolio" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId() } : null;

  // 23ae: the five E16 tries are logged before the run
  const e16 = explore === "e16" ? { trades: [] as FunnelTrade[], counts: newE16Counts(), date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e16) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e16-${e16.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E16_VARIANTS.map((v, k) => e16ExperimentRow(v, { number: n0 + k, date: e16.date, commit: e16.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e16] logged experiment rows ${n0}-${n0 + E16_TRIES - 1} in ${LOG_PATH}`);
  }

  // 23ai: the five E17 tries are logged before the run
  const e17 = explore === "e17" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e17) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e17-${e17.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E17_VARIANTS.map((v, k) => e17ExperimentRow(v, { number: n0 + k, date: e17.date, commit: e17.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e17] logged experiment rows ${n0}-${n0 + E17_TRIES - 1} in ${LOG_PATH}`);
  }
  // 23al: the two E20 tries are logged before the run
  const e20 = explore === "e20" ? { trades: [] as FunnelTrade[], date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e20) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e20-${e20.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E20_VARIANTS.map((v, k) => e20ExperimentRow(v, { number: n0 + k, date: e20.date, commit: e20.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e20] logged experiment rows ${n0}-${n0 + E20_TRIES - 1} in ${LOG_PATH}`);
  }

  // 23ak: the three E19 tries are logged before the run
  const e19 = explore === "e19" ? { trades: [] as FunnelTrade[], gates: newE19GateCounts(), refHeadline: 0, date: now.toISOString().slice(0, 10), commit: commitId() } : null;
  if (e19) {
    const md = readFileSync(LOG_PATH, "utf8");
    const n0 = lastExperimentNumber(md) + 1;
    const reportPath = `scripts/output/explore-e19-${e19.date}${runTag}.md`;
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + E19_VARIANTS.map((v, k) => e19ExperimentRow(v, { number: n0 + k, date: e19.date, commit: e19.commit, reportPath })).join("\n") + "\n");
    console.log(`[explore e19] logged experiment rows ${n0}-${n0 + E19_TRIES - 1} in ${LOG_PATH}`);
  }

  const events = macroCalendar();
  // 23h E5 descriptive: FOMC statement days and out-of-hours data-release days
  const fomcDays = new Set(events.filter((e) => e.event === "FOMC").map((e) => e.date));
  const dataDays = new Set(events.filter((e) => e.event !== "FOMC" && e.outOfHours).map((e) => e.date));
  const expiry = calendarExpiry(events, etParts(now).date);
  if (!events.length) throw new Error(`${expiry.line}: the event size and stop rules need it`);
  console.log(expiry.line);
  const calCov = calendarCoverage(events, sessionList[0]);
  if (calCov.warning) console.warn(calCov.warning);

  // Layer alignment by date (long direction) for SPY and every cached ETF
  const align = new Map<string, Map<string, Alignment>>([[BENCHMARK_SYMBOL, alignmentSeries(spy, barDateOf)]]);
  // P3-0l conviction point 1: each ETF's HTF state by date
  const etfHtf = new Map<string, Map<string, 1 | -1 | 0 | null>>();
  if (existsSync(ETF_DIR))
    for (const f of readdirSync(ETF_DIR).filter((x) => x.endsWith(".json"))) {
      const eb = load(ETF_DIR, f);
      align.set(f.replace(/\.json$/, ""), alignmentSeries(eb, barDateOf));
      const st = htfStateSeries(eb);
      etfHtf.set(f.replace(/\.json$/, ""), new Map(eb.map((b, k) => [barDateOf(b) ?? "", st[k]])));
    }
  const missingMarket = MARKET_ETFS.filter((e) => !align.has(e));
  if (missingMarket.length) console.warn(`[aligned] market ETFs missing (${missingMarket.join(", ")}): run simulate-stp once to cache them`);
  let profiles: UniverseProfiles = {};
  try {
    const u = await loadUniverse();
    if (u) profiles = await loadUniverseProfiles(u.id);
  } catch (err) {
    console.warn(`[aligned] no sector/industry profiles (${err instanceof Error ? err.message : err}); those layers count as not aligned (halving the size)`);
  }
  // 23o2 (Chris, 2026-12-07): the P3-0k sector / industry layers (and the sector RS / Livermore reads) take
  // the live universe's profile, then the 23o research profile cache, so the 23e directory symbols get
  // layers too. --live-layers keeps the pre-23o2 basis. Research runs only: --forward returned above.
  const layers23o2 = researchLayers(profiles, process.argv.includes("--live-layers"), dirname(BARS_DIR));
  if (layers23o2.basis !== "live" && !layers23o2.cachePresent) console.warn(`[aligned] no ${PROFILE_CACHE_FILE}: run scripts/backfill-research-profiles.ts; the layers use the live universe's profiles only`);
  const lProfiles = layers23o2.profiles;

  // HTF amendment: SPY's moves for Chris's visual check (the April 2026 move)
  const spyMoves = spy.length ? spyMoveRows(spy, symbolMoves(moveInputs(spy, zigzag(spy, LEVEL_SWING_K), atrSeries(spy), undefined, RESEARCH_SCREEN_BASE))) : undefined;

  // 23e: every research trade and matched control passes the research base screen on its trigger bar
  const ctx: FunnelContext = { sessions: allSessions, events, regime: spyRegimeByDate(spy), researchBase: RESEARCH_SCREEN_BASE };
  const cachedSymbols = readdirSync(BARS_DIR).filter((f) => f.endsWith(".json") && f !== `${BENCHMARK_SYMBOL}.json`).map((f) => f.replace(/\.json$/, "")).sort();
  // 23e: the research universe (directory stocks passing the 1M / $5 / $1.50 base screen) when built; else the old cache
  const research = loadResearchUniverse(dirname(BARS_DIR));
  const symbols = research ? cachedSymbols.filter((s) => research.symbols.has(s)) : cachedSymbols;
  console.log(research ? `[aligned] 23e research universe: ${symbols.length} of ${research.symbols.size} symbols have bars (${cachedSymbols.length} cached)` : `[aligned] no research universe file: running the old universe (${symbols.length} cached symbols)`);
  const trades: FunnelTrade[] = [];
  const counts: Record<string, FunnelCounts> = {};
  const all: P3kCandidate[] = [];
  const t0 = Date.now();
  // 23e: runtime and peak memory, for the NAS sizing (batch symbols if the heap won't fit in 6 GB)
  const peak = { rss: 0, heap: 0 };
  const sample = () => {
    const m = process.memoryUsage();
    peak.rss = Math.max(peak.rss, m.rss);
    peak.heap = Math.max(peak.heap, m.heapUsed);
  };
  setInterval(sample, 5000).unref();
  let used = 0;
  let spikeCount = 0;
  // P3-0k3 accumulators (per symbol, so no candidate keeps its bars alive)
  const g3: { long: GateRows | null; short: GateRows | null } = { long: null, short: null };
  let roomNoProfile = 0;
  // P3-0k4 accumulators
  const g4: { long: GateRows | null; short: GateRows | null } = { long: null, short: null };
  const moveStats = newMoveStatsTable();
  const fudge23: Record<string, SweepOutcome[]> = { "both 11%": [], "both 23%": [] };
  // P3-0k4 Livermore, pass 1: every symbol's moves and RS60 vs its sector ETF, for the failing-leaders rule
  const etfCloses = new Map<string, DatedCloses>();
  for (const etf of new Set(Object.values(SECTOR_ETFS))) {
    const f = join(ETF_DIR, `${etf}.json`);
    if (existsSync(f)) etfCloses.set(etf, datedCloses(load(ETF_DIR, `${etf}.json`)));
  }
  const sectorEtfCloses = (sector: string | null | undefined) => (sector ? etfCloses.get(SECTOR_ETFS[sector] ?? "") ?? null : null);
  const leaderMembers: LeaderMember[] = [];
  // 23o: group profiles (the live universe's, then the 23o cache), the synthetic industry indices and
  // the tradable-member coverage, built in this pass so the bar files are read once. Log only. (The
  // layers read lProfiles, the same profiles unless --live-layers: 23o2.)
  const profileCache = groupsOn ? loadProfileCache(dirname(BARS_DIR)) : null;
  if (groupsOn && !profileCache) console.warn(`[aligned] no ${PROFILE_CACHE_FILE}: run scripts/backfill-research-profiles.ts; 23o groups use the live universe's profiles only`);
  const gProfiles = groupsOn ? groupProfiles(profiles, profileCache) : null;
  const gBuilder = groupsOn ? new EwIndexBuilder(spy) : null;
  const gCoverage = groupsOn ? new CoverageCounter() : null;
  const gSectorMembers = new Map<string, number>();
  for (const symbol of symbols) {
    const sector = lProfiles[symbol]?.sector;
    const gp = gProfiles?.[symbol];
    if (!sector && !gp) continue;
    let bars: DailyBar[];
    try {
      bars = load(BARS_DIR, `${symbol}.json`);
    } catch {
      continue;
    }
    const atr1 = atrSeries(bars);
    if (gBuilder && gCoverage && gp) {
      const ind = gp.industry ? normalizeIndustry(gp.industry) : null;
      if (ind) gBuilder.add(ind, bars);
      if (gp.sector) gSectorMembers.set(gp.sector, (gSectorMembers.get(gp.sector) ?? 0) + 1);
      for (let i = 0; i < bars.length; i++) {
        const d = barDateOf(bars[i]);
        if (!d || !sessions.has(d) || baseScreenOn(bars, i, atr1, RESEARCH_SCREEN_BASE) !== true) continue;
        if (ind) gCoverage.pass(ind, d);
        if (gp.sector) gCoverage.pass(sectorKey(gp.sector), d);
      }
    }
    if (!sector) continue;
    if (bars.length < 60) continue;
    const det1 = symbolMoves(moveInputs(bars, zigzag(bars, LEVEL_SWING_K), atr1, undefined, RESEARCH_SCREEN_BASE));
    leaderMembers.push(leaderSummary(symbol, sector, bars, { 1: det1[1].moves, [-1]: det1[-1].moves } as never, sectorEtfCloses(sector), sessions));
  }
  const sectorLeaders = new SectorLeaders(leaderMembers, allSessions, sectorEtfCloses);
  console.log(`[aligned] Livermore pass 1: ${leaderMembers.length} symbols with a sector, ${etfCloses.size} sector ETFs`);
  // 23o3: groups with 0 member stocks passing the base screen over the window are dropped from the research context columns
  const gExcluded = gBuilder && gCoverage ? groupExclusions(gBuilder, gCoverage, sessionList) : undefined;
  const gTagger = gBuilder ? newGroupTagger({ spy, loadEtf: (sym) => (existsSync(join(ETF_DIR, `${sym}.json`)) ? load(ETF_DIR, `${sym}.json`) : null), builder: gBuilder, excluded: gExcluded }) : null;
  if (gExcluded) console.log(`[aligned] 23o3 dropped groups (no tradable members over the window): ${gExcluded.sectors.size} sectors, ${gExcluded.industries.size} industries, ${gExcluded.etfs.size} ETFs`);
  if (gBuilder) console.log(`[aligned] 23o groups: ${Object.keys(gProfiles ?? {}).filter((s) => symbols.includes(s)).length} research symbols with a profile, ${gBuilder.keys().length} industries, ${gBuilder.qualifying().length} with a synthetic index (≥ 5 members)`);
  const gBrk: { long: GateRows | null; short: GateRows | null } = { long: null, short: null };
  // Wyckoff: sign-of-strength gate counts, range statistics, and "sector starting to move" (sector ETF RS20 vs SPY)
  const gWyk: { long: GateRows | null; short: GateRows | null } = { long: null, short: null };
  const wykStats = new WyckoffStats();
  const spyC = datedCloses(spy);
  const sectorMovingFor = (sector: string | null | undefined) => {
    const etf = sectorEtfCloses(sector);
    return (date: string) => {
      const k = etf?.index.get(date);
      if (!etf || k == null || k < 5) return null;
      const rs = (d: string) => {
        const e = retN(etf, d, RS_SHORT);
        const m = retN(spyC, d, RS_SHORT);
        return e == null || m == null ? null : e - m;
      };
      return sectorMoving(rs(date), rs(etf.dates[k - 5]));
    };
  };

  // P3-0l watch entries: congressional events (one file), insider events per symbol
  const congress: CongressEvent[] = existsSync(HOUSE_EVENTS) ? ((JSON.parse(readFileSync(HOUSE_EVENTS, "utf8")) as { events?: CongressEvent[] }).events ?? []) : [];
  if (!congress.length) console.warn(`[aligned] no ${HOUSE_EVENTS}: run backfill-house-ptr for the congress watch population`);
  if (!existsSync(FORM4_DIR)) console.warn(`[aligned] no ${FORM4_DIR}: run backfill-form4 for the insider watch population`);
  const watchStats = newWatchStats();
  const removedStats = newRemovedUturnStats();
  const sectorRsFor = (sector: string | null | undefined) => {
    const etf = sectorEtfCloses(sector);
    return (date: string, dir: 1 | -1) => {
      const k = etf?.index.get(date);
      if (!etf || k == null || k < 5) return null;
      const rs = (d: string) => {
        const e = retN(etf, d, RS_SHORT);
        const m = retN(spyC, d, RS_SHORT);
        return e == null || m == null ? null : e - m;
      };
      return sectorRsPoint(rs(date), rs(etf.dates[k - 5]), dir);
    };
  };

  // 23j HTF assessment features (log only): context series cached by date, the 26-week RS percentile
  // filled after every symbol is read
  const htf = explore && explore !== "e3" && explore !== "e9" && explore !== "e18" ? null : newHtfTagger((sym) => (sym === BENCHMARK_SYMBOL ? spy : existsSync(join(ETF_DIR, `${sym}.json`)) ? load(ETF_DIR, `${sym}.json`) : null), [...new Set(Object.values(SECTOR_ETFS))]);
  // 23q E11: each context series' reversal signals by date, computed once (SPY from the bars dir, the rest from the ETF cache)
  const e11Cache = new Map<string, DatedKinds | null>();
  const e11Kinds = (sym: string): DatedKinds | null => {
    if (!e11Cache.has(sym)) {
      const b = sym === BENCHMARK_SYMBOL ? spy : existsSync(join(ETF_DIR, `${sym}.json`)) ? load(ETF_DIR, `${sym}.json`) : null;
      e11Cache.set(sym, b && b.length ? datedKinds(b) : null);
    }
    return e11Cache.get(sym)!;
  };
  // 23q E11: the stock's sector and industry ETFs from the 23o group profiles (live universe first, then the research profile cache)
  const e11Prof = e11 ? groupProfiles(profiles, loadProfileCache(dirname(BARS_DIR))) : null;
  if (e11) for (const m of E11_MARKET) if (!e11Kinds(m)) console.warn(`[explore e11] no ${m} bars: its market signals are missing (run simulate-stp --etfs-only)`);
  // 23r E12: a first pass over every symbol builds the peer table (60-session median dollar volume by session, EDGAR earnings sessions, industry group)
  const e12Prof = e12 ? groupProfiles(profiles, loadProfileCache(dirname(BARS_DIR))) : null;
  const peerU = e12 ? new PeerUniverse(sessionList) : null;
  if (e12 && peerU) {
    for (const symbol of symbols) {
      let b: DailyBar[];
      try {
        b = load(BARS_DIR, `${symbol}.json`);
      } catch {
        continue;
      }
      if (b.length < 60) continue;
      const ef = join(EARNINGS_DIR, `${symbol}.json`);
      peerU.add(symbol, e12Prof?.[symbol]?.industry, b, existsSync(ef) ? earningsSessionsFromFile(JSON.parse(readFileSync(ef, "utf8")) as unknown) : null);
    }
    console.log(`[explore e12] peer table: ${peerU.series.size} symbols, ${peerU.members.size} industries`);
  }
  // 23ab E15: the regime inputs, built before the trades (breadth takes one pass over every universe symbol)
  let e15Regimes: E15Regimes | null = null;
  if (e15) {
    const breadth = new BreadthCounter();
    for (const symbol of symbols) {
      try {
        breadth.add(load(BARS_DIR, `${symbol}.json`));
      } catch {
        continue;
      }
    }
    const etfs = new Map<string, DailyBar[]>();
    for (const etf of new Set(Object.values(SECTOR_ETFS))) {
      const has = existsSync(join(ETF_DIR, `${etf}.json`));
      if (!has) console.warn(`[explore e15] no ${etf} bars: E15b is affected (run simulate-stp --etfs-only)`);
      etfs.set(etf, has ? load(ETF_DIR, `${etf}.json`) : []);
    }
    e15Regimes = { E15a: volatilityRegime(spy), E15b: dispersionRegime(spy, etfs), E15c: breadth.regime(allSessions) };
  }
  // 23aj E18: SPY and sector SPDR bias series, from bars up to each date
  let e18Ctx: E18Context | null = null;
  let e18History = "";
  if (e18) {
    // the HTF MA score's monthly SMA50 needs 50 completed months: the long-history files (scripts/backfill-etf-long.ts, from 2010-01) when present, else the 5-year cache
    const longFile = (sym: string) => join(E18_LONG_DIR, `${sym}.json`);
    const longSpy = existsSync(longFile(BENCHMARK_SYMBOL));
    const sectors = new Map<string, ReturnType<typeof biasSeries>>();
    let longSectors = 0;
    for (const etf of new Set(Object.values(SECTOR_ETFS))) {
      const useLong = existsSync(longFile(etf));
      if (!useLong && !existsSync(join(ETF_DIR, `${etf}.json`))) {
        console.warn(`[explore e18] no ${etf} bars: stocks in that sector land in the no-sector row (run simulate-stp --etfs-only)`);
        continue;
      }
      if (useLong) longSectors++;
      sectors.set(etf, biasSeries(useLong ? load(E18_LONG_DIR, `${etf}.json`) : load(ETF_DIR, `${etf}.json`)));
    }
    e18Ctx = { spy: biasSeries(longSpy ? load(E18_LONG_DIR, `${BENCHMARK_SYMBOL}.json`) : spy), sectors };
    e18History = `History for the HTF MA score: SPY from ${longSpy ? `${E18_LONG_DIR} (from 2010-01)` : "the 5-year bar cache (long history not fetched: monthly part on the 10/20 fallback, Table 8)"}; ${longSectors} of ${sectors.size} sector SPDRs from ${E18_LONG_DIR}, the rest from the 5-year ETF cache.`;
    console.log(`[explore e18] ${e18History}`);
  }
  // 23al E20: only the E15b regime (dispersionRegime from explore-e15), no breadth pass
  let e20Regime: Regime | null = null;
  if (e20) {
    const etfs = new Map<string, DailyBar[]>();
    for (const etf of new Set(Object.values(SECTOR_ETFS))) {
      const has = existsSync(join(ETF_DIR, `${etf}.json`));
      if (!has) console.warn(`[explore e20] no ${etf} bars: E15b is affected (run simulate-stp --etfs-only)`);
      etfs.set(etf, has ? load(ETF_DIR, `${etf}.json`) : []);
    }
    e20Regime = dispersionRegime(spy, etfs);
  }
  // 23ag: only the E15b regime is needed
  let pfRegime: ReturnType<typeof dispersionRegime> | null = null;
  if (pf) {
    const etfs = new Map<string, DailyBar[]>();
    for (const etf of new Set(Object.values(SECTOR_ETFS))) {
      const has = existsSync(join(ETF_DIR, `${etf}.json`));
      if (!has) console.warn(`[portfolio] no ${etf} bars: E15b is affected (run simulate-stp --etfs-only)`);
      etfs.set(etf, has ? load(ETF_DIR, `${etf}.json`) : []);
    }
    pfRegime = dispersionRegime(spy, etfs);
  }
  for (const [n, symbol] of symbols.entries()) {
    const tStart = trades.length;
    let bars: DailyBar[];
    try {
      bars = load(BARS_DIR, `${symbol}.json`);
    } catch {
      continue;
    }
    if (bars.length < 60) continue;
    used++;
    const ef = join(EARNINGS_DIR, `${symbol}.json`);
    const efJson = existsSync(ef) ? (JSON.parse(readFileSync(ef, "utf8")) as unknown) : null;
    const prof = lProfiles[symbol];
    const sectorEtf = prof?.sector ? SECTOR_ETFS[prof.sector] ?? null : null;
    const industryEtf = industryEtfFor(prof?.industry);
    const input: SymbolInput = symbolInputFor(symbol, bars, sessions, efJson);
    const layers = layersFor(align, sectorEtf, industryEtf);
    if (e1) {
      // 23c: p3k3_all under exit B and the six E1 variants; nothing else runs
      const c3 = p3k3Candidates(input, layers, ctx);
      const ok = reentryOk(htfStateSeries(bars), bars.map((b) => b.close));
      for (const [p, v] of E1_RUNS) e1.trades.push(...simulateFunnelSymbol(input, c3, p, "stop", ctx, e1SimOptions(p3k3SimOptions("p3k3_all"), v, ok)).trades);
      if ((n + 1) % 200 === 0) console.log(`[explore e1] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e7) {
      // 23l: well-bid FVG entries at formation, and the retest of the same gaps; size 1.0, earnings ≤ 5 excluded
      const atrE = atrSeries(bars);
      const { setups, gaps } = wellBidFvgSetups(symbol, bars, atrE, sessions);
      const inputF: SymbolInput = { ...input, scanned: { ...input.scanned, setups, rollingSetups: [] } };
      const cF = p3k3Candidates(inputF, layers, ctx, p3kCandidates(inputF, layers, ctx, new Set([E7_TYPE])));
      const noEarn = (c: Candidate) => c.earnings5 !== true;
      e7.trades.push(...simulateFunnelSymbol(input, cF, "e7_formation", "stop", ctx, { member: noEarn, size: () => 1, tag: (c: Candidate) => ({ e7Gap: `${symbol}|${c.setup.i}` }) }).trades);
      const retest = retestOf(p3k3Candidates(input, layers, ctx).filter(noEarn), bars, gaps);
      const cR = [...retest.keys()].sort((a, b) => a.setup.i - b.setup.i);
      e7.trades.push(...simulateFunnelSymbol(input, cR, "e7_retest", "stop", ctx, { member: () => true, size: () => 1, tag: (c: Candidate) => ({ e7Gap: `${symbol}|${retest.get(c)}` }) }).trades);
      if ((n + 1) % 200 === 0) console.log(`[explore e7] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e8) {
      // 23m: short-squeeze longs: candidate days si_pct_out ≥ 20%; BUTN, F19-day and confirmed chop breakout triggers, long, size 0.25
      const fj = join(FINRA_DIR, `${symbol}.json`);
      const sj = join(SHARES_DIR, `${symbol}.json`);
      const si = existsSync(fj) ? ((JSON.parse(readFileSync(fj, "utf8")) as { si?: SiRow[] }).si ?? []) : [];
      const sh = existsSync(sj) ? ((JSON.parse(readFileSync(sj, "utf8")) as { rows?: SharesRow[] }).rows ?? []) : [];
      // No splits file = the split fetch failed for this symbol: its squeeze columns are null (not guessed)
      const spj = join(SPLITS_DIR, `${symbol}.json`);
      const splits = existsSync(spj) ? ((JSON.parse(readFileSync(spj, "utf8")) as { splits?: SplitEvent[] }).splits ?? null) : null;
      e8.cov.symbols++;
      if (si.length) e8.cov.si++;
      if (sh.length) e8.cov.shares++;
      if (splits == null) e8.cov.noSplits++;
      const sq = squeezeSeries(bars, si, sh, allSessions, splits);
      if (!sq.some(isSqueezeDay)) continue;
      const atrE = atrSeries(bars);
      const inp4 = moveInputs(bars, input.pivots, atrE, undefined, RESEARCH_SCREEN_BASE);
      const extra = [...chopBreakoutSetups(symbol, inp4, sessions), ...f19Setups(symbol, bars, atrE, sessions)].filter((x) => x.dir === 1);
      const inputX: SymbolInput = { ...input, scanned: { ...input.scanned, setups: extra, rollingSetups: [] } };
      const order = (t: string) => (t === "butn" ? 0 : t === CHOP_BRK ? 1 : 2);
      const cands = [...p3k3Candidates(input, layers, ctx).filter((c) => c.setup.type === "butn"), ...p3k3Candidates(inputX, layers, ctx, p3kCandidates(inputX, layers, ctx, new Set([CHOP_BRK, E8_F19])))]
        .filter((c) => c.dir === 1)
        .sort((a, b) => a.setup.i - b.setup.i || order(a.setup.type) - order(b.setup.type));
      const firedOn = new Map<number, Set<string>>();
      for (const c of cands) (firedOn.get(c.setup.i) ?? firedOn.set(c.setup.i, new Set()).get(c.setup.i)!).add(c.setup.type);
      for (const c of cands) if (isSqueezeDay(sq[c.setup.i])) e8.cov.candidateDays++;
      e8.trades.push(
        ...simulateFunnelSymbol(input, cands, "e8_squeeze", "stop", ctx, {
          member: (c: Candidate) => c.earnings5 !== true && isSqueezeDay(sq[c.setup.i]),
          size: () => E8_SIZE,
          controlExclude: (k: number) => !isSqueezeDay(sq[k]) || firedOn.has(k),
          tag: (c: Candidate) => ({ squeeze: squeezeColsAt(bars, atrE, c.setup.i, sq[c.setup.i]), e8Triggers: [...(firedOn.get(c.setup.i) ?? [])].sort().join(" ") }),
        }).trades,
      );
      if ((n + 1) % 200 === 0) console.log(`[explore e8] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e3) {
      // 23k: the F1 base (BUTN long, earnings ≤ 5 excluded) at size 1.0, tagged with the 23j columns and E3's extras (23v: shared with the vault runner)
      const secBars = sectorEtf ? (existsSync(join(ETF_DIR, `${sectorEtf}.json`)) ? load(ETF_DIR, `${sectorEtf}.json`) : null) : null;
      const ts = e3SymbolTrades({ input, layers, ctx, sessions, spyCloseOn, secBars, sectorEtf, industryEtf, htf });
      e3.trades.push(...ts);
      if ((n + 1) % 200 === 0) console.log(`[explore e3] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e18) {
      // 23aj: p3k3_all under exit B with its 23j columns (d_sr_*); the bias filters split it afterwards
      const c3 = p3k3Candidates(input, layers, ctx);
      const r = simulateFunnelSymbol(input, c3, "p3k3_all", "stop", ctx, p3k3SimOptions("p3k3_all"));
      htf?.tag(r.trades, bars, sessions, sectorEtf, industryEtf);
      const ma18 = maScoreByDate(bars);
      const pos18 = opensPosByDate(bars);
      e18.rows.push(...r.trades.map((t) => ({ t, sectorEtf, stockMa: ma18.get(t.scanId) ?? null, stockPos: pos18.get(t.scanId) ?? null })));
      if ((n + 1) % 200 === 0) console.log(`[explore e18] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (pf) {
      // 23ag: the same E3 base trades as E15, kept with their control dates
      pf.trades.push(...e3SymbolTrades({ input, layers, ctx, sessions, spyCloseOn, secBars: null, sectorEtf, industryEtf, htf: null, controlDates: true, beDates: true }));
      if ((n + 1) % 200 === 0) console.log(`[portfolio] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e15) {
      // 23ab: the E3 base only; the regime filters split it afterwards
      e15.trades.push(...e3SymbolTrades({ input, layers, ctx, sessions, spyCloseOn, secBars: null, sectorEtf, industryEtf, htf: null }));
      if ((n + 1) % 200 === 0) console.log(`[explore e15] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e16) {
      // 23ae: the E3 base with the E16a / b / e flags, then the E16c / d entries; nothing else runs
      e16.trades.push(...e16SymbolTrades({ input, layers, ctx, sessions, spyCloseOn, sectorEtf, industryEtf }, e16.counts));
      if ((n + 1) % 200 === 0) console.log(`[explore e16] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e20) {
      // 23al: the E3 base tagged with E17's flags (the E17e flag is read from it); nothing else runs
      e20.trades.push(...e17BaseTrades({ input, layers, ctx, sessions, spyCloseOn, sectorEtf, industryEtf }));
      if ((n + 1) % 200 === 0) console.log(`[explore e20] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e17) {
      // 23ai: the E3 base and the Mechanical longs tagged with the E17 flags and marks, plus p3k3_all for table 2; nothing else runs
      e17.trades.push(...e17SymbolTrades({ input, layers, ctx, sessions, spyCloseOn, sectorEtf, industryEtf }));
      if ((n + 1) % 200 === 0) console.log(`[explore e17] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e19) {
      // 23ak / 23ak2: the p3k3_all inside / U-turn trades under current and the three E19 gates, plus the plain p3k3_all run as the sanity reference; nothing else runs
      e19.trades.push(...e19SymbolTrades({ input, layers, ctx }, e19.gates));
      e19.refHeadline += e19HeadlineCount(e19Reference({ input, layers, ctx }));
      if ((n + 1) % 200 === 0) console.log(`[explore e19] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e14) {
      // 23y: the E3 base under the default stop and the two E14 stops; nothing else runs
      for (const [p, v] of E14_RUNS) {
        const r = e3SymbolRun({ input, layers, ctx, sessions, spyCloseOn, secBars: null, sectorEtf, industryEtf, htf: null, run: { population: p, stopRule: v ? e14StopRule(v, bars) : undefined } });
        annotatePostStop(r.trades, bars);
        e14.trades.push(...r.trades);
        if (v) e14.skipped[v] += r.counts.stopSkip ?? 0;
      }
      if ((n + 1) % 200 === 0) console.log(`[explore e14] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e9) {
      // 23n: the E3 base (BUTN long, earnings ≤ 5 excluded) at size 1.0, tagged with the 23j columns and E9's columns at D
      const c9 = p3k3Candidates(input, layers, ctx);
      const weekly = buildTf(bars, "w");
      const monthly = buildTf(bars, "m");
      const atrE = atrSeries(bars);
      const piv = zigzag(bars, 2, atrE);
      const tag = (c: Candidate): Partial<FunnelTrade> => {
        const d = c.setup.i;
        const p1w = perfAt(bars, d, E9_PERF_1W.sessions);
        const p1m = perfAt(bars, d, E9_PERF_1M.sessions);
        const cols = { ...openDistAt(bars, weekly, monthly, atrE, d), perf_1w_pct: p1w, perf_1m_pct: p1m, e9_1: stage12At(weekly, d), e9_2: changeOfCharacterAt(bars, piv, d), e9_3: sma50TurnAt(bars, d), e9_4: accumulationAt(bars, d), e9_5: null, e9_6: openTurnAt(monthly, bars, d), e9_7: perfPass(p1w, p1m) };
        return { htf: cols } as Partial<FunnelTrade>;
      };
      const ts = simulateFunnelSymbol(input, c9, "e9_base", "stop", ctx, { member: e9Base, size: () => 1, tag }).trades;
      // the tag's columns are kept, then the 23j features are added around them (htf.tag replaces the record)
      const mine = new Map(ts.map((t) => [t, t.htf]));
      htf?.tag(ts, bars, sessions, sectorEtf, industryEtf);
      for (const t of ts) t.htf = { ...(t.htf ?? {}), ...(mine.get(t) ?? {}) };
      htf?.rsPath(ts, bars, 40, (t, pcts) => {
        if (t.htf) t.htf.e9_5 = rsTurnFrom(pcts);
      });
      e9.trades.push(...ts);
      if ((n + 1) % 200 === 0) console.log(`[explore e9] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e10) {
      // 23p / 23p2: p3k3_all under exit B's default (v1), be1atr, no event rule and breakeven on any profit; nothing else runs
      const c3 = p3k3Candidates(input, layers, ctx);
      const barDates = bars.map((b) => barDateOf(b) ?? "");
      const states = htfStateSeries(bars);
      const det = symbolMoves(moveInputs(bars, input.pivots, atrSeries(bars), undefined, RESEARCH_SCREEN_BASE));
      for (const [p, rule] of E10_RUNS) {
        const ts = simulateFunnelSymbol(input, c3, p, "stop", ctx, e10SimOptions(p3k3SimOptions("p3k3_all"), rule)).trades;
        e10.trades.push(...ts);
        // The P3-0j rule's (a) event stops: what the stock did next (hindsight, descriptive)
        if (rule === "v1")
          for (const t of ts.filter((x) => x.reason === "event_stop")) {
            const x = barDates.indexOf(t.exitDate);
            e10.follows.push(eventStopFollow({ states, activeAt: det[t.dir].activeAt, exitIndex: x, dir: t.dir, runR: postExitMfeR(bars, x, t.dir, t.fill, t.risk) }));
          }
      }
      if ((n + 1) % 200 === 0) console.log(`[explore e10] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e13) {
      // 23t: the inside-day setups of p3k3_all under the default stop and the two E13 stops; nothing else runs
      const c3 = p3k3Candidates(input, layers, ctx);
      for (const [p, v] of E13_RUNS) {
        const r = simulateFunnelSymbol(input, c3, p, "stop", ctx, e13SimOptions(p3k3SimOptions("p3k3_all"), v, bars));
        annotatePostStop(r.trades, bars);
        e13.trades.push(...r.trades);
        if (v) e13.skipped[v] += r.counts.stopSkip ?? 0;
      }
      if ((n + 1) % 200 === 0) console.log(`[explore e13] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e12 && peerU) {
      // 23r: p3k3_all under exit B and the two E12 variants; nothing else runs
      const c3 = p3k3Candidates(input, layers, ctx);
      const stockDates = bars.map((b) => barDateOf(b) ?? "");
      e12.cov.symbols++;
      if (peerU.industry(symbol)) e12.cov.withGroup++;
      const endPeers = rankPeers(peerU, symbol, sessionList.at(-1) ?? "", E12_PEERS.E12a).length;
      if (endPeers > 0) {
        e12.cov.withPeers++;
        e12.cov.peerSum += endPeers;
      }
      for (const [p, v] of E12_RUNS) e12.trades.push(...simulateFunnelSymbol(input, c3, p, "stop", ctx, e12SimOptions(p3k3SimOptions("p3k3_all"), v, stockDates, peerU, symbol)).trades);
      if ((n + 1) % 200 === 0) console.log(`[explore e12] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e11) {
      // 23q: p3k3_all under exit B and the four E11 variants; nothing else runs
      const c3 = p3k3Candidates(input, layers, ctx);
      const stockDates = bars.map((b) => barDateOf(b) ?? "");
      const gp11 = e11Prof?.[symbol];
      const e11Sec = gp11?.sector ? SECTOR_ETFS[gp11.sector] ?? null : null;
      const e11Ind = industryEtfFor(gp11?.industry);
      const ctx11: E11Context = [...E11_MARKET.map((m) => ["mkt", e11Kinds(m)] as const), ["sec", e11Sec ? e11Kinds(e11Sec) : null], ["ind", e11Ind ? e11Kinds(e11Ind) : null]];
      e11.cov.symbols++;
      if (ctx11[2][1]) e11.cov.sector++;
      if (ctx11[3][1]) e11.cov.industry++;
      for (const [p, v] of E11_RUNS) e11.trades.push(...simulateFunnelSymbol(input, c3, p, "stop", ctx, e11SimOptions(p3k3SimOptions("p3k3_all"), v, stockDates, ctx11)).trades);
      if ((n + 1) % 200 === 0) console.log(`[explore e11] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e6) {
      // 23i: p3k3_all under exit B, E6 and E6R; nothing else runs
      const c3 = p3k3Candidates(input, layers, ctx);
      const ok = reentryOk(htfStateSeries(bars), bars.map((b) => b.close));
      for (const [p, v] of E6_RUNS) e6.trades.push(...simulateFunnelSymbol(input, c3, p, "stop", ctx, e6SimOptions(p3k3SimOptions("p3k3_all"), v, ok)).trades);
      if ((n + 1) % 200 === 0) console.log(`[explore e6] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e5) {
      // 23h: p3k3_all under exit B and the three E5 variants; nothing else runs
      const c3 = p3k3Candidates(input, layers, ctx);
      const barDates = bars.map((b) => barDateOf(b) ?? "");
      for (const [p, v] of E5_RUNS) {
        const ts = simulateFunnelSymbol(input, c3, p, "stop", ctx, e5SimOptions(p3k3SimOptions("p3k3_all"), v)).trades;
        // Descriptive (hindsight): how far each trade ran in the 10 sessions after its exit
        for (const t of ts) t.postExitMfeR10 = postExitMfeR(bars, barDates.indexOf(t.exitDate), t.dir, t.fill, t.risk);
        e5.trades.push(...ts);
      }
      // Descriptive: how often the primary move detector ends a trend just after FOMC / a data release
      const det = symbolMoves(moveInputs(bars, input.pivots, atrSeries(bars), undefined, RESEARCH_SCREEN_BASE));
      for (const d of [1, -1] as const) addTrendHazard(e5.hazard, det[d].activeAt, barDates, (x) => sessions.has(x), fomcDays, dataDays);
      if ((n + 1) % 200 === 0) console.log(`[explore e5] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e4) {
      // 23g: p3k3_all under exit B, each trade tagged with the room estimators at D; nothing else runs
      const c3 = p3k3Candidates(input, layers, ctx);
      const inpE = moveInputs(bars, input.pivots, atrSeries(bars), undefined, RESEARCH_SCREEN_BASE);
      const det = symbolMoves(inpE);
      const weekly = buildTf(bars, "w");
      const base = p3k3SimOptions("p3k3_all");
      const tag = (c: Candidate): Partial<FunnelTrade> => {
        const s = c.setup;
        const u = usualMoveRR(inpE, det, s.i, s.dir, s.entry, s.stop);
        const usualRoom = u.basis === "usual" && u.rr != null ? u.rr * s.dir * (s.entry - s.stop) : null;
        return { ...base.tag(c), e4Room: e4Rooms({ bars, pivots: input.pivots, d: s.i, dir: s.dir, entry: s.entry, stop: s.stop, usualRoom, fvgZones: fvgNearSides(bars, weekly, s.i, s.dir) }) };
      };
      e4.trades.push(...simulateFunnelSymbol(input, c3, "e4_p3k3_all", "stop", ctx, { ...base, tag }).trades);
      if ((n + 1) % 200 === 0) console.log(`[explore e4] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    if (e2) {
      // 23d: the primary detector and E2a / E2b / E2c on the two bases; nothing else runs
      const c3 = p3k3Candidates(input, layers, ctx);
      const inpE = moveInputs(bars, input.pivots, atrSeries(bars), undefined, RESEARCH_SCREEN_BASE);
      const etfC = sectorEtfCloses(prof?.sector);
      const lvE = { rs20: (i: number) => rsVsEtf(bars, i, etfC, RS_SHORT), leaders: (d: string, dir: 1 | -1) => sectorLeaders.at(prof?.sector, d, dir) };
      for (const d of E2_DETECTOR_NAMES) {
        const det = symbolMoves(inpE, E2_DETECTORS[d]);
        e2.stats[d].long.add(det[1].moves, bars);
        e2.stats[d].short.add(det[-1].moves, bars);
        const c4 = withMoves(c3, inpE, det, lvE);
        for (const [dd, k] of [[1, "long"], [-1, "short"]] as const) {
          const mine = c4.filter((c) => c.dir === dd);
          e2.gates[d].p3k4[k] = addGates(e2.gates[d].p3k4[k], gateCountsByVariant(mine, P3K4_GATE_STEPS));
          e2.gates[d].move[k] = addGates(e2.gates[d].move[k], gateCountsByVariant(mine, E2_MOVE_GATE_STEPS));
        }
        for (const b of E2_BASES) e2.trades.push(...simulateFunnelSymbol(input, c4, e2Pop(d, b), "stop", ctx, e2SimOptions(b)).trades);
      }
      if ((n + 1) % 200 === 0) console.log(`[explore e2] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      continue;
    }
    const cands = p3kCandidates(input, layers, ctx);
    // P3-0l descriptive: volume spike → STP trigger within 10 sessions
    const spikes = volumeSpikes(bars).filter((s) => sessions.has(barDateOf(bars[s.i]) ?? ""));
    spikeCount += spikes.length;
    if (spikes.length) {
      // Same entry triggers as live watch_entry_ready: rolling inside / U-turn, calendar mech1 / mech2
      const wc = p3kCandidates(input, layers, ctx, undefined, p3k3Trigger);
      for (const p of ["watch_volume", "watch_volume_any"] as const) {
        const base = p3kSimOptions("p3k");
        const r = simulateFunnelSymbol(input, wc, p, "stop", ctx, { ...base, member: watchMember(p, spikes) });
        trades.push(...r.trades);
        const c = (counts[`${p} / stop`] ??= { candidates: 0, filled: 0, notFilled: 0, skippedOverlap: 0, sizeSkip: 0, noControl: 0 });
        for (const k of Object.keys(c) as (keyof FunnelCounts)[]) c[k] = (c[k] ?? 0) + (r.counts[k] ?? 0);
      }
    }
    all.push(...cands);
    // P3-0k3: aligned trend v2 on the same triggers
    // P3-0k3's own trigger set: rolling inside / U-turn, calendar mech1 / mech2
    const c3base = p3k3Candidates(input, layers, ctx);
    // P3-0k4: moves over the whole history (primary rules) and each descriptive variant
    const inp4 = moveInputs(bars, input.pivots, atrSeries(bars), undefined, RESEARCH_SCREEN_BASE);
    const det = symbolMoves(inp4);
    let detNoSat = det;
    for (const [name, opts] of Object.entries(MOVE_VARIANTS)) {
      const dv = name === "primary" ? det : symbolMoves(inp4, opts);
      if (name === "saturation off") detNoSat = dv;
      moveStats[name].long.add(dv[1].moves, bars);
      moveStats[name].short.add(dv[-1].moves, bars);
    }
    const etfC = sectorEtfCloses(prof?.sector);
    const lv = { rs20: (i: number) => rsVsEtf(bars, i, etfC, RS_SHORT), leaders: (d: string, dir: 1 | -1) => sectorLeaders.at(prof?.sector, d, dir), detNoSat, sectorMoving: sectorMovingFor(prof?.sector) };
    if (inp4.wyckoff) wykStats.add(bars, inp4.wyckoff);
    const c3 = withMoves(c3base, inp4, det, lv);
    // Livermore: confirmed breakouts from the detector's breakout starts, as STP-style setups
    const inputB: SymbolInput = { ...input, scanned: { ...input.scanned, setups: breakoutSetups(symbol, bars, inp4.atr, det, sessions), rollingSetups: [] } };
    const c4b = withMoves(p3k3Candidates(inputB, layers, ctx, p3kCandidates(inputB, layers, ctx, new Set(["breakout"]))), inp4, det, lv);
    for (const [d, k] of [[1, "long"], [-1, "short"]] as const) gBrk[k] = addGates(gBrk[k], gateCountsByVariant(c4b.filter((c) => c.dir === d), P3K4_BRK_GATE_STEPS));
    // k = 1 pivots for the VCP contractions (descriptive splits on every breakout population)
    const pivotsK1 = zigzag(bars, 1);
    // Wyckoff: sign-of-strength bars off accumulation / distribution ranges, at a fixed 0.25 size
    const inputW: SymbolInput = { ...input, scanned: { ...input.scanned, setups: wyckoffSetups(symbol, inp4, sessions), rollingSetups: [] } };
    const c4w = withMoves(p3k3Candidates(inputW, layers, ctx, p3kCandidates(inputW, layers, ctx, new Set(["wyk_sos"]))), inp4, det, lv);
    for (const [d, k] of [[1, "long"], [-1, "short"]] as const) gWyk[k] = addGates(gWyk[k], gateCountsByVariant(c4w.filter((c) => c.dir === d), P3K4_WYK_GATE_STEPS));
    for (const [p, exitD] of [["p3k4_wyk", false], ["p3k4_wyk_exitD", true]] as const) {
      const r = simulateFunnelSymbol(input, c4w, p, "stop", ctx, { ...p3k4WykSimOptions(exitD), tag: (c: Candidate) => ({ ...p3k4WykSimOptions(exitD).tag(c), ...breakoutSplitTags(c as P3k4Candidate, inp4, pivotsK1) }) });
      trades.push(...r.trades);
      const c = (counts[`${p} / stop`] ??= { candidates: 0, filled: 0, notFilled: 0, skippedOverlap: 0, sizeSkip: 0, noControl: 0 });
      for (const k of Object.keys(c) as (keyof FunnelCounts)[]) c[k] = (c[k] ?? 0) + (r.counts[k] ?? 0);
    }
    // P3-0l watch entries: windows from insider buys, congressional buys and volume spikes
    {
      const f4 = join(FORM4_DIR, `${symbol}.json`);
      const insiderEv: InsiderEvent[] = existsSync(f4) ? ((JSON.parse(readFileSync(f4, "utf8")) as { events?: InsiderEvent[] }).events ?? []) : [];
      const inSess = (w: WatchWindow) => sessions.has(barDateOf(bars[w.start]) ?? "");
      const windows = {
        insider: insiderWindows(bars, insiderEv).filter(inSess),
        congress: congressWindows(bars, congress, symbol).filter(inSess),
        volspike: volspikeWindows(volumeSpikes(bars)).filter(inSess),
      };
      watchStats.windows.insider += windows.insider.length;
      watchStats.windows.congress += windows.congress.length;
      watchStats.windows.volspike += windows.volspike.length;
      watchStats.clusters += windows.insider.filter((w) => w.cluster).length;
      if (windows.insider.length + windows.congress.length + windows.volspike.length) {
        const htfE = sectorEtf ? etfHtf.get(sectorEtf) : undefined;
        const wctx: WatchCtx = { bars, inp: inp4, det, windows, sectorHtf: (d) => htfE?.get(d) ?? null, sectorRs: sectorRsFor(prof?.sector), pivotsK1 };
        const cache = watchCache(wctx);
        const inputC: SymbolInput = { ...input, scanned: { ...input.scanned, setups: chopBreakoutSetups(symbol, inp4, sessions), rollingSetups: [] } };
        const cChop = withMoves(p3k3Candidates(inputC, layers, ctx, p3kCandidates(inputC, layers, ctx, new Set([CHOP_BRK]))), inp4, det, lv);
        const wc = watchCandidates(c3, cChop);
        addAdmissions(watchStats, wc, cache);
        const runs: Array<[Population, WatchSrc | "pooled", boolean]> = [
          ...WATCH_SOURCES_BACKFILLED.flatMap((src): Array<[Population, WatchSrc, boolean]> => [[WATCH_POPS[src], src, false], [WATCH_EXITD_POPS[src], src, true]]),
          [WATCH_POPS.pooled, "pooled", false],
        ];
        for (const [p, src, exitD] of runs) {
          const r = simulateFunnelSymbol(input, wc, p, "stop", ctx, watchSimOptions(src, wctx, cache, exitD));
          trades.push(...r.trades);
          const c = (counts[`${p} / stop`] ??= { candidates: 0, filled: 0, notFilled: 0, skippedOverlap: 0, sizeSkip: 0, noControl: 0 });
          for (const k of Object.keys(c) as (keyof FunnelCounts)[]) c[k] = (c[k] ?? 0) + (r.counts[k] ?? 0);
          if (p === WATCH_POPS.pooled) watchStats.capped += r.capped;
        }
      }
    }
    // VCP / extension tags on the breakout populations (descriptive)
    const splitTag = <O extends { tag?: (c: Candidate) => Partial<FunnelTrade> }>(o: O) => ({ ...o, tag: (c: Candidate) => ({ ...o.tag?.(c), ...breakoutSplitTags(c as P3k4Candidate, inp4, pivotsK1) }) });
    for (const p of Object.keys(P3K4_EXTRA_RUNS) as Array<keyof typeof P3K4_EXTRA_RUNS>) {
      const r = simulateFunnelSymbol(input, p.startsWith("p3k4_brk") ? c4b : c3, p, "stop", ctx, p.startsWith("p3k4_brk") ? splitTag(p3k4ExtraSimOptions(p)) : p3k4ExtraSimOptions(p));
      trades.push(...r.trades);
      const c = (counts[`${p} / stop`] ??= { candidates: 0, filled: 0, notFilled: 0, skippedOverlap: 0, sizeSkip: 0, noControl: 0 });
      for (const k of Object.keys(c) as (keyof FunnelCounts)[]) c[k] = (c[k] ?? 0) + (r.counts[k] ?? 0);
    }
    // 22w descriptive: U-turns the v2058 rolling-only trend rule removes, with and without the P3-0k3 gates
    {
      const removed = removedUturns(bars);
      addRemoved(removedStats, removed.filter((r) => sessions.has(barDateOf(bars[r.i]) ?? "")));
      const firstAt = new Map(removed.map((r) => [r.i, r.firstSessions]));
      const inputU: SymbolInput = { ...input, scanned: { ...input.scanned, setups: removedUturnSetups(symbol, bars, atrSeries(bars), removed, sessions), rollingSetups: [] } };
      const cU = p3k3Candidates(inputU, layers, ctx, p3kCandidates(inputU, layers, ctx, new Set(["butn", "brutn"])));
      for (const p of ["p3k3_uturn_removed", "p3k3_uturn_removed_all"] as const) {
        const o = p3k3SimOptions(p);
        const r = simulateFunnelSymbol(input, cU, p, "stop", ctx, { ...o, tag: (c: Candidate) => ({ ...o.tag(c), uturnFirstSessions: firstAt.get(c.setup.i) }) });
        trades.push(...r.trades);
        const c = (counts[`${p} / stop`] ??= { candidates: 0, filled: 0, notFilled: 0, skippedOverlap: 0, sizeSkip: 0, noControl: 0 });
        for (const k of Object.keys(c) as (keyof FunnelCounts)[]) c[k] = (c[k] ?? 0) + (r.counts[k] ?? 0);
      }
    }
    // descriptive comparison: the dropped calendar inside / U-turn triggers under the same gates
    const cIU = p3k3Candidates(input, layers, ctx, undefined, calendarInsideUturn);
    {
      const r = simulateFunnelSymbol(input, cIU, P3K3_CAL_RUN, "stop", ctx, p3k3SimOptions(P3K3_CAL_RUN));
      trades.push(...r.trades);
      const c = (counts[`${P3K3_CAL_RUN} / stop`] ??= { candidates: 0, filled: 0, notFilled: 0, skippedOverlap: 0, sizeSkip: 0, noControl: 0 });
      for (const k of Object.keys(c) as (keyof FunnelCounts)[]) c[k] = (c[k] ?? 0) + (r.counts[k] ?? 0);
    }
    for (const [d, k] of [[1, "long"], [-1, "short"]] as const) g3[k] = addGates(g3[k], gateCountsByVariant(c3.filter((c) => c.dir === d), P3K3_GATE_STEPS));
    roomNoProfile += c3.filter((c) => c.v2.ma && c.v2.opens && c.v2.screens && c.v2.earnings && c.v2.rr && c.v2.optimal && !c.room.hasProfile).length;
    for (const [d, k] of [[1, "long"], [-1, "short"]] as const) g4[k] = addGates(g4[k], gateCountsByVariant(c3.filter((c) => c.dir === d), P3K4_GATE_STEPS));
    {
      const r = simulateFunnelSymbol(input, c3, "p3k4", "stop", ctx, p3k4SimOptions());
      trades.push(...r.trades);
      const c = (counts["p3k4 / stop"] ??= { candidates: 0, filled: 0, notFilled: 0, skippedOverlap: 0, sizeSkip: 0, noControl: 0 });
      for (const k of Object.keys(c) as (keyof FunnelCounts)[]) c[k] = (c[k] ?? 0) + (r.counts[k] ?? 0);
    }
    for (const p of P3K3_RUNS) {
      const r = simulateFunnelSymbol(input, c3, p, "stop", ctx, p3k3SimOptionsWithMoves(p));
      trades.push(...r.trades);
      const c = (counts[`${p} / stop`] ??= { candidates: 0, filled: 0, notFilled: 0, skippedOverlap: 0, sizeSkip: 0, noControl: 0 });
      for (const k of Object.keys(c) as (keyof FunnelCounts)[]) c[k] = (c[k] ?? 0) + (r.counts[k] ?? 0);
    }
    const dates = bars.map((b) => barDateOf(b) ?? "");
    const evB = eventBeforeIndices(dates, ctx.events);
    const atrB = atrSeries(bars);
    const mem = c3.filter((c) => p3k3Member.p3k3(c) && baseScreenOn(bars, c.setup.i, atrB, RESEARCH_SCREEN_BASE) === true);
    const bySetup = new Map(mem.map((c) => [c.setup, c]));
    for (const id of ["both 11%", "both 23%"] as const)
      fudge23[id].push(...sweepSymbol(bars, mem.map((c) => c.setup), FUDGE_VARIANTS.find((v) => v.id === id)!, { baseRisk: (s) => 200 * bySetup.get(s)!.sizeV2, extras: (f) => extrasFor(f, dates, evB, input.earnings).extra }));
    for (const [p, a] of P3K_RUNS) {
      const r = simulateFunnelSymbol(input, cands, p, a, ctx, p3kSimOptions(p));
      trades.push(...r.trades);
      const c = (counts[`${p} / ${a}`] ??= { candidates: 0, filled: 0, notFilled: 0, skippedOverlap: 0, sizeSkip: 0, noControl: 0 });
      for (const k of Object.keys(c) as (keyof FunnelCounts)[]) c[k] = (c[k] ?? 0) + (r.counts[k] ?? 0);
    }
    if (htf) htf.tag(trades.slice(tStart), bars, sessions, sectorEtf, industryEtf);
    if (gTagger) {
      const gp = gProfiles?.[symbol];
      gTagger.tag(trades.slice(tStart), gp?.industry, gp?.sector ? SECTOR_ETFS[gp.sector] ?? null : null, industryEtfFor(gp?.industry));
    }
    if ((n + 1) % 200 === 0) console.log(`[aligned] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  htf?.finish();
  // 23e: every trade records whether its symbol was in the PR 1-0 universe (null: unknown)
  const old = research?.oldUniverse ?? null;
  for (const t of [...trades, ...(e1?.trades ?? []), ...(e2?.trades ?? []), ...(e4?.trades ?? []), ...(e5?.trades ?? []), ...(e6?.trades ?? []), ...(e11?.trades ?? []), ...(e12?.trades ?? []), ...(e13?.trades ?? []), ...(e14?.trades ?? []), ...(e15?.trades ?? []), ...(e16?.trades ?? []), ...(e17?.trades ?? []), ...(e20?.trades ?? []), ...(e19?.trades ?? []), ...(pf?.trades ?? []), ...(e18?.rows.map((r) => r.t) ?? []), ...(e10?.trades ?? []), ...(e3?.trades ?? []), ...(e9?.trades ?? []), ...(e7?.trades ?? []), ...(e8?.trades ?? [])]) t.inOldUniverse = research ? (old ? old.has(t.symbol) : null) : true;
  sample();
  const uLine = `${universeLine(research, used)} ${layers23o2.line(symbols)}`;
  console.log(`[aligned] ${uLine}`);
  console.log(`[aligned] runtime ${((Date.now() - t0) / 60000).toFixed(1)} min, peak RSS ${(peak.rss / 2 ** 30).toFixed(2)} GB, peak heap ${(peak.heap / 2 ** 30).toFixed(2)} GB`);
  if (e1) {
    const base = e1.trades.filter((t) => t.population === E1_RUNS[0][0]);
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(base.map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e1-${e1.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e1Lines(e1.trades, { universe: uLine, date: e1.date, commit: e1.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts, logRows: `${E1_VARIANTS.length} rows` }).join("\n"));
    writeFileSync(`scripts/output/explore-e1-${e1.date}${runTag}-trades.csv`, e1TradesCsv(e1.trades));
    console.log(`[explore e1] ${used} symbols, ${e1.trades.length} trades. Report: ${reportPath}`);
    return;
  }
  if (e7) {
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(e7.trades.filter((t) => t.population === "e7_formation").map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e7-${e7.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e7Lines(e7.trades, { universe: uLine, date: e7.date, commit: e7.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts }).join("\n"));
    writeFileSync(`scripts/output/explore-e7-${e7.date}${runTag}-trades.csv`, alignedTradesCsv(e7.trades));
    console.log(`[explore e7] ${used} symbols, ${e7.trades.length} trades. Report: ${reportPath}`);
    return;
  }
  if (e8) {
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(e8.trades.filter(isHeadline).map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e8-${e8.date}${runTag}.md`;
    const c = e8.cov;
    const coverage = `Coverage: ${c.symbols} symbols read; FINRA short interest for ${c.si}, EDGAR shares outstanding for ${c.shares}; ${c.noSplits} without a split list (squeeze columns null); ${c.candidateDays} long trigger days on a candidate day (si_pct_out ≥ 20%) before the base screen and earnings filter.`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e8Lines(e8.trades, { universe: uLine, date: e8.date, commit: e8.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts, coverage }).join("\n"));
    writeFileSync(`scripts/output/explore-e8-${e8.date}${runTag}-trades.csv`, alignedTradesCsv(e8.trades));
    console.log(`[explore e8] ${used} symbols, ${e8.trades.length} trades. ${coverage} Report: ${reportPath}`);
    return;
  }
  if (e9) {
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(e9.trades.map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e9-${e9.date}${runTag}.md`;
    writeFileSync(reportPath, e9Lines(e9.trades, { universe: uLine, date: e9.date, commit: e9.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts }).join("\n"));
    writeFileSync(`scripts/output/explore-e9-${e9.date}${runTag}-trades.csv`, alignedTradesCsv(e9.trades));
    console.log(`[explore e9] ${used} symbols, ${e9.trades.length} trades. Report: ${reportPath}`);
  }
  if (e3) {
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(e3.trades.map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e3-${e3.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e3Lines(e3.trades, { universe: uLine, date: e3.date, commit: e3.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts }).join("\n"));
    writeFileSync(`scripts/output/explore-e3-${e3.date}${runTag}-splits.csv`, e3SplitsCsv(e3.trades, HTF_COLS));
    writeFileSync(`scripts/output/explore-e3-${e3.date}${runTag}-trades.csv`, alignedTradesCsv(e3.trades));
    console.log(`[explore e3] ${used} symbols, ${e3.trades.length} trades. Report: ${reportPath}`);
    return;
  }
  if (e10) {
    const spyDates = spy.map((b) => barDateOf(b) ?? "");
    const eventsOn = new Map<string, string[]>();
    for (const e of events) if (["FOMC", "CPI", "NFP", "PPI"].includes(e.event)) (eventsOn.get(e.date) ?? eventsOn.set(e.date, []).get(e.date)!).push(e.event);
    addSpyFlips(e10.flips, htfStateSeries(spy), spyDates, (d) => sessions.has(d), eventsOn);
    const base = e10.trades.filter((t) => t.population === E10_DEFAULT);
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(base.map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e10-${e10.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e10Lines(e10.trades, e10.follows, e10.flips, { universe: uLine, date: e10.date, commit: e10.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts }).join("\n"));
    writeFileSync(`scripts/output/explore-e10-${e10.date}${runTag}-trades.csv`, alignedTradesCsv(e10.trades));
    console.log(`[explore e10] ${used} symbols, ${e10.trades.length} trades. Report: ${reportPath}`);
    return;
  }
  if (e16) {
    // E3's cuts: halves of the session list, newest 30% of the base trades
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(e16.trades.filter((t) => t.population === "e16_base").map((t) => t.scanId)) };
    const etfs = new Map<string, DailyBar[]>();
    for (const etf of new Set(Object.values(SECTOR_ETFS))) {
      const has = existsSync(join(ETF_DIR, `${etf}.json`));
      if (!has) console.warn(`[explore e16] no ${etf} bars: the E15b share is affected (run simulate-stp --etfs-only)`);
      etfs.set(etf, has ? load(ETF_DIR, `${etf}.json`) : []);
    }
    const reportPath = `scripts/output/explore-e16-${e16.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e16Lines(e16.trades, dispersionRegime(spy, etfs), { universe: uLine, date: e16.date, commit: e16.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts, counts: e16.counts }).join("\n"));
    writeFileSync(`scripts/output/explore-e16-${e16.date}${runTag}-trades.csv`, alignedTradesCsv(e16.trades));
    const { sets } = e16Sets(e16.trades);
    console.log(`[explore e16] ${used} symbols, ${E16_VARIANTS.map((v) => `${v} ${sets[v].length}`).join(", ")} trades. Report: ${reportPath}`);
    return;
  }
  if (e18 && e18Ctx) {
    const trades18 = e18.rows.map((r) => r.t);
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(trades18.filter(isHeadline).map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e18-${e18.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    const spot = e18Spot(e18.rows, e18Ctx, { symbol: "HUM", date: "2022-02-28", etf: "XLV" });
    writeFileSync(reportPath, e18Lines(e18.rows, e18Ctx, { universe: uLine, date: e18.date, commit: e18.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, sessions: sessionList, cuts, spot, history: e18History }).join("\n"));
    writeFileSync(`scripts/output/explore-e18-${e18.date}${runTag}-trades.csv`, alignedTradesCsv(trades18));
    console.log(`[explore e18] ${used} symbols, ${trades18.length} trades. Report: ${reportPath}`);
    return;
  }
  if (pf && pfRegime) {
    const base = pf.trades.filter((t) => t.arm === "stop" && isHeadline(t));
    const split = e15Split(base, pfRegime);
    const reportPath = `scripts/output/portfolio-${pf.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    const sets = [
      { name: "BUTN-long base", trades: pfTrades(base) },
      { name: "E15b in", trades: pfTrades(split.in) },
      { name: "E15b out", trades: pfTrades(split.out), note: `Includes ${split.nulls.length} trades whose regime input was null.` },
      { name: "E15b in, matched controls", trades: pfControls(split.in), note: `${pfControls(split.in).length} of ${split.in.length} in-trades have a control with dates.` },
    ];
    writeFileSync(reportPath, portfolioLines(sets, sessionList, { date: pf.date, commit: pf.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, rules: PORTFOLIO_RULES }).join("\n"));
    console.log(`[portfolio] ${used} symbols, ${base.length} base trades, ${split.in.length} in. Report: ${reportPath}`);
    return;
  }
  if (e20 && e20Regime) {
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(e20.trades.filter(isHeadline).map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e20-${e20.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e20Lines(e20.trades, e20Regime, { universe: uLine, date: e20.date, commit: e20.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts }).join("\n"));
    writeFileSync(`scripts/output/explore-e20-${e20.date}${runTag}-trades.csv`, alignedTradesCsv(e20.trades));
    const { sets } = e20Sets(e20.trades, e20Regime);
    console.log(`[explore e20] ${used} symbols, ${E20_VARIANTS.map((v) => `${v} ${sets[v].length}`).join(", ")} trades. Report: ${reportPath}`);
    return;
  }
  if (e17) {
    // E3's cuts: halves of the session list, newest 30% of the base trades
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(e17.trades.filter((t) => t.population === "e17_base").map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e17-${e17.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e17Lines(e17.trades, { universe: uLine, date: e17.date, commit: e17.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts }).join("\n"));
    writeFileSync(`scripts/output/explore-e17-${e17.date}${runTag}-trades.csv`, alignedTradesCsv(e17.trades));
    const { sets } = e17Sets(e17.trades);
    console.log(`[explore e17] ${used} symbols, ${E17_VARIANTS.map((v) => `${v} ${sets[v].length}`).join(", ")} trades. Report: ${reportPath}`);
    return;
  }
  if (e19) {
    // 23ak2: stop before writing a report when E19-current doesn't reproduce the p3k3_all run of the four types
    const sanity = e19Sanity(e19HeadlineCount(e19Sets(e19.trades).current), e19.refHeadline);
    console.log(sanity);
    // E19-current's cuts: halves of the session list, newest 30% of its headline trades
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(e19Sets(e19.trades).current.map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e19-${e19.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e19Lines(e19.trades, { universe: uLine, date: e19.date, commit: e19.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts, gates: e19.gates, sanity }).join("\n"));
    writeFileSync(`scripts/output/explore-e19-${e19.date}${runTag}-trades.csv`, alignedTradesCsv(e19.trades));
    const sets = e19Sets(e19.trades);
    console.log(`[explore e19] ${used} symbols, ${(["current", ...E19_VARIANTS] as const).map((v) => `${v} ${sets[v].length}`).join(", ")} trades. Report: ${reportPath}`);
    return;
  }
  if (e15 && e15Regimes) {
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(e15.trades.filter(isHeadline).map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e15-${e15.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e15Lines(e15.trades, e15Regimes, { universe: uLine, date: e15.date, commit: e15.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts }).join("\n"));
    writeFileSync(`scripts/output/explore-e15-${e15.date}${runTag}-trades.csv`, alignedTradesCsv(e15.trades));
    console.log(`[explore e15] ${used} symbols, ${e15.trades.length} trades. Report: ${reportPath}`);
    return;
  }
  if (e14) {
    const base = e14.trades.filter((t) => t.population === E14_RUNS[0][0]);
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(base.map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e14-${e14.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e14Lines(e14.trades, { universe: uLine, date: e14.date, commit: e14.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts, skipped: e14.skipped }).join("\n"));
    writeFileSync(`scripts/output/explore-e14-${e14.date}${runTag}-trades.csv`, alignedTradesCsv(e14.trades));
    console.log(`[explore e14] ${used} symbols, ${e14.trades.length} trades. Report: ${reportPath}`);
    return;
  }
  if (e13) {
    const base = e13.trades.filter((t) => t.population === E13_RUNS[0][0]);
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(base.map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e13-${e13.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e13Lines(e13.trades, { universe: uLine, date: e13.date, commit: e13.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts, skipped: e13.skipped }).join("\n"));
    writeFileSync(`scripts/output/explore-e13-${e13.date}${runTag}-trades.csv`, alignedTradesCsv(e13.trades));
    console.log(`[explore e13] ${used} symbols, ${e13.trades.length} trades. Report: ${reportPath}`);
    return;
  }
  if (e12) {
    const base = e12.trades.filter((t) => t.population === E12_RUNS[0][0]);
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(base.map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e12-${e12.date}${runTag}.md`;
    const coverage = e12CoverageLine(e12.cov);
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e12Lines(e12.trades, { universe: uLine, coverage, date: e12.date, commit: e12.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts }).join("\n"));
    writeFileSync(`scripts/output/explore-e12-${e12.date}${runTag}-trades.csv`, alignedTradesCsv(e12.trades));
    console.log(`[explore e12] ${used} symbols, ${e12.trades.length} trades. ${coverage} Report: ${reportPath}`);
    return;
  }
  if (e11) {
    const base = e11.trades.filter((t) => t.population === E11_RUNS[0][0]);
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(base.map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e11-${e11.date}${runTag}.md`;
    const missing = E11_MARKET.filter((m) => !e11Kinds(m));
    const coverage = `Context coverage: ${e11.cov.symbols} symbols simulated; ${e11.cov.sector} with sector ETF bars, ${e11.cov.industry} with industry ETF bars (a stock without one gets no signal from that scope).${missing.length ? ` Market series missing: ${missing.join(", ")}.` : ""}`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e11Lines(e11.trades, { universe: uLine, coverage, date: e11.date, commit: e11.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts }).join("\n"));
    writeFileSync(`scripts/output/explore-e11-${e11.date}${runTag}-trades.csv`, alignedTradesCsv(e11.trades));
    console.log(`[explore e11] ${used} symbols, ${e11.trades.length} trades. ${coverage} Report: ${reportPath}`);
    return;
  }
  if (e6) {
    const base = e6.trades.filter((t) => t.population === E6_RUNS[0][0]);
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(base.map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e6-${e6.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e1Lines(e6.trades, { universe: uLine, date: e6.date, commit: e6.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts, logRows: `${E6_VARIANTS.length} rows` }, E6_SPEC).join("\n"));
    writeFileSync(`scripts/output/explore-e6-${e6.date}${runTag}-trades.csv`, e1TradesCsv(e6.trades));
    console.log(`[explore e6] ${used} symbols, ${e6.trades.length} trades. Report: ${reportPath}`);
    return;
  }
  if (e5) {
    // The newest 30% of exit B's trigger dates (the same cut for every variant), as E1
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: heldOutFrom(e5.trades.filter((t) => t.population === E5_RUNS[0][0]).map((t) => t.scanId)) };
    const reportPath = `scripts/output/explore-e5-${e5.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e5Lines(e5.trades, { hazard: e5.hazard, universe: uLine, date: e5.date, commit: e5.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts }).join("\n"));
    writeFileSync(`scripts/output/explore-e5-${e5.date}${runTag}-trades.csv`, alignedTradesCsv(e5.trades));
    console.log(`[explore e5] ${used} symbols, ${e5.trades.length} trades. Report: ${reportPath}`);
    return;
  }
  if (e4) {
    const head = e4.trades.filter(isHeadline);
    const reportPath = `scripts/output/explore-e4-${e4.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e4Lines(head, { universe: uLine, date: e4.date, commit: e4.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, split: e4.trades.length - head.length }).join("\n"));
    writeFileSync(`scripts/output/explore-e4-${e4.date}${runTag}-trades.csv`, e4TradesCsv(e4.trades));
    console.log(`[explore e4] ${used} symbols, ${e4.trades.length} trades (${head.length} headline). Report: ${reportPath}`);
    return;
  }
  if (e2) {
    const cuts = { mid: sessionList[Math.floor(sessionList.length / 2)] ?? "", heldFrom: sessionList[Math.floor(sessionList.length * 0.7)] ?? null };
    const spyInp = spy.length ? moveInputs(spy, zigzag(spy, LEVEL_SWING_K), atrSeries(spy), undefined, RESEARCH_SCREEN_BASE) : null;
    const spyRows = Object.fromEntries(E2_DETECTOR_NAMES.map((d) => [d, spyInp ? spyMoveRows(spy, symbolMoves(spyInp, E2_DETECTORS[d])) : undefined])) as Parameters<typeof e2Lines>[3];
    const reportPath = `scripts/output/explore-e2-${e2.date}${runTag}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(reportPath, e2Lines(e2.trades, e2.stats, e2.gates, spyRows, { universe: uLine, date: e2.date, commit: e2.commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", symbols: used, cuts }).join("\n"));
    writeFileSync(`scripts/output/explore-e2-${e2.date}${runTag}-trades.csv`, alignedTradesCsv(e2.trades));
    console.log(`[explore e2] ${used} symbols, ${e2.trades.length} trades. Report: ${reportPath}`);
    return;
  }
  // 23e: every verdict and table below uses the headline subset (ATR14 at D ≥ $1.50); the $1.00–$1.50
  // slice is kept for the split section and the trades CSV
  const allTrades = [...trades];
  const atrSplit = allTrades.filter((t) => !isHeadline(t));
  let w = 0;
  for (const t of allTrades) if (isHeadline(t)) trades[w++] = t;
  trades.length = w;
  // 22x: the RSP/SPY breadth flag at each trade's trigger (descriptive split)
  const rspFile = join(ETF_DIR, `${BREADTH_ETF}.json`);
  const breadth = existsSync(rspFile) ? breadthSeries(spy, load(ETF_DIR, `${BREADTH_ETF}.json`)) : new Map<string, BreadthAt>();
  if (!existsSync(rspFile)) console.warn(`[aligned] no ${BREADTH_ETF} bars in ${ETF_DIR}: run simulate-stp once to cache it; the breadth split shows n/a`);
  for (const t of trades) t.breadth = breadth.get(t.scanId)?.breadth ?? null;
  const breadthCounts: Record<Breadth | "none", number> = { narrow: 0, mixed: 0, broad: 0, none: 0 };
  for (const d of sessionList) breadthCounts[breadth.get(d)?.breadth ?? "none"]++;
  // Verdicts on the P3-0k populations only, so the descriptive watch trades can't move the held-out cut
  const results = evaluateFunnel(trades.filter((t) => P3K_POPS.has(t.population)), P3K_COMPARISONS);
  // Verdicts on the P3-0k3 runs only (the calendar inside / U-turn comparison can't move the cut)
  const P3K3_POPS = new Set<string>(P3K3_RUNS);
  const raw3 = evaluateFunnel(trades.filter((t) => P3K3_POPS.has(t.population)), P3K3_COMPARISONS);
  // P3-0k5: survivorship check (years 1–3 vs 4–5); a KEEP needs both halves positive
  const surv3 = applySurvivorshipCheck(raw3, P3K3_COMPARISONS, trades, sessionList[0], sessionList.at(-1)!);
  const results3 = surv3.results;
  // P3-0k4 verdicts on the P3-0k3 runs plus p3k4 (the same held-out cut basis as P3-0k3), with the same survivorship check
  const P3K4_POPS = new Set<string>([...P3K3_RUNS, "p3k4"]);
  const raw4 = evaluateFunnel(trades.filter((t) => P3K4_POPS.has(t.population)), P3K4_COMPARISONS);
  const surv4 = applySurvivorshipCheck(raw4, P3K4_COMPARISONS, trades, sessionList[0], sessionList.at(-1)!);
  const results4 = surv4.results;
  // Livermore additions (provisional), the same survivorship check
  const LV_POPS = new Set<string>([...P3K4_POPS, "p3k4_exitD", "p3k4_brk"]);
  const rawLv = evaluateFunnel(trades.filter((t) => LV_POPS.has(t.population)), P3K4_LIVERMORE_COMPARISONS);
  const survLv = applySurvivorshipCheck(rawLv, P3K4_LIVERMORE_COMPARISONS, trades, sessionList[0], sessionList.at(-1)!);
  const resultsLv = survLv.results;
  const WYK_POPS = new Set<string>([...LV_POPS, "p3k4_wyk"]);
  const rawWyk = evaluateFunnel(trades.filter((t) => WYK_POPS.has(t.population)), P3K4_WYK_COMPARISONS);
  const survWyk = applySurvivorshipCheck(rawWyk, P3K4_WYK_COMPARISONS, trades, sessionList[0], sessionList.at(-1)!);
  const resultsWyk = survWyk.results;
  // P3-0l watch entries (provisional): verdicts on the watch populations only, the same survivorship check
  const WATCH_EVAL_POPS = new Set<string>([...Object.values(WATCH_POPS)]);
  const rawWatch = evaluateFunnel(trades.filter((t) => WATCH_EVAL_POPS.has(t.population)), WATCH_COMPARISONS);
  const survWatch = applySurvivorshipCheck(rawWatch, WATCH_COMPARISONS, trades, sessionList[0], sessionList.at(-1)!);
  const resultsWatch = survWatch.results;
  const g0 = { long: gateCountsByVariant(all.filter((c) => c.dir === 1), P3K_GATE_STEPS), short: gateCountsByVariant(all.filter((c) => c.dir === -1), P3K_GATE_STEPS) };
  const held23 = heldOutFrom(fudge23["both 11%"].map((o) => o.scanId));
  const fudgeLines = sweepTable("P3-0k3 fudge (descriptive): 11% vs 23% on entry and stop", (["both 11%", "both 23%"] as const).map((id) => sweepRow(id, fudge23[id], held23)), held23);
  const gates = { long: gateCounts(all.filter((c) => c.dir === 1)), short: gateCounts(all.filter((c) => c.dir === -1)) };
  console.log(
    `P3-0k aligned: triggers ${gates.long.triggers} long / ${gates.short.triggers} short; pass every gate ${gates.long.optimal} / ${gates.short.optimal}; ${trades.length} simulated trades; ` +
      results.map((r) => `${r.id} ${r.verdict}`).join(", "),
  );
  console.log(`P3-0k3 aligned v2 (provisional): ${results3.map((r) => `${r.id} ${r.verdict}`).join(", ")}`);
  console.log(`P3-0k4 moves (provisional): ${[...results4, ...resultsLv, ...resultsWyk].map((r) => `${r.id} ${r.verdict}`).join(", ")}`);
  // 23o: the coverage report and the descriptive splits (plain run and --groups)
  const groupFamilies: ReadonlyArray<readonly [string, readonly string[]]> = [["P3-0k3", P3K3_RUNS], ["P3-0k4", ["p3k4"]]];
  const groupLines = gBuilder && gCoverage ? [...groupCoverageLines(gBuilder, gCoverage, gSectorMembers, sessionList), ...groupSplitLines(trades, groupFamilies)] : [];
  if (process.argv.includes("--groups")) {
    const day = now.toISOString().slice(0, 10);
    const out = `scripts/output/groups-${day}.md`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(out, [`# 23o sector and industry groups (${day}, commit ${commitId()})`, "", `${uLine} Splits use the headline trades (ATR14 at D ≥ $1.50).`, "", ...groupLines].join("\n"));
    writeFileSync(`scripts/output/groups-${day}-trades.csv`, alignedTradesCsv(allTrades));
    console.log(`[aligned] --groups: ${out} and groups-${day}-trades.csv (${allTrades.length} trades)`);
    return;
  }
  // 23j: --htf-csv writes only the trades CSV with the HTF assessment columns (no report, no log rows)
  if (process.argv.includes("--htf-csv")) {
    const out = `scripts/output/htf-features-${now.toISOString().slice(0, 10)}${runTag}-trades.csv`;
    mkdirSync("scripts/output", { recursive: true });
    writeFileSync(out, alignedTradesCsv(allTrades));
    console.log(`[aligned] --htf-csv: ${allTrades.length} trades with ${trades.length} in the headline subset → ${out}`);
    return;
  }
  if (dryRun) return;

  const date = now.toISOString().slice(0, 10);
  const commit = commitId();
  mkdirSync("scripts/output", { recursive: true });
  const reportPath = `scripts/output/aligned-backfill-${date}.md`;
  writeFileSync(
    reportPath,
    `${uLine} Headline results use trades with ATR14 at D ≥ $1.50 (${trades.length}); the $1.00–$1.50 slice (${atrSplit.length}) is the split at the end.\n\n` +
    alignedMarkdownReport(results, trades, {
      date, commit, symbols: used, sessions: sessionList.length, gates, counts, passing: all.filter((c) => p3kMember.p3k(c)),
      alignFrom: sessionList.find((d) => align.get(BENCHMARK_SYMBOL)?.get(d)?.complete) ?? null,
    }) +
      "\n\n" + [...gateTable("P3-0k long (rolling-trigger check)", g0.long), ...gateTable("P3-0k short (rolling-trigger check)", g0.short)].join("\n") +
      "\n\n" + historyCoverageLines(sessionList[0], events).join("\n") +
      "\n\n" + p3k3Lines(results3, trades, { long: g3.long ?? [], short: g3.short ?? [] }, { fudge23: fudgeLines, roomNoProfile }).join("\n") +
      "\n\n" + removedUturnLines(trades, removedStats).join("\n") +
      "\n\n" + survivorshipLines("P3-0k3", surv3.checks, sessionList[0], sessionList.at(-1)!).join("\n") +
      "\n\n" + p3k4Lines(results4, trades, { long: g4.long ?? [], short: g4.short ?? [] }, moveStats, { results: resultsLv, brkGates: { long: gBrk.long ?? [], short: gBrk.short ?? [] } }, spyMoves).join("\n") +
      "\n\n" + wyckoffLines(trades, resultsWyk, { long: gWyk.long ?? [], short: gWyk.short ?? [] }, wykStats).join("\n") +
      "\n\n" + survivorshipLines("P3-0k4", [...surv4.checks, ...survLv.checks, ...survWyk.checks], sessionList[0], sessionList.at(-1)!).join("\n") +
      "\n\n" + breakoutSplitLines("p3k4_brk (confirmed breakouts)", trades.filter((t) => t.population === "p3k4_brk" && t.arm === "stop")).join("\n") +
      "\n\n" + breakoutSplitLines("p3k4_wyk (sign of strength)", trades.filter((t) => t.population === "p3k4_wyk" && t.arm === "stop")).join("\n") +
      "\n\n" + watchVolumeLines(trades, spikeCount, groupMetrics).join("\n") +
      "\n\n" + watchEntryLines(trades, resultsWatch, watchStats).join("\n") +
      "\n\n" + breadthLines(trades, [
        ["P3-0k3", P3K3_RUNS],
        ["P3-0k4", ["p3k4", ...Object.keys(P3K4_EXTRA_RUNS), "p3k4_wyk", "p3k4_wyk_exitD"]],
        ["P3-0l watch", [...Object.values(WATCH_POPS), ...Object.values(WATCH_EXITD_POPS)]],
      ], breadthCounts).join("\n") +
      "\n\n" + survivorshipLines("P3-0l watch", survWatch.checks, sessionList[0], sessionList.at(-1)!).join("\n") +
      (groupLines.length ? "\n\n" + groupLines.join("\n") : "") +
      "\n\n" + atrSplitLines(trades, atrSplit).join("\n"),
  );
  writeFileSync(`scripts/output/aligned-backfill-${date}-trades.csv`, alignedTradesCsv(allTrades));
  const md = readFileSync(LOG_PATH, "utf8");
  const n0 = lastExperimentNumber(md) + 1;
  appendFileSync(
    LOG_PATH,
    (md.endsWith("\n") ? "" : "\n") +
      alignedExperimentRow(results, { number: n0, date, commit, reportPath, trades: trades.length }) + "\n" +
      p3k3ExperimentRow(results3, { number: n0 + 1, date, commit, reportPath, trades: trades.length }) + "\n" +
      p3k4ExperimentRow([...results4, ...resultsLv, ...resultsWyk], { number: n0 + 2, date, commit, reportPath, trades: trades.length }) + "\n" +
      watchExperimentRow(resultsWatch, { number: n0 + 3, date, commit, reportPath, trades: trades.length }) + "\n",
  );
  console.log(`Report: ${reportPath}\nAppended experiment row to ${LOG_PATH}`);
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await prisma.$disconnect();
    process.exit(1);
  });
