// 23f: illiquid vs universe report (log only; docs/WORKFLOW.md 23f). Reads the live DB (read-only):
// every ValidatedTicker row since PR 1-0 (inUniverse set), its scan's signals for the source groups,
// and daily charts from Yahoo (cached in scripts/output/illiquid-bars/). Writes
// scripts/output/illiquid-vs-universe-<date>.md and -rows.csv. Nothing is written to the DB.
//
// NAS:
//   docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" \
//     -e GIT_COMMIT=$(git rev-parse --short HEAD) harvester npx tsx scripts/illiquid-report.ts
//   --refresh   refetch cached charts (do it on later looks, so recent windows mature)
import "dotenv/config";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prisma } from "@/lib/prisma";
import { fetchYahooChart } from "@/lib/harvester/yahoo-chart";
import { parseChartBars, type DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { commitId } from "@/lib/eval/commit";
import { entryIndex, forwardReturns, groupsOf, illiquidLines, sideOf, type Observation } from "@/lib/eval/illiquid-report";

const CACHE = "scripts/output/illiquid-bars";
const PACE_MS = 300;

async function main() {
  const now = new Date();
  const refresh = process.argv.includes("--refresh");
  // 23o2: --tag <t> adds -<t> to the file names (the NAS -layers re-run keeps the Dec 6 files). This report reads no sector / industry profile.
  const ti = process.argv.indexOf("--tag");
  const tag = ti >= 0 ? process.argv[ti + 1] ?? "" : "";
  if (ti >= 0 && !/^[a-z0-9-]+$/.test(tag)) throw new Error(`--tag ${tag}: lower-case letters, digits and hyphens only`);
  mkdirSync(CACHE, { recursive: true });
  const rows = await prisma.validatedTicker.findMany({
    where: { inUniverse: { not: null } },
    select: { scanId: true, symbol: true, stage: true, filterReason: true, inUniverse: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  const scanIds = [...new Set(rows.map((r) => r.scanId))];
  const sources = new Map<string, Set<string>>();
  for (let i = 0; i < scanIds.length; i += 500) {
    const sig = await prisma.signal.findMany({ where: { scanId: { in: scanIds.slice(i, i + 500) } }, select: { scanId: true, symbol: true, source: true } });
    for (const s of sig) (sources.get(`${s.scanId}|${s.symbol}`) ?? sources.set(`${s.scanId}|${s.symbol}`, new Set()).get(`${s.scanId}|${s.symbol}`)!).add(s.source);
  }
  await prisma.$disconnect();

  const period1 = Math.floor((rows[0]?.createdAt.getTime() ?? now.getTime()) / 1000) - 10 * 86_400;
  const period2 = Math.floor(now.getTime() / 1000) + 86_400;
  const barsCache = new Map<string, DailyBar[]>();
  const bars = async (symbol: string): Promise<DailyBar[]> => {
    const ysym = symbol.replace(/\./g, "-");
    if (barsCache.has(ysym)) return barsCache.get(ysym)!;
    const path = join(CACHE, `${ysym.replace(/[^A-Za-z0-9.^=-]/g, "_")}.json`);
    let json: unknown = null;
    if (existsSync(path) && !refresh) json = JSON.parse(readFileSync(path, "utf8"));
    else {
      const res = await fetchYahooChart(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ysym)}?interval=1d&period1=${period1}&period2=${period2}`);
      if (res.ok) {
        json = res.json;
        writeFileSync(path, JSON.stringify(json));
      } else if (existsSync(path)) json = JSON.parse(readFileSync(path, "utf8"));
      await new Promise((r) => setTimeout(r, PACE_MS));
    }
    const b = json ? parseChartBars(json, now) : [];
    barsCache.set(ysym, b);
    return b;
  };

  const spy = await bars("SPY");
  const skipped = { noSide: 0, noGroup: 0, noBars: 0 };
  const seen = new Set<string>();
  const obs: Observation[] = [];
  for (const r of rows) {
    const side = sideOf(r);
    if (!side) {
      skipped.noSide++;
      continue;
    }
    const groups = groupsOf(sources.get(`${r.scanId}|${r.symbol}`) ?? []);
    if (!groups.length) {
      skipped.noGroup++;
      continue;
    }
    const b = await bars(r.symbol);
    if (!b.length) {
      skipped.noBars++;
      continue;
    }
    obs.push({
      symbol: r.symbol,
      createdAt: r.createdAt.toISOString(),
      side,
      groups,
      first: !seen.has(r.symbol),
      ret: forwardReturns(b, entryIndex(b, r.createdAt)),
      spy: forwardReturns(spy, entryIndex(spy, r.createdAt)),
    });
    seen.add(r.symbol);
  }

  const date = now.toISOString().slice(0, 10);
  const base = `scripts/output/illiquid-vs-universe-${date}${tag ? `-${tag}` : ""}`;
  writeFileSync(
    `${base}.md`,
    illiquidLines(obs, { date, commit: commitId(), from: rows[0]?.createdAt.toISOString().slice(0, 10) ?? null, to: rows.at(-1)?.createdAt.toISOString().slice(0, 10) ?? null, rows: rows.length, skipped }).join("\n"),
  );
  const csv = ["symbol,created_at,side,sources,first,r5,r10,r20,spy5,spy10,spy20", ...obs.map((o) => [o.symbol, o.createdAt, o.side, o.groups.join(" "), o.first, o.ret[5], o.ret[10], o.ret[20], o.spy[5], o.spy[10], o.spy[20]].map((v) => (v == null ? "" : String(v))).join(","))];
  writeFileSync(`${base}-rows.csv`, csv.join("\n") + "\n");
  console.log(`[illiquid] ${rows.length} rows, ${obs.length} in the report (${obs.filter((o) => o.side === "illiquid").length} illiquid). Report: ${base}.md`);
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  await prisma.$disconnect();
  process.exit(1);
});
