/**
 * CONGRESS signals. 23af: the House Clerk's PTRs (house-ptr.ts) are the source; Capitol Trades
 * (HTTP 429 to the NAS harvester since 2026-12) is the fallback, tried only when the House feed
 * fails. The RawSignal shape is the one scoring has always read (source CONGRESS, purchases only,
 * filed in the last 7 days, no age penalty). Scoring rules are unchanged.
 */
import type { RawSignal } from "../types";
import { HttpError, throwIfRetryable, withRetry } from "@/lib/yahoo-retry";
import { BLACKLIST } from "./ticker-utils";
import { fsHouseCache } from "../history-fs";
import { houseGetter, houseLiveFeed, ptrPdfUrl, type HouseFeed, type PtrFiling, type PtrParse } from "../house-ptr";
import { reportSourceStatus, stateForHttp, type SourceStatus } from "../source-status";
import { etParts } from "../universe/bar-metrics";

const CAPITOL_TRADES_URL = "https://www.capitoltrades.com/trades";

// Minimum trade value to generate a signal (Congress reports ranges, we use the lower bound)
const MIN_TRADE_VALUE = 1_000;
// Only include trades filed within the last 7 days
const MAX_PUB_AGE_DAYS = 7;

interface CapitolTrade {
  txId: number;          // Capitol Trades unique transaction ID
  issuerTicker: string;  // e.g. "UBER:US"
  issuerName: string;
  sector: string | null;
  txType: "buy" | "sell";
  txDate: string;        // e.g. "2026-02-06"
  pubDate: string;       // ISO datetime
  value: number;
  reportingGap: number;  // days between trade and disclosure
  chamber: "senate" | "house";
  firstName: string;
  lastName: string;
  party: string;
}

