// 22z: forward tests F1 / F2 (docs/PHASE3-PREREG.md "Forward tests F1 and F2"), and F3 (23ac, F1 inside
// the E15b regime, from the bar store's SPY and sector ETF bars). Called by
// simulate-aligned.ts with --forward or --stop05-backfill; it runs only the fwd_* populations and
// touches no existing population, report or experiment-log row.
//
//   --forward            bars from the live bar store (BAR_STORE_DIR, default data/bar-store),
//                        triggers dated ≥ 2026-12-01 (--from to override for a dry look only).
//                        Writes scripts/output/forward-<date>.md and -trades.csv; INTERIM until
//                        ≥ 150 trades / pairs and ≥ 3 months.
//   --stop05-backfill    the one allowed descriptive F2 run on the frozen backfill
//                        (scripts/output/backfill-bars, --years N). Writes
//                        scripts/output/stop05-backfill-<date>.md; no verdict.
//
// NAS (the bar store is bind-mounted at data/bar-store):
//   docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" \
//     -v "$PWD/data/bar-store:/app/data/bar-store" -e GIT_COMMIT=$(git rev-parse --short HEAD) \
//     harvester npx tsx scripts/simulate-aligned.ts --forward
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseChartBars, etParts, type DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { BENCHMARK_SYMBOL } from "@/lib/harvester/universe/snapshot";
import { backfillSessions, barDateOf } from "@/lib/harvester/universe/backfill";
import { zigzag } from "@/lib/harvester/universe/swings";
import { DEFAULT_BAR_STORE_DIR } from "@/lib/harvester/universe/bar-store-fs";
import { LAYER_ETFS } from "@/lib/harvester/universe/harvest-prep";
import { earningsFromFile, earningsSessionsFromFile, egopSessionsFromFile } from "@/lib/harvester/edgar-earnings";
import { macroCalendar } from "@/lib/harvester/macro-calendar";
import { commitId } from "@/lib/eval/commit";
import { atrSeries, scanSymbol, spyRegimeByDate } from "@/lib/eval/stp-sim";
import { LEVEL_SWING_K } from "@/lib/eval/funnel";
import { simulateFunnelSymbol, type Candidate, type FunnelContext, type FunnelTrade, type SymbolInput } from "@/lib/eval/funnel-sim";
import { p3kCandidates } from "@/lib/eval/aligned-sim";
import { p3k3Trigger } from "@/lib/eval/aligned-v2-sim";
import { alignedTradesCsv } from "@/lib/eval/aligned-report";
import { BREADTH_ETF } from "@/lib/eval/breadth";
import { dispersionRegime, type Regime } from "@/lib/eval/explore-e15";
import { SECTOR_ETFS } from "@/lib/harvester/universe/sector-rotation";
import { buildOptionsFlow, fwdOptTag, optFlowSince, prismaOptionsFlowReader, type OptionsFlowData } from "@/lib/eval/forward-options";
import { earningsCoverageNote, earningsFileCoverageEnd, f3SymbolTrades, FORWARD_FROM, forwardLines, fwdE9Tag, fwdSimOptions, maturedThrough, stop05Candidates, type FwdPopulation } from "@/lib/eval/forward-sim";

const BARS_DIR = "scripts/output/backfill-bars";
const EARNINGS_DIR = "scripts/output/backfill-earnings";
const DAY = 86_400_000;

