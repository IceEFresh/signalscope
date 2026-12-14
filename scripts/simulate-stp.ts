// P3-0i: STP trigger trade simulation on the backfill bars (docs/PHASE3-PREP.md), under
// the rules fixed in docs/PHASE3-PREREG.md "STP trigger trades (P3-0i)". Reads the P3-0g chart
// cache in scripts/output/backfill-bars/ (the DB backfill rows hold only closes, so they can't
// stand in for it). §1g also needs:
//   - ETF bars for the Power Pyramid layers (QQQ, DIA, the 11 sector SPDRs and the mapped
//     industry ETFs), fetched once into scripts/output/backfill-etf-bars/ and reused;
//   - each stock's sector and industry from the latest stored universe (read-only DB query;
//     today's mapping, a survivorship caveat). Without the DB, every sector/industry layer
//     is null and counts as mixed.
//
// On the NAS (same pattern as validate-features):
//   docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" \
//     -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
//     -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT=$(git rev-parse --short HEAD) \
//     harvester npx tsx scripts/simulate-stp.ts --dataset backfill
// Options: --exit A|B|C (default all three), --years 2, --from / --to (23b vault: fetch the ETFs into scripts/output/vault only), --dry-run (summary only), --etfs-only (23j: fetch the ETF cache, incl. IWM and, since 23o, the equal-weight twins, and stop), --warmup-days N (default 300), --refresh (refetch the cached ETFs), --live-layers (23o2: live universe profiles only; by default the layers fall back to the 23o research profile cache). Exit B (STP
// management, §1e/§1j) is primary and gets the verdicts; exit A (fixed 3R) is a reference and
// exit C (the §1j "choppy" variant: adds every 1 × ATR, trail from 2R) is descriptive, neither
// with verdicts.