function extractTradesFromRsc(html: string): CapitolTrade[] {
  const trades: CapitolTrade[] = [];

  // Capitol Trades embeds trade data as JSON in Next.js RSC script chunks.
  // The data is escaped inside self.__next_f.push([1, "..."]) calls.
  const scriptRegex = /self\.__next_f\.push\(\[1,"([^]*?)"\]\)/g;
  let match;

  while ((match = scriptRegex.exec(html)) !== null) {
    const raw = match[1];
    if (!raw.includes("_txId")) continue;

    // Unescape the RSC JSON string (escaped quotes)
    const unescaped = raw.replace(/\\"/g, '"');

    // Find the "data" array within the unescaped content
    const dataMatch = unescaped.match(/"data":\[(\{[^]*)\],"columnVisibility"/);
    if (!dataMatch) continue;

    try {
      const dataArray = JSON.parse(`[${dataMatch[1]}]`);
      for (const item of dataArray) {
        if (!item.issuer?.issuerTicker || !item.txType || !item._txId) continue;

        trades.push({
          txId: item._txId,
          issuerTicker: item.issuer.issuerTicker,
          issuerName: item.issuer.issuerName || "",
          sector: item.issuer.sector || null,
          txType: item.txType,
          txDate: item.txDate || "",
          pubDate: item.pubDate || "",
          value: item.value || 0,
          reportingGap: item.reportingGap || 0,
          chamber: item.chamber || "house",
          firstName: item.politician?.firstName || "",
          lastName: item.politician?.lastName || "",
          party: item.politician?.party || "",
        });
      }
    } catch {
      continue;
    }
  }

  return trades;
}

function extractTicker(issuerTicker: string): string | null {
  // Format is "UBER:US" — extract the symbol part
  const symbol = issuerTicker.split(":")[0];
  if (!symbol || symbol.length > 5 || symbol.length < 1) return null;
  if (BLACKLIST.has(symbol)) return null;
  // Skip non-US tickers
  if (issuerTicker.includes(":") && !issuerTicker.endsWith(":US")) return null;
  return symbol;
}

/** Calendar days between two YYYY-MM-DD dates. */
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const minusDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/** "Last, First (OH02)" → "First Last". */
export function houseMemberName(member: string): string {
  const m = member.replace(/\s*\([^)]*\)\s*$/, "").match(/^([^,]+),\s*(.+)$/);
  return m ? `${m[2].trim()} ${m[1].trim()}` : member.trim();
}

/** Stable per-transaction key of a CONGRESS signal URL (cross-run dedup): Capitol `txId=N` or House `ptr-pdfs/<year>/<doc>.pdf#row=N`. */
export function congressTxKey(url: string): string | null {
  const c = url.match(/txId=(\d+)/);
  if (c) return c[1];
  const h = url.match(/ptr-pdfs\/\d{4}\/(\w+)\.pdf#row=(\d+)/);
  return h ? `house:${h[1]}:${h[2]}` : null;
}

/**
 * Purchases in one parsed PTR as CONGRESS signals. Look-ahead: the filing counts from its filing
 * date only (it must be ≤ today and within the last 7 days); the transaction date is never used.
 */
export function ptrSignals(filing: PtrFiling, parsed: PtrParse, today: string): RawSignal[] {
  if (filing.filingDate > today || filing.filingDate < minusDays(today, MAX_PUB_AGE_DAYS)) return [];
  const name = houseMemberName(filing.member);
  const out: RawSignal[] = [];
  parsed.txns.forEach((t, row) => {
    if (t.type !== "purchase" || !t.ticker) return;
    const value = t.amountMid ?? t.amountLow ?? 0;
    if (value < MIN_TRADE_VALUE) return;
    const symbol = t.ticker;
    if (symbol.length > 5 || BLACKLIST.has(symbol)) return;
    const gap = t.transactionDate ? daysBetween(t.transactionDate, filing.filingDate) : null;
    out.push({
      symbol,
      source: "CONGRESS",
      title: `Congress buy: Rep. ${name} purchased ${symbol}`,
      body: `Rep. ${name} bought ~$${value.toLocaleString()} of ${symbol}. Trade date: ${t.transactionDate ?? "n/a"}, disclosed: ${filing.filingDate}.${gap != null ? ` Reporting gap: ${gap} days.` : ""} Source: House Clerk PTR ${filing.docId}.`,
      url: `${ptrPdfUrl(filing.year, filing.docId)}#row=${row}`,
      author: `Rep. ${name}`,
      office: "house",
      purchaseValue: value,
      filedAt: filing.filingDate,
      filingKey: `congress:house:${filing.docId}:${row}`,
      ...(gap != null ? { reportingGapDays: gap } : {}),
    });
  });
  return out;
}

/** CONGRESS signals from the House feed. Throws when the index can't be read or every PTR in the window failed. */
export async function houseCongressSignals(feed: HouseFeed): Promise<{ signals: RawSignal[]; ptrs: number; failed: number }> {
  const from = minusDays(feed.today, MAX_PUB_AGE_DAYS);
  const filings = (await feed.filings()).filter((f) => f.filingDate >= from && f.filingDate <= feed.today);
  const signals: RawSignal[] = [];
  let failed = 0;
  let lastErr: unknown = null;
  for (const f of filings) {
    let p: PtrParse | null = null;
    try {
      p = await feed.parse(f);
    } catch (err) {
      lastErr = err;
    }
    if (!p) {
      failed++;
      continue;
    }
    signals.push(...ptrSignals(f, p, feed.today));
  }
  if (filings.length > 0 && failed === filings.length) {
    throw new Error(`all ${failed} PTRs failed${lastErr ? ` (${lastErr instanceof Error ? lastErr.message : String(lastErr)})` : ""}`);
  }
  return { signals, ptrs: filings.length, failed };
}

/** HTTP status of a fetch failure, if any. */
const statusOf = (err: unknown): number | null => {
  const e = err as { status?: unknown } | null;
  if (typeof e?.status === "number") return e.status;
  const m = err instanceof Error ? err.message.match(/\b(4\d\d|5\d\d)\b/) : null;
  return m ? Number(m[1]) : null;
};

/** Capitol Trades (the fallback): one retry after a backoff on 429 / 5xx. */
export async function fetchCapitolSignals(): Promise<{ signals: RawSignal[]; status: SourceStatus }> {
  console.log("Congress: fetching recent trades from Capitol Trades...");

  try {
    // S2: one retry on 429 / 5xx / network errors with backoff (Retry-After honoured, up to 60 s)
    const res = await withRetry(
      async () => {
        const r = await fetch(CAPITOL_TRADES_URL, {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
          },
          signal: AbortSignal.timeout(15000),
        });
        throwIfRetryable(r);
        return r;
      },
      { label: "capitoltrades", retries: 1 },
    );

    if (!res.ok) {
      console.warn(`Congress: Capitol Trades returned ${res.status}`);
      return { signals: [], status: { status: stateForHttp(res.status), hits: 0, detail: `capitoltrades HTTP ${res.status}` } };
    }

    const html = await res.text();
    const allTrades = extractTradesFromRsc(html);

    if (allTrades.length === 0) {
      console.warn("Congress: no trades extracted from Capitol Trades HTML");
      return { signals: [], status: { status: "parse_error", hits: 0, detail: "capitoltrades: no trades in page" } };
    }

    // Filter: only buys, recent publications, minimum value, valid US tickers
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - MAX_PUB_AGE_DAYS);

    const signals: RawSignal[] = [];

    for (const trade of allTrades) {
      if (trade.txType !== "buy") continue;
      if (trade.value < MIN_TRADE_VALUE) continue;

      const pubDate = new Date(trade.pubDate);
      if (pubDate < cutoff) continue;

      const symbol = extractTicker(trade.issuerTicker);
      if (!symbol) continue;

      const politician = `${trade.firstName} ${trade.lastName}`;
      const chamber = trade.chamber === "senate" ? "Sen." : "Rep.";
      const party = trade.party ? ` (${trade.party.charAt(0).toUpperCase()})` : "";

      signals.push({
        symbol,
        source: "CONGRESS",
        title: `Congress buy: ${chamber} ${politician}${party} purchased ${symbol}`,
        body: `${chamber} ${politician} bought ~$${trade.value.toLocaleString()} of ${trade.issuerName} (${symbol}). Trade date: ${trade.txDate}, disclosed: ${trade.pubDate.slice(0, 10)}. Reporting gap: ${trade.reportingGap} days.${trade.sector ? ` Sector: ${trade.sector}.` : ""}`,
        url: `https://www.capitoltrades.com/trades?ticker=${symbol}&txId=${trade.txId}`,
        author: `${chamber} ${politician}`,
        office: trade.chamber === "senate" ? "senate" : "house",
        purchaseValue: trade.value,
        filedAt: trade.pubDate,
        filingKey: `congress:${trade.txId}`,
        reportingGapDays: trade.reportingGap,
      });
    }

    // Each signal has a unique txId in the URL — no within-fetch duplicates possible.
    // Multiple trades by the same politician for the same ticker are kept as separate signals
    // (they represent distinct transactions with different dates/values).
    console.log(`Congress: ${allTrades.length} trades found, ${signals.length} buy signals (${allTrades.filter(t => t.txType === "buy").length} buys total, filtered by value/date/ticker)`);
    return { signals, status: { status: "ok", hits: signals.length, detail: "capitoltrades" } };
  } catch (err) {
    console.warn("Congress error:", err instanceof Error ? err.message : err);
    const status = err instanceof HttpError ? err.status : statusOf(err);
    return { signals: [], status: { status: status != null ? stateForHttp(status) : "error", hits: 0, detail: `capitoltrades: ${err instanceof Error ? err.message : String(err)}` } };
  }
}

