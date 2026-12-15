import { prisma, createDevPrismaClient } from "@/lib/prisma";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import type { AggregatedSymbol, IngestBarMetrics, IngestStp, NoveltyContext, PndAiResult, RawSignal, SignalType, WatchCheck } from "./types";
import { fetchRedditSignals } from "./sources/reddit";
import { resetSourceStatuses, sourceStatuses, sourceStatusLine } from "./source-status";
import { fetchStockTwitsSignals } from "./sources/stocktwits";
import { fetchSecInsiderSignals } from "./sources/sec-insider";
import { fetchOptionsFlowSignals, optionsFlowSymbols } from "./sources/options-flow";
import { fetchVolumeSpikeSignals } from "./sources/volume-spike";
import { fetchTwitterSignals } from "./sources/twitter";
import { congressTxKey, fetchCongressSignals } from "./sources/congress";
import type { HouseFeed } from "./house-ptr";
import { fetchPolymarketSignals } from "./sources/polymarket";
import { SCAN_SYMBOLS } from "./sources/ticker-utils";
import { scoreSymbolBatch, scoreSymbolBatchShadow, defaultScore, type ShadowScore } from "./scoring";
import { checkPndFlags, aiPndAssessment, INFORMATIONAL_FLAGS, PND_THRESHOLD } from "./pnd-filter";
import { fetchFundamentals } from "./fundamentals";
import { assessScanRegime } from "./regime-filter";

import { computeOpportunityScore } from "./opportunity-score";
import { computeEarningsFeatures } from "./earnings-features";
import { annotateInsiderClasses, insiderClassFeatures } from "./insider-class";
import { featureCoverageLine } from "@/lib/health/harvest-health";
import { redditPostTypeFeatures } from "./reddit-post-type";
import { politicianFeatures } from "./politician-features";
import { tickerSectorFeatures, unmappedIndustries, type SectorRotation } from "./universe/sector-rotation";
import { applyWatchChecks, loadUniverse, recordWatchEntries, type LoadedUniverse } from "./universe/store";
import { resetCostTracker, getTotalCost } from "@/lib/ai";

const SOURCE_WEIGHTS: Record<string, number> = {
  SEC_INSIDER: 3,
  OPTIONS_FLOW: 2.5,
  VOLUME_SPIKE: 2.5,
  CONGRESS: 2.5,
  POLYMARKET: 2.0,
  // PR 1-0: a watched informed buy whose ticker just entered the universe. Weighted like the
  // other filing-based sources so a lone GRADUATION signal becomes a scored candidate.
  GRADUATION: 2.5,
  TWITTER: 1.2,
  SEC_FILING: 1,
  REDDIT: 1,
  STOCKTWITS: 1,
};

// Flair-based velocity weight — ordered array, first substring match wins on lowercased flair
const FLAIR_WEIGHTS: Array<{ match: string[]; weight: number }> = [
  { match: ["dd", "due diligence", "research", "fundamentals"],          weight: 1.5 },
  { match: ["news", "catalyst", "breaking", "earnings"],                 weight: 1.4 },
  { match: ["technical analysis", " ta", "chart"],                       weight: 1.2 },
  { match: ["yolo", "bet"],                                              weight: 0.8 },
  { match: ["gain", "loss", "position"],                                 weight: 0.6 },
  { match: ["meme", "shitpost", "humor", "satire"],                      weight: 0.5 },
  { match: ["daily", "weekly", "megathread", "weekend"],                 weight: 0.4 },
];

export function resolveFlairWeight(flair: string | undefined): number {
  if (!flair) return 1.0;
  const lower = flair.toLowerCase();
  for (const { match, weight } of FLAIR_WEIGHTS) {
    if (match.some((m) => lower.includes(m))) return weight;
  }
  return 1.0;
}

export function aggregateSignals(signals: RawSignal[]): AggregatedSymbol[] {
  const bySymbol = new Map<string, RawSignal[]>();

  for (const signal of signals) {
    const existing = bySymbol.get(signal.symbol) || [];
    existing.push(signal);
    bySymbol.set(signal.symbol, existing);
  }

  return [...bySymbol.entries()]
    .map(([symbol, sigs]) => {
      const uniqueSources = [...new Set(sigs.map((s) => s.source))];
      return {
        symbol,
        signals: sigs,
        sourceCount: uniqueSources.length,
        weightedSourceScore: uniqueSources.reduce(
          (sum, src) => sum + (SOURCE_WEIGHTS[src] || 1),
          0
        ),
        subredditCount: new Set(
          sigs.filter((s) => s.source === "REDDIT" && s.subreddit).map((s) => s.subreddit)
        ).size,
        totalUpvotes: sigs.reduce((sum, s) => sum + (s.upvotes || 0), 0),
        totalComments: sigs.reduce((sum, s) => sum + (s.commentCount || 0), 0),
        avgVelocity: (() => {
          const socialSigs = sigs.filter((s) => s.postAge != null && s.sortType);
          if (socialSigs.length === 0) return 0;
          const velocitySum = socialSigs.reduce((sum, s) => {
            let base: number;
            if (s.sortType === "rising") base = 3;
            else if (s.sortType === "hot") base = 2;
            else if (s.sortType === "trending") base = 1.5;
            else if (s.sortType === "comment") base = 1.5;
            else if (s.postAge! < 3) base = 2;
            else if (s.postAge! < 12) base = 1;
            else base = 0.5;
            return sum + base * resolveFlairWeight(s.flair);
          }, 0);
          return velocitySum / socialSigs.length;
        })(),
        momentum: sigs.reduce(
          (m, s) => {
            if (s.postAge != null && s.sortType) {
              if (s.sortType === "rising" || s.sortType === "hot") m.risingCount++;
              else if (s.sortType === "trending") m.recentCount++;
              else if (s.sortType === "comment") m.commentDerivedCount++;
              else if (s.postAge < 3) m.freshCount++;
              else if (s.postAge < 12) m.recentCount++;
              else m.staleCount++;
            }
            return m;
          },
          { risingCount: 0, freshCount: 0, recentCount: 0, commentDerivedCount: 0, staleCount: 0 }
        ),
        medianSignalAgeHrs: (() => {
          const ages = sigs
            .filter((s) => s.postAge != null)
            .map((s) => s.postAge!);
          if (ages.length === 0) return null;
          ages.sort((a, b) => a - b);
          const mid = Math.floor(ages.length / 2);
          return ages.length % 2 === 0
            ? (ages[mid - 1] + ages[mid]) / 2
            : ages[mid];
        })(),
        netPremium: sigs.find((s) => s.source === "OPTIONS_FLOW" && s.netPremium != null)?.netPremium,
        callPremiumRatio: sigs.find((s) => s.source === "OPTIONS_FLOW" && s.callPremiumRatio != null)?.callPremiumRatio,
      };
    })
    .sort((a, b) => b.sourceCount - a.sourceCount || b.signals.length - a.signals.length);
}

