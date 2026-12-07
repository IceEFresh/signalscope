/**
 * 23m: short-squeeze columns, point in time (docs/WORKFLOW.md 23m).
 * - FINRA short interest is used from its publication session on (finra.ts siPublicationSession: the 7th
 *   session after settlement), never from the settlement date.
 * - Shares outstanding (EDGAR company facts) from the session after its filing date.
 * - si_pct_out = short interest ÷ shares outstanding, in %: a short-float proxy that runs a little low
 *   (float < shares outstanding).
 * - days_to_cover = short interest ÷ the 20-session average volume ending at D; null when any of the 20
 *   volumes is missing.
 * - One split basis: FINRA short interest and the share count are raw shares at their own date, the bars
 *   are Yahoo split-adjusted. Both counts are converted by the splits dated after their own date, up to D
 *   (si_pct_out, so a reverse split between the filing and the report can't skew it), and the bars'
 *   volume is put on D's basis by dividing out the splits dated after D (a unit conversion only).
 *   Without the symbol's split list (`splits` null: the fetch failed) every column is null.
 * - si_change = % change vs the prior settlement (FINRA's previous position); null when a split fell
 *   between the two settlements.
 * - Ages in calendar days: D − the report's publication session; D − the share count's filing date.
 * F07 and F16–F19 are recomputed with si_pct_out in place of short float (labelled as the proxy), on the
 * 23e research base filter.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { siPublicationSession, type SiRow } from "@/lib/harvester/finra";
import { sharesOutstandingAt, type SharesRow } from "@/lib/harvester/shares-outstanding";
import { splitFactor, splitFactorAfter, type SplitEvent } from "@/lib/harvester/splits";
import { researchScreensOn } from "@/lib/harvester/universe/finviz-screens";

export const SQUEEZE_SI_MIN = 20;
export const DTC_SESSIONS = 20;
/** FINRA settles twice a month; a split this close before a settlement is between it and the previous one. */
const SI_PREV_DAYS = 20;

export interface SqueezeCols {
  si_pct_out: number | null;
  days_to_cover: number | null;
  si_change: number | null;
  si_age_days: number | null;
  so_age_days: number | null;
  si_settlement: string | null;
  /** F07 / F16–F19 with si_pct_out as the short-float proxy (null without it). */
  f07_proxy: boolean | null;
  f16_proxy: boolean | null;
  f17_proxy: boolean | null;
  f18_proxy: boolean | null;
  f19_proxy: boolean | null;
}

export const SQUEEZE_COLS = ["si_pct_out", "days_to_cover", "si_change", "si_age_days", "so_age_days", "si_settlement", "f07_proxy", "f16_proxy", "f17_proxy", "f18_proxy", "f19_proxy"] as const satisfies readonly (keyof SqueezeCols)[];

const DAY = 86_400_000;
const days = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);
const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

export interface SqueezeBase {
  si_pct_out: number | null;
  days_to_cover: number | null;
  si_change: number | null;
  si_age_days: number | null;
  so_age_days: number | null;
  si_settlement: string | null;
}

/**
 * The short-interest columns on every bar (bars ≤ D only). `sessions` is the market's session list
 * (SPY's), used for the publication rule.
 */
export function squeezeSeries(bars: readonly DailyBar[], si: readonly SiRow[], shares: readonly SharesRow[], sessions: readonly string[], splits: readonly SplitEvent[] | null): Array<SqueezeBase | null> {
  if (splits == null) return bars.map(() => null);
  const reports = si
    .map((r) => ({ r, pub: siPublicationSession(r.settlement, sessions) }))
    .filter((x): x is { r: SiRow; pub: string } => x.pub != null)
    .sort((a, b) => (a.pub === b.pub ? a.r.settlement.localeCompare(b.r.settlement) : a.pub.localeCompare(b.pub)));
  const out: Array<SqueezeBase | null> = [];
  let p = -1;
  let vol = 0;
  let missing = 0;
  const vOk = (k: number) => typeof bars[k].volume === "number" && Number.isFinite(bars[k].volume);
  for (let k = 0; k < bars.length; k++) {
    if (vOk(k)) vol += bars[k].volume;
    else missing++;
    if (k >= DTC_SESSIONS) {
      if (vOk(k - DTC_SESSIONS)) vol -= bars[k - DTC_SESSIONS].volume;
      else missing--;
    }
    const date = barDateOf(bars[k]);
    if (!date) {
      out.push(null);
      continue;
    }
    while (p + 1 < reports.length && reports[p + 1].pub <= date) p++;
    const rep = p >= 0 ? reports[p] : null;
    if (!rep) {
      out.push(null);
      continue;
    }
    const so = sharesOutstandingAt(shares, date);
    // The bars' volume is on today's basis; D's basis divides out the splits after D
    const avg = k >= DTC_SESSIONS - 1 && missing === 0 ? vol / DTC_SESSIONS / splitFactorAfter(splits, date) : null;
    const cur = rep.r.current;
    // Short interest at its settlement date and the share count at its as-of date, both at D's basis
    const siD = cur * splitFactor(splits, rep.r.settlement, date);
    const soD = so ? so.shares * splitFactor(splits, so.end, date) : null;
    out.push({
      si_pct_out: soD != null && soD > 0 ? round((100 * siD) / soD) : null,
      days_to_cover: avg != null && avg > 0 ? round(siD / avg) : null,
      // `previous` is the prior settlement's position (no date given): a split in the ~2 weeks before this
      // settlement puts the two on different bases, so the change is null then
      si_change: rep.r.previous != null && rep.r.previous > 0 && !splits.some((x) => x.date <= rep.r.settlement && days(x.date, rep.r.settlement) < SI_PREV_DAYS) ? round((100 * (cur - rep.r.previous)) / rep.r.previous) : null,
      si_age_days: days(rep.pub, date),
      so_age_days: so ? days(so.filed, date) : null,
      si_settlement: rep.r.settlement,
    });
  }
  return out;
}

/** A squeeze candidate day: si_pct_out ≥ 20%. */
export const isSqueezeDay = (s: SqueezeBase | null | undefined): boolean => s?.si_pct_out != null && s.si_pct_out >= SQUEEZE_SI_MIN;

/** The full columns at D: the base plus the short-float screens with the proxy. */
export function squeezeColsAt(bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, d: number, base: SqueezeBase | null): SqueezeCols {
  const pct = base?.si_pct_out ?? null;
  const s = researchScreensOn(bars, d, atr, { shortFloat: pct == null ? null : pct / 100 }).screens;
  return {
    si_pct_out: pct,
    days_to_cover: base?.days_to_cover ?? null,
    si_change: base?.si_change ?? null,
    si_age_days: base?.si_age_days ?? null,
    so_age_days: base?.so_age_days ?? null,
    si_settlement: base?.si_settlement ?? null,
    f07_proxy: s.F07,
    f16_proxy: s.F16,
    f17_proxy: s.F17,
    f18_proxy: s.F18,
    f19_proxy: s.F19,
  };
}