export interface CongressDeps {
  /** The harvest's shared House feed; a fresh one when absent. */
  house?: HouseFeed;
  capitol?: () => Promise<{ signals: RawSignal[]; status: SourceStatus }>;
}

/**
 * Live CONGRESS signals: House Clerk PTRs; Capitol Trades only when the House feed fails. Reports
 * the `congress` source status (ok / blocked / parse_error / error). Never throws.
 */
export async function fetchCongressSignals(deps: CongressDeps = {}): Promise<RawSignal[]> {
  const house = deps.house ?? houseLiveFeed(etParts(new Date()).date, houseGetter(), fsHouseCache());
  const capitol = deps.capitol ?? fetchCapitolSignals;
  try {
    const r = await houseCongressSignals(house);
    console.log(`Congress: House Clerk ${r.ptrs} PTRs filed in the last ${MAX_PUB_AGE_DAYS} days (${r.failed} failed), ${r.signals.length} buy signals`);
    reportSourceStatus("congress", { status: "ok", hits: r.signals.length, detail: `house: ${r.ptrs} PTRs${r.failed ? `, ${r.failed} failed` : ""}` });
    return r.signals;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    console.warn(`Congress: House Clerk feed failed (${why}), falling back to Capitol Trades`);
    try {
      const c = await capitol();
      reportSourceStatus("congress", { ...c.status, detail: `house failed (${why}); ${c.status.detail ?? "capitoltrades"}` });
      return c.signals;
    } catch (err2) {
      reportSourceStatus("congress", { status: "error", hits: 0, detail: `house failed (${why}); capitoltrades: ${err2 instanceof Error ? err2.message : String(err2)}` });
      return [];
    }
  }
}
