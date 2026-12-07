/**
 * 23m: stock split events per symbol in the backfill bar cache (Yahoo chart `events=split`), so the squeeze
 * columns can put FINRA short interest and EDGAR share counts on the bars' split-adjusted basis
 * (src/lib/eval/squeeze.ts). Writes <root>/backfill-splits/<SYMBOL>.json = { symbol, from, builtAt, splits }
 * only when the fetch succeeded (an empty `splits` means "no splits"); a failed fetch leaves no file, and
 * the E8 exploration then nulls that symbol's squeeze columns instead of guessing. Reuses a file built in
 * the last 20 hours that reaches back far enough; --refresh refetches. Additive: nothing else is touched.
 *
 *   docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" \
 *     harvester npx tsx scripts/backfill-splits.ts [--years 5 | --from YYYY-MM-DD --to YYYY-MM-DD] [--refresh]
 */
import "dotenv/config";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { etParts, parseChartBars } from "@/lib/harvester/universe/bar-metrics";
import { backfillSessions, outputRoot, vaultWindowArg } from "@/lib/harvester/universe/backfill";
import { BENCHMARK_SYMBOL } from "@/lib/harvester/universe/snapshot";
import { fetchYahooChart } from "@/lib/harvester/yahoo-chart";
import { parseSplits, splitsUrl } from "@/lib/harvester/splits";

const vw = vaultWindowArg(process.argv);
const BARS_DIR = join(outputRoot(vw), "backfill-bars");
const OUT_DIR = join(outputRoot(vw), "backfill-splits");
const DAY = 86_400_000;
const PACE_MS = 300;
const FRESH_MS = 20 * 3_600_000;

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  if (!existsSync(BARS_DIR)) throw new Error(`${BARS_DIR} not found: run scripts/backfill-snapshot.ts first`);
  const years = Number(arg("--years") ?? 5);
  const refresh = process.argv.includes("--refresh");
  mkdirSync(OUT_DIR, { recursive: true });
  const now = new Date();
  const spy = parseChartBars(JSON.parse(readFileSync(join(BARS_DIR, `${BENCHMARK_SYMBOL}.json`), "utf8")), now);
  const window = vw ? backfillSessions(spy, vw.since, vw.until) : backfillSessions(spy, etParts(new Date(now.getTime() - years * 365 * DAY)).date, etParts(now).date);
  const from = window[0];
  // Two years before the window: the share counts used in its first sessions are that old
  const keepFrom = new Date(Date.parse(`${from}T12:00:00Z`) - 2 * 365 * DAY).toISOString().slice(0, 10);
  const period1 = Math.floor(Date.parse(`${keepFrom}T00:00:00Z`) / 1000);
  const period2 = Math.floor(now.getTime() / 1000) + 86_400;
  const symbols = readdirSync(BARS_DIR)
    .filter((f) => f.endsWith(".json") && f !== `${BENCHMARK_SYMBOL}.json`)
    .map((f) => f.replace(/\.json$/, ""))
    .sort();
  console.log(`[splits] ${symbols.length} symbols, splits since ${keepFrom}`);

  const stats = { reused: 0, fetched: 0, withSplits: 0, failed: 0 };
  for (const [n, symbol] of symbols.entries()) {
    const path = join(OUT_DIR, `${symbol}.json`);
    if (existsSync(path) && !refresh) {
      const old = JSON.parse(readFileSync(path, "utf8")) as { from?: string; builtAt?: string };
      if (old.from != null && old.from <= keepFrom && old.builtAt && now.getTime() - Date.parse(old.builtAt) < FRESH_MS) {
        stats.reused++;
        continue;
      }
    }
    await new Promise((r) => setTimeout(r, PACE_MS));
    const res = await fetchYahooChart(splitsUrl(symbol, period1, period2));
    if (!res.ok) {
      stats.failed++;
      if (stats.failed <= 5) console.warn(`[splits] ${symbol}: chart failed (status ${res.status ?? "network"}); no file, the squeeze columns stay null`);
      continue;
    }
    const splits = parseSplits(res.json);
    if (splits.length) stats.withSplits++;
    stats.fetched++;
    writeFileSync(path, JSON.stringify({ symbol, from: keepFrom, builtAt: now.toISOString(), splits }));
    if ((n + 1) % 500 === 0) console.log(`[splits] ${n + 1}/${symbols.length} symbols`);
  }
  console.log(`[splits] ${stats.fetched} fetched (${stats.withSplits} with splits), ${stats.reused} reused, ${stats.failed} failed (their squeeze columns stay null).`);
  if (stats.failed > 0.05 * symbols.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error("[splits] failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
