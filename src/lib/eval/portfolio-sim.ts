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
 * - 23ag2, two risk modes, both reported for every set. "initial risk until exit" (23ag) counts a position's
 *   initial risk as open until its exit. "risk released at breakeven" counts it as 0 from the session its
 *   stop in force is at or beyond the position's weighted average cost (exit B's breakeven after an add, an event
 *   breakeven, the trail, any move at or past cost), taken from the existing simulation (`beDate`, log only). A
 *   position that never gets there holds its risk to exit. The position cap is the same in both modes.
 */
import type { FunnelTrade } from "./funnel-sim";

export interface PfRules {
  startEquity: number;
  riskPct: number;
  maxPositions: number;
  /** Total open risk as a share of equity. */
  maxOpenRisk: number;
  /** 23ag2: count a position's risk as 0 from its release date (breakeven or better). False: initial risk until exit (23ag). */
  riskRelease: boolean;
}

export const PORTFOLIO_RULES: PfRules = { startEquity: 100_000, riskPct: 0.01, maxPositions: 10, maxOpenRisk: 0.06, riskRelease: false };
/** 23ag2: the two modes every set is reported in. */
export const PF_MODES: ReadonlyArray<{ key: "initial" | "released"; label: string; rules: Partial<PfRules> }> = [
  { key: "initial", label: "initial risk until exit", rules: { riskRelease: false } },
  { key: "released", label: "risk released at breakeven", rules: { riskRelease: true } },
];
/** 23ag2: the open-risk cap x risk-per-trade grid. */
export const PF_CAPS: readonly number[] = [0.06, 0.1, 0.15];
export const PF_RISKS: readonly number[] = [0.005, 0.01];
/** 23ag2: a day with this many candidate entries or more counts as a cluster day in the skip diagnostics. */
export const PF_CLUSTER_MIN = 3;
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
  /** 23ag2: the first session from which the stop in force is at or beyond the weighted cost; null or absent: never (risk held to exit). */
  release?: string | null;
}

export interface PfResult {
  rules: PfRules;
  taken: number;
  skippedPositions: number;
  skippedRisk: number;
  /** 23ag2: the trades taken, and the skipped ones with the cap that stopped them. */
  takenTrades: PfTrade[];
  skippedTrades: Array<PfTrade & { reason: "position" | "risk" }>;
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
  const open: Array<{ symbol: string; fill: string; exit: string; risk: number; pnl: number; release: string | null }> = [];
  const skippedTrades: PfResult["skippedTrades"] = [];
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
      skippedTrades.push({ ...t, reason: "position" });
      continue;
    }
    // a released position counts 0 from its release date (entries on that date see it released)
    const openRisk = open.reduce((a, p) => a + (rules.riskRelease && p.release != null && p.release <= t.fill ? 0 : p.risk), 0);
    const risk = rules.riskPct * equity;
    if (openRisk + risk > rules.maxOpenRisk * equity + 1e-9) {
      skippedRisk++;
      skippedTrades.push({ ...t, reason: "risk" });
      continue;
    }
    open.push({ symbol: t.symbol, fill: t.fill, exit: t.exit, risk, pnl: t.r * risk, release: t.release ?? null });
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
    takenTrades,
    skippedTrades,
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
export function pfTrades(ts: readonly Pick<FunnelTrade, "symbol" | "fillDate" | "exitDate" | "netR" | "beDate">[]): PfTrade[] {
  return ts.filter((t) => t.fillDate && t.exitDate).map((t) => ({ symbol: t.symbol, fill: t.fillDate, exit: t.exitDate, r: t.netR, ...(t.beDate !== undefined ? { release: t.beDate } : {}) }));
}

