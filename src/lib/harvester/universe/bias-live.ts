/**
 * 23an: live market and sector bias log (LOG ONLY: no score, stage, label or RECOMMENDATION_RULE_PATHS change).
 * Harvester side: compute one row per series (SPY and each sector SPDR) from the bar histories at the latest completed
 * session, and post them to /api/harvest/bias. This starts the forward record of the bias that E18 tests on history.
 * Fail-soft: a failing symbol is logged and skipped; nothing here throws into the harvest.
 */
import { parseChartBars, type DailyBar } from "./bar-metrics";
import { completedMonthCloses, liveBiasRow, type Bias, type LiveBiasRow } from "./bias";
import { fetchYahooChart, type ChartFetchResult } from "../yahoo-chart";
import { BENCHMARK_SYMBOL } from "./snapshot";

export interface LiveBiasResult {
  rows: LiveBiasRow[];
  /** Symbols with no usable bars, or whose computation threw: a warning each, never a stop. */
  failed: Array<{ symbol: string; reason: string }>;
  /** Rows whose monthly HTF MA part is not the full 10/20/50 stack: the fetch failed or returned under 50 completed months. */
  warnings: Array<{ symbol: string; reason: string }>;
}

/** The monthly chart request per bias symbol: 12 requests per harvest (SPY and the 11 sector SPDRs). */
export const monthlyChartUrl = (symbol: string): string => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1mo&range=10y`;

/**
 * One monthly chart per symbol, through `fetchYahooChart` (its retries and 429 handling). A failed fetch maps to null, never throws.
 * Sequential, like the other chart fetches, so the rate limit is not hit by a burst.
 */
export async function fetchBiasMonthly(
  symbols: readonly string[],
  fetcher: (url: string) => Promise<ChartFetchResult> = fetchYahooChart,
): Promise<Map<string, DailyBar[] | null>> {
  const out = new Map<string, DailyBar[] | null>();
  for (const symbol of symbols) {
    try {
      const res = await fetcher(monthlyChartUrl(symbol));
      const bars = res.ok ? parseChartBars(res.json) : [];
      out.set(symbol, bars.length > 0 ? bars : null);
    } catch {
      out.set(symbol, null);
    }
  }
  return out;
}

/** SPY plus the sector SPDRs, in a stable order. */
export const biasSymbols = (sectorEtfs: Readonly<Record<string, string>>): string[] => [...new Set([BENCHMARK_SYMBOL, ...Object.values(sectorEtfs)])];

export function computeLiveBias(
  symbols: readonly string[],
  barsFor: (symbol: string) => readonly DailyBar[] | null | undefined,
  today: string,
  monthlyFor?: (symbol: string) => readonly DailyBar[] | null | undefined,
): LiveBiasResult {
  const rows: LiveBiasRow[] = [];
  const failed: LiveBiasResult["failed"] = [];
  const warnings: LiveBiasResult["warnings"] = [];
  for (const symbol of symbols) {
    try {
      const bars = barsFor(symbol);
      if (!bars || bars.length === 0) {
        failed.push({ symbol, reason: "no bars" });
        continue;
      }
      const monthly = monthlyFor ? (monthlyFor(symbol) ?? null) : undefined;
      const row = liveBiasRow(symbol, bars, today, monthly);
      if (row) {
        rows.push(row);
        if (monthly !== undefined) {
          const n = monthly == null ? 0 : completedMonthCloses(monthly, row.date).length;
          if (n < 50) warnings.push({ symbol, reason: monthly == null || n < 20 ? "monthly fetch failed, months built from the bar store, fallback flag set" : `only ${n} completed months, 10/20 fallback, flag set` });
        }
      } else failed.push({ symbol, reason: "no completed session" });
    } catch (err) {
      failed.push({ symbol, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return { rows, failed, warnings };
}

/** One line per run: the SPY bias and the sector counts. */
export function biasSummaryLine(rows: readonly LiveBiasRow[], sectorEtfs: Readonly<Record<string, string>>): string {
  const spy = rows.find((r) => r.symbol === BENCHMARK_SYMBOL);
  const sectors = new Set(Object.values(sectorEtfs));
  const n: Record<Bias | "n/a", number> = { UP: 0, CHOP: 0, DOWN: 0, "n/a": 0 };
  for (const r of rows) if (sectors.has(r.symbol)) n[r.bias ?? "n/a"] += 1;
  const sc = spy?.score != null ? ` (${spy.score.toFixed(2)})` : "";
  return `[bias] SPY ${spy ? (spy.bias ?? "n/a") : "missing"}${sc}${spy ? ` @ ${spy.date}` : ""}; sectors ${n.UP} UP / ${n.CHOP} CHOP / ${n.DOWN} DOWN${n["n/a"] ? ` / ${n["n/a"]} n/a` : ""} of ${sectors.size}`;
}

/** POST the rows; never throws. Returns the number stored (0 on any failure, with a warning). */
export async function postBias(
  url: string,
  apiKey: string,
  rows: readonly LiveBiasRow[],
  doFetch: typeof fetch = fetch,
  timeoutMs = 60_000,
): Promise<number> {
  if (rows.length === 0) return 0;
  try {
    const res = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-harvest-key": apiKey },
      body: JSON.stringify({ rows }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return ((await res.json()) as { stored?: number }).stored ?? 0;
  } catch (err) {
    console.warn(`[bias] post failed: ${err instanceof Error ? err.message : err}`);
    return 0;
  }
}
