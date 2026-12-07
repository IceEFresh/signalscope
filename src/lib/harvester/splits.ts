/**
 * 23m: stock split events from the Yahoo chart (`events=split`), so FINRA short interest and EDGAR share
 * counts (raw shares at their own date) can be put on the same basis as the bars (Yahoo split-adjusted
 * volume). A split's `ratio` is new shares per old share (2:1 → 2, 1:10 reverse → 0.1); its `date` is the
 * first session at the new basis (the ex-date, ET).
 *
 * A missing splits file means "unknown" (fetch failed): callers null the squeeze columns for that symbol.
 * An empty list means "fetched, no splits".
 */
import { etParts } from "@/lib/harvester/universe/bar-metrics";

export interface SplitEvent {
  /** First session at the new basis (YYYY-MM-DD, ET). */
  date: string;
  /** New shares per old share. */
  ratio: number;
}

export const splitsUrl = (symbol: string, period1: number, period2: number): string =>
  `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&period1=${period1}&period2=${period2}&events=split`;

/** The split events of a chart JSON fetched with `events=split`, oldest first. Bad entries are dropped. */
export function parseSplits(json: unknown): SplitEvent[] {
  const result = (json as { chart?: { result?: Array<{ events?: { splits?: Record<string, { date?: unknown; numerator?: unknown; denominator?: unknown }> } }> } } | null)?.chart?.result?.[0];
  const raw = result?.events?.splits;
  if (!raw || typeof raw !== "object") return [];
  const out: SplitEvent[] = [];
  for (const [key, s] of Object.entries(raw)) {
    const ts = typeof s.date === "number" ? s.date : Number(key);
    const num = Number(s.numerator);
    const den = Number(s.denominator);
    if (!Number.isFinite(ts) || !(num > 0) || !(den > 0)) continue;
    out.push({ date: etParts(new Date(ts * 1000)).date, ratio: num / den });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** The product of the ratios of splits dated after `after` and on or before `upTo` (1 when none). */
export function splitFactor(splits: readonly SplitEvent[], after: string, upTo: string): number {
  let f = 1;
  for (const s of splits) if (s.date > after && s.date <= upTo) f *= s.ratio;
  return f;
}

/** The product of the ratios of splits dated after `date` (1 when none). */
export function splitFactorAfter(splits: readonly SplitEvent[], date: string): number {
  let f = 1;
  for (const s of splits) if (s.date > date) f *= s.ratio;
  return f;
}
