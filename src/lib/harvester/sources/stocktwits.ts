import type { RawSignal } from "../types";
import { BLACKLIST, MEGA_CAPS } from "./ticker-utils";
import { HttpError, throwIfRetryable, withRetry } from "@/lib/yahoo-retry";
import { reportSourceStatus, sourceEnabled, stateForEmptyPage, stateForHttp, switchedOff, type SourceState } from "../source-status";

// StockTwits website is Cloudflare-protected (403). TrendSpider mirrors their
// trending list at a publicly accessible URL and is server-side rendered.
export const TRENDSPIDER_URL = "https://trendspider.com/markets/trending-on-stocktwits/";

export const TRENDSPIDER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.5",
};

/** Ticker rows readable on the page, before the blacklist and mega-cap filters. */
export function countTickerRows(html: string): number {
  let n = 0;
  for (const m of html.matchAll(/x-data="ticker\((\{[^"]+\})\)"/g)) {
    try {
      if ((JSON.parse(decodeHtmlEntities(m[1])) as { symbol?: string }).symbol) n++;
    } catch {
      // malformed row
    }
  }
  return n;
}

function report(status: SourceState, hits: number, detail?: string): void {
  reportSourceStatus("stocktwits", { status, hits, ...(detail ? { detail } : {}) });
}

export async function fetchStockTwitsSignals(): Promise<RawSignal[]> {
  // 23z: off by default (the TrendSpider mirror returned 502 on the 2026-12-14 probe); STOCKTWITS_SOURCE=on restores it
  if (!sourceEnabled("STOCKTWITS_SOURCE")) {
    console.log("StockTwits: STOCKTWITS_SOURCE is off, skipping (no request sent)");
    reportSourceStatus("stocktwits", switchedOff("STOCKTWITS_SOURCE"));
    return [];
  }
  console.log("StockTwits: fetching trending tickers via TrendSpider mirror...");

  try {
    // S2: retry 429 / 5xx / network errors with backoff (Retry-After honoured, up to 60 s). No fallback source.
    const res = await withRetry(
      async () => {
        const r = await fetch(TRENDSPIDER_URL, {
          headers: TRENDSPIDER_HEADERS,
          signal: AbortSignal.timeout(15000),
        });
        throwIfRetryable(r);
        return r;
      },
      { label: "stocktwits" },
    );

    if (!res.ok) {
      console.warn(`StockTwits: TrendSpider returned ${res.status}. Skipping.`);
      report(stateForHttp(res.status), 0, `HTTP ${res.status}`);
      return [];
    }

    const html = await res.text();
    const tickers = parseTrendingTickers(html);

    if (countTickerRows(html) > 0) report("ok", tickers.length);
    else report(stateForEmptyPage(html), 0, "no ticker rows on the page");

    if (tickers.length === 0) {
      console.warn("StockTwits: no tickers parsed from TrendSpider page. Page may be JS-rendered.");
      return [];
    }

    const signals: RawSignal[] = tickers.map(({ symbol, dayGainPct, lastPrice }) => ({
      symbol,
      source: "STOCKTWITS" as const,
      title: `Trending on StockTwits: $${symbol}`,
      body: [
        `$${symbol} is trending on StockTwits.`,
        lastPrice != null ? `Last: $${lastPrice.toFixed(2)}.` : null,
        dayGainPct != null
          ? `Day gain: ${dayGainPct > 0 ? "+" : ""}${dayGainPct.toFixed(2)}%.`
          : null,
      ]
        .filter(Boolean)
        .join(" "),
      url: `https://stocktwits.com/symbol/${symbol}`,
      postAge: 0,          // currently trending = treat as fresh
      sortType: "trending", // moderate velocity — no real engagement data available
    }));

    console.log(`StockTwits: ${signals.length} trending tickers via TrendSpider`);
    return signals;
  } catch (err) {
    report(err instanceof HttpError ? stateForHttp(err.status) : "error", 0, err instanceof Error ? err.message : String(err));
    console.warn(
      "StockTwits: failed to fetch TrendSpider data:",
      err instanceof Error ? err.message : err
    );
    return [];
  }
}

interface TrendingTicker {
  symbol: string;
  lastPrice: number | null;
  dayGainPct: number | null;
}

const HTML_ENTITIES: Record<string, string> = { "&quot;": '"', "&amp;": "&", "&#39;": "'", "&lt;": "<", "&gt;": ">" };

/** Decode the five basic HTML entities in one pass, so "&amp;lt;" becomes "&lt;", not "<". */
export function decodeHtmlEntities(s: string): string {
  return s.replace(/&(?:quot|amp|#39|lt|gt);/g, (e) => HTML_ENTITIES[e]);
}

function parseTrendingTickers(html: string): TrendingTicker[] {
  const results: TrendingTicker[] = [];
  const seen = new Set<string>();

  // TrendSpider uses Alpine.js: each row has x-data="ticker({...})" with HTML-entity-encoded JSON.
  // e.g. x-data="ticker({&quot;symbol&quot;:&quot;AAOI&quot;,&quot;lastPrice&quot;:81.49,&quot;priceChangePercent&quot;:51.78,...})"
  const xdataRegex = /x-data="ticker\((\{[^"]+\})\)"/g;
  let m: RegExpExecArray | null;

  while ((m = xdataRegex.exec(html)) !== null) {
    try {
      // Decode HTML entities (&quot; → ", &amp; → &, etc.)
      const jsonStr = decodeHtmlEntities(m[1]);

      const data = JSON.parse(jsonStr) as {
        symbol?: string;
        lastPrice?: number;
        priceChangePercent?: number;
      };

      const sym = (data.symbol ?? "").toUpperCase();
      if (!sym || !/^[A-Z]{1,5}$/.test(sym)) continue;
      if (BLACKLIST.has(sym) || MEGA_CAPS.has(sym) || seen.has(sym)) continue;

      seen.add(sym);
      results.push({
        symbol: sym,
        lastPrice: typeof data.lastPrice === "number" ? data.lastPrice : null,
        dayGainPct:
          typeof data.priceChangePercent === "number" ? data.priceChangePercent : null,
      });
    } catch {
      // Malformed JSON — skip this entry
    }
  }

  return results;
}
