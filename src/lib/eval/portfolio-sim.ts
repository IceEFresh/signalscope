/**
 * 23ag Portfolio simulation of E15b and the BUTN-long base (docs/WORKFLOW.md 23ag; Chris, 2026-12-14).
 * Is E15b tradable as a portfolio? Every earlier test is per-trade R at size 1.0. This turns the same
 * trades into one equity curve under position and risk caps. Descriptive, not a test: no verdict, no count
 * of tries, no experiment-log row, no rule change. It writes no trade logic: the trades come from
 * `e3SymbolTrades` (the E3 base, exit B, headline ATR14 at D ≥ $1.50) and the E15b regime from `dispersionRegime`.
 *
 * To run it alone on the NAS (from the repo root):
 *   docker compose --profile harvest build harvester && docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$(git rev-parse --short HEAD)" harvester npx tsx scripts/simulate-aligned.ts --years 5 --portfolio
 *
 * Rules (constants, all printed in the report):
 * - Equity is realized: a trade's P&L is booked on its exit date, so equity compounds at exit dates only.
 * - Each trade risks `riskPct` of the equity at its entry date; P&L = R × that risk.
 * - At most `maxPositions` open positions and at most `maxOpenRisk` of equity at risk in total.
 * - Trades are taken in entry-date order, ties by symbol. One that would break a cap is skipped and counted
 *   (the position cap is checked first, then the open-risk cap).
 * - Same-day ordering: on one date, entries are processed before exits. A position that exits on D still
 *   holds its slot and its risk on D, and the equity a D entry is sized from does not yet include D's exits.
 *   (The conservative reading; the opposite order would let a freed slot be reused the same session.)
 * - No costs beyond those already in R.
 */
import type { FunnelTrade } from "./funnel-sim";

export interface PfRules {
  startEquity: number;
  riskPct: number;
  maxPositions: number;
  /** Total open risk as a share of equity. */
  maxOpenRisk: number;
}

export const PORTFOLIO_RULES: PfRules = { startEquity: 100_000, riskPct: 0.01, maxPositions: 10, maxOpenRisk: 0.06 };
export const PF_SENSITIVITY: ReadonlyArray<{ label: string; rules: Partial<PfRules> }> = [
  { label: "risk 0.5%", rules: { riskPct: 0.005 } },
  { label: "risk 2%", rules: { riskPct: 0.02 } },
  { label: "cap 5 positions", rules: { maxPositions: 5 } },
  { label: "cap 20 positions", rules: { maxPositions: 20 } },
];
export const PF_SAME_DAY_ORDER = "entries before exits on the same date (an exiting position still holds its slot and risk on its exit date; entries are sized from equity before that date's exits)";

/** One trade, reduced to what the portfolio needs. */
export interface PfTrade {
  symbol: string;
  /** Entry (fill) date and exit date, YYYY-MM-DD. */
  fill: string;
  exit: string;
  /** Net R of the trade's initial risk. */
  r: number;
}

export interface PfResult {
  rules: PfRules;
  taken: number;
  skippedPositions: number;
  skippedRisk: number;
  finalEquity: number;
  cagr: number | null;
  maxDd: number;
  ddPeakDate: string | null;
  ddTroughDate: string | null;
  /** The longest stretch below a prior equity high, in sessions (to the end of the data if never recovered). */
  underwaterSessions: number;
  maxConcurrent: number;
  medianConcurrent: number;
  shareAtCap: number | null;
  firstDate: string | null;
  lastDate: string | null;
  /** Realized P&L in dollars by exit year. */
  pnlByYear: Map<string, number>;
  /** Realized equity at each month end (months between the first entry and the last exit, filled forward). */
  monthEnd: Map<string, number>;
  monthlyReturns: Map<string, number>;
  /** Realized equity after each exit date, plus the start. */
  curve: Array<{ date: string; equity: number }>;
}

const byFillThenSymbol = (a: PfTrade, b: PfTrade) => (a.fill < b.fill ? -1 : a.fill > b.fill ? 1 : a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0);
const byExitThenSymbol = (a: { exit: string; symbol: string }, b: { exit: string; symbol: string }) => (a.exit < b.exit ? -1 : a.exit > b.exit ? 1 : a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0);

