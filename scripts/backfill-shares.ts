/**
 * 23m: shares outstanding, point in time, from SEC EDGAR company facts (dei:EntityCommonStockSharesOutstanding)
 * for every symbol in the backfill bar cache (docs/WORKFLOW.md 23m). One request per CIK; the extracted
 * rows are cached in backfill-shares/raw/ (rerun is free; --refresh refetches). Writes one file per ticker to
 * <root>/backfill-shares/<SYMBOL>.json with its rows filed in the window (plus two years before it, so the
 * first sessions have a count). Additive: nothing else is touched. Needs SEC_USER_AGENT. ≤ 5 requests/s; a 429 / 403 waits and retries up to 3 times, then that CIK is
 * skipped and counted (10 skips in a row stops the run, so a blocked IP isn't hammered).
 *
 *   docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" \
 *     harvester npx tsx scripts/backfill-shares.ts [--years 5 | --from YYYY-MM-DD --to YYYY-MM-DD] [--refresh]
 */
import "dotenv/config";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { etParts, parseChartBars } from "@/lib/harvester/universe/bar-metrics";
import { backfillSessions, outputRoot, vaultWindowArg } from "@/lib/harvester/universe/backfill";
import { BENCHMARK_SYMBOL } from "@/lib/harvester/universe/snapshot";
import { trackedEarningsCache } from "@/lib/harvester/history-fs";
import { cik10, edgarGetter, normTicker, parseTickerMap, TICKER_MAP_URL } from "@/lib/harvester/edgar-earnings";
import { SecSkipError, SecThrottle } from "@/lib/harvester/sec-throttle";
import { companyFactsUrl, parseSharesOutstanding, type SharesRow } from "@/lib/harvester/shares-outstanding";

// Under the run's root: scripts/output, or scripts/output/vault with --from / --to (23b)
const vw = vaultWindowArg(process.argv);
const BARS_DIR = join(outputRoot(vw), "backfill-bars");
const OUT_DIR = join(outputRoot(vw), "backfill-shares");
const RAW_DIR = join(OUT_DIR, "raw");
const DAY = 86_400_000;

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const userAgent = process.env.SEC_USER_AGENT;
  if (!userAgent) throw new Error("SEC_USER_AGENT is not set (SEC requires a contact in the User-Agent)");
  if (!existsSync(BARS_DIR)) throw new Error(`${BARS_DIR} not found: run scripts/backfill-snapshot.ts first`);
  const years = Number(arg("--years") ?? 5);
  const refresh = process.argv.includes("--refresh");
  mkdirSync(RAW_DIR, { recursive: true });

  const now = new Date();
  const spy = parseChartBars(JSON.parse(readFileSync(join(BARS_DIR, `${BENCHMARK_SYMBOL}.json`), "utf8")), now);
  const window = vw ? backfillSessions(spy, vw.since, vw.until) : backfillSessions(spy, etParts(new Date(now.getTime() - years * 365 * DAY)).date, etParts(now).date);
  const from = window[0];
  const to = window.at(-1) ?? from;
  const keepFrom = new Date(Date.parse(`${from}T12:00:00Z`) - 2 * 365 * DAY).toISOString().slice(0, 10);
  const symbols = readdirSync(BARS_DIR)
    .filter((f) => f.endsWith(".json") && f !== `${BENCHMARK_SYMBOL}.json`)
    .map((f) => f.replace(/\.json$/, ""))
    .sort();

  const client = new SecThrottle(edgarGetter(userAgent));
  const { cache } = trackedEarningsCache(RAW_DIR, refresh, now);
  const mapName = "company_tickers.json";
  const tickerJson = cache.read(mapName) ?? (await client.json(TICKER_MAP_URL));
  cache.write(mapName, tickerJson);
  const tickerMap = parseTickerMap(tickerJson);
  console.log(`[shares] ${symbols.length} symbols, ${tickerMap.size} SEC tickers, window ${from} to ${to}`);

  const byCik = new Map<string, SharesRow[] | null>();
  const stats = { symbols: symbols.length, noCik: 0, noFacts: 0, skipped: 0, failed: 0, withRows: 0, fetched: 0 };
  let errors = 0;
  let skipStreak = 0;
  for (const [n, symbol] of symbols.entries()) {
    const cik = tickerMap.get(normTicker(symbol));
    if (!cik) {
      stats.noCik++;
      continue;
    }
    if (!byCik.has(cik)) {
      const name = `CIK${cik10(cik)}.json`;
      let rows = cache.read(name) as SharesRow[] | null;
      if (rows == null) {
        try {
          rows = parseSharesOutstanding(await client.json(companyFactsUrl(cik10(cik))));
          stats.fetched++;
          skipStreak = 0;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          // No company facts for this CIK (funds, some foreign filers): remembered as empty
          if (/edgar 404/.test(msg)) rows = [];
          else if (err instanceof SecSkipError) {
            // Still 429 / 403 / 5xx after the backoff: skip this CIK (not cached, so a rerun retries it)
            stats.skipped++;
            console.warn(`[shares] ${symbol}: skipped (${msg})`);
            byCik.set(cik, null);
            if (++skipStreak >= 10) {
              console.error("[shares] 10 skips in a row: SEC may have blocked this IP. Stopping.");
              process.exitCode = 1;
              break;
            }
            continue;
          } else {
            stats.failed++;
            if (errors++ < 5) console.warn(`[shares] ${symbol}: ${msg}`);
            byCik.set(cik, null);
            continue;
          }
        }
        cache.write(name, rows);
      }
      byCik.set(cik, rows);
    }
    const all = byCik.get(cik);
    if (all == null) continue;
    const rows = all.filter((r) => r.filed >= keepFrom && r.filed <= to);
    if (!rows.length) {
      stats.noFacts++;
      continue;
    }
    stats.withRows++;
    writeFileSync(join(OUT_DIR, `${symbol}.json`), JSON.stringify({ symbol, cik, source: "SEC EDGAR company facts dei:EntityCommonStockSharesOutstanding", from, to, builtAt: now.toISOString(), rows }));
    if ((n + 1) % 500 === 0) console.log(`[shares] ${n + 1}/${symbols.length} symbols, ${client.requests} EDGAR requests`);
  }
  console.log(
    `[shares] ${stats.withRows}/${stats.symbols} symbols with shares outstanding; ${stats.noCik} without a CIK, ${stats.noFacts} with no count filed in range, ${stats.failed} failed, ${stats.skipped} skipped after 429 / 403 retries. ${client.requests} EDGAR requests (${stats.fetched} company facts fetched, ${client.backoffs} backoffs).`,
  );
  if (stats.failed + stats.skipped > 0.05 * stats.symbols) process.exitCode = 1;
}

main().catch((err) => {
  console.error("[shares] failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
