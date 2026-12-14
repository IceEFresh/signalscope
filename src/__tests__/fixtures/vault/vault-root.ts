/**
 * 23v fixtures: a small output root written to a temp dir, in the layout the backfill scripts produce
 * (backfill-bars/, backfill-etf-bars/, backfill-earnings/, research-universe.json), from fixed random walks.
 * No network. `writeRoot` writes the same bars under any root, so the vault plumbing and the exploration path
 * can be compared on identical data.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";

/** Weekday bars from `start`, a seeded walk with an upward drift, large enough to pass the 23e base screen. */
export function walk(n: number, seed: number, start = "2016-01-04", base = 60, drift = 0.06): DailyBar[] {
  let s = seed;
  const r = () => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const out: DailyBar[] = [];
  let t = Date.parse(`${start}T14:30:00Z`) / 1000;
  let c = base;
  for (let k = 0; k < n; k++) {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86_400;
    const o = c + (r() - 0.5) * 1.5;
    c = Math.max(10, o + (r() - 0.5 + drift) * 4);
    out.push({ open: o, high: Math.max(o, c) + r() * 2, low: Math.min(o, c) - r() * 2, close: c, volume: Math.round(1.5e6 + r() * 3e6), time: t });
    t += 86_400;
  }
  return out;
}

export const chartJson = (bars: readonly DailyBar[]) => ({
  chart: {
    result: [
      {
        meta: {},
        timestamp: bars.map((b) => b.time),
        indicators: { quote: [{ open: bars.map((b) => b.open), high: bars.map((b) => b.high), low: bars.map((b) => b.low), close: bars.map((b) => b.close), volume: bars.map((b) => b.volume) }] },
      },
    ],
  },
});

export const SECTOR_ETFS_11 = ["XLB", "XLC", "XLE", "XLF", "XLI", "XLK", "XLP", "XLRE", "XLU", "XLV", "XLY"];
export const FIXTURE_SYMBOLS = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"];
export const FIXTURE_PROFILES: Record<string, { sector: string; industry: string }> = {
  AAA: { sector: "Technology", industry: "Semiconductors" },
  BBB: { sector: "Technology", industry: "Software - Infrastructure" },
  CCC: { sector: "Energy", industry: "Oil & Gas E&P" },
  DDD: { sector: "Healthcare", industry: "Biotechnology" },
  EEE: { sector: "Financial Services", industry: "Banks - Regional" },
  FFF: { sector: "Industrials", industry: "Aerospace & Defense" },
};

/** Writes the fixture root: SPY, the 11 sector ETFs, QQQ and DIA, six stocks, an earnings file for half of them. */
export function writeRoot(root: string, window: { from: string; to: string }, n = 1700): void {
  const bars = join(root, "backfill-bars");
  const etfs = join(root, "backfill-etf-bars");
  const earn = join(root, "backfill-earnings");
  for (const d of [bars, etfs, earn]) mkdirSync(d, { recursive: true });
  writeFileSync(join(bars, "SPY.json"), JSON.stringify(chartJson(walk(n, 7, "2016-01-04", 200, 0.08))));
  ["QQQ", "DIA", ...SECTOR_ETFS_11].forEach((e, k) => writeFileSync(join(etfs, `${e}.json`), JSON.stringify(chartJson(walk(n, 100 + k, "2016-01-04", 50 + k, 0.02 + 0.01 * (k % 5))))));
  FIXTURE_SYMBOLS.forEach((s, k) => writeFileSync(join(bars, `${s}.json`), JSON.stringify(chartJson(walk(n, 31 + 17 * k)))));
  FIXTURE_SYMBOLS.slice(0, 3).forEach((s) => writeFileSync(join(earn, `${s}.json`), JSON.stringify({ symbol: s, from: window.from, events: [] })));
  writeFileSync(
    join(root, "research-universe.json"),
    JSON.stringify({ rule: "fixture", window, builtAt: "2026-12-14", directoryCount: 6, eligible: 6, fetched: 6, failed: 0, symbols: FIXTURE_SYMBOLS, oldUniverse: null, counts: { before: 6, after: 6, added: 0, oldUniverseNotPassing: 0 }, survivorship: "fixture survivorship note" }),
  );
}
