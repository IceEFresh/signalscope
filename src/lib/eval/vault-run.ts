/**
 * 23v: the vault runner's reading, kept apart from the rules in vault.ts. It reads only files under the root it
 * is given (scripts/output/vault for a vault run), with the same per-symbol code as the 5-year exploration
 * (e3-symbol.ts). No database, no network.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseChartBars, type DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { BENCHMARK_SYMBOL } from "@/lib/harvester/universe/snapshot";
import { backfillSessions, barDateOf } from "@/lib/harvester/universe/backfill";
import { SECTOR_ETFS, industryEtfFor } from "@/lib/harvester/universe/sector-rotation";
import type { UniverseProfiles } from "@/lib/harvester/universe/store";
import { RESEARCH_SCREEN_BASE } from "@/lib/harvester/universe/finviz-screens";
import { loadResearchUniverse, type ResearchUniverse } from "@/lib/harvester/universe/research-universe";
import { earningsFromFile } from "@/lib/harvester/edgar-earnings";
import type { MacroEvent } from "@/lib/harvester/macro-calendar";
import { alignmentSeries, type Alignment } from "./aligned";
import type { FunnelContext, FunnelTrade } from "./funnel-sim";
import { dispersionRegime, type Regime } from "./explore-e15";
import { newHtfTagger } from "./htf-tagger";
import { spyRegimeByDate } from "./stp-sim";
import { e3SymbolTrades, layersFor, symbolInputFor } from "./e3-symbol";
import { LEDGER_PATH, parseLedger, type CoverageShares, type LedgerEntry } from "./vault";

/** 23x: the vault and bar ledger, outside git (empty if the file doesn't exist yet). */
export function readLedger(path = LEDGER_PATH): LedgerEntry[] {
  return parseLedger(existsSync(path) ? readFileSync(path, "utf8") : null);
}
/** Appends to the ledger (never rewrites it). */
export function appendLedger(text: string, path = LEDGER_PATH): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, text);
}

export const dirsOf = (root: string) => ({
  bars: join(root, "backfill-bars"),
  etfs: join(root, "backfill-etf-bars"),
  earnings: join(root, "backfill-earnings"),
});

