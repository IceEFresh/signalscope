/**
 * 23z: r/wallstreetbets comment counts and sentiment from Tradestie's free API (log only).
 *
 * `https://tradestie.com/api/v1/apps/reddit` (no key; verified on the NAS 2026-12-14) returns a JSON
 * array of `{ticker, no_of_comments, sentiment: "Bullish" | "Bearish", sentiment_score}`: the top 50
 * WSB tickers, refreshed every 15 minutes. Anonymous limit 20 requests a minute; one request a harvest.
 *
 * Per scan ticker: wsb_comments, wsb_sentiment ("bullish" / "bearish" / null), wsb_sentiment_score,
 * and wsb_fetched_at (the fetch time; the values are as of then, never later). A ticker not in the
 * top 50 gets nulls, not 0. A failed fetch leaves the keys off the rows. Never read by aggregation,
 * scoring or the watch counts.
 */
import { throwIfRetryable, withRetry } from "@/lib/yahoo-retry";
import { stateForEmptyPage, stateForHttp, type SourceState, type SourceStatus } from "../source-status";

export const TRADESTIE_URL = "https://tradestie.com/api/v1/apps/reddit";
export const TRADESTIE_TIMEOUT_MS = 15_000;
export const TRADESTIE_HEADERS = { Accept: "application/json" };

export type WsbSentiment = "bullish" | "bearish";

export interface WsbRow {
  ticker: string;
  comments: number | null;
  sentiment: WsbSentiment | null;
  score: number | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function sentimentOf(v: unknown): WsbSentiment | null {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return s === "bullish" || s === "bearish" ? s : null;
}

/** Tradestie ticker → our symbol (share classes with a dash, BRK.B → BRK-B). */
export const wsbSymbol = (ticker: string): string => ticker.trim().toUpperCase().replace(/\./g, "-");

/** The API array, keyed by our symbol; null when the body isn't an array. Rows without a ticker are skipped. */
export function parseTradestie(json: unknown): Map<string, WsbRow> | null {
  if (!Array.isArray(json)) return null;
  const out = new Map<string, WsbRow>();
  for (const r of json as Array<Record<string, unknown> | null>) {
    const ticker = typeof r?.ticker === "string" ? wsbSymbol(r.ticker) : "";
    if (!ticker || out.has(ticker)) continue;
    out.set(ticker, { ticker, comments: num(r!.no_of_comments), sentiment: sentimentOf(r!.sentiment), score: num(r!.sentiment_score) });
  }
  return out;
}

export const WSB_KEYS = ["wsb_comments", "wsb_sentiment", "wsb_sentiment_score", "wsb_fetched_at"] as const;

export interface WsbFeatures {
  wsb_comments: number | null;
  wsb_sentiment: WsbSentiment | null;
  wsb_sentiment_score: number | null;
  wsb_fetched_at: string;
}

export interface TradestieLive {
  /** Null when the fetch failed or the body was unreadable. */
  bySymbol: Map<string, WsbRow> | null;
  fetchedAt: string;
  status: SourceStatus;
}

/** wsb_* for one ticker; a ticker outside the top 50 gets nulls. Empty when the fetch failed. */
export function wsbFeatures(live: TradestieLive, symbol: string): WsbFeatures | Record<string, never> {
  if (!live.bySymbol) return {};
  const r = live.bySymbol.get(symbol.toUpperCase());
  return { wsb_comments: r?.comments ?? null, wsb_sentiment: r?.sentiment ?? null, wsb_sentiment_score: r?.score ?? null, wsb_fetched_at: live.fetchedAt };
}

/**
 * Adds wsb_* to each symbol's per-ticker features (the payload's barFeatures, stored in
 * ValidatedTicker.features). Returns a new map; existing keys are never overwritten.
 */
export function withWsbFeatures<V>(
  features: Readonly<Record<string, Record<string, V>>>,
  symbols: Iterable<string>,
  live: TradestieLive,
): Record<string, Record<string, V | WsbFeatures[keyof WsbFeatures]>> {
  const out: Record<string, Record<string, V | WsbFeatures[keyof WsbFeatures]>> = { ...features };
  if (!live.bySymbol) return out;
  for (const sym of new Set(symbols)) out[sym] = { ...wsbFeatures(live, sym), ...(features[sym] ?? {}) };
  return out;
}

class Unreadable extends Error {
  constructor(readonly state: SourceState, reason: string) {
    super(reason);
  }
}

/** One request through the shared retry (429 / 5xx / network), 15 s timeout. Never throws. */
export async function fetchTradestie(now: () => Date = () => new Date()): Promise<TradestieLive> {
  const fetchedAt = now().toISOString();
  try {
    const rows = await withRetry(
      async () => {
        const res = await fetch(TRADESTIE_URL, { headers: TRADESTIE_HEADERS, signal: AbortSignal.timeout(TRADESTIE_TIMEOUT_MS) });
        throwIfRetryable(res);
        if (!res.ok) throw new Unreadable(stateForHttp(res.status), `HTTP ${res.status}`);
        const body = await res.text();
        let json: unknown;
        try {
          json = JSON.parse(body);
        } catch {
          // an HTML error page is a changed or broken endpoint; a challenge page is a block
          throw new Unreadable(stateForEmptyPage(body), "not JSON");
        }
        const parsed = parseTradestie(json);
        if (!parsed) throw new Unreadable("parse_error", "not an array");
        return parsed;
      },
      { label: "tradestie" },
    );
    return { bySymbol: rows, fetchedAt, status: { status: "ok", hits: rows.size } };
  } catch (err) {
    const status = (err as { status?: unknown })?.status;
    const state: SourceState = err instanceof Unreadable ? err.state : typeof status === "number" ? stateForHttp(status) : "error";
    const detail = err instanceof Error ? err.message : String(err);
    return { bySymbol: null, fetchedAt, status: { status: state, hits: 0, detail } };
  }
}

export function tradestieLine(live: TradestieLive, scanned: number): { line: string; warn: boolean } {
  if (!live.bySymbol) return { line: `[tradestie] failed (${live.status.status}: ${live.status.detail ?? "no detail"}), wsb_* keys are missing this run`, warn: true };
  return { line: `[tradestie] ${live.bySymbol.size} WSB tickers at ${live.fetchedAt}; wsb_* on ${scanned} scan tickers`, warn: live.bySymbol.size === 0 };
}
