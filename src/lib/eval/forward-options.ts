/**
 * 23ah: forward options-flow tags on F1 and F3 trades (descriptive, log only: no test, no verdict, no rule).
 * No free historical options data exists, so OPTIONS_FLOW hits can only be tagged going forward, from the
 * Signal rows the harvest stores.
 *
 * Look-ahead clock (reviewer decision, Opus, 2026-12-15): "D's scan time" is 21:00 UTC on D, the same `scanStart`
 * funnel-sim.ts gives every simulated trade. The trigger is D's daily bar, so everything harvested on D (its 8:30 AM
 * ET run included) is known when the entry decision is made after D's close. A signal counts only if
 * `Signal.createdAt <= 21:00 UTC on D`. The window is 5 sessions: D and the 4 sessions before it. A session s owns
 * the signals and scans stored after the previous session's 21:00 UTC and up to s's 21:00 UTC (a weekend harvest
 * falls into Monday's interval).
 *
 * `opt_flow_5d` is null (never 0) when any session of the window has no completed harvest scan, when the window
 * isn't on the session list, or when the store couldn't be read: a missing day can't be told from a quiet one.
 * `opt_flow_bull_5d` is null on every trade: the Signal model has no direction field and every OPTIONS_FLOW row is
 * a call (options-flow.ts), so a bull / bear split can't be made (reviewer confirmed, 2026-12-15).
 */
import { barDateOf } from "@/lib/harvester/universe/backfill";
import type { Candidate, FunnelTrade, SymbolInput } from "./funnel-sim";

export const OPT_FLOW_SESSIONS = 5;

/** The stored rows the tags read: completed scans' start times and OPTIONS_FLOW signals. */
export interface OptionsFlowRows {
  scans: ReadonlyArray<{ startedAt: Date; status: string }>;
  signals: ReadonlyArray<{ symbol: string; createdAt: Date }>;
}
/** An injected reader (prisma in production, fixtures in tests): rows with `since < time <= until`. */
export type OptionsFlowReader = (since: Date, until: Date) => Promise<OptionsFlowRows>;

export interface OptionsFlowData {
  scanTimes: number[];
  bySymbol: Map<string, number[]>;
}

/** 21:00 UTC on session date D: the funnel's `scanStart` and this module's cutoff. */
export const scanCutoff = (d: string): Date => new Date(`${d}T21:00:00Z`);

export function buildOptionsFlow(rows: OptionsFlowRows): OptionsFlowData {
  const bySymbol = new Map<string, number[]>();
  for (const s of rows.signals) {
    const k = s.symbol.toUpperCase();
    const a = bySymbol.get(k) ?? [];
    a.push(s.createdAt.getTime());
    bySymbol.set(k, a);
  }
  return { scanTimes: rows.scans.filter((s) => s.status === "COMPLETED").map((s) => s.startedAt.getTime()), bySymbol };
}

/** The production reader: prisma, imported on first use so a run without a database never loads it. */
export const prismaOptionsFlowReader: OptionsFlowReader = async (since, until) => {
  const { prisma } = await import("@/lib/prisma");
  const [scans, signals] = await Promise.all([
    prisma.scan.findMany({ where: { startedAt: { gt: since, lte: until } }, select: { startedAt: true, status: true } }),
    prisma.signal.findMany({ where: { source: "OPTIONS_FLOW", createdAt: { gt: since, lte: until } }, select: { symbol: true, createdAt: true } }),
  ]);
  return { scans, signals };
};

/** opt_flow_5d for one symbol at D (null: not computable, see the header). */
export function optFlow5d(data: OptionsFlowData, sessions: readonly string[], symbol: string, d: string): number | null {
  const i = sessions.indexOf(d);
  if (i < OPT_FLOW_SESSIONS) return null; // needs the session before the window for its lower bound
  const edge = (k: number) => scanCutoff(sessions[k]).getTime();
  for (let k = i - OPT_FLOW_SESSIONS + 1; k <= i; k++) {
    if (!data.scanTimes.some((t) => t > edge(k - 1) && t <= edge(k))) return null;
  }
  const lo = edge(i - OPT_FLOW_SESSIONS);
  const hi = edge(i);
  return (data.bySymbol.get(symbol.toUpperCase()) ?? []).filter((t) => t > lo && t <= hi).length;
}

/** The tag hook for simulateFunnelSymbol: the options-flow tags at each candidate's trigger date D. */
export function fwdOptTag(input: SymbolInput, data: OptionsFlowData, sessions: readonly string[]): (c: Candidate) => Partial<FunnelTrade> {
  return (c) => {
    const d = barDateOf(input.bars[c.setup.i]);
    return { fwdOpt: { opt_flow_5d: d ? optFlow5d(data, sessions, input.symbol, d) : null, opt_flow_bull_5d: null } };
  };
}

/** The earliest `since` a run needs: the cutoff of the session before the first window of `from`. */
export function optFlowSince(sessions: readonly string[], from: string): Date {
  const i = sessions.findIndex((s) => s >= from);
  const k = Math.max(0, (i < 0 ? sessions.length : i) - OPT_FLOW_SESSIONS - 1);
  return scanCutoff(sessions[k] ?? from);
}
