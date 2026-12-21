/**
 * 23v: the E3 per-symbol step, shared by the exploration (`simulate-aligned --explore e3`, 23k) and the
 * vault runner (`simulate-aligned --vault --candidates`), so both use the same feature code. Moved out of
 * simulate-aligned.ts main() unchanged: the symbol input, the layer series and the E3 base trades with
 * their E3 extras and 23j columns.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { MARKET_ETFS } from "@/lib/harvester/universe/pyramid";
import { zigzag } from "@/lib/harvester/universe/swings";
import { earningsFromFile, earningsSessionsFromFile, egopSessionsFromFile } from "@/lib/harvester/edgar-earnings";
import type { Alignment } from "./aligned";
import type { LayerSeries } from "./aligned-sim";
import { p3k3Candidates } from "./aligned-v2-sim";
import { LEVEL_SWING_K } from "./funnel";
import { simulateFunnelSymbol, type Candidate, type FunnelContext, type FunnelTrade, type Population, type StopRule, type SymbolInput } from "./funnel-sim";
import { buildTf } from "./htf-features";
import type { newHtfTagger } from "./htf-tagger";
import { scanSymbol } from "./stp-sim";
import { e3Base, leaderFirstAt, sma20gt50At, weeklyTrendAt, weeklyTriggerAt, type E3Extras } from "./explore-e3";

/** A symbol's simulation input, as every simulate-aligned mode builds it. `efJson` is its EDGAR earnings file (or null). */
export function symbolInputFor(symbol: string, bars: DailyBar[], sessions: ReadonlySet<string>, efJson: unknown): SymbolInput {
  return {
    symbol,
    bars,
    scanned: scanSymbol(symbol, bars, sessions, undefined, efJson ? egopSessionsFromFile(efJson) : undefined),
    pivots: zigzag(bars, LEVEL_SWING_K),
    pyramid: { market: [null, null, null], sector: null, industry: null },
    earnings: efJson ? earningsSessionsFromFile(efJson) : undefined,
    earningsFrom: efJson ? earningsFromFile(efJson) : undefined,
  };
}

/** The P3-0k layer series for a symbol: its industry and sector ETF and the market ETFs, by date. */
export function layersFor(align: ReadonlyMap<string, ReadonlyMap<string, Alignment>>, sectorEtf: string | null, industryEtf: string | null): LayerSeries {
  return { industry: industryEtf ? align.get(industryEtf) ?? null : null, sector: sectorEtf ? align.get(sectorEtf) ?? null : null, market: MARKET_ETFS.map((e) => align.get(e) ?? null) };
}

export interface E3SymbolArgs {
  input: SymbolInput;
  layers: LayerSeries;
  ctx: FunnelContext;
  sessions: ReadonlySet<string>;
  spyCloseOn: ReadonlyMap<string, number>;
  /** The stock's sector ETF bars (null: no sector or no cached ETF). */
  secBars: readonly DailyBar[] | null;
  sectorEtf: string | null;
  industryEtf: string | null;
  htf: ReturnType<typeof newHtfTagger> | null;
  /** 23y E14: run the same base under another population name and initial stop. Unset: the E3 run. */
  run?: { population: Population; stopRule?: StopRule };
  /** 23ag: keep the matched control's fill and exit dates on each trade (portfolio simulation only). */
  controlDates?: boolean;
  /** 23ag2: keep the breakeven-release dates of each trade and its control (portfolio simulation only). */
  beDates?: boolean;
}

/** 23k: the F1 base (BUTN long, earnings ≤ 5 excluded) at size 1.0, tagged with E3's extras and the 23j columns. */
export function e3SymbolTrades(a: E3SymbolArgs): FunnelTrade[] {
  return e3SymbolRun(a).trades;
}

/** e3SymbolTrades with the simulation's counts. */
export function e3SymbolRun(a: E3SymbolArgs): ReturnType<typeof simulateFunnelSymbol> {
  const { input, layers, ctx } = a;
  const bars = input.bars;
  const c3 = p3k3Candidates(input, layers, ctx);
  const weekly = buildTf(bars, "w");
  const secWeekly = a.secBars ? buildTf(a.secBars, "w") : null;
  const secIndex = a.secBars ? new Map(a.secBars.map((b, i) => [barDateOf(b) ?? "", i])) : null;
  const tag = (c: Candidate): Partial<FunnelTrade> => {
    const d = c.setup.i;
    const sd = secIndex?.get(c.date);
    const extras: E3Extras = {
      sma20gt50: sma20gt50At(bars, d),
      leaderFirst: leaderFirstAt(bars, a.spyCloseOn, d),
      weeklyTrend: weeklyTrendAt(weekly, d),
      weeklyTrigger: weeklyTriggerAt(weekly, d),
      sectorWeeklyTrend: secWeekly && sd != null ? weeklyTrendAt(secWeekly, sd) : null,
    };
    return { e3: extras } as Partial<FunnelTrade>;
  };
  const r = simulateFunnelSymbol(input, c3, a.run?.population ?? "e3_base", "stop", ctx, { member: e3Base, size: () => 1, tag, ...(a.run?.stopRule ? { stopRule: a.run.stopRule } : {}), ...(a.controlDates ? { controlDates: true } : {}), ...(a.beDates ? { beDates: true } : {}) });
  a.htf?.tag(r.trades, bars, a.sessions, a.sectorEtf, a.industryEtf);
  return r;
}