const median = (xs: readonly number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const lowerBound = (xs: readonly string[], v: string) => {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (xs[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
};

const monthOf = (d: string) => d.slice(0, 7);
const nextMonth = (m: string) => {
  const y = Number(m.slice(0, 4));
  const k = Number(m.slice(5, 7));
  return k === 12 ? `${y + 1}-01` : `${y}-${String(k + 1).padStart(2, "0")}`;
};

/**
 * Run the portfolio. `sessions` is the ascending list of trading dates, used for concurrency and
 * under-water counts; a date missing from it is placed at its lower bound.
 */
export function runPortfolio(input: readonly PfTrade[], sessions: readonly string[], rules: PfRules = PORTFOLIO_RULES): PfResult {
  const trades = input.filter((t) => t.fill && t.exit && t.exit >= t.fill && Number.isFinite(t.r)).sort(byFillThenSymbol);
  let equity = rules.startEquity;
  const open: Array<{ symbol: string; fill: string; exit: string; risk: number; pnl: number }> = [];
  const takenTrades: PfTrade[] = [];
  const points: Array<{ date: string; equity: number }> = [];
  const pnlByYear = new Map<string, number>();
  let skippedPositions = 0;
  let skippedRisk = 0;

  const book = (before: string | null) => {
    const due = open.filter((p) => before == null || p.exit < before).sort(byExitThenSymbol);
    for (const p of due) {
      open.splice(open.indexOf(p), 1);
      equity += p.pnl;
      const y = p.exit.slice(0, 4);
      pnlByYear.set(y, (pnlByYear.get(y) ?? 0) + p.pnl);
      // one curve point per date: the last booking of that date wins
      if (points.length && points[points.length - 1].date === p.exit) points[points.length - 1].equity = equity;
      else points.push({ date: p.exit, equity });
    }
  };

  for (const t of trades) {
    book(t.fill);
    if (open.length >= rules.maxPositions) {
      skippedPositions++;
      continue;
    }
    const openRisk = open.reduce((a, p) => a + p.risk, 0);
    const risk = rules.riskPct * equity;
    if (openRisk + risk > rules.maxOpenRisk * equity + 1e-9) {
      skippedRisk++;
      continue;
    }
    open.push({ symbol: t.symbol, fill: t.fill, exit: t.exit, risk, pnl: t.r * risk });
    takenTrades.push(t);
  }
  book(null);

  const first = takenTrades.length ? takenTrades.reduce((m, t) => (t.fill < m ? t.fill : m), takenTrades[0].fill) : null;
  const last = takenTrades.length ? takenTrades.reduce((m, t) => (t.exit > m ? t.exit : m), takenTrades[0].exit) : null;
  const curve = first ? [{ date: first, equity: rules.startEquity }, ...points] : points;

  // drawdown and time under water, on the realized curve
  let peak = rules.startEquity;
  let peakDate = first;
  let maxDd = 0;
  let ddPeakDate: string | null = null;
  let ddTroughDate: string | null = null;
  let uwStart: string | null = null;
  let underwater = 0;
  const idx = (d: string) => lowerBound(sessions, d);
  for (const p of curve.slice(1)) {
    if (p.equity >= peak) {
      if (uwStart != null) underwater = Math.max(underwater, idx(p.date) - idx(uwStart));
      uwStart = null;
      peak = p.equity;
      peakDate = p.date;
    } else {
      if (uwStart == null) uwStart = peakDate;
      const dd = p.equity / peak - 1;
      if (dd < maxDd) {
        maxDd = dd;
        ddPeakDate = peakDate;
        ddTroughDate = p.date;
      }
    }
  }
  if (uwStart != null && last) underwater = Math.max(underwater, idx(last) - idx(uwStart));

  // concurrency per session, from the first entry to the last exit
  let maxConcurrent = 0;
  let medianConcurrent = 0;
  let shareAtCap: number | null = null;
  if (first && last) {
    const lo = idx(first);
    const hi = Math.min(sessions.length, idx(last) + (sessions[idx(last)] === last ? 1 : 0));
    const diff = new Array<number>(sessions.length + 1).fill(0);
    for (const t of takenTrades) {
      const a = idx(t.fill);
      const b = Math.min(sessions.length, idx(t.exit) + (sessions[idx(t.exit)] === t.exit ? 1 : 0));
      if (b > a) {
        diff[a]++;
        diff[b]--;
      }
    }
    const counts: number[] = [];
    let run = 0;
    for (let i = 0; i < hi; i++) {
      run += diff[i];
      if (i >= lo) counts.push(run);
    }
    if (counts.length) {
      maxConcurrent = Math.max(...counts);
      medianConcurrent = median(counts);
      shareAtCap = counts.filter((c) => c >= rules.maxPositions).length / counts.length;
    }
  }

  // month ends and monthly returns
  const monthEnd = new Map<string, number>();
  const monthlyReturns = new Map<string, number>();
  if (first && last) {
    const lastOfMonth = new Map<string, number>();
    for (const p of curve) lastOfMonth.set(monthOf(p.date), p.equity);
    let prev = rules.startEquity;
    for (let m = monthOf(first); m <= monthOf(last); m = nextMonth(m)) {
      const eq = lastOfMonth.get(m) ?? prev;
      monthEnd.set(m, eq);
      monthlyReturns.set(m, eq / prev - 1);
      prev = eq;
    }
  }

  const days = first && last ? (Date.parse(last) - Date.parse(first)) / 86_400_000 : 0;
  const cagr = days > 0 && equity > 0 ? (equity / rules.startEquity) ** (365.25 / days) - 1 : null;
  return {
    rules,
    taken: takenTrades.length,
    skippedPositions,
    skippedRisk,
    finalEquity: equity,
    cagr,
    maxDd,
    ddPeakDate,
    ddTroughDate,
    underwaterSessions: underwater,
    maxConcurrent,
    medianConcurrent,
    shareAtCap,
    firstDate: first,
    lastDate: last,
    pnlByYear,
    monthEnd,
    monthlyReturns,
    curve,
  };
}

/** The trades of a set as portfolio inputs: fill and exit dates from the simulation, net R. */
export function pfTrades(ts: readonly Pick<FunnelTrade, "symbol" | "fillDate" | "exitDate" | "netR">[]): PfTrade[] {
  return ts.filter((t) => t.fillDate && t.exitDate).map((t) => ({ symbol: t.symbol, fill: t.fillDate, exit: t.exitDate, r: t.netR }));
}

/** The matched controls of a set as portfolio inputs (a trade without a control, or without control dates, is left out). */
export function pfControls(ts: readonly Pick<FunnelTrade, "symbol" | "controlNetR" | "controlFillDate" | "controlExitDate">[]): PfTrade[] {
  return ts.flatMap((t) => (t.controlNetR != null && t.controlFillDate && t.controlExitDate ? [{ symbol: t.symbol, fill: t.controlFillDate, exit: t.controlExitDate, r: t.controlNetR }] : []));
}

const money = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: 0 });
const pct = (x: number | null, d = 1) => (x == null ? "–" : `${(x * 100).toFixed(d)}%`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface PfSet {
  name: string;
  trades: readonly PfTrade[];
  /** A short note printed under the set's heading (for example the null count). */
  note?: string;
}

function setLines(s: PfSet, sessions: readonly string[], base: PfRules): string[] {
  const r = runPortfolio(s.trades, sessions, base);
  const L: string[] = [`## ${s.name}`, ""];
  if (s.note) L.push(s.note, "");
  L.push(
    `- Candidate trades ${s.trades.length}: taken ${r.taken}, skipped at the position cap ${r.skippedPositions}, skipped at the open-risk cap ${r.skippedRisk}.`,
    `- Period ${r.firstDate ?? "–"} to ${r.lastDate ?? "–"}. Final equity ${money(r.finalEquity)} (start ${money(base.startEquity)}), CAGR ${pct(r.cagr)}.`,
    `- Max drawdown ${pct(r.maxDd)}${r.ddPeakDate ? ` (peak ${r.ddPeakDate}, trough ${r.ddTroughDate})` : ""}, on realized equity at exit dates. Longest time under water ${r.underwaterSessions} sessions.`,
    `- Concurrent positions: max ${r.maxConcurrent}, median ${r.medianConcurrent}; share of sessions at the ${base.maxPositions}-position cap ${pct(r.shareAtCap)}.`,
    "",
  );
  const years = [...new Set([...r.monthEnd.keys()].map((m) => m.slice(0, 4)))].sort();
  L.push("P&L by exit year", "", "| Year | P&L ($) | Return on the prior year-end equity |", "|---|---|---|");
  let prev = base.startEquity;
  for (const y of years) {
    const pnl = r.pnlByYear.get(y) ?? 0;
    L.push(`| ${y} | ${money(pnl)} | ${pct(prev > 0 ? pnl / prev : null)} |`);
    const dec = [...r.monthEnd].filter(([m]) => m.startsWith(y)).at(-1);
    if (dec) prev = dec[1];
  }
  L.push("", "Monthly returns (realized equity, month end to month end)", "", `| Year | ${MONTHS.join(" | ")} |`, `|---|${MONTHS.map(() => "---").join("|")}|`);
  for (const y of years) L.push(`| ${y} | ${MONTHS.map((_, k) => { const v = r.monthlyReturns.get(`${y}-${String(k + 1).padStart(2, "0")}`); return v == null ? "" : pct(v); }).join(" | ")} |`);
  const worst = [...r.monthlyReturns].sort((a, b) => a[1] - b[1]).slice(0, 5);
  L.push("", "Worst 5 months", "", ...worst.map(([m, v]) => `- ${m}: ${pct(v)}`), "");
  L.push("Sensitivity (final equity, max drawdown)", "", "| Variant | Final equity | Max drawdown |", "|---|---|---|");
  for (const v of PF_SENSITIVITY) {
    const x = runPortfolio(s.trades, sessions, { ...base, ...v.rules });
    L.push(`| ${v.label} | ${money(x.finalEquity)} | ${pct(x.maxDd)} |`);
  }
  L.push("");
  return L;
}

/** The report, one section per set. */
export function portfolioLines(sets: readonly PfSet[], sessions: readonly string[], meta: { date: string; commit: string; from: string; to: string; symbols: number; rules?: PfRules }): string[] {
  const rules = meta.rules ?? PORTFOLIO_RULES;
  return [
    "# Portfolio simulation of E15b and the BUTN-long base (23ag)",
    "",
    "**Descriptive, not a test.** No verdict, no count of tries, no rule change. Every set is run under the same rules.",
    "",
    `Run ${meta.date} at ${meta.commit}; sessions ${meta.from} to ${meta.to}; ${meta.symbols} symbols.`,
    "",
    "## Rules",
    "",
    `- Starting equity ${money(rules.startEquity)}; each trade risks ${pct(rules.riskPct, 2)} of current realized equity at entry (P&L = R × that risk).`,
    `- At most ${rules.maxPositions} open positions and ${pct(rules.maxOpenRisk, 1)} of equity at risk in total (at ${pct(rules.riskPct, 2)} per trade the risk cap allows ${Math.floor(rules.maxOpenRisk / rules.riskPct + 1e-9)} positions).`,
    "- Trades are taken in entry-date order, ties by symbol. A trade that would break a cap is skipped and counted (position cap checked first).",
    "- P&L is booked on the exit date, so equity compounds at exit dates; no costs beyond those already in R.",
    `- Same-day order: ${PF_SAME_DAY_ORDER}.`,
    "- Trades: the E3 base (BUTN long, earnings ≤ 5 excluded, 23e base screen, size 1.0, stop entry, exit B), headline ATR14 at D ≥ $1.50. \"E15b in\" keeps the trades whose sector-dispersion regime at D is true; \"E15b out\" is the complement (it holds the null-regime trades too). Controls are the in-set's matched controls, on their own dates.",
    "- Drawdown is measured on realized equity at exit dates, not marked to market, so it understates the intra-trade drawdown.",
    "",
    ...sets.flatMap((s) => setLines(s, sessions, rules)),
  ];
}