import "dotenv/config";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { researchLayers } from "@/lib/harvester/universe/profile-cache";
import { prisma } from "@/lib/prisma";
import { fetchYahooChart } from "@/lib/harvester/yahoo-chart";
import { parseChartBars, etParts, type DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { BENCHMARK_SYMBOL } from "@/lib/harvester/universe/snapshot";
import { backfillSessions, chartCoversWindow, outputRoot, vaultWindowArg, warmupDaysArg } from "@/lib/harvester/universe/backfill";
import { SECTOR_ETFS, industryEtfFor, INDUSTRY_ETFS, EXTRA_INDUSTRY_ETFS } from "@/lib/harvester/universe/sector-rotation";
import { twinEtfs } from "@/lib/harvester/universe/groups";
import { loadUniverse, loadUniverseProfiles, type UniverseProfiles } from "@/lib/harvester/universe/store";
import { BREADTH_ETF } from "@/lib/eval/breadth";
import { etfStates, MARKET_ETFS, type EtfState, type PyramidInputs } from "@/lib/harvester/universe/pyramid";
import { SWING_KS, swingProfile, zigzag } from "@/lib/harvester/universe/swings";
import { commitId } from "@/lib/eval/commit";
import { egopSessionsFromFile } from "@/lib/harvester/edgar-earnings";
import { lastExperimentNumber } from "@/lib/eval/report";
import {
  emptyCounts,
  evaluateGroups,
  portfolioStats,
  PRIMARY_EXIT,
  scanSymbol,
  setupOverlap,
  simulateSymbol,
  spyRegimeByDate,
  type ExitRule,
  type Overlap,
  type SymbolCounts,
  type Trade,
  type Variant,
} from "@/lib/eval/stp-sim";
import { simExperimentRow, simMarkdownReport, tradesCsv, type ProfileSummary } from "@/lib/eval/stp-sim-report";

/** Under the run's root: scripts/output, or scripts/output/vault with --from / --to (23b). */
let CACHE_DIR = "scripts/output/backfill-bars";
let ETF_DIR = "scripts/output/backfill-etf-bars";
/** P3-0i3: per-ticker EDGAR earnings sessions from scripts/backfill-earnings.ts (optional: without them EGOP can't fire). */
const EARNINGS_DIR = "scripts/output/backfill-earnings";
const LOG_PATH = "scripts/backtesting-experiments.md";
const DAY = 86_400_000;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

async function main() {
  const dataset = arg("--dataset") ?? "backfill";
  if (dataset !== "backfill") throw new Error(`only --dataset backfill is supported (got ${dataset})`);
  const requested = arg("--exit")?.toUpperCase();
  if (requested && !["A", "B", "C"].includes(requested)) throw new Error(`--exit must be A, B or C (got ${requested})`);
  const exits: ExitRule[] = requested ? [requested as ExitRule] : ["B", "A", "C"];
  const years = Number(arg("--years") ?? 2);
  const dryRun = process.argv.includes("--dry-run");
  // 23b vault: --from / --to only fetches the ETFs into the vault's own cache; no simulation, no report
  const vw = vaultWindowArg(process.argv, warmupDaysArg(process.argv));
  CACHE_DIR = join(outputRoot(vw), "backfill-bars");
  ETF_DIR = join(outputRoot(vw), "backfill-etf-bars");
  if (!existsSync(CACHE_DIR)) throw new Error(`${CACHE_DIR} not found: run scripts/backfill-snapshot.ts first (its chart cache is the input)`);

  const now = new Date();
  const loadFrom = (dir: string, file: string): DailyBar[] => parseChartBars(JSON.parse(readFileSync(join(dir, file), "utf8")), now);
  const files = readdirSync(CACHE_DIR).filter((f) => f.endsWith(".json"));
  const spyFile = `${BENCHMARK_SYMBOL}.json`;
  if (!files.includes(spyFile)) throw new Error(`${spyFile} missing from ${CACHE_DIR}`);
  const spy = loadFrom(CACHE_DIR, spyFile);
  const sessionList = vw ? backfillSessions(spy, vw.since, vw.until) : backfillSessions(spy, etParts(new Date(now.getTime() - years * 365 * DAY)).date, etParts(now).date);
  const sessions = new Set(sessionList);
  const regime = spyRegimeByDate(spy);
  const symbols = files.filter((f) => f !== spyFile).map((f) => f.replace(/\.json$/, "")).sort();

  // §1g: ETF bars for the layers, cached once (same window as the P3-0g backfill)
  mkdirSync(ETF_DIR, { recursive: true });
  // 22x: RSP (equal-weight S&P 500) joins the fetch for the RSP/SPY breadth split; it isn't a layer
  // 23j: IWM joins the market series (HTF assessment features)
  // 23o: plus the equal-weight twins (RSP*, QQEW) and the extra industry ETFs (SOXX, XBI), all from groups.json
  const etfList = [...new Set(["QQQ", "DIA", "IWM", BREADTH_ETF, ...Object.values(SECTOR_ETFS), ...Object.values(INDUSTRY_ETFS), ...EXTRA_INDUSTRY_ETFS, ...twinEtfs(),
    // 23ac: in the vault, SPY too: the E15b regime needs a longer SPY warm-up than the vault chart cache's
    ...(vw ? [BENCHMARK_SYMBOL] : [])])].sort();
  const period2 = vw ? vw.period2 : Math.floor(now.getTime() / 1000);
  // P3-0k2: --warmup-days (default 300); --refresh refetches the cached ETFs (a failed fetch keeps the old file)
  const period1 = vw ? vw.period1 : Math.floor((now.getTime() - (years * 365 + warmupDaysArg(process.argv)) * DAY) / 1000);
  const refreshEtfs = process.argv.includes("--refresh");
  const states = new Map<string, Map<string, EtfState>>([[BENCHMARK_SYMBOL, etfStates(spy)]]);
  let fetched = 0;
  for (const etf of etfList) {
    const file = `${etf}.json`;
    // P3-0k5: an ETF chart cached for a shorter window is refetched
    const stale = existsSync(join(ETF_DIR, file)) && !chartCoversWindow(JSON.parse(readFileSync(join(ETF_DIR, file), "utf8")), period1);
    if (refreshEtfs || stale || !existsSync(join(ETF_DIR, file))) {
      const res = await fetchYahooChart(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(etf)}?interval=1d&period1=${period1}&period2=${period2}`);
      if (!res.ok) {
        const keep = existsSync(join(ETF_DIR, file));
        console.warn(`[stp-sim] ETF ${etf}: chart failed (status ${res.status ?? "network"}); ${keep ? "keeping the cached file" : "its layer is null (mixed)"}`);
        if (keep) states.set(etf, etfStates(loadFrom(ETF_DIR, file)));
        continue;
      }
      writeFileSync(join(ETF_DIR, file), JSON.stringify(res.json));
      fetched++;
      await new Promise((r) => setTimeout(r, 300));
    }
    states.set(etf, etfStates(loadFrom(ETF_DIR, file)));
  }
  console.log(`[stp-sim] layer ETFs: ${states.size}/${etfList.length + (vw ? 0 : 1)} available (${fetched} fetched now)`);
  // 23j: --etfs-only fetches / refreshes the ETF cache and stops (the NAS data step before simulate-aligned)
  if (process.argv.includes("--etfs-only")) {
    console.log(`[stp-sim] --etfs-only: ETFs cached in ${ETF_DIR}; no simulation, report or experiment row`);
    return;
  }
  if (vw) {
    console.log(`[stp-sim] VAULT ${vw.from}..${vw.to}: ETFs cached in ${ETF_DIR}; no simulation or report on vault data (PHASE3-PREREG "Research protocol")`);
    return;
  }

  // §1g: today's sector/industry per stock (read-only)
  let profiles: UniverseProfiles = {};
  try {
    const u = await loadUniverse();
    if (u) profiles = await loadUniverseProfiles(u.id);
  } catch (err) {
    console.warn(`[stp-sim] no sector/industry profiles (${err instanceof Error ? err.message : err}); sector and industry layers count as mixed`);
  }
  // 23o2 (Chris, 2026-12-07): the layers fall back to the 23o research profile cache; --live-layers keeps the old lookup
  const layers23o2 = researchLayers(profiles, process.argv.includes("--live-layers"));
  console.log(`[stp-sim] ${layers23o2.line(symbols)}`);
  console.log(`[stp-sim] ${symbols.length} symbols (${Object.keys(profiles).length} with a sector/industry profile), ${sessionList.length} sessions ${sessionList[0]}..${sessionList.at(-1)}, exits ${exits.join(", ")}`);

  // P3-0i3: EDGAR earnings sessions per ticker (EGOP); a symbol without a file gets none, never a guess
  const earningsFor = (sym: string): Set<string> | undefined => {
    const f = join(EARNINGS_DIR, `${sym}.json`);
    if (!existsSync(f)) return undefined;
    try {
      return egopSessionsFromFile(JSON.parse(readFileSync(f, "utf8"))); // during-session releases excluded (Chris)
    } catch {
      return undefined;
    }
  };
  const earningsCoverage = { symbols: symbols.length, withDates: symbols.filter((s) => existsSync(join(EARNINGS_DIR, `${s}.json`))).length };
  console.log(`[stp-sim] EDGAR earnings dates for ${earningsCoverage.withDates}/${earningsCoverage.symbols} symbols${earningsCoverage.withDates ? "" : " (run scripts/backfill-earnings.ts; EGOP can't fire without them)"}`);

  const t0 = Date.now();
  const fresh = () => ({
    trades: [] as Trade[],
    counts: { calendar: emptyCounts(), rolling: emptyCounts() } as Record<Variant, SymbolCounts>,
    sizeSkipByType: {} as Record<string, number>,
  });
  const byExit: Record<ExitRule, ReturnType<typeof fresh>> = { A: fresh(), B: fresh(), C: fresh() };
  const overlap: Overlap = { both: 0, calendarOnly: 0, rollingOnly: 0 };
  const profileAcc: Record<string, { rally: number[]; pullback: number[]; rallyBars: number[]; pullbackBars: number[] }> = Object.fromEntries(
    SWING_KS.map((k) => [String(k), { rally: [], pullback: [], rallyBars: [], pullbackBars: [] }]),
  );
  for (const [n, sym] of symbols.entries()) {
    let bars: DailyBar[];
    try {
      bars = loadFrom(CACHE_DIR, `${sym}.json`);
    } catch {
      console.warn(`[stp-sim] ${sym}: unreadable cache file, skipped`);
      continue;
    }
    if (bars.length < 60) continue;
    const scanned = scanSymbol(sym, bars, sessions, undefined, earningsFor(sym)); // once per symbol (stocks: rolling 5/20), shared by both exits
    const pivots = Object.fromEntries(SWING_KS.map((k) => [String(k), zigzag(bars, k)]));
    for (const k of SWING_KS) {
      const p = swingProfile(bars, bars.length - 1, k, pivots[String(k)]);
      const acc = profileAcc[String(k)];
      if (p.rally) {
        acc.rally.push(p.rally.medianAtr);
        acc.rallyBars.push(p.rally.medianBars);
      }
      if (p.pullback) {
        acc.pullback.push(p.pullback.medianAtr);
        acc.pullbackBars.push(p.pullback.medianBars);
      }
    }
    const prof = layers23o2.profiles[sym];
    const sectorEtf = prof?.sector ? SECTOR_ETFS[prof.sector] ?? null : null;
    const industryEtf = industryEtfFor(prof?.industry);
    const pyramid: PyramidInputs = {
      market: MARKET_ETFS.map((e) => states.get(e) ?? null),
      sector: sectorEtf ? states.get(sectorEtf) ?? null : null,
      industry: industryEtf ? states.get(industryEtf) ?? null : null,
    };
    const o = setupOverlap(scanned.setups, scanned.rollingSetups);
    overlap.both += o.both;
    overlap.calendarOnly += o.calendarOnly;
    overlap.rollingOnly += o.rollingOnly;
    for (const exit of exits)
      for (const variant of ["calendar", "rolling"] as const) {
        const r = simulateSymbol(sym, bars, exit, { regime, scanned, variant, pyramid, pivots });
        byExit[exit].trades.push(...r.trades);
        for (const key of Object.keys(r.counts) as (keyof SymbolCounts)[]) byExit[exit].counts[variant][key] += r.counts[key];
        if (variant === "calendar")
          for (const [type, c] of Object.entries(r.sizeSkipByType)) byExit[exit].sizeSkipByType[type] = (byExit[exit].sizeSkipByType[type] ?? 0) + c;
      }
    if ((n + 1) % 100 === 0) console.log(`[stp-sim] ${n + 1}/${symbols.length} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  const profilesSummary: ProfileSummary[] = SWING_KS.map((k) => {
    const a = profileAcc[String(k)];
    return { k, stocks: a.rally.length, rallyAtr: median(a.rally), pullbackAtr: median(a.pullback), rallyBars: median(a.rallyBars), pullbackBars: median(a.pullbackBars) };
  });

  const date = now.toISOString().slice(0, 10);
  const commit = commitId();
  for (const exit of exits) {
    const { trades, counts, sizeSkipByType } = byExit[exit];
    // §1g needs each stock's sector: without profiles (no DB), its groups are NOT_RUN rather than judged on market-only data.
    const withSector = trades.filter((t) => t.variant === "calendar" && !!layers23o2.profiles[t.symbol]?.sector).length;
    const notRun = Object.keys(profiles).length === 0 ? [{ prefix: "pyramid:", reason: "no sector/industry profiles this run (DB unavailable)" }] : [];
    const results = evaluateGroups(trades, { verdicts: exit === PRIMARY_EXIT, notRun });
    const prim = results.filter((r) => r.primary);
    const v = (x: string) => prim.filter((r) => r.verdict === x).length;
    const verdictText = exit === PRIMARY_EXIT ? `primary groups ${v("KEEP")} KEEP, ${v("DROP")} DROP, ${v("INSUFFICIENT")} INSUFFICIENT, ${v("NOT_RUN")} NOT_RUN` : exit === "A" ? "reference exit, no verdicts" : "descriptive (choppy) exit, no verdicts";
    console.log(`P3-0i exit ${exit}: ${trades.length} trades (${counts.calendar.filled} calendar, ${counts.rolling.filled} rolling); ${verdictText}`);
    for (const r of prim.filter((x) => x.verdict === "KEEP")) console.log(`  KEEP ${r.group}: ${r.reason}`);
    if (dryRun) continue;
    mkdirSync("scripts/output", { recursive: true });
    const reportPath = `scripts/output/stp-sim-backfill-exit${exit}-${date}.md`;
    const portfolio = {
      calendar: portfolioStats(trades.filter((t) => t.variant === "calendar"), sessionList.length),
      rolling: portfolioStats(trades.filter((t) => t.variant === "rolling"), sessionList.length),
    };
    writeFileSync(
      reportPath,
      simMarkdownReport(results, counts.calendar, {
        date, commit, exit, symbols: symbols.length, rollingCounts: counts.rolling, overlap, portfolio, sizeSkipByType, profiles: profilesSummary,
        sectorProfiles: { tradesWith: withSector, trades: counts.calendar.filled },
        earnings: earningsCoverage,
        finvizPrice: {
          base: median(trades.filter((t) => t.variant === "calendar" && t.finvizBase === true).map((t) => t.fill)),
          all: median(trades.filter((t) => t.variant === "calendar").map((t) => t.fill)),
        },
        trades,
      }),
    );
    writeFileSync(`scripts/output/stp-sim-backfill-exit${exit}-${date}-trades.csv`, tradesCsv(trades));
    const md = readFileSync(LOG_PATH, "utf8");
    const row = simExperimentRow(results, { number: lastExperimentNumber(md) + 1, date, commit, exit, reportPath, trades: trades.length });
    appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + row + "\n");
    console.log(`Report: ${reportPath}\nAppended experiment row to ${LOG_PATH}`);
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await prisma.$disconnect();
    process.exit(1);
  });
