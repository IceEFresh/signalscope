/**
 * 23o: Yahoo sector / industry for research-universe symbols the live universe doesn't cover (the 23e
 * directory stocks). Cached at scripts/output/backfill-profiles.json, additive: an entry, once written,
 * is kept. Used for group membership, coverage and the 23o log columns, and (23o2, Chris 2026-12-07) for the
 * P3-0k sector / industry layers in research runs (`simulate-aligned`): live universe first, the cache for
 * the rest. The live harvest and forward tests F1 / F2 never read it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { UniverseProfiles } from "./store";

export const PROFILE_CACHE_FILE = "backfill-profiles.json";

export interface ProfileCacheFile {
  builtAt: string;
  profiles: UniverseProfiles;
  /** Symbols Yahoo returned no sector or industry for (not refetched unless asked). */
  empty: string[];
}

export function loadProfileCache(root: string): ProfileCacheFile | null {
  const p = join(root, PROFILE_CACHE_FILE);
  if (!existsSync(p)) return null;
  const f = JSON.parse(readFileSync(p, "utf8")) as Partial<ProfileCacheFile>;
  return { builtAt: f.builtAt ?? "", profiles: f.profiles ?? {}, empty: f.empty ?? [] };
}

/** Symbols with no profile in `have` (and, unless `retryEmpty`, not already known to be empty). */
export function missingProfiles(symbols: Iterable<string>, have: UniverseProfiles, cache: ProfileCacheFile | null, retryEmpty = false): string[] {
  const empty = new Set(retryEmpty ? [] : cache?.empty ?? []);
  return [...symbols].filter((s) => !have[s] && !cache?.profiles[s] && !empty.has(s)).sort();
}

/** The cache after a fetch: existing entries kept, new ones added; `tried` symbols without a profile join `empty`. */
export function mergeProfileCache(cache: ProfileCacheFile | null, fetched: ReadonlyMap<string, { sector: string | null; industry: string | null }>, tried: readonly string[], builtAt: string): ProfileCacheFile {
  const profiles: UniverseProfiles = { ...(cache?.profiles ?? {}) };
  for (const [s, p] of fetched) if (!profiles[s]) profiles[s] = { sector: p.sector, industry: p.industry };
  const empty = new Set(cache?.empty ?? []);
  for (const s of tried) {
    if (profiles[s]) empty.delete(s);
    else empty.add(s);
  }
  return { builtAt, profiles, empty: [...empty].sort() };
}

/** Group profiles: the live universe's where present, the cache for the rest. */
export function groupProfiles(live: UniverseProfiles, cache: ProfileCacheFile | null): UniverseProfiles {
  return { ...(cache?.profiles ?? {}), ...live };
}

/** 23o2: where the P3-0k layers take each symbol's sector / industry from in a research run. */
export type LayerBasis = "live" | "live+cache";

/**
 * 23o2: the profiles the P3-0k layers read. `live+cache` (the research default) is the group profiles
 * (live universe first, then the cache); `live` keeps the pre-23o2 basis (live universe only).
 */
export function layerProfiles(live: UniverseProfiles, cache: ProfileCacheFile | null, basis: LayerBasis): UniverseProfiles {
  return basis === "live" ? live : groupProfiles(live, cache);
}

/** 23o2: how many of the run's symbols got their layer profile from the live universe, from the cache, or from neither. */
export function layerCoverage(symbols: readonly string[], live: UniverseProfiles, layer: UniverseProfiles): { live: number; cache: number; none: number } {
  const out = { live: 0, cache: 0, none: 0 };
  for (const s of symbols) {
    if (live[s]) out.live++;
    else if (layer[s]) out.cache++;
    else out.none++;
  }
  return out;
}

/** 23o2: the report-header line for the layer basis and its coverage. */
export function layerLine(basis: LayerBasis, cov: { live: number; cache: number; none: number }, cachePresent: boolean): string {
  const src = basis === "live" ? "live universe only (--live-layers)" : cachePresent ? "live universe, then the research profile cache (23o2)" : `live universe only: no ${PROFILE_CACHE_FILE} (run backfill-research-profiles)`;
  return `Sector / industry layers: ${src}; ${cov.live} symbols from the live universe, ${cov.cache} from the cache, ${cov.none} with neither (those layers count as not aligned).`;
}

/** Where backfill-research-profiles.ts writes the cache (the 5-year output root). */
export const PROFILE_CACHE_ROOT = "scripts/output";

export interface ResearchLayers {
  basis: LayerBasis;
  cachePresent: boolean;
  /** The profiles the P3-0k layers read (sector / industry → ETF). */
  profiles: UniverseProfiles;
  /** The coverage line for this run's symbols. */
  line(symbols: readonly string[]): string;
}

/**
 * 23o2: the research-run layer profiles. Every research simulator (simulate-aligned and its explorations,
 * simulate-funnel, simulate-stp) calls this with the live universe's profiles; `liveOnly` (--live-layers)
 * keeps the pre-23o2 lookup. Never used by the live harvest (alignLayersFor / liveContextFor /
 * tickerSectorFeatures take the live profiles only) or by forward tests F1 / F2.
 */
export function researchLayers(live: UniverseProfiles, liveOnly: boolean, root: string = PROFILE_CACHE_ROOT, cache: ProfileCacheFile | null | undefined = undefined): ResearchLayers {
  const basis: LayerBasis = liveOnly ? "live" : "live+cache";
  const c = basis === "live" ? null : cache !== undefined ? cache : loadProfileCache(root);
  const profiles = layerProfiles(live, c, basis);
  return { basis, cachePresent: c != null, profiles, line: (symbols) => layerLine(basis, layerCoverage(symbols, live, profiles), c != null) };
}
