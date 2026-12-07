/**
 * 23m: shares outstanding, point in time, from SEC EDGAR company facts
 * (`data.sec.gov/api/xbrl/companyfacts/CIK##########.json`, `dei:EntityCommonStockSharesOutstanding`).
 * Each value is the cover-page count a filing reported; it's known from the filing's date on. The
 * company facts file gives the filing date, not the acceptance time, so a value is used from the
 * session after that date (a filing accepted after the close is never used early).
 *
 * One filing can report several values with the same `end` (one per share class when the issuer files
 * them without a class dimension): they're summed. Different `end` dates inside one filing keep the
 * newest.
 */

export const COMPANY_FACTS_URL = "https://data.sec.gov/api/xbrl/companyfacts";
export const companyFactsUrl = (cik10: string) => `${COMPANY_FACTS_URL}/CIK${cik10}.json`;

export interface SharesRow {
  /** The filing date (YYYY-MM-DD). */
  filed: string;
  /** The date the count is as of. */
  end: string;
  shares: number;
  form: string | null;
}

interface FactUnit {
  end?: unknown;
  val?: unknown;
  accn?: unknown;
  filed?: unknown;
  form?: unknown;
}

const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** The shares-outstanding rows of a company facts JSON, one per filing, oldest filing first. */
export function parseSharesOutstanding(json: unknown): SharesRow[] {
  const units = (json as { facts?: { dei?: { EntityCommonStockSharesOutstanding?: { units?: { shares?: FactUnit[] } } } } })?.facts?.dei?.EntityCommonStockSharesOutstanding?.units?.shares;
  if (!Array.isArray(units)) return [];
  const byFiling = new Map<string, { filed: string; end: string; vals: number[]; form: string | null }>();
  for (const u of units) {
    const val = typeof u.val === "number" ? u.val : Number(u.val);
    if (!isDate(u.filed) || !isDate(u.end) || !Number.isFinite(val) || !(val > 0)) continue;
    const key = typeof u.accn === "string" && u.accn ? u.accn : `${u.filed}|${String(u.form ?? "")}`;
    const cur = byFiling.get(key);
    if (!cur || u.end > cur.end) byFiling.set(key, { filed: u.filed, end: u.end, vals: [val], form: typeof u.form === "string" ? u.form : null });
    else if (u.end === cur.end) cur.vals.push(val);
  }
  return [...byFiling.values()]
    .map((r) => ({ filed: r.filed, end: r.end, shares: r.vals.reduce((s, v) => s + v, 0), form: r.form }))
    .sort((a, b) => (a.filed === b.filed ? a.end.localeCompare(b.end) : a.filed.localeCompare(b.filed)));
}

/** The newest count filed strictly before `session` (null when none). Ties on the filing date keep the later `end`. */
export function sharesOutstandingAt(rows: readonly SharesRow[], session: string): SharesRow | null {
  let best: SharesRow | null = null;
  for (const r of rows) {
    if (r.filed >= session) continue;
    if (!best || r.filed > best.filed || (r.filed === best.filed && r.end > best.end)) best = r;
  }
  return best;
}
