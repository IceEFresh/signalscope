/**
 * 23b: BLS release dates from the archived-release index pages (www.bls.gov/bls/news-release/<kind>.htm).
 * Each archived release is linked as /news.release/archives/<kind>_MMDDYYYY.pdf (or .htm), so the
 * release date is in the file name, as for the 2021-11 → 2024-11 rows (#117). All three releases
 * are at 08:30 ET.
 */
import type { MacroEventType } from "./macro-calendar";

export const BLS_KINDS = { empsit: "NFP", cpi: "CPI", ppi: "PPI" } as const satisfies Record<string, MacroEventType>;
export type BlsKind = keyof typeof BLS_KINDS;
export const BLS_INDEX_URL = (k: BlsKind) => `https://www.bls.gov/bls/news-release/${k}.htm`;
export const BLS_RELEASE_TIME = "08:30";

export interface BlsRow {
  event: MacroEventType;
  date: string;
  time: string;
  source: string;
}

/**
 * The archived releases of one kind dated from..to (inclusive), one row per date (the PDF link
 * when both a PDF and an HTML file exist), oldest first.
 */
export function blsArchiveRows(html: string, kind: BlsKind, from: string, to: string): BlsRow[] {
  const byDate = new Map<string, BlsRow>();
  const re = new RegExp(`href="((?:https?://www\\.bls\\.gov)?/news\\.release/archives/${kind}_(\\d{2})(\\d{2})(\\d{4})\\.(pdf|htm))"`, "gi");
  for (const m of html.matchAll(re)) {
    const [, path, mm, dd, yyyy, ext] = m;
    const date = `${yyyy}-${mm}-${dd}`;
    const d = new Date(`${date}T12:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) continue;
    if (date < from || date > to) continue;
    const source = path.startsWith("http") ? path : `https://www.bls.gov${path}`;
    const prev = byDate.get(date);
    if (prev && !(ext.toLowerCase() === "pdf" && prev.source.endsWith(".htm"))) continue;
    byDate.set(date, { event: BLS_KINDS[kind], date, time: BLS_RELEASE_TIME, source });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Calendar months from..to (YYYY-MM) with no release, and months with more than one (a reschedule or a special release to check). */
export function blsMonthGaps(rows: readonly BlsRow[], from: string, to: string): { missing: string[]; multiple: string[] } {
  const count = new Map<string, number>();
  for (const r of rows) count.set(r.date.slice(0, 7), (count.get(r.date.slice(0, 7)) ?? 0) + 1);
  const missing: string[] = [];
  const multiple: string[] = [];
  let [y, m] = from.slice(0, 7).split("-").map(Number);
  const end = to.slice(0, 7);
  for (;;) {
    const k = `${y}-${String(m).padStart(2, "0")}`;
    if (k > end) break;
    const n = count.get(k) ?? 0;
    if (n === 0) missing.push(k);
    if (n > 1) multiple.push(k);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return { missing, multiple };
}