export async function runForward(argv: readonly string[]): Promise<void> {
  const arg = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const mode: "forward" | "backfill" = argv.includes("--forward") ? "forward" : "backfill";
  const now = new Date();
  const dir = mode === "forward" ? process.env.BAR_STORE_DIR || DEFAULT_BAR_STORE_DIR : BARS_DIR;
  if (!existsSync(dir)) throw new Error(`${dir} not found${mode === "forward" ? " (the live bar store: mount data/bar-store)" : ": run scripts/backfill-snapshot.ts first"}`);
  const load = (f: string): DailyBar[] => parseChartBars(JSON.parse(readFileSync(join(dir, f), "utf8")), now);
  const spy = load(`${BENCHMARK_SYMBOL}.json`);
  const allSessions = [...new Set(spy.map(barDateOf).filter((d): d is string => d != null))].sort();
  const from = mode === "forward" ? arg("--from") ?? FORWARD_FROM : etParts(new Date(now.getTime() - Number(arg("--years") ?? 2) * 365 * DAY)).date;
  if (mode === "forward" && from !== FORWARD_FROM) console.warn(`[forward] --from ${from}: not the pre-registered window (${FORWARD_FROM}); this look is not a forward-test result`);
  const sessionList = backfillSessions(spy, from, etParts(now).date);
  const sessions = new Set(sessionList);
  const asOf = sessionList.at(-1) ?? from;
  const events = macroCalendar();
  const ctx: FunnelContext = { sessions: allSessions, events, regime: spyRegimeByDate(spy) };
  // The bar store also holds the layer ETFs, SPY and RSP: they're not stock triggers
  const notStocks = new Set<string>([...LAYER_ETFS, BREADTH_ETF, BENCHMARK_SYMBOL]);
  const symbols = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.replace(/\.json$/, ""))
    .filter((s) => !notStocks.has(s))
    .sort();
  const noLayers = { industry: null, sector: null, market: [null, null, null] };
  // 23ac: F3's regime, the exploration's own function on the store's SPY and sector ETF bars (bars ≤ D)
  let regime: Regime | null = null;
  const f3 = { nullRegime: 0, outRegime: 0 };
  if (mode === "forward") {
    const etfs = new Map<string, DailyBar[]>();
    for (const etf of new Set(Object.values(SECTOR_ETFS))) {
      const has = existsSync(join(dir, `${etf}.json`));
      if (!has) console.warn(`[forward] no ${etf} bars in ${dir}: F3's regime is affected (triggers may be excluded as null)`);
      etfs.set(etf, has ? load(`${etf}.json`) : []);
    }
    regime = dispersionRegime(spy, etfs);
  }
  // 23ah: the stored OPTIONS_FLOW signals and scans, forward looks only. Fail-soft: a run without a database
  // reachable still writes its report, with a note and no tags (never zeros).
  let optData: OptionsFlowData | null = null;
  let optFlowNote: string | undefined;
  if (mode === "forward") {
    try {
      optData = buildOptionsFlow(await prismaOptionsFlowReader(optFlowSince(allSessions, from), now));
    } catch (e) {
      optFlowNote = `Options-flow tags not computed: the signal store could not be read (${e instanceof Error ? e.message.split("\n")[0] : String(e)}). Set DATABASE_URL for the harvester container to tag trades.`;
      console.warn(`[forward] ${optFlowNote}`);
    }
  }
  const trades: FunnelTrade[] = [];
  let used = 0;
  // Earnings coverage of the forward look (EDGAR dates arrive only once filed)
  const earn = { symbols: 0, withFile: 0, oldestFetched: null as string | null, unknownFetched: 0 };
  for (const symbol of symbols) {
    let bars: DailyBar[];
    try {
      bars = load(`${symbol}.json`);
    } catch {
      continue;
    }
    if (bars.length < 60) continue;
    used++;
    const ef = join(EARNINGS_DIR, `${symbol}.json`);
    const efJson = existsSync(ef) ? (JSON.parse(readFileSync(ef, "utf8")) as unknown) : null;
    earn.symbols++;
    if (efJson) {
      earn.withFile++;
      // When the filings were fetched, not when the file was built (a cached rerun restamps builtAt)
      const d = earningsFileCoverageEnd(efJson);
      if (d == null) earn.unknownFetched++;
      else if (earn.oldestFetched == null || d < earn.oldestFetched) earn.oldestFetched = d;
    }
    const input: SymbolInput = {
      symbol,
      bars,
      scanned: scanSymbol(symbol, bars, sessions, undefined, efJson ? egopSessionsFromFile(efJson) : undefined),
      pivots: zigzag(bars, LEVEL_SWING_K),
      pyramid: { market: [null, null, null], sector: null, industry: null },
      earnings: efJson ? earningsSessionsFromFile(efJson) : undefined,
      earningsFrom: efJson ? earningsFromFile(efJson) : undefined,
    };
    // The P3-0k3 trigger set (rolling inside / U-turn, calendar mech1 / mech2), as p3k3_all
    const cands = p3kCandidates(input, noLayers, ctx, undefined, p3k3Trigger);
    const wide = stop05Candidates(cands, atrSeries(bars));
    const runs: Array<[FwdPopulation, readonly (typeof cands)[number][]]> =
      mode === "forward" ? [["fwd_butn_long", cands], ["fwd_all", cands], ["fwd_stop05", wide]] : [["fwd_all", cands], ["fwd_stop05", wide]];
    // 23ad: the descriptive E9 tags, on forward looks only (the frozen backfill run is unchanged)
    const e9tag = mode === "forward" ? fwdE9Tag(input) : undefined;
    // 23ah: the options-flow tags ride beside them (only when the signal store was read)
    const optTag = optData ? fwdOptTag(input, optData, allSessions) : undefined;
    const tag = e9tag && optTag ? (c: Candidate) => ({ ...e9tag(c), ...optTag(c) }) : e9tag;
    for (const [p, cs] of runs) trades.push(...simulateFunnelSymbol(input, cs, p, "stop", ctx, { ...fwdSimOptions(p), tag }).trades);
    if (regime) {
      const r = f3SymbolTrades(input, cands, ctx, regime, optTag);
      trades.push(...r.trades);
      f3.nullRegime += r.nullRegime;
      f3.outRegime += r.outRegime;
    }
  }
  const date = now.toISOString().slice(0, 10);
  const commit = commitId();
  mkdirSync("scripts/output", { recursive: true });
  const base = mode === "forward" ? `scripts/output/forward-${date}` : `scripts/output/stop05-backfill-${date}`;
  const through = mode === "forward" ? maturedThrough(allSessions, asOf) : null;
  const ec = mode === "forward" ? earningsCoverageNote(earn, asOf) : null;
  if (ec?.warn) console.warn(`[forward] ${ec.line}`);
  writeFileSync(`${base}.md`, forwardLines(trades, { mode, date, commit, asOf, from, symbols: used, sessions: sessionList.length, maturedThrough: through, earningsLine: ec?.line, f3: regime ? f3 : undefined, optFlowNote }).join("\n"));
  writeFileSync(`${base}-trades.csv`, alignedTradesCsv(trades));
  console.log(`[${mode === "forward" ? "forward" : "stop05-backfill"}] ${used} symbols, ${sessionList.length} sessions ${sessionList[0] ?? "-"}..${asOf}, ${trades.length} trades. Report: ${base}.md`);
}
