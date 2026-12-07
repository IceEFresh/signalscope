/**
 * 23j: attaches the HTF assessment features (htf-features.ts) to every trade of a run, symbol by symbol.
 * Context series (sector ETF, industry ETF, SPY / QQQ / DIA / IWM) are cached by date across symbols. The
 * 26-week RS percentile is cross-sectional, so it's filled by finish() once every symbol has been read.
 * Log only: nothing here feeds a population, gate or score.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import type { FunnelTrade } from "./funnel-sim";
import { buildTf, CONTEXT_SYMBOL, percentileOf, sectorRank, seriesFeaturesAt, TFS, type Features, type Tf, type TfSeries } from "./htf-features";

/** 26 weeks in sessions. */
export const RS26_SESSIONS = 130;

interface Series {
  daily: readonly DailyBar[];
  tfs: Record<Tf, TfSeries>;
  index: Map<string, number>;
}

const seriesOf = (daily: readonly DailyBar[]): Series => ({
  daily,
  tfs: Object.fromEntries(TFS.map((tf) => [tf, buildTf(daily, tf)])) as Record<Tf, TfSeries>,
  index: new Map(daily.map((b, i) => [barDateOf(b) ?? "", i])),
});

const ret = (s: Series | null, date: string, n: number): number | null => {
  const k = s?.index.get(date);
  if (s == null || k == null || k < n || !(s.daily[k - n].close > 0)) return null;
  return s.daily[k].close / s.daily[k - n].close - 1;
};

export function newHtfTagger(loadBars: (symbol: string) => readonly DailyBar[] | null, sectorEtfs: readonly string[]) {
  const cache = new Map<string, Series | null>();
  const get = (sym: string | null): Series | null => {
    if (!sym) return null;
    if (!cache.has(sym)) {
      const b = loadBars(sym);
      cache.set(sym, b && b.length ? seriesOf(b) : null);
    }
    return cache.get(sym)!;
  };
  const ctx = new Map<string, Features>();
  const rsByDate = new Map<string, number[]>();
  const pending: Array<{ t: FunnelTrade; r: number }> = [];
  // 23n: each trade's 26-week returns on the sessions D−n … D, turned into percentiles by finish()
  const paths: Array<{ t: FunnelTrade; dates: string[]; rs: Array<number | null>; apply: (t: FunnelTrade, pcts: Array<number | null>) => void }> = [];

  /** A context series' prefixed features at a date (cached). */
  const contextAt = (prefix: string, sym: string | null, date: string, withRs: boolean): Features => {
    const key = `${prefix}|${sym}|${date}`;
    const hit = ctx.get(key);
    if (hit) return hit;
    const s = get(sym);
    const d = s?.index.get(date);
    const out: Features = {};
    if (s && d != null) {
      const spy = get("SPY");
      const f = seriesFeaturesAt(s.daily, s.tfs, d, withRs ? { spy: spy?.tfs ?? null } : {});
      for (const k of Object.keys(f)) out[`${prefix}_${k}`] = f[k];
    }
    ctx.set(key, out);
    return out;
  };

  return {
    /** Tags one symbol's trades (all populations) and records the symbol's 26-week returns for the percentile. */
    tag(trades: readonly FunnelTrade[], bars: readonly DailyBar[], sessions: ReadonlySet<string>, sectorEtf: string | null, industryEtf: string | null): void {
      const me = seriesOf(bars);
      for (const [date, k] of me.index)
        if (sessions.has(date) && k >= RS26_SESSIONS && bars[k - RS26_SESSIONS].close > 0) {
          const r = bars[k].close / bars[k - RS26_SESSIONS].close - 1;
          (rsByDate.get(date) ?? rsByDate.set(date, []).get(date)!).push(r);
        }
      if (!trades.length) return;
      const spy = get("SPY");
      const sec = get(sectorEtf);
      const byDate = new Map<string, Features>();
      for (const t of trades) {
        const d = me.index.get(t.scanId);
        if (d == null) continue;
        let f = byDate.get(t.scanId);
        if (!f) {
          f = { ...seriesFeaturesAt(bars, me.tfs, d, { spy: spy?.tfs ?? null, sec: sec?.tfs ?? null, fvg: true }) };
          for (const [p, n] of [["sec_rank_1w", 5], ["sec_rank_1m", 21], ["sec_rank_1q", 63]] as const)
            f[p] = sectorRank(new Map(sectorEtfs.map((e) => [e, ret(get(e), t.scanId, n)])), sectorEtf);
          Object.assign(f, contextAt("sec", sectorEtf, t.scanId, true), contextAt("ind", industryEtf, t.scanId, true));
          for (const [p, sym] of Object.entries(CONTEXT_SYMBOL)) Object.assign(f, contextAt(p, sym, t.scanId, false));
          byDate.set(t.scanId, f);
        }
        t.htf = { ...f, rs26_pct: null };
        const r = d >= RS26_SESSIONS && bars[d - RS26_SESSIONS].close > 0 ? bars[d].close / bars[d - RS26_SESSIONS].close - 1 : null;
        if (r != null) pending.push({ t, r });
      }
    },
    /**
     * 23n: records each trade's 26-week return on the n sessions before D and on D; finish() turns them into
     * percentiles across the symbols read on each of those dates (all known at their own date) and calls apply.
     */
    rsPath(trades: readonly FunnelTrade[], bars: readonly DailyBar[], n: number, apply: (t: FunnelTrade, pcts: Array<number | null>) => void): void {
      const index = new Map(bars.map((b, i) => [barDateOf(b) ?? "", i]));
      for (const t of trades) {
        const d = index.get(t.scanId);
        if (d == null) continue;
        const dates: string[] = [];
        const rs: Array<number | null> = [];
        for (let j = d - n; j <= d; j++) {
          dates.push(j >= 0 ? barDateOf(bars[j]) ?? "" : "");
          rs.push(j >= RS26_SESSIONS && bars[j - RS26_SESSIONS].close > 0 ? bars[j].close / bars[j - RS26_SESSIONS].close - 1 : null);
        }
        paths.push({ t, dates, rs, apply });
      }
    },
    /** Fills each trade's 26-week RS percentile across every symbol read on its trigger date. */
    finish(): void {
      for (const a of rsByDate.values()) a.sort((x, y) => x - y);
      for (const { t, r } of pending) if (t.htf) t.htf.rs26_pct = percentileOf(rsByDate.get(t.scanId) ?? [], r);
      for (const { t, dates, rs, apply } of paths) apply(t, rs.map((r, k) => (r == null || !dates[k] ? null : percentileOf(rsByDate.get(dates[k]) ?? [], r))));
    },
  };
}
