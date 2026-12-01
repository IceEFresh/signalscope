/**
 * 23e research universe (Chris, 2026-12-01; PHASE3-PREREG "Research universe"). Exploration and vault
 * datasets use every common stock in the Nasdaq Trader symbol directory (NYSE, Nasdaq, NYSE American)
 * that passed the research base screen (price ≥ $5, 63-session average volume ≥ 1M, ATR14 ≥ $1.00)
 * on at least one session in the window. The live harvest universe (PR 1-0) is unchanged.
 *
 * Survivorship: the directory lists today's symbols, so names delisted before today are missing.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DailyBar } from "./bar-metrics";
import { barDateOf } from "./backfill";
import { baseScreenOn, RESEARCH_SCREEN_BASE } from "./finviz-screens";
import type { DirectoryListing } from "./symbol-directory";

/** Nasdaq Trader listing-exchange codes kept: N = NYSE, Q = Nasdaq, A = NYSE American. (P = NYSE Arca, Z = Cboe BZX, V = IEX are ETF-heavy venues.) */
export const RESEARCH_EXCHANGES: ReadonlySet<string> = new Set(["N", "Q", "A"]);
/** Funds the directory doesn't flag as ETFs (closed-end and interval funds). parseNasdaqTraded already drops ETFs, warrants, units, rights, preferreds and notes. */
const FUND = /\b(fund|etn|exchange[- ]traded)\b/i;

export const RESEARCH_UNIVERSE_FILE = "research-universe.json";
export const SURVIVORSHIP_NOTE_23E =
  "Symbols come from today's Nasdaq Trader directory, so names delisted before today are missing (survivorship). A vault KEEP goes forward as a paper test.";

/** The directory listings eligible for the research universe (before the base screen). */
export function researchDirectory(listings: readonly DirectoryListing[]): DirectoryListing[] {
  return listings.filter((l) => RESEARCH_EXCHANGES.has(l.listingExchange) && !FUND.test(l.name));
}

/** Sessions in the window on which the research base screen passed (bars ≤ D only). */
export function baseScreenSessions(bars: readonly DailyBar[], atr: ReadonlyArray<number | null>, sessions: ReadonlySet<string>): number {
  let n = 0;
  for (let i = 0; i < bars.length; i++) {
    const d = barDateOf(bars[i]);
    if (d && sessions.has(d) && baseScreenOn(bars, i, atr, RESEARCH_SCREEN_BASE) === true) n++;
  }
  return n;
}

export interface ResearchUniverseFile {
  rule: string;
  window: { from: string; to: string };
  builtAt: string;
  directoryCount: number;
  eligible: number;
  fetched: number;
  failed: number;
  /** Symbols that passed on ≥ 1 session: the research symbol list. */
  symbols: string[];
  /** The PR 1-0 universe (today's members) when the run could read it; null otherwise. */
  oldUniverse: string[] | null;
  counts: { before: number; after: number; added: number; oldUniverseNotPassing: number };
  survivorship: string;
}

export interface ResearchUniverse {
  symbols: ReadonlySet<string>;
  oldUniverse: ReadonlySet<string> | null;
  file: ResearchUniverseFile;
}

/** The research universe built for an output root, or null when none has been built (old universe). */
export function loadResearchUniverse(root: string): ResearchUniverse | null {
  const p = join(root, RESEARCH_UNIVERSE_FILE);
  if (!existsSync(p)) return null;
  const file = JSON.parse(readFileSync(p, "utf8")) as ResearchUniverseFile;
  if (!Array.isArray(file.symbols)) throw new Error(`${p}: no symbols list`);
  return { symbols: new Set(file.symbols), oldUniverse: file.oldUniverse ? new Set(file.oldUniverse) : null, file };
}

/** The line every research report carries: which symbol set it ran on. */
export function universeLine(u: ResearchUniverse | null, used: number): string {
  if (!u) return `Universe: old (the cached PR 1-0 members, ${used} symbols; no ${RESEARCH_UNIVERSE_FILE}). Results are labelled "old universe".`;
  const f = u.file;
  return `Universe: 23e research (${f.rule}; ${f.symbols.length} symbols passed in ${f.window.from}..${f.window.to}, ${used} with bars here; ${f.counts.added} added to the old cache). ${f.survivorship}`;
}
