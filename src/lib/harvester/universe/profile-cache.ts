/**
 * 23o: Yahoo sector / industry for research-universe symbols the live universe doesn't cover (the 23e
 * directory stocks). Cached at scripts/output/backfill-profiles.json, additive: an entry, once written,
 * is kept. Used only for group membership, coverage and the 23o log columns; the P3-0k layers keep the
 * live universe's profiles, so no population or size changes.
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
