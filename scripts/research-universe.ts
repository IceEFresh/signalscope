// 23e: build the research universe (docs/WORKFLOW.md 23e; PHASE3-PREREG "Research universe"): every
// common stock in the Nasdaq Trader directory (NYSE, Nasdaq, NYSE American; ETFs, funds, warrants,
// units, rights and preferreds excluded) that passed the research base screen (price ≥ $5, 63-session
// average volume ≥ 1M, ATR14 ≥ $1.50) on at least one session in the window.
//
//   npx tsx scripts/research-universe.ts --years 5                          # the 5-year window
//   npx tsx scripts/research-universe.ts --from 2016-12-01 --to 2021-11-30  # the vault (its own root)
//   --limit N (measure first), --directory <nasdaqtraded.txt> (else fetched), --refresh
//
// Charts of directory symbols not already cached are fetched into <root>/directory-bars/ (a staging
// cache); the ones that pass are copied into <root>/backfill-bars/, so backfill-earnings, -form4,
// -finra and -house-ptr pick them up as usual. Additive: no cached file is removed or overwritten.
// Writes <root>/research-universe.json (simulate-aligned reads it for the symbol list and for
// in_old_universe). No DB rows.
import "dotenv/config";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prisma } from "@/lib/prisma";
import { fetchYahooChart } from "@/lib/harvester/yahoo-chart";
import { etParts, parseChartBars, type DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { BENCHMARK_SYMBOL } from "@/lib/harvester/universe/snapshot";
import { loadUniverse } from "@/lib/harvester/universe/store";
import { backfillSessions, backfillWindow, chartCoversWindow, outputRoot, vaultWindowArg, warmupDaysArg } from "@/lib/harvester/universe/backfill";
import { fetchSymbolDirectory, parseNasdaqTraded } from "@/lib/harvester/universe/symbol-directory";
import { baseScreenSessions, RESEARCH_UNIVERSE_FILE, researchDirectory, SURVIVORSHIP_NOTE_23E, type ResearchUniverseFile } from "@/lib/harvester/universe/research-universe";
import { atrSeries } from "@/lib/eval/stp-sim";

const PACE_MS = 300;
const DAY = 86_400_000;
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const fileOf = (dir: string, symbol: string) => join(dir, `${symbol.replace(/[^A-Za-z0-9.^=-]/g, "_")}.json`);

async function main() {
  const now = new Date();
  const years = Number(arg("--years") ?? 5);
  const vw = vaultWindowArg(process.argv, warmupDaysArg(process.argv));
  const root = outputRoot(vw);
  const BARS = join(root, "backfill-bars");
  const STAGE = join(root, "directory-bars");
  if (!existsSync(join(BARS, `${BENCHMARK_SYMBOL}.json`))) throw new Error(`${BARS}/SPY.json not found: run scripts/backfill-snapshot.ts first`);
  mkdirSync(STAGE, { recursive: true });
  const refresh = process.argv.includes("--refresh");
  const win = vw ?? backfillWindow(now, years, warmupDaysArg(process.argv));
  const since = vw ? vw.since : etParts(new Date(now.getTime() - years * 365 * DAY)).date;
  const until = vw ? vw.until : etParts(now).date;
  const spy = parseChartBars(JSON.parse(readFileSync(join(BARS, `${BENCHMARK_SYMBOL}.json`), "utf8")), now);
  const sessionList = backfillSessions(spy, since, until);
  const sessions = new Set(sessionList);

  const dirFile = arg("--directory");
  const listings = dirFile ? parseNasdaqTraded(readFileSync(dirFile, "utf8")) : await fetchSymbolDirectory();
  let eligible = researchDirectory(listings).map((l) => l.symbol).filter((s) => s !== BENCHMARK_SYMBOL).sort();
  const limit = arg("--limit") ? Number(arg("--limit")) : undefined;
  if (limit) eligible = eligible.slice(0, limit);
  const before = new Set(readdirSync(BARS).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, "")).filter((s) => s !== BENCHMARK_SYMBOL));
  let oldUniverse: string[] | null = null;
  try {
    const u = await loadUniverse();
    oldUniverse = u ? [...u.symbols].sort() : null;
  } catch (err) {
    console.warn(`[research-universe] no PR 1-0 universe from the DB (${err instanceof Error ? err.message : err}); in_old_universe will be unknown`);
  }
  console.log(`[research-universe] ${root}: window ${sessionList[0]}..${sessionList.at(-1)} (${sessionList.length} sessions); directory ${listings.length} common, ${eligible.length} on NYSE / Nasdaq / NYSE American; ${before.size} cached before`);

  const started = Date.now();
  const passed: string[] = [];
  let fetched = 0;
  let failed = 0;
  let added = 0;
  for (const [k, symbol] of eligible.entries()) {
    const cached = fileOf(BARS, symbol);
    const staged = fileOf(STAGE, symbol);
    let src: string | null = null;
    if (existsSync(cached) && chartCoversWindow(JSON.parse(readFileSync(cached, "utf8")), win.period1)) src = cached;
    else if (!refresh && existsSync(staged) && chartCoversWindow(JSON.parse(readFileSync(staged, "utf8")), win.period1)) src = staged;
    else {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&period1=${win.period1}&period2=${win.period2}`;
      const res = await fetchYahooChart(url);
      fetched++;
      if (res.ok) {
        writeFileSync(staged, JSON.stringify(res.json));
        src = staged;
      } else if (existsSync(staged)) src = staged;
      await new Promise((r) => setTimeout(r, PACE_MS));
    }
    let bars: DailyBar[] = [];
    if (src) bars = parseChartBars(JSON.parse(readFileSync(src, "utf8")), now);
    if (bars.length < 64) {
      failed++;
      continue;
    }
    if (baseScreenSessions(bars, atrSeries(bars), sessions) > 0) {
      passed.push(symbol);
      if (!existsSync(cached)) {
        copyFileSync(src!, cached);
        added++;
      }
    }
    if ((k + 1) % 200 === 0) console.log(`[research-universe] ${k + 1}/${eligible.length}: ${passed.length} pass, ${added} added, ${failed} without bars, ${((Date.now() - started) / 60000).toFixed(1)} min`);
  }

  const old = oldUniverse ? new Set(oldUniverse) : null;
  const pass = new Set(passed);
  const out: ResearchUniverseFile = {
    rule: "price ≥ $5, 63-session average volume ≥ 1M, ATR14 ≥ $1.50 on ≥ 1 session; NYSE / Nasdaq / NYSE American common stock",
    window: { from: sessionList[0] ?? since, to: sessionList.at(-1) ?? until },
    builtAt: now.toISOString(),
    directoryCount: listings.length,
    eligible: eligible.length,
    fetched,
    failed,
    symbols: passed,
    oldUniverse,
    counts: { before: before.size, after: before.size + added, added, oldUniverseNotPassing: old ? [...old].filter((s) => !pass.has(s)).length : 0 },
    survivorship: SURVIVORSHIP_NOTE_23E,
  };
  writeFileSync(join(root, RESEARCH_UNIVERSE_FILE), JSON.stringify(out, null, 1) + "\n");
  console.log(
    `[research-universe] done in ${((Date.now() - started) / 60000).toFixed(1)} min: ${passed.length} of ${eligible.length} passed (${fetched} fetched, ${failed} without bars). ` +
      `Cached symbols ${before.size} → ${before.size + added}. Old universe: ${old ? `${old.size} members, ${out.counts.oldUniverseNotPassing} not passing` : "unknown"}. Wrote ${join(root, RESEARCH_UNIVERSE_FILE)}`,
  );
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  await prisma.$disconnect();
  process.exit(1);
});
