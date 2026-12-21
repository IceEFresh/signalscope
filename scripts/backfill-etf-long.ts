// 23aj: the long-history bars E18's HTF MA score needs (monthly SMA50 = 50 completed months). Fetches SPY and the sector
// SPDRs only (about 12 ETFs, not the stock universe, and not the shared ETF cache) from 2010-01-01 into
// scripts/output/backfill-etf-bars-long/. E18 reads that directory when a file is there and falls back to the 5-year
// cache otherwise (reporting the sessions that used the 10/20 fallback). Additive: nothing else reads these files.
// A cached file that already starts by 2010-01 is kept; --refresh refetches. A failed fetch keeps the old file.
//   docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" harvester npx tsx scripts/backfill-etf-long.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fetchYahooChart } from "@/lib/harvester/yahoo-chart";
import { chartCoversWindow } from "@/lib/harvester/universe/backfill";
import { BENCHMARK_SYMBOL } from "@/lib/harvester/universe/snapshot";
import { SECTOR_ETFS } from "@/lib/harvester/universe/sector-rotation";

export const LONG_ETF_DIR = "scripts/output/backfill-etf-bars-long";
export const LONG_ETF_FROM = "2010-01-01";

async function main() {
  const period1 = Math.floor(Date.parse(`${LONG_ETF_FROM}T00:00:00Z`) / 1000);
  const period2 = Math.floor(Date.now() / 1000);
  const refresh = process.argv.includes("--refresh");
  mkdirSync(LONG_ETF_DIR, { recursive: true });
  const etfs = [...new Set([BENCHMARK_SYMBOL, ...Object.values(SECTOR_ETFS)])].sort();
  let fetched = 0;
  let failed = 0;
  for (const etf of etfs) {
    const file = join(LONG_ETF_DIR, `${etf}.json`);
    if (!refresh && existsSync(file) && chartCoversWindow(JSON.parse(readFileSync(file, "utf8")), period1)) continue;
    const res = await fetchYahooChart(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(etf)}?interval=1d&period1=${period1}&period2=${period2}`);
    if (!res.ok) {
      failed++;
      console.warn(`[etf-long] ${etf}: chart failed (status ${res.status ?? "network"}); ${existsSync(file) ? "keeping the cached file" : "E18 uses the 5-year cache for it"}`);
      continue;
    }
    writeFileSync(file, JSON.stringify(res.json));
    fetched++;
    await new Promise((r) => setTimeout(r, 300));
  }
  console.log(`[etf-long] ${etfs.length} ETFs from ${LONG_ETF_FROM}: ${fetched} fetched, ${failed} failed, in ${LONG_ETF_DIR}`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