const loader = (now: Date) => (dir: string, sym: string): DailyBar[] | null => {
  const p = join(dir, `${sym}.json`);
  return existsSync(p) ? parseChartBars(JSON.parse(readFileSync(p, "utf8")), now) : null;
};
const dayBefore = (d: string) => new Date(Date.parse(`${d}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const sectorEtfList = () => [...new Set(Object.values(SECTOR_ETFS))];

/** The trigger sessions from `from` to `to` inclusive, from the root's SPY bars. */
export function windowSessions(root: string, from: string, to: string, now = new Date()): string[] {
  const spy = loader(now)(dirsOf(root).bars, BENCHMARK_SYMBOL);
  if (!spy) throw new Error(`${dirsOf(root).bars}/${BENCHMARK_SYMBOL}.json not found`);
  return backfillSessions(spy, dayBefore(from), to);
}

/**
 * The preflight counts for one root, over its research universe's window: shares only, no simulation and no
 * result. All null when the root has no research universe or no SPY bars.
 */
export function coverageShares(root: string, profiles: UniverseProfiles, now = new Date()): CoverageShares & { symbols: number; withBars: number; sessions: number; window: string } {
  const none = { bars: null, sectorEtfs: null, earnings: null, profiles: null, symbols: 0, withBars: 0, sessions: 0, window: "–" };
  const research = loadResearchUniverse(root);
  const d = dirsOf(root);
  if (!research || !existsSync(join(d.bars, `${BENCHMARK_SYMBOL}.json`))) return none;
  const { from, to } = research.file.window;
  const sessions = windowSessions(root, from, to, now);
  const symbols = [...research.symbols].filter((s) => s !== BENCHMARK_SYMBOL);
  const withBars = symbols.filter((s) => existsSync(join(d.bars, `${s}.json`)));
  const load = loader(now);
  const sessionSet = new Set(sessions);
  const etfShares = sectorEtfList().map((e) => {
    const b = load(d.etfs, e);
    if (!b || !sessions.length) return 0;
    return new Set(b.map(barDateOf).filter((x): x is string => x != null && sessionSet.has(x))).size / sessions.length;
  });
  const first = sessions[0] ?? from;
  const earn = withBars.filter((s) => {
    const p = join(d.earnings, `${s}.json`);
    if (!existsSync(p)) return false;
    const f = earningsFromFile(JSON.parse(readFileSync(p, "utf8")) as unknown);
    return f != null && f <= first;
  }).length;
  const share = (n: number, of: number) => (of ? n / of : null);
  return {
    bars: share(withBars.length, symbols.length),
    sectorEtfs: etfShares.length ? etfShares.reduce((a, b) => a + b, 0) / etfShares.length : null,
    earnings: share(earn, withBars.length),
    profiles: share(withBars.filter((s) => profiles[s]?.sector).length, withBars.length),
    symbols: symbols.length,
    withBars: withBars.length,
    sessions: sessions.length,
    window: `${from}..${to}`,
  };
}

/** 23ac: SPY and the sector ETFs for a regime: SPY from the ETF cache (it has the longer warm-up) else the chart cache. */
function regimeBars(root: string, now: Date): { spy: DailyBar[]; etfs: Map<string, DailyBar[]> } {
  const d = dirsOf(root);
  const load = loader(now);
  return { spy: load(d.etfs, BENCHMARK_SYMBOL) ?? load(d.bars, BENCHMARK_SYMBOL) ?? [], etfs: new Map(sectorEtfList().map((e) => [e, load(d.etfs, e) ?? []])) };
}

/** 23ac: the session dates of each of those, for the warm-up coverage count. */
export function regimeDates(root: string, now = new Date()): Map<string, string[]> {
  const { spy, etfs } = regimeBars(root, now);
  return new Map([[BENCHMARK_SYMBOL, spy] as const, ...etfs].map(([sym, bars]) => [sym, bars.map(barDateOf).filter((x): x is string => x != null)]));
}

/** 23ac: E15b on a root, by the exploration's own function. */
export function rootDispersionRegime(root: string, now = new Date()): Regime {
  const { spy, etfs } = regimeBars(root, now);
  return dispersionRegime(spy, etfs);
}

/**
 * The E3 base trades (23k) on a root, exactly as `simulate-aligned --explore e3` builds them: the root's SPY
 * and ETF bars for the layers and the 23j context, its research universe for the symbols, its EDGAR earnings,
 * and `profiles` (the research-run layer profiles) for the sector and industry ETFs. Triggers only on
 * `sessionList`; bars after the last session are read only to exit trades.
 */
export function e3BaseTrades(opts: { root: string; sessionList: readonly string[]; profiles: UniverseProfiles; events: readonly MacroEvent[]; now?: Date; progress?: (n: number, of: number) => void; controlRegime?: Regime }): { trades: FunnelTrade[]; used: number; research: ResearchUniverse } {
  const now = opts.now ?? new Date();
  const d = dirsOf(opts.root);
  const load = loader(now);
  const spy = load(d.bars, BENCHMARK_SYMBOL);
  if (!spy) throw new Error(`${d.bars}/${BENCHMARK_SYMBOL}.json not found`);
  const research = loadResearchUniverse(opts.root);
  if (!research) throw new Error(`${opts.root}/research-universe.json not found: the vault uses the 23e symbol rule, as the exploration did`);
  const allSessions = [...new Set(spy.map(barDateOf).filter((x): x is string => x != null))].sort();
  const spyCloseOn = new Map(spy.map((b) => [barDateOf(b) ?? "", b.close]));
  const sessions = new Set(opts.sessionList);
  const ctx: FunnelContext = { sessions: allSessions, events: opts.events, regime: spyRegimeByDate(spy), researchBase: RESEARCH_SCREEN_BASE };
  const align = new Map<string, Map<string, Alignment>>([[BENCHMARK_SYMBOL, alignmentSeries(spy, barDateOf)]]);
  if (existsSync(d.etfs))
    // 23ac: an SPY file in the ETF cache is the regime's warm-up only; the market layer keeps the chart cache's SPY
    for (const f of readdirSync(d.etfs).filter((x) => x.endsWith(".json") && x !== `${BENCHMARK_SYMBOL}.json`)) {
      const sym = f.replace(/\.json$/, "");
      align.set(sym, alignmentSeries(load(d.etfs, sym)!, barDateOf));
    }
  const htf = newHtfTagger((sym) => (sym === BENCHMARK_SYMBOL ? spy : load(d.etfs, sym)), sectorEtfList());
  const cached = existsSync(d.bars) ? readdirSync(d.bars).filter((f) => f.endsWith(".json") && f !== `${BENCHMARK_SYMBOL}.json`).map((f) => f.replace(/\.json$/, "")).sort() : [];
  const symbols = cached.filter((s) => research.symbols.has(s));
  const trades: FunnelTrade[] = [];
  let used = 0;
  for (const [n, symbol] of symbols.entries()) {
    let bars: DailyBar[];
    try {
      bars = load(d.bars, symbol)!;
    } catch {
      continue;
    }
    if (bars.length < 60) continue;
    used++;
    const ef = join(d.earnings, `${symbol}.json`);
    const efJson = existsSync(ef) ? (JSON.parse(readFileSync(ef, "utf8")) as unknown) : null;
    const prof = opts.profiles[symbol];
    const sectorEtf = prof?.sector ? SECTOR_ETFS[prof.sector] ?? null : null;
    const industryEtf = industryEtfFor(prof?.industry);
    const input = symbolInputFor(symbol, bars, sessions, efJson);
    const layers = layersFor(align, sectorEtf, industryEtf);
    const secBars = sectorEtf ? load(d.etfs, sectorEtf) : null;
    const regime = opts.controlRegime;
    const controlExclude = regime ? (k: number) => regime.get(barDateOf(bars[k]) ?? "") !== true : undefined;
    trades.push(...e3SymbolTrades({ input, layers, ctx, sessions, spyCloseOn, secBars, sectorEtf, industryEtf, htf, controlExclude }));
    opts.progress?.(n + 1, symbols.length);
  }
  htf.finish();
  const old = research.oldUniverse;
  for (const t of trades) t.inOldUniverse = old ? old.has(t.symbol) : null;
  return { trades, used, research };
}
