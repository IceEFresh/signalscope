// 23o: Yahoo sector / industry (assetProfile) for the 23e research-universe symbols the live universe
// has no profile for, cached in <root>/backfill-profiles.json (additive: existing entries are kept).
// simulate-aligned uses it for the 23o group membership, the coverage report and the group columns only;
// the P3-0k layers keep the live universe's profiles, so no population changes. No DB rows written.
//
//   docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" \
//     harvester npx tsx scripts/backfill-research-profiles.ts [--retry-empty] [--limit N]
// 23v: --from / --to (the vault window) reads the vault's research universe (scripts/output/vault) and adds its
// symbols to the same cache in scripts/output. A profile is today's Yahoo sector / industry, not vault price data,
// and the vault run reads the layer profiles exactly as the 5-year run does (live universe, then this cache).
import "dotenv/config";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prisma } from "@/lib/prisma";
import { fetchAssetProfile, fetchProfilesWith, logProfileStats } from "@/lib/harvester/fundamentals";
import { loadUniverse, loadUniverseProfiles, type UniverseProfiles } from "@/lib/harvester/universe/store";
import { loadResearchUniverse } from "@/lib/harvester/universe/research-universe";
import { outputRoot, vaultWindowArg } from "@/lib/harvester/universe/backfill";
import { loadProfileCache, mergeProfileCache, missingProfiles, PROFILE_CACHE_FILE } from "@/lib/harvester/universe/profile-cache";

const ROOT = "scripts/output";
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const uRoot = outputRoot(vaultWindowArg(process.argv));
  const research = loadResearchUniverse(uRoot);
  if (!research) throw new Error(`${uRoot}/research-universe.json not found: run scripts/research-universe.ts first`);
  let live: UniverseProfiles = {};
  try {
    const u = await loadUniverse();
    if (u) live = await loadUniverseProfiles(u.id);
  } catch (err) {
    console.warn(`[profiles] no live universe profiles (${err instanceof Error ? err.message : err}); fetching every research symbol`);
  }
  const cache = loadProfileCache(ROOT);
  let missing = missingProfiles(research.symbols, live, cache, process.argv.includes("--retry-empty"));
  const limit = arg("--limit") ? Number(arg("--limit")) : undefined;
  if (limit) missing = missing.slice(0, limit);
  const fromLive = [...research.symbols].filter((s) => live[s]).length;
  console.log(`[profiles] research symbols ${research.symbols.size}: ${fromLive} from the live universe, ${Object.keys(cache?.profiles ?? {}).length} cached, ${cache?.empty.length ?? 0} known empty, ${missing.length} to fetch`);
  const r = missing.length ? await fetchProfilesWith(missing, fetchAssetProfile) : { profiles: new Map(), stats: { total: 0, fetched: 0, empty: 0, failed: 0, errors: [] } };
  if (missing.length) logProfileStats(r.stats);
  // A failed fetch isn't recorded as empty, so the next run retries it. Only a sample of the errors is
  // kept, so when some failures aren't named, only the symbols that came back are recorded.
  const failed = new Set(r.stats.errors.map((e: string) => e.split(":")[0]));
  const allNamed = r.stats.failed <= r.stats.errors.length;
  const tried = missing.filter((s) => r.profiles.has(s) || (allNamed && !failed.has(s)));
  const next = mergeProfileCache(cache, r.profiles, tried, new Date().toISOString());
  if (!existsSync(ROOT)) mkdirSync(ROOT, { recursive: true });
  writeFileSync(join(ROOT, PROFILE_CACHE_FILE), JSON.stringify(next));
  const covered = [...research.symbols].filter((s) => live[s] || next.profiles[s]).length;
  console.log(`[profiles] ${PROFILE_CACHE_FILE}: ${Object.keys(next.profiles).length} cached, ${next.empty.length} empty; research symbols with a profile: ${covered}/${research.symbols.size}`);
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await prisma.$disconnect();
    process.exit(1);
  });