async function lookupNovelty(
  symbols: string[],
  currentScanId: string
): Promise<Map<string, NoveltyContext>> {
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const priorTickers = await prisma.validatedTicker.findMany({
    where: {
      symbol: { in: symbols },
      createdAt: { gte: thirtyDaysAgo },
      scanId: { not: currentScanId },
    },
    select: { symbol: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  const grouped = new Map<string, Date[]>();
  for (const t of priorTickers) {
    const dates = grouped.get(t.symbol) || [];
    dates.push(t.createdAt);
    grouped.set(t.symbol, dates);
  }

  const now = new Date();
  const noveltyMap = new Map<string, NoveltyContext>();

  for (const symbol of symbols) {
    const dates = grouped.get(symbol);
    if (!dates || dates.length === 0) {
      noveltyMap.set(symbol, {
        firstSeenAt: null,
        daysSinceFirstSeen: null,
        priorAppearances: 0,
        isNovel: true,
      });
    } else {
      const firstSeen = dates[0];
      const daysSince = Math.floor(
        (now.getTime() - firstSeen.getTime()) / (1000 * 60 * 60 * 24)
      );
      noveltyMap.set(symbol, {
        firstSeenAt: firstSeen,
        daysSinceFirstSeen: daysSince,
        priorAppearances: dates.length,
        isNovel: false,
      });
    }
  }

  return noveltyMap;
}

function parsePctFrom52wkLow(
  price: number | null | undefined,
  wk52Lo: number | null | undefined,
  fiftyTwoWeekRange?: string,
): number | undefined {
  if (!price) return undefined;
  if (wk52Lo != null && wk52Lo > 0) return (price - wk52Lo) / wk52Lo;
  if (fiftyTwoWeekRange) {
    const match = fiftyTwoWeekRange.match(/^([\d.]+)\s*-\s*[\d.]+$/);
    if (match) {
      const low = parseFloat(match[1]);
      if (low > 0) return (price - low) / low;
    }
  }
  return undefined;
}

export function determineStage(
  aiScore: number,
  sourceCount: number,
  weightedSourceScore: number,
  avgVelocity: number,
  pndFlagged: boolean,
  hasNonSocialSource: boolean,
  novelty?: NoveltyContext,
  subredditCount?: number,
  pctFrom52wkLow?: number,
  wk52Lo?: number,
  isAmexPenny?: boolean,
  isNasdaqSmallPenny?: boolean,
  medianSignalAgeHrs?: number | null,
  marketCap?: number | null,
  shortFloat?: number | null,
  wk52HighRatio?: number | null,
  totalUpvotes?: number,
  totalComments?: number,
  price?: number | null,
): "EARLY" | "FORMING" | "CONFIRMED" | "FILTERED" {
  if (pndFlagged) return "FILTERED";

  // Sub-dime 52wk floor = zombie/shell stock: cap at EARLY unless a hard catalyst exists
  if (wk52Lo != null && wk52Lo < 0.09 && !hasNonSocialSource) return "EARLY";

  // Price floor: sub-$0.12 without catalyst is noise (ML: price is #1 feature, 1d threshold $0.12)
  if (price != null && price < 0.12 && !hasNonSocialSource) return "EARLY";

  // Market cap floor: sub-$12M without a catalyst source is noise (ML: log_market_cap > 16.3 ≈ $12M for 3d returns)
  if (marketCap != null && marketCap < 12_000_000 && !hasNonSocialSource) return "EARLY";

  // Social-only FORMING price floor: sub-$0.20 without catalyst or exchange penny has poor 3d returns (ML: 3d threshold $0.20)
  const isExchangePenny = isAmexPenny || isNasdaqSmallPenny;
  if (!hasNonSocialSource && !isExchangePenny && price != null && price < 0.20) return "EARLY";

  // Stale repeater gate: priorAppearances is the #2 most predictive ML feature (negative direction).
  // Tickers appearing 6+ times without a catalyst source are played out — cap at EARLY.
  if (novelty && novelty.priorAppearances >= 6 && !hasNonSocialSource) return "EARLY";

  const effectiveScore = novelty?.isNovel ? aiScore + 5 : aiScore;

  // Comment-heavy penalty: high comments with low upvote/comment ratio = peak hype (ML: comments negatively predict 7d returns)
  const isCommentHeavy = (totalComments ?? 0) > 150 && (totalUpvotes ?? 0) / (totalComments ?? 1) < 2;
  // Conviction boost: high upvotes with high ratio = strong conviction (ML: upvotes positively predict returns)
  const hasConviction = (totalUpvotes ?? 0) > 200 && (totalUpvotes ?? 0) / (totalComments ?? 1) > 5;

  if (hasNonSocialSource && effectiveScore >= 70 && sourceCount >= 3) return "CONFIRMED";
  if (hasNonSocialSource && effectiveScore >= 65 && weightedSourceScore >= 4) return "CONFIRMED";
  if (hasNonSocialSource && effectiveScore >= 65 && sourceCount >= 2 && avgVelocity >= 2.0) return "CONFIRMED";

  // Short squeeze CONFIRMED: high short float on NasdaqCM/AMEX penny near 52wk low (ML top-5 for 7d)
  if ((isNasdaqSmallPenny || isAmexPenny) &&
      shortFloat != null && shortFloat >= 0.15 &&
      pctFrom52wkLow != null && pctFrom52wkLow < 0.98 &&
      effectiveScore >= 45 && avgVelocity >= 1.5) {
    return "CONFIRMED";
  }

  // Short squeeze FORMING: moderate short interest on NasdaqCM/AMEX penny (ML: shortFloat +0.002 SHAP at 7.4%+)
  if ((isNasdaqSmallPenny || isAmexPenny) &&
      shortFloat != null && shortFloat >= 0.075 &&
      effectiveScore >= 45 && avgVelocity >= 2.0) {
    return "FORMING";
  }

  // Reddit CONFIRMED: cross-community consensus is structural multi-source corroboration
  // Require signals to be fresh (median age < 6h) — stale consensus means the move already happened
  // ML shows breadth (distinct_subreddits) matters more than speed — velocity relaxed from 2.5 to 2.0
  // Comment-heavy signals block CONFIRMED — peak hype predicts worse 7d returns (ML SHAP -0.004)
  // Price floor: social-only CONFIRMED needs price >= $0.52 for 7d follow-through (ML: 7d threshold)
  const signalsFresh = medianSignalAgeHrs == null || medianSignalAgeHrs < 6;
  if (!hasNonSocialSource && !isCommentHeavy && (subredditCount ?? 0) >= 3 && effectiveScore >= 48 && avgVelocity >= 2.0 && signalsFresh && (price == null || price >= 0.52)) {
    return "CONFIRMED";
  }

  // NYSE American micro-cap recovering from 52wk floor (but not sub-dime garbage)
  if (isAmexPenny && wk52Lo != null && wk52Lo >= 0.09 && wk52Lo < 1.0 &&
      pctFrom52wkLow != null && pctFrom52wkLow >= 0.007 &&
      effectiveScore >= 48 && avgVelocity >= 2.0) {
    return "CONFIRMED";
  }

  // NasdaqCM/NasdaqGM penny: same breakout pattern, higher score bar (ML: NasdaqCM underperforms AMEX, SHAP -0.002 vs +0.001)
  if (isNasdaqSmallPenny && wk52Lo != null && wk52Lo >= 0.09 && wk52Lo < 1.0 &&
      pctFrom52wkLow != null && pctFrom52wkLow >= 0.007 &&
      effectiveScore >= 52 && avgVelocity >= 2.0) {
    return "CONFIRMED";
  }

  // Recovery play CONFIRMED: beaten-down stock with high 52wk high ratio (ML: pctFrom52wkLow +0.001, wk52HighRatio -0.001)
  if (pctFrom52wkLow != null && pctFrom52wkLow < 0.30 &&
      wk52HighRatio != null && wk52HighRatio > 3.0 &&
      effectiveScore >= 55 && sourceCount >= 2) {
    return "CONFIRMED";
  }

  // Conviction boost: treat high upvote-to-comment ratio as +3 effective score for FORMING thresholds
  const formingEffective = hasConviction ? effectiveScore + 3 : effectiveScore;

  if (formingEffective >= 50 && sourceCount >= 2) return "FORMING";

  const formingVelocityThreshold =
    pctFrom52wkLow != null && pctFrom52wkLow >= 0.007 && wk52Lo != null && wk52Lo >= 0.09 && wk52Lo < 1.0 ? 37 :
    pctFrom52wkLow != null && pctFrom52wkLow >= 0.007 ? 40 : 45;
  if (formingEffective >= formingVelocityThreshold && avgVelocity >= 2.0) return "FORMING";

  // Novel tickers with decent score and multi-source get promoted
  if (novelty?.isNovel && aiScore >= 40 && sourceCount >= 2) return "FORMING";

  if (isAmexPenny && wk52Lo != null && wk52Lo >= 0.09 &&
      pctFrom52wkLow != null && pctFrom52wkLow >= 0.007 &&
      formingEffective >= 40 && avgVelocity >= 1.5) return "FORMING";

  if (isNasdaqSmallPenny && wk52Lo != null && wk52Lo >= 0.09 &&
      pctFrom52wkLow != null && pctFrom52wkLow >= 0.007 &&
      formingEffective >= 44 && avgVelocity >= 1.5) return "FORMING";

  if ((subredditCount ?? 0) >= 3 && formingEffective >= 40 && avgVelocity >= 1.5) return "FORMING";

  return "EARLY";
}

function classifySignalType(agg: AggregatedSymbol): SignalType {
  const sources = new Set(agg.signals.map((s) => s.source));
  const hasReddit = sources.has("REDDIT");
  const hasStockTwits = sources.has("STOCKTWITS");
  const hasTwitter = sources.has("TWITTER");
  const hasInsider = sources.has("SEC_INSIDER");
  const hasOptions = sources.has("OPTIONS_FLOW");
  const hasVolume = sources.has("VOLUME_SPIKE");
  const hasCongress = sources.has("CONGRESS");
  const hasPolymarket = sources.has("POLYMARKET");
  const hasGraduation = sources.has("GRADUATION");

  // Multi-source: social (Reddit/StockTwits/Twitter) + at least one of insider/options/volume/congress/polymarket
  if ((hasReddit || hasStockTwits || hasTwitter) && (hasInsider || hasOptions || hasVolume || hasCongress || hasPolymarket) && sources.size >= 3) {
    return "multi_source";
  }

  // Graduation: a watched informed buy on a ticker that just entered the universe (PR 1-0)
  if (hasGraduation && !hasInsider && !hasCongress) {
    return "graduation";
  }

  // Insider buy: has SEC insider signal (Form 4 open market purchase)
  if (hasInsider) {
    return "insider_buy";
  }

  // Congress buy: congressional STOCK Act disclosure
  if (hasCongress) {
    return "congress_buy";
  }

  // Options flow: unusual call sweep/volume
  if (hasOptions) {
    return "options_flow";
  }

  // Polymarket activity: prediction market volume spike
  if (hasPolymarket) {
    return "polymarket_activity";
  }

  // Twitter velocity: Twitter-only signals
  if (hasTwitter && !hasReddit && !hasStockTwits) {
    return "twitter_velocity";
  }

  // StockTwits velocity: StockTwits-only signals
  if (hasStockTwits && !hasReddit && !hasTwitter) {
    return "twitter_velocity"; // closest existing type
  }

  // Reddit velocity: Reddit-only but with strong velocity
  return "reddit_velocity";
}

async function mirrorToDevDb(
  devPrisma: PrismaClient | null,
  label: string,
  fn: (client: PrismaClient) => Promise<void>
) {
  if (!devPrisma) return;
  try {
    await fn(devPrisma);
  } catch (err) {
    console.warn(`[dev-db] Failed to mirror ${label}:`, err instanceof Error ? err.message : err);
  }
}

/**
 * Fetch raw signals from all sources in parallel (network-bound, needs local IP).
 * No DB access, no AI calls.
 */
export async function fetchSignals(
  { scanSymbols = SCAN_SYMBOLS, house }: { scanSymbols?: readonly string[]; /** 23af: the harvest's shared House Clerk feed */ house?: HouseFeed } = {},
): Promise<RawSignal[]> {
  console.log(`Fetching signals from all sources (volume/options universe: ${scanSymbols.length} symbols)...`);
  const sourceNames = ["reddit", "stocktwits", "secInsider", "optionsFlow", "volumeSpike", "twitter", "congress", "polymarket"] as const;
  resetSourceStatuses();
  const sourceResults = await Promise.allSettled([
    fetchRedditSignals(),
    fetchStockTwitsSignals(),
    fetchSecInsiderSignals(),
    fetchOptionsFlowSignals(optionsFlowSymbols(scanSymbols)),
    fetchVolumeSpikeSignals(scanSymbols),
    fetchTwitterSignals(),
    fetchCongressSignals({ house }),
    fetchPolymarketSignals(),
  ]);

  sourceResults.forEach((r, i) => {
    if (r.status === "rejected") {
      console.error(`[harvest] Source "${sourceNames[i]}" threw an unexpected error:`, r.reason);
    }
  });
  // PLAN.md 1e: one line per run with every source's count, so a source that silently
  // returns nothing (blocked, rate-limited, page changed) is visible in the harvest log.
  const health = summarizeSourceHealth(sourceNames, sourceResults);
  if (health.empty.length > 0 || health.failed.length > 0) console.warn(health.line);
  else console.log(health.line);
  // 23w: why a social source returned nothing
  const social = sourceStatusLine(sourceStatuses());
  if (social.warn) console.warn(social.line);
  else console.log(social.line);

  const allSignals: RawSignal[] = sourceResults.flatMap((r) =>
    r.status === "fulfilled" ? r.value : []
  );

  // Phase 2: Search Polymarket for symbols discovered by other sources but not in SCAN_SYMBOLS
  // (phase 1 still searches the static list, so this comparison stays on it too)
  const scanSymbolSet = new Set(SCAN_SYMBOLS);
  const extraSymbols = [...new Set(allSignals.map((s) => s.symbol))].filter(
    (s) => !scanSymbolSet.has(s)
  );

  if (extraSymbols.length > 0) {
    console.log(`Polymarket phase 2: searching ${extraSymbols.length} extra symbols...`);
    try {
      const extraSignals = await fetchPolymarketSignals(extraSymbols);
      allSignals.push(...extraSignals);
    } catch (err) {
      console.error("[harvest] Polymarket phase 2 failed:", err);
    }
  }

  // PLAN.md 2a: routine/opportunistic class on insider buys (log only; needs SEC_USER_AGENT)
  try {
    await annotateInsiderClasses(allSignals);
  } catch (err) {
    console.warn("[insider-class] failed:", err instanceof Error ? err.message : err);
  }

  console.log(`Total raw signals: ${allSignals.length}`);
  return allSignals;
}

/** Per-source signal counts for one run; sources that threw or returned nothing are listed. */
export function summarizeSourceHealth(
  names: readonly string[],
  results: readonly PromiseSettledResult<readonly unknown[]>[],
): { line: string; empty: string[]; failed: string[] } {
  const empty: string[] = [];
  const failed: string[] = [];
  const parts = names.map((name, i) => {
    const r = results[i];
    if (!r || r.status === "rejected") {
      failed.push(name);
      return `${name}=ERROR`;
    }
    if (r.value.length === 0) empty.push(name);
    return `${name}=${r.value.length}`;
  });
  const flags = [failed.length ? `failed: ${failed.join(",")}` : "", empty.length ? `empty: ${empty.join(",")}` : ""]
    .filter(Boolean)
    .join("; ");
  return { line: `[sources] ${parts.join(" ")}${flags ? ` (${flags})` : ""}`, empty, failed };
}

/** Transaction keys of CONGRESS signal URLs: Capitol `txId` values, and (23af) House `house:<doc>:<row>`. */
export function extractTxIdsFromUrls(urls: string[]): Set<string> {
  const txIds = new Set<string>();
  for (const url of urls) {
    const key = congressTxKey(url);
    if (key) txIds.add(key);
  }
  return txIds;
}

/** Remove CONGRESS signals whose txId is already in seenTxIds. Non-CONGRESS signals pass through. */
export function deduplicateCongressSignals(signals: RawSignal[], seenTxIds: Set<string>): RawSignal[] {
  if (seenTxIds.size === 0) return signals;

  const beforeCount = signals.length;
  const filtered = signals.filter((s) => {
    if (s.source !== "CONGRESS" || !s.url) return true;
    const key = congressTxKey(s.url);
    return !key || !seenTxIds.has(key);
  });

  const deduped = beforeCount - filtered.length;
  if (deduped > 0) {
    console.log(`Congress dedup: removed ${deduped} already-seen transaction(s)`);
  }
  return filtered;
}

/** Extra harvester data that rides along with the signals (PR 1-0). */
export interface ProcessContext {
  /** Universe the harvester scanned with; null = fell back to SCAN_SYMBOLS, use the latest stored one. */
  universeId?: string | null;
  barMetrics?: Record<string, IngestBarMetrics>;
  /** PLAN.md 1a bar features, stored as-is in ValidatedTicker.features. Never read by scoring. */
  barFeatures?: Record<string, Record<string, number | boolean | string | null>>;
  /** PLAN.md 1g STP states per scanned symbol, stored in StpSignal. Never read by scoring. */
  stp?: Record<string, IngestStp>;
  /** PLAN.md 1c market regime fields, stored on Scan.regimeFeatures. Never read by scoring. */
  regime?: Record<string, number | boolean | string | null>;
  /** P3-0f macro context, stored on Scan.regimeFeatures under `macro`. Never read by scoring. */
  macro?: Record<string, number | boolean | string | null>;
  /** PLAN.md 1f sector rotation, stored on Scan.sectorRotation; per-ticker keys go into features. */
  sectorRotation?: SectorRotation;
  /** PLAN.md 1h option-chain features per symbol, merged into features. Never read by scoring. */
  optionsFeatures?: Record<string, Record<string, number | null>>;
  watchChecks?: WatchCheck[];
}

/** Reason stored on rows outside the universe (stage FILTERED). */
export const ILLIQUID_FILTER_REASON = "illiquid";

/**
 * Universe membership for one scan. Returns null when no universe exists yet,
 * so nothing is filtered as illiquid until the first build lands.
 * A ticker with a GRADUATION signal in this scan counts as inside.
 */
export function makeUniverseCheck(
  universe: LoadedUniverse | null,
  signals: readonly RawSignal[],
): (symbol: string) => boolean | null {
  if (!universe) return () => null;
  const graduated = new Set(signals.filter((s) => s.source === "GRADUATION").map((s) => s.symbol));
  return (symbol) => universe.symbols.has(symbol) || graduated.has(symbol);
}

/**
 * Process pre-fetched signals: aggregate, score, filter P&D, generate reports, write to DB.
 * This is the heavy work that runs on the web app host.
 */
export async function processSignals(allSignals: RawSignal[], ctx: ProcessContext = {}): Promise<string> {
  console.log("Processing signals...");
  resetCostTracker();

  const devPrisma = createDevPrismaClient();
  if (devPrisma) {
    console.log("[dev-db] Dev database mirroring enabled");
  }

  // Clean up stale RUNNING scans from previous crashed runs (older than 1 hour)
  const staleCount = await prisma.scan.updateMany({
    where: {
      status: "RUNNING",
      startedAt: { lt: new Date(Date.now() - 60 * 60 * 1000) },
    },
    data: { status: "FAILED", error: "Abandoned — process crash" },
  });
  if (staleCount.count > 0) {
    console.warn(`[cleanup] Marked ${staleCount.count} stale RUNNING scan(s) as FAILED`);
  }

  // 1. Create Scan record
  const scan = await prisma.scan.create({
    data: { status: "RUNNING" },
  });

  await mirrorToDevDb(devPrisma, "scan create", async (client) => {
    await client.scan.create({ data: { id: scan.id, status: "RUNNING" } });
  });

  try {
    // Deduplicate CONGRESS signals against recent scans (the same trade stays in the 7-day window for days).
    const congressSignals = allSignals.filter((s) => s.source === "CONGRESS");
    if (congressSignals.length > 0) {
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const recentCongressUrls = await prisma.signal.findMany({
        where: {
          source: "CONGRESS",
          createdAt: { gte: sevenDaysAgo },
          url: { not: null },
        },
        select: { url: true },
      });

      const seenTxIds = extractTxIdsFromUrls(recentCongressUrls.map((r) => r.url).filter(Boolean) as string[]);
      allSignals = deduplicateCongressSignals(allSignals, seenTxIds);
    }

    console.log(`Total raw signals: ${allSignals.length}`);

    // 2a. Universe (PR 1-0). A load failure must not stop the harvest: treat it as "no universe".
    let universe: LoadedUniverse | null = null;
    try {
      universe = await loadUniverse(ctx.universeId ?? null);
    } catch (err) {
      console.warn("[universe] load failed, scanning without the liquidity gate:", err instanceof Error ? err.message : err);
    }
    const inUniverse = makeUniverseCheck(universe, allSignals);
    const isIlliquid = (symbol: string) => inUniverse(symbol) === false;
    const barMetrics = ctx.barMetrics ?? {};
    const barFeatures = ctx.barFeatures ?? {};
    if (universe) {
      await prisma.scan.update({ where: { id: scan.id }, data: { universeId: universe.id } });
      console.log(`[universe] Using ${universe.id} (${universe.symbols.size} symbols, refreshed ${universe.refreshedAt.toISOString()})`);
    } else {
      console.warn("[universe] No universe stored yet: illiquid filter off for this scan");
    }

    // 2b. Macro options-flow regime assessment (see src/lib/harvester/regime-filter.ts).
    //     Persist features for observability/trailing-mean even when the gate is off.
    const regime = await assessScanRegime(prisma, allSignals, scan.startedAt);
    await prisma.scan.update({
      where: { id: scan.id },
      data: {
        scanOfHighConv: regime.scanOfHighConv,
        scanOfConvDelta: regime.scanOfConvDelta,
        regimeSkipped: regime.skip,
      },
    });
    await mirrorToDevDb(devPrisma, "scan regime", async (client) => {
      await client.scan.update({
        where: { id: scan.id },
        data: {
          scanOfHighConv: regime.scanOfHighConv,
          scanOfConvDelta: regime.scanOfConvDelta,
          regimeSkipped: regime.skip,
        },
      });
    });
    if (regime.skip) {
      console.warn(
        `[regime] Scan ${scan.id} flagged: scan_of_conv_delta=${regime.scanOfConvDelta.toFixed(2)} > ${regime.threshold}. Demoting all tickers to UNSCORED.`
      );
    } else {
      console.log(
        `[regime] scan_of_high_conv=${regime.scanOfHighConv} trailing=${regime.scanOfConvTrailing.toFixed(2)} delta=${regime.scanOfConvDelta.toFixed(2)}`
      );
    }

    // 3. Aggregate by symbol
    const aggregated = aggregateSignals(allSignals);
    console.log(`Unique symbols: ${aggregated.length}`);

    // Filter to symbols with at least 2 signals, multi-source, or high-value single source
    const candidates = aggregated.filter(
      (a) => a.signals.length >= 2 || a.sourceCount >= 2 || a.weightedSourceScore >= 2
    );
    const nonCandidateAggregated = aggregated.filter(
      (a) => a.signals.length < 2 && a.sourceCount < 2 && a.weightedSourceScore < 2
    );
    console.log(`Candidates after filtering: ${candidates.length}, non-candidates: ${nonCandidateAggregated.length}`);

    // 4. Fetch fundamentals + novelty for ALL symbols (YF quote is free and batched)
    const allSymbols = aggregated.map((c) => c.symbol);
    const [fundamentalsMap, noveltyMap] = await Promise.all([
      fetchFundamentals(allSymbols),
      lookupNovelty(allSymbols, scan.id),
    ]);
    const novelCount = [...noveltyMap.values()].filter((n) => n.isNovel).length;
    console.log(`Novelty: ${novelCount} novel, ${aggregated.length - novelCount} recurring`);

    // 5. Drop candidates with no Yahoo Finance price — these are not real tradeable securities
    const validCandidates = candidates.filter((c) => {
      const fund = fundamentalsMap.get(c.symbol);
      return fund != null && fund.price != null;
    });
    const droppedCount = candidates.length - validCandidates.length;
    if (droppedCount > 0) {
      console.log(`[harvest] Dropped ${droppedCount} candidates with no YF price (not real securities)`);
    }

    // Non-candidates with YF price → UNSCORED stage (for backtesting data)
    const pricedNonCandidates = nonCandidateAggregated.filter((c) => {
      const fund = fundamentalsMap.get(c.symbol);
      return fund != null && fund.price != null;
    });
    console.log(`[harvest] ${pricedNonCandidates.length} non-candidates with YF price → UNSCORED`);

    // 6. AI scoring in batches of 15 (parallelized).
    //    Regime-skipped scans bypass AI scoring entirely to save cost — heuristic only,
    //    and every row will be forced to UNSCORED below so they never surface in dashboard/alerts/tweets.
    //    Candidates outside the universe (PR 1-0) are FILTERED as illiquid, so they get the
    //    heuristic score only and no AI spend.
    const illiquidCandidates = validCandidates.filter((c) => isIlliquid(c.symbol));
    const liquidCandidates = validCandidates.filter((c) => !isIlliquid(c.symbol));
    if (illiquidCandidates.length > 0) {
      console.log(`[universe] ${illiquidCandidates.length} candidates outside the universe → FILTERED (illiquid), not AI-scored`);
    }
    const scoreResults = regime.skip
      ? validCandidates.map((c) => defaultScore(c, noveltyMap.get(c.symbol)))
      : (
          await Promise.all(
            (() => {
              const scoreBatches: AggregatedSymbol[][] = [];
              for (let i = 0; i < liquidCandidates.length; i += 15) {
                scoreBatches.push(liquidCandidates.slice(i, i + 15));
              }
              return scoreBatches.map((batch) =>
                scoreSymbolBatch(batch, fundamentalsMap, noveltyMap, scan.id)
              );
            })()
          )
        ).flat().concat(illiquidCandidates.map((c) => defaultScore(c, noveltyMap.get(c.symbol))));

    const scoreMap = new Map(scoreResults.map((s) => [s.symbol, s]));

    // PR 1d shadow scoring (Chris: "shadow first"). Same batches scored by Claude Haiku 5.5 and
    // logged in features only; never affects aiScore, stage or labels. A failure leaves it empty.
    // 23s: SHADOW_SCORING=queue writes each batch to the session queue instead (map stays empty).
    const shadowMap = new Map<string, ShadowScore>();
    if (!regime.skip && liquidCandidates.length > 0) {
      try {
        const batches: AggregatedSymbol[][] = [];
        for (let i = 0; i < liquidCandidates.length; i += 15) batches.push(liquidCandidates.slice(i, i + 15));
        const results = await Promise.all(
          batches.map((b, i) => scoreSymbolBatchShadow(b, fundamentalsMap, noveltyMap, scan.id, undefined, i)),
        );
        for (const m of results) for (const [sym, v] of m) shadowMap.set(sym, v);
        if (shadowMap.size > 0) console.log(`[shadow-scoring] ${shadowMap.size}/${liquidCandidates.length} candidates shadow-scored`);
      } catch (err) {
        console.warn("[shadow-scoring] skipped:", err instanceof Error ? err.message : err);
      }
    }

    // 6. P&D filter + AI assessment for borderline
    let filteredCount = 0;
    const validatedResults: Array<{
      agg: AggregatedSymbol;
      score: number;
      sentiment: string;
      pndFlagged: boolean;
      pndFlags: string[];
      pndScore: number;
      stage: "EARLY" | "FORMING" | "CONFIRMED" | "FILTERED" | "UNSCORED";
      filterReason?: string;
      signalType: SignalType;
      rawAiScore?: number;
      pndAiConfidence?: number;
      pndAiReasoning?: string;
    }> = [];

    // Pre-pass: compute all P&D flag results synchronously
    const pndResultsMap = new Map(
      validCandidates.map((agg) => [
        agg.symbol,
        checkPndFlags(agg, fundamentalsMap.get(agg.symbol) || null),
      ])
    );

    // Resolve all borderline cases (effective flag count === PND_THRESHOLD - 1) in parallel.
    // Skipped on regime-flagged scans — those rows are headed to UNSCORED, no point spending AI on them.
    const borderlineCandidates = regime.skip
      ? []
      : liquidCandidates.filter((agg) => {
          const pnd = pndResultsMap.get(agg.symbol)!;
          const effectiveCount = pnd.flags.filter((f) => !INFORMATIONAL_FLAGS.has(f)).length;
          return effectiveCount === PND_THRESHOLD - 1;
        });
    const aiPndResultsMap = new Map(
      await Promise.all(
        borderlineCandidates.map(async (agg) => {
          const pnd = pndResultsMap.get(agg.symbol)!;
          try {
            const result = await aiPndAssessment(agg.symbol, agg, pnd.flags, scan.id);
            return [agg.symbol, result] as const;
          } catch (err) {
            console.warn(`[pnd] AI assessment failed for ${agg.symbol}, defaulting to flagged:`, err);
            return [agg.symbol, { flagged: true, confidence: undefined, reasoning: undefined }] as const;
          }
        })
      )
    );

    for (const agg of validCandidates) {
      const fundamentals = fundamentalsMap.get(agg.symbol) || null;
      const pnd = pndResultsMap.get(agg.symbol)!;
      const pndAiResult = aiPndResultsMap.get(agg.symbol) as PndAiResult | undefined;
      const finalPndFlagged = pndAiResult !== undefined ? pndAiResult.flagged : pnd.flagged;

      if (finalPndFlagged || isIlliquid(agg.symbol)) filteredCount++;

      const aiScore = scoreMap.get(agg.symbol);
      const score = aiScore?.score ?? 30;
      const sentiment = aiScore?.sentiment ?? "neutral";
      const novelty = noveltyMap.get(agg.symbol);
      const sources = new Set(agg.signals.map((s) => s.source));
      const hasNonSocialSource = sources.has("SEC_INSIDER") || sources.has("OPTIONS_FLOW") || sources.has("VOLUME_SPIKE") || sources.has("CONGRESS") || sources.has("POLYMARKET") || sources.has("GRADUATION");
      const pctFrom52wkLow = parsePctFrom52wkLow(fundamentals?.price, fundamentals?.wk52Lo, fundamentals?.fiftyTwoWeekRange);
      const wk52Lo = fundamentals?.wk52Lo ?? undefined;
      const isAmexPenny = !!(
        fundamentals?.exchange?.toLowerCase().includes("american") &&
        fundamentals.price != null && fundamentals.price < 5
      );
      const isNasdaqSmallPenny = !!(
        fundamentals?.exchange &&
        (fundamentals.exchange.toLowerCase().includes("nasdaqcm") ||
         fundamentals.exchange.toLowerCase().includes("nasdaq capital") ||
         fundamentals.exchange.toLowerCase().includes("nasdaqgm") ||
         fundamentals.exchange.toLowerCase().includes("nasdaq global market")) &&
        fundamentals.price != null && fundamentals.price < 5
      );
      const wk52HighRatio = (fundamentals?.wk52Hi && fundamentals?.price) ? fundamentals.wk52Hi / fundamentals.price : undefined;
      const illiquid = isIlliquid(agg.symbol);
      const stage: "EARLY" | "FORMING" | "CONFIRMED" | "FILTERED" | "UNSCORED" = regime.skip
        ? "UNSCORED"
        : illiquid
        ? "FILTERED"
        : determineStage(score, agg.sourceCount, agg.weightedSourceScore, agg.avgVelocity, finalPndFlagged, hasNonSocialSource, novelty, agg.subredditCount, pctFrom52wkLow, wk52Lo, isAmexPenny, isNasdaqSmallPenny, agg.medianSignalAgeHrs, fundamentals?.marketCap, fundamentals?.shortFloat, wk52HighRatio, agg.totalUpvotes, agg.totalComments, fundamentals?.price);

      const signalType = classifySignalType(agg);

      validatedResults.push({
        agg,
        score,
        sentiment,
        pndFlagged: finalPndFlagged,
        pndFlags: pnd.flags,
        pndScore: pnd.score,
        stage,
        filterReason: illiquid ? ILLIQUID_FILTER_REASON : undefined,
        signalType,
        rawAiScore: scoreMap.get(agg.symbol)?.rawScore,
        pndAiConfidence: pndAiResult?.confidence,
        pndAiReasoning: pndAiResult?.reasoning,
      });
    }

    // 6b. Process non-candidates as UNSCORED (heuristic score only, no AI calls)
    const unscoredResults: typeof validatedResults = [];
    for (const agg of pricedNonCandidates) {
      const fundamentals = fundamentalsMap.get(agg.symbol) || null;
      const pnd = checkPndFlags(agg, fundamentals);
      const heuristic = defaultScore(agg, noveltyMap.get(agg.symbol));
      const signalType = classifySignalType(agg);

      const illiquid = isIlliquid(agg.symbol);
      unscoredResults.push({
        agg,
        score: heuristic.score,
        sentiment: heuristic.sentiment,
        pndFlagged: pnd.flagged,
        pndFlags: pnd.flags,
        pndScore: pnd.score,
        stage: illiquid ? "FILTERED" : "UNSCORED",
        filterReason: illiquid ? ILLIQUID_FILTER_REASON : undefined,
        signalType,
        rawAiScore: heuristic.rawScore,
      });
    }

    // Merge candidate + unscored results for DB write
    const allValidatedResults = [...validatedResults, ...unscoredResults];

    // 7. Store everything in database (reports generated on-demand when users view tickers)
    console.log("Storing results...");

    // Store ALL signals first (including single-mention symbols) with neutral defaults
    const allSignalData = allSignals.map((signal) => ({
      scanId: scan.id,
      symbol: signal.symbol,
      source: signal.source,
      title: signal.title,
      body: signal.body,
      url: signal.url,
      author: signal.author,
      authorAge: signal.authorAge,
      authorKarma: signal.authorKarma,
      upvotes: signal.upvotes,
      commentCount: signal.commentCount,
      velocityScore: (() => {
        if (signal.postAge == null || !signal.sortType) return 0;
        let base: number;
        if (signal.sortType === "rising") base = 3;
        else if (signal.sortType === "hot") base = 2;
        else if (signal.sortType === "trending") base = 1.5;
        else if (signal.sortType === "comment") base = 1.5;
        else if (signal.postAge < 3) base = 2;
        else if (signal.postAge < 12) base = 1;
        else base = 0.5;
        return base * resolveFlairWeight(signal.flair);
      })(),
      subreddit: signal.subreddit,
      postAge: signal.postAge,
      sortType: signal.sortType,
      flair: signal.flair,
      purchaseValue: signal.purchaseValue,
      insiderTitle: signal.insiderTitle,
      volumeRatio: signal.volumeRatio,
      followerCount: signal.followerCount,
      retweetCount: signal.retweetCount,
      likeCount: signal.likeCount,
      tweetType: signal.tweetType,
      marketProbability: signal.marketProbability,
      marketVolume24hr: signal.marketVolume24hr,
      marketLiquidity: signal.marketLiquidity,
      marketEndDate: signal.marketEndDate,
      netPremium: signal.netPremium,
      callPremiumRatio: signal.callPremiumRatio,
      sentiment: "neutral", // Default for single-mention symbols
      pndFlagged: false,    // Default for single-mention symbols
      pndFlags: [],         // Default for single-mention symbols
      pndScore: 0,          // Default for single-mention symbols
    }));

    // 1f theme clustering: how many tickers in this scan share each Yahoo industry
    const industryCounts = new Map<string, number>();
    for (const r of allValidatedResults) {
      const ind = fundamentalsMap.get(r.agg.symbol)?.industry;
      if (ind) industryCounts.set(ind, (industryCounts.get(ind) ?? 0) + 1);
    }
    // 1f coverage log: which Yahoo industries the hand-built ETF map misses
    const unmapped = unmappedIndustries(allValidatedResults.map((r) => fundamentalsMap.get(r.agg.symbol)?.industry));
    console.log(
      `[sectors] industries unmapped: ${unmapped.length} distinct` +
        (unmapped.length ? ` (top: ${unmapped.slice(0, 5).map(([k, n]) => `${k} ×${n}`).join(", ")})` : ""),
    );

    // Store validated tickers (candidates + UNSCORED non-candidates)
    const tickerDataList = allValidatedResults.map((result) => {
      const fundamentals = fundamentalsMap.get(result.agg.symbol);
      const novelty = noveltyMap.get(result.agg.symbol);
      const bars = barMetrics[result.agg.symbol];
      return {
        scanId: scan.id,
        symbol: result.agg.symbol,
        price: fundamentals?.price,
        marketCap: fundamentals?.marketCap,
        shortFloat: fundamentals?.shortFloat,
        fiftyTwoWkRange: fundamentals?.fiftyTwoWeekRange,
        wk52Lo: fundamentals?.wk52Lo ?? null,
        wk52Hi: fundamentals?.wk52Hi ?? null,
        exchange: fundamentals?.exchange,
        aiScore: result.score,
        opportunityScore: computeOpportunityScore({
          aiScore: result.score,
          firstSeenDaysAgo: novelty?.daysSinceFirstSeen ?? null,
          priorAppearances: novelty?.priorAppearances ?? 0,
          avgVelocity: result.agg.avgVelocity,
          price: fundamentals?.price,
          marketCap: fundamentals?.marketCap,
          wk52Lo: fundamentals?.wk52Lo,
          wk52Hi: fundamentals?.wk52Hi,
          medianSignalAgeHrs: result.agg.medianSignalAgeHrs,
          shortFloat: fundamentals?.shortFloat,
          sourceCount: result.agg.sourceCount,
          stage: result.stage,
          totalUpvotes: result.agg.totalUpvotes,
          totalComments: result.agg.totalComments,
          exchange: fundamentals?.exchange,
          atrPct: bars?.atrPct ?? null,
        }),
        stage: result.stage,
        signalCount: result.agg.signals.length,
        sourceCount: result.agg.sourceCount,
        avgSentiment:
          result.sentiment === "bullish" ? 0.7 : result.sentiment === "bearish" ? 0.3 : 0.5,
        signalType: result.signalType,
        firstSeenDaysAgo: novelty?.daysSinceFirstSeen ?? null,
        priorAppearances: novelty?.priorAppearances ?? 0,
        weightedSourceScore: result.agg.weightedSourceScore,
        avgVelocity: result.agg.avgVelocity,
        totalUpvotes: result.agg.totalUpvotes,
        totalComments: result.agg.totalComments,
        subredditCount: result.agg.subredditCount,
        risingCount: result.agg.momentum.risingCount,
        freshCount: result.agg.momentum.freshCount,
        recentCount: result.agg.momentum.recentCount,
        commentDerivedCount: result.agg.momentum.commentDerivedCount,
        staleCount: result.agg.momentum.staleCount,
        aiReasoning: scoreMap.get(result.agg.symbol)?.reasoning,
        sector: fundamentals?.sector,
        floatShares: fundamentals?.floatShares,
        name: fundamentals?.name,
        pndFlagged: result.pndFlagged,
        pndFlags: result.pndFlags,
        pndScore: result.pndScore,
        rawAiScore: result.rawAiScore,
        pndAiConfidence: result.pndAiConfidence,
        pndAiReasoning: result.pndAiReasoning,
        medianSignalAgeHrs: result.agg.medianSignalAgeHrs,
        netPremium: result.agg.netPremium,
        callPremiumRatio: result.agg.callPremiumRatio,
        inUniverse: inUniverse(result.agg.symbol),
        filterReason: result.filterReason ?? null,
        dollarVolume20d: bars?.dollarVolume20d ?? null,
        atrPct: bars?.atrPct ?? null,
        // Log only (PLAN.md 1a bar features + 1b earnings timing): stored for Phase 3,
        // not used by any score, stage or label.
        features: {
          ...(barFeatures[result.agg.symbol] ?? {}),
          ...computeEarningsFeatures(
            fundamentals,
            scan.startedAt ?? new Date(),
            result.agg.signals.some((s) => s.source === "OPTIONS_FLOW"),
          ),
          ...tickerSectorFeatures(
            fundamentals?.sector,
            fundamentals?.industry,
            barFeatures[result.agg.symbol]?.return_20d as number | null | undefined,
            ctx.sectorRotation,
            fundamentals?.industry ? industryCounts.get(fundamentals.industry) ?? null : null,
          ),
          // PR 1h option-chain features (log only)
          ...(ctx.optionsFeatures?.[result.agg.symbol] ?? {}),
          // PR 2a insider routine/opportunistic class (log only)
          ...insiderClassFeatures(result.agg.signals),
          // PR 2c Reddit DD vs hype (log only)
          ...redditPostTypeFeatures(result.agg.signals),
          // PR 2b elected-politician trades as their own feature (log only)
          ...politicianFeatures(result.agg.signals),
          // PR 1d shadow score (log only)
          shadow_ai_score: shadowMap.get(result.agg.symbol)?.score ?? null,
          shadow_ai_raw_score: shadowMap.get(result.agg.symbol)?.rawScore ?? null,
          shadow_ai_sentiment: shadowMap.get(result.agg.symbol)?.sentiment ?? null,
          shadow_ai_model: shadowMap.get(result.agg.symbol)?.model ?? null,
        },
      };
    });

    const signalCount = allSignals.length;

    const aiCost = getTotalCost();

    const scanUpdateData = {
      status: "COMPLETED" as const,
      completedAt: new Date(),
      signalCount,
      validatedCount: validatedResults.filter((r) => !r.pndFlagged && !r.filterReason).length,
      filteredCount,
      aiCost,
    };

    // Wrap all writes in a transaction — if any step fails, nothing is committed
    // Increase timeout for large signal batches (default 5s is too short for 500+ signals)
    await prisma.$transaction(
      async (tx) => {
      // Store all signals first (including single-mention symbols)
      await tx.signal.createMany({ data: allSignalData });

      // Batch signal updates: group by identical values to minimize round-trips
      const updateGroups = new Map<string, string[]>();
      for (const result of allValidatedResults) {
        const key = JSON.stringify({
          sentiment: result.sentiment,
          pndFlagged: result.pndFlagged,
          pndFlags: result.pndFlags,
          pndScore: result.pndScore,
        });
        const symbols = updateGroups.get(key) ?? [];
        symbols.push(result.agg.symbol);
        updateGroups.set(key, symbols);
      }
      for (const [keyStr, symbols] of updateGroups) {
        const data = JSON.parse(keyStr);
        await tx.signal.updateMany({
          where: { scanId: scan.id, symbol: { in: symbols } },
          data,
        });
      }

      await tx.validatedTicker.createMany({ data: tickerDataList, skipDuplicates: true });
      await tx.scan.update({ where: { id: scan.id }, data: scanUpdateData });
      // P3-0a: one line per ingest showing which log-only feature families were written
      try {
        console.log(featureCoverageLine(tickerDataList.map((t) => (t as { features?: Record<string, unknown> | null }).features ?? null)));
      } catch {
        // a report line must never fail an ingest
      }
    },
      { timeout: 30000 }
    );

    await mirrorToDevDb(devPrisma, "signals", async (client) => {
      // Store all signals first (including single-mention symbols)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await client.signal.createMany({ data: allSignalData as any });

      // Update all signals per symbol in one query (instead of per-signal)
      for (const result of allValidatedResults) {
        await client.signal.updateMany({
          where: { scanId: scan.id, symbol: result.agg.symbol },
          data: {
            sentiment: result.sentiment,
            pndFlagged: result.pndFlagged,
            pndFlags: result.pndFlags,
            pndScore: result.pndScore,
          },
        });
      }
    });

    await mirrorToDevDb(devPrisma, "validated tickers", async (client) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await client.validatedTicker.createMany({ data: tickerDataList as any, skipDuplicates: true });
    });

    await mirrorToDevDb(devPrisma, "scan complete", async (client) => {
      await client.scan.update({ where: { id: scan.id }, data: scanUpdateData });
    });

    // Market regime (PLAN.md 1c) and sector rotation (1f), log only. After the scan commits; a failure is logged.
    if (ctx.regime || ctx.macro || ctx.sectorRotation) {
      try {
        const regimeFeatures = ctx.regime || ctx.macro ? { ...(ctx.regime ?? {}), ...(ctx.macro ? { macro: ctx.macro } : {}) } : null;
        await prisma.scan.update({
          where: { id: scan.id },
          data: {
            ...(regimeFeatures ? { regimeFeatures } : {}),
            ...(ctx.sectorRotation ? { sectorRotation: ctx.sectorRotation as unknown as Prisma.InputJsonValue } : {}),
          },
        });
      } catch (err) {
        console.warn("[regime] store failed:", err instanceof Error ? err.message : err);
      }
    }

    // STP daily signals (PLAN.md 1g, log only). After the scan commits; a failure is logged, never thrown.
    try {
      const stpRows = Object.entries(ctx.stp ?? {}).map(([symbol, r]) => ({
        scanId: scan.id,
        symbol,
        inUniverse: inUniverse(symbol),
        ...r,
      }));
      if (stpRows.length > 0) {
        await prisma.stpSignal.createMany({ data: stpRows, skipDuplicates: true });
        console.log(`[stp] stored ${stpRows.length} rows, ${stpRows.filter((r) => r.trigger).length} triggers`);
      }
    } catch (err) {
      console.warn("[stp] store failed:", err instanceof Error ? err.message : err);
    }

    // Graduation watch (PR 1-0). Runs after the scan is committed; a failure is logged, never thrown.
    try {
      const added = await recordWatchEntries(allSignals, isIlliquid);
      await applyWatchChecks(ctx.watchChecks ?? [], scan.id);
      const graduated = (ctx.watchChecks ?? []).filter((c) => c.graduated).length;
      console.log(`[watch] ${added} watch rows added/updated, ${ctx.watchChecks?.length ?? 0} checked, ${graduated} graduated`);
    } catch (err) {
      console.warn("[watch] update failed:", err instanceof Error ? err.message : err);
    }

    console.log(
      `Scan ${scan.id} completed: ${signalCount} signals, ${scanUpdateData.validatedCount} validated, ${filteredCount} filtered`
    );

    return scan.id;
  } catch (err) {
    console.error("Scan failed:", err);
    await prisma.scan.update({
      where: { id: scan.id },
      data: {
        status: "FAILED",
        completedAt: new Date(),
        error: err instanceof Error ? err.message : String(err),
      },
    });

    await mirrorToDevDb(devPrisma, "scan failed", async (client) => {
      await client.scan.update({
        where: { id: scan.id },
        data: {
          status: "FAILED",
          completedAt: new Date(),
          error: err instanceof Error ? err.message : String(err),
        },
      });
    });

    throw err;
  } finally {
    if (devPrisma) {
      await devPrisma.$disconnect().catch(() => {});
    }
  }
}