/** The matched controls of a set as portfolio inputs (a trade without a control, or without control dates, is left out). */
export function pfControls(ts: readonly Pick<FunnelTrade, "symbol" | "controlNetR" | "controlFillDate" | "controlExitDate" | "controlBeDate">[]): PfTrade[] {
  return ts.flatMap((t) => (t.controlNetR != null && t.controlFillDate && t.controlExitDate ? [{ symbol: t.symbol, fill: t.controlFillDate, exit: t.controlExitDate, r: t.controlNetR, ...(t.controlBeDate !== undefined ? { release: t.controlBeDate } : {}) }] : []));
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

/** 23ag2 skip diagnostics for one run: taken vs skipped trades (count, mean R) and where the skips fall. */
export interface SkipDiag {
  candidates: number;
  taken: number;
  takenMeanR: number | null;
  skipped: number;
  skippedMeanR: number | null;
  /** Skips whose entry date has `PF_CLUSTER_MIN` or more candidate entries (taken or not), as a share of all skips. */
  skipShareOnClusterDays: number | null;
  /** Candidates on those days, as a share of all candidates (the base rate to read the skip share against). */
  candidateShareOnClusterDays: number | null;
}

const meanOf = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function skipDiagnostics(r: PfResult, input: readonly PfTrade[], clusterMin: number = PF_CLUSTER_MIN): SkipDiag {
  const valid = input.filter((t) => t.fill && t.exit && t.exit >= t.fill && Number.isFinite(t.r));
  const perDay = new Map<string, number>();
  for (const t of valid) perDay.set(t.fill, (perDay.get(t.fill) ?? 0) + 1);
  const cluster = (t: PfTrade) => (perDay.get(t.fill) ?? 0) >= clusterMin;
  const skipped = r.skippedTrades;
  return {
    candidates: valid.length,
    taken: r.takenTrades.length,
    takenMeanR: meanOf(r.takenTrades.map((t) => t.r)),
    skipped: skipped.length,
    skippedMeanR: meanOf(skipped.map((t) => t.r)),
    skipShareOnClusterDays: skipped.length ? skipped.filter(cluster).length / skipped.length : null,
    candidateShareOnClusterDays: valid.length ? valid.filter(cluster).length / valid.length : null,
  };
}

const f2 = (x: number | null) => (x == null ? "–" : x.toFixed(3));

function setLines(s: PfSet, sessions: readonly string[], base: PfRules): string[] {
  const runs = PF_MODES.map((m) => ({ m, r: runPortfolio(s.trades, sessions, { ...base, ...m.rules }) }));
  const L: string[] = [`## ${s.name}`, ""];
  if (s.note) L.push(s.note, "");
  const released = s.trades.filter((t) => t.release != null).length;
  L.push(`Candidate trades ${s.trades.length}; ${released} of them reach breakeven or better before their exit (a release date), the rest hold their risk to exit in both modes.`, "");
  const row = (label: string, f: (r: PfResult) => string) => `| ${label} | ${runs.map((x) => f(x.r)).join(" | ")} |`;
  L.push(
    "### Both modes side by side",
    "",
    `| | ${PF_MODES.map((m) => m.label).join(" | ")} |`,
    "|---|---|---|",
    row("Taken", (r) => String(r.taken)),
    row("Skipped at the position cap", (r) => String(r.skippedPositions)),
    row("Skipped at the open-risk cap", (r) => String(r.skippedRisk)),
    row("Period", (r) => `${r.firstDate ?? "–"} to ${r.lastDate ?? "–"}`),
    row(`Final equity (start ${money(base.startEquity)})`, (r) => money(r.finalEquity)),
    row("CAGR", (r) => pct(r.cagr)),
    row("Max drawdown (realized, at exit dates)", (r) => `${pct(r.maxDd)}${r.ddPeakDate ? ` (peak ${r.ddPeakDate}, trough ${r.ddTroughDate})` : ""}`),
    row("Longest time under water (sessions)", (r) => String(r.underwaterSessions)),
    row("Concurrent positions, max / median", (r) => `${r.maxConcurrent} / ${r.medianConcurrent}`),
    row(`Share of sessions at the ${base.maxPositions}-position cap`, (r) => pct(r.shareAtCap)),
    "",
    "### Skip diagnostics",
    "",
    `Taken against skipped trades (mean net R of the trade, size 1.0), and the share of skips on days with ${PF_CLUSTER_MIN} or more same-day candidate entries (taken or not). The last column is the share of all candidates on such days, for scale. A skip share above that base rate means the caps bite on clustered days.`,
    "",
    "| Mode | Taken | Mean R taken | Skipped | Mean R skipped | Skips on cluster days | Candidates on cluster days |",
    "|---|---|---|---|---|---|---|",
    ...runs.map(({ m, r }) => {
      const d = skipDiagnostics(r, s.trades);
      return `| ${m.label} | ${d.taken} | ${f2(d.takenMeanR)} | ${d.skipped} | ${f2(d.skippedMeanR)} | ${pct(d.skipShareOnClusterDays)} | ${pct(d.candidateShareOnClusterDays)} |`;
    }),
    "",
  );
  const years = [...new Set(runs.flatMap(({ r }) => [...r.monthEnd.keys()].map((m) => m.slice(0, 4))))].sort();
  L.push("P&L by exit year", "", `| Year | ${PF_MODES.map((m) => `${m.label} P&L ($) | ${m.label} return on the prior year-end equity`).join(" | ")} |`, `|---|${PF_MODES.map(() => "---|---").join("|")}|`);
  const prev = runs.map(({ r }) => ({ v: base.startEquity, r }));
  for (const y of years) {
    const cells = prev.map((p) => {
      const pnl = p.r.pnlByYear.get(y) ?? 0;
      const c = `${money(pnl)} | ${pct(p.v > 0 ? pnl / p.v : null)}`;
      const dec = [...p.r.monthEnd].filter(([m]) => m.startsWith(y)).at(-1);
      if (dec) p.v = dec[1];
      return c;
    });
    L.push(`| ${y} | ${cells.join(" | ")} |`);
  }
  for (const { m, r } of runs) {
    L.push("", `Monthly returns, ${m.label} (realized equity, month end to month end)`, "", `| Year | ${MONTHS.join(" | ")} |`, `|---|${MONTHS.map(() => "---").join("|")}|`);
    for (const y of years) L.push(`| ${y} | ${MONTHS.map((_, k) => { const v = r.monthlyReturns.get(`${y}-${String(k + 1).padStart(2, "0")}`); return v == null ? "" : pct(v); }).join(" | ")} |`);
  }
  L.push("", "Worst 5 months", "");
  for (const { m, r } of runs) L.push(`- ${m.label}: ${[...r.monthlyReturns].sort((a, b) => a[1] - b[1]).slice(0, 5).map(([mo, v]) => `${mo} ${pct(v)}`).join(", ") || "–"}`);
  L.push("", "Sensitivity (final equity, max drawdown)", "", `| Variant | ${PF_MODES.map((m) => `${m.label}: final equity | ${m.label}: max drawdown`).join(" | ")} |`, `|---|${PF_MODES.map(() => "---|---").join("|")}|`);
  for (const v of PF_SENSITIVITY) {
    const cells = PF_MODES.map((m) => {
      const x = runPortfolio(s.trades, sessions, { ...base, ...v.rules, ...m.rules });
      return `${money(x.finalEquity)} | ${pct(x.maxDd)}`;
    });
    L.push(`| ${v.label} | ${cells.join(" | ")} |`);
  }
  L.push("", "Open-risk cap x risk per trade (position cap unchanged; taken trades, final equity, max drawdown)", "", `| Open-risk cap | Risk per trade | ${PF_MODES.map((m) => `${m.label}: taken | ${m.label}: final equity | ${m.label}: max drawdown`).join(" | ")} |`, `|---|---|${PF_MODES.map(() => "---|---|---").join("|")}|`);
  for (const cap of PF_CAPS)
    for (const risk of PF_RISKS) {
      const cells = PF_MODES.map((m) => {
        const x = runPortfolio(s.trades, sessions, { ...base, ...m.rules, maxOpenRisk: cap, riskPct: risk });
        return `${x.taken} | ${money(x.finalEquity)} | ${pct(x.maxDd)}`;
      });
      L.push(`| ${pct(cap, 0)} | ${pct(risk, 1)} | ${cells.join(" | ")} |`);
    }
  L.push("");
  return L;
}

/** The report, one section per set. */
export function portfolioLines(sets: readonly PfSet[], sessions: readonly string[], meta: { date: string; commit: string; from: string; to: string; symbols: number; rules?: PfRules }): string[] {
  const rules = meta.rules ?? PORTFOLIO_RULES;
  return [
    "# Portfolio simulation of E15b and the BUTN-long base (23ag, 23ag2)",
    "",
    "**Descriptive, not a test.** No verdict, no count of tries, no rule change. Every set is run under the same rules, in two risk modes side by side.",
    "",
    `Run ${meta.date} at ${meta.commit}; sessions ${meta.from} to ${meta.to}; ${meta.symbols} symbols.`,
    "",
    "## Rules",
    "",
    `- Starting equity ${money(rules.startEquity)}; each trade risks ${pct(rules.riskPct, 2)} of current realized equity at entry (P&L = R × that risk).`,
    `- At most ${rules.maxPositions} open positions and ${pct(rules.maxOpenRisk, 1)} of equity at risk in total (at ${pct(rules.riskPct, 2)} per trade the risk cap allows ${Math.floor(rules.maxOpenRisk / rules.riskPct + 1e-9)} positions).`,
    "- Trades are taken in entry-date order, ties by symbol. A trade that would break a cap is skipped and counted (position cap checked first).",
    "- **Two risk modes (23ag2).** \"Initial risk until exit\": a position's initial risk counts as open until its exit date (the 23ag rule). \"Risk released at breakeven\": a position's open risk counts as 0 from the session its stop in force is at or beyond the position's weighted average cost (after an add, any exit-B stop move at or past cost: the size-weighted breakeven, an event breakeven, the trail). That session comes from the existing trade simulation (the bar after the one that set the stop; a log-only field). A trade whose stop never gets there holds its risk to exit. The position cap is the same in both modes. Entries on the release date see the risk as released.",
    "- P&L is booked on the exit date, so equity compounds at exit dates; no costs beyond those already in R.",
    `- Same-day order: ${PF_SAME_DAY_ORDER}.`,
    "- Trades: the E3 base (BUTN long, earnings ≤ 5 excluded, 23e base screen, size 1.0, stop entry, exit B), headline ATR14 at D ≥ $1.50. \"E15b in\" keeps the trades whose sector-dispersion regime at D is true; \"E15b out\" is the complement (it holds the null-regime trades too). Controls are the in-set's matched controls, on their own dates.",
    "- Drawdown is measured on realized equity at exit dates, not marked to market, so it understates the intra-trade drawdown.",
    "",
    ...sets.flatMap((s) => setLines(s, sessions, rules)),
  ];
}
