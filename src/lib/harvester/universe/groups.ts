/**
 * 23o: the one sector / industry map (groups.json), typed. sector-rotation.ts derives SECTOR_ETFS,
 * INDUSTRY_ETFS and the fetch lists from here, so every caller (live sector rotation, the layers, RS20
 * vs sector, E3, 23j, 23o) reads the same file. No other ETF map may exist under src/ (a test checks).
 */
import groupsJson from "./groups.json";

export type Weight = "cap" | "equal";
export interface SectorGroup {
  sector: string;
  etf: string;
  twin: string;
}
export interface IndustryGroup {
  etf: string;
  weight: Weight;
  industries: string[];
  kind?: "industry" | "unmapped" | "theme";
}
export interface GroupsFile {
  version: number;
  sectors: SectorGroup[];
  industryEtfs: IndustryGroup[];
  extraEtfs: IndustryGroup[];
  macroEtfs: string[];
  marketTwins: Array<{ etf: string; twin: string }>;
  size: { small: string; large: string };
}

export const GROUPS: GroupsFile = groupsJson as GroupsFile;

/**
 * Yahoo has served industry names with an em dash ("Software—Application") and with a spaced hyphen
 * ("Software - Application"). Normalize em dash, en dash and a spaced hyphen to one form before any
 * lookup. A hyphen inside a word is kept.
 */
export function normalizeIndustry(industry: string): string {
  return industry.replace(/\s*[—–]\s*/g, "—").replace(/\s+-\s+/g, "—").replace(/\s+/g, " ").trim();
}

/** Yahoo sector → SPDR sector ETF. */
export function sectorEtfMap(g: GroupsFile = GROUPS): Record<string, string> {
  return Object.fromEntries(g.sectors.map((s) => [s.sector, s.etf]));
}

/** Yahoo industry → its primary ETF (the first industryEtfs entry listing it). */
export function primaryIndustryMap(g: GroupsFile = GROUPS): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of g.industryEtfs) for (const ind of e.industries) if (!(ind in out)) out[ind] = e.etf;
  return out;
}

/** Every equity group ETF (sector, industry, extra) with the normalized industries it covers; sectors cover by sector name. */
export interface GroupEtf {
  etf: string;
  role: "sector" | "industry" | "extra";
  kind: "sector" | "industry" | "unmapped" | "theme";
  weight: Weight;
  sector: string | null;
  industries: string[];
  /** A real equal-weight twin ETF, or null (then the synthetic index of its industries, if any). */
  twin: string | null;
}

export function groupEtfs(g: GroupsFile = GROUPS): GroupEtf[] {
  return [
    ...g.sectors.map((s): GroupEtf => ({ etf: s.etf, role: "sector", kind: "sector", weight: "cap", sector: s.sector, industries: [], twin: s.twin })),
    ...g.industryEtfs.map((e): GroupEtf => ({ etf: e.etf, role: "industry", kind: "industry", weight: e.weight, sector: null, industries: e.industries.map(normalizeIndustry), twin: null })),
    ...g.extraEtfs.map((e): GroupEtf => ({ etf: e.etf, role: "extra", kind: e.kind ?? "industry", weight: e.weight, sector: null, industries: e.industries.map(normalizeIndustry), twin: null })),
  ];
}

/** The real equal-weight twins (sector SPDR → Invesco RSP*, SPY → RSP, QQQ → QQEW). */
export function realTwins(g: GroupsFile = GROUPS): Record<string, string> {
  return Object.fromEntries([...g.sectors.map((s) => [s.etf, s.twin] as const), ...g.marketTwins.map((m) => [m.etf, m.twin] as const)]);
}

/** Twin tickers that are fetched for research only (not in the live rotation fetch). */
export function twinEtfs(g: GroupsFile = GROUPS): string[] {
  return [...new Set(Object.values(realTwins(g)))].sort();
}
