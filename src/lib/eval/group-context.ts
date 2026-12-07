/**
 * 23o: sector and industry group context on every trade (log only; WORKFLOW 23o, Chris 2026-12-01).
 * No population, gate or score reads these columns.
 *
 * Columns (GROUP_COLS):
 * - `grp_industry`, `grp_members`: the stock's Yahoo industry and its member-stock count in the
 *   research universe; `grp_<tf>_<key>`: the 23j tools (TF_KEYS, daily / weekly / monthly, and the RS
 *   vs SPY new-high flag) on the industry's synthetic equal-weighted index (group-index.ts). Null when
 *   the industry has fewer than 5 member stocks.
 * - Cap vs equal weight, each with the 22x rule on twin ÷ ETF (narrow / mixed / broad):
 *   `sec_ew_state` (the sector SPDR and its Invesco RSP* twin), `ind_ew_state` (the primary industry ETF
 *   and the synthetic index of its industries), `mkt_spy_ew_state` (RSP ÷ SPY) and `mkt_qqq_ew_state`
 *   (QQEW ÷ QQQ). `sec_ew_twin` / `ind_ew_twin` name the twin used (`syn:<ETF>` for a synthetic one).
 * - Size rotation: `small_state` (IWM ÷ SPY with the 22x rule: small_leading / mixed / large_leading)
 *   and `small_ratio_dist` (the ratio ÷ its 20-session SMA − 1).
 * Everything at D uses bars ≤ D.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import { GROUPS, groupEtfs, normalizeIndustry, realTwins, type GroupEtf } from "@/lib/harvester/universe/groups";
import { ratioStateSeries, type RatioAt, type RatioState } from "./breadth";
import { EW_COLS, GROUP_COLS, GRP_PREFIX, SMALL_COLS } from "./group-cols";
import { buildTf, seriesFeaturesAt, TFS, type Features, type Tf, type TfSeries } from "./htf-features";
import { CoverageCounter, EwIndexBuilder, GROUP_MIN_MEMBERS } from "./group-index";
import { groupMetrics } from "./stp-sim";
import { timeSplit } from "./rules";
import type { FunnelTrade } from "./funnel-sim";

export { EW_COLS, GROUP_COLS, GRP_PREFIX, SMALL_COLS };

const EW_LABEL: Record<RatioState, string> = { below: "narrow", mixed: "mixed", above: "broad" };
const SMALL_LABEL: Record<RatioState, string> = { below: "large_leading", mixed: "mixed", above: "small_leading" };

/** The sector coverage key, kept apart from industry names. */
export const sectorKey = (sector: string) => `sector:${sector}`;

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

/**
 * 23o3 (Chris, 2026-12-07): the research groups with no tradable members. A sector, an industry or an ETF is
 * excluded when 0 member stocks passed the 23e base screen on any window session. Nothing is excluded when the
 * window has no sessions (then no coverage can be read). An ETF with no industry in the map (theme / unmapped) is
 * not a stock group and is never excluded; macro gauges are not groups either. Research only: the live rotation
 * fetch and the live layers never read this.
 */
export interface GroupExclusions {
  /** Normalized Yahoo industry keys with member stocks in the research universe, none ever passing the screen. */
  industries: ReadonlySet<string>;
  /** Yahoo sector names, none of whose stocks ever passed the screen (including a sector with no members). */
  sectors: ReadonlySet<string>;
  /** Group ETFs (sector, industry, extra) whose sector or industries had no passing member. */
  etfs: ReadonlySet<string>;
}

export const NO_EXCLUSIONS: GroupExclusions = { industries: new Set(), sectors: new Set(), etfs: new Set() };

export function groupExclusions(builder: EwIndexBuilder, cov: CoverageCounter, sessions: readonly string[]): GroupExclusions {
  if (!sessions.length) return NO_EXCLUSIONS;
  const none = (keys: readonly string[]) => cov.over(keys, sessions).total === 0;
  const industries = new Set(builder.keys().filter((k) => none([k])));
  const sectors = new Set(GROUPS.sectors.filter((s) => none([sectorKey(s.sector)])).map((s) => s.sector));
  const etfs = new Set<string>();
  for (const e of groupEtfs()) {
    if (e.role === "sector" ? sectors.has(e.sector!) : e.industries.length > 0 && none(e.industries)) etfs.add(e.etf);
  }
  return { industries, sectors, etfs };
}

/** The industries of an ETF that have a synthetic index (≥ 5 members), for its synthetic twin; excluded industries are left out. */
export function synthTwinKeys(e: GroupEtf, builder: EwIndexBuilder, excluded: GroupExclusions = NO_EXCLUSIONS): string[] {
  const q = new Set(builder.qualifying());
  return e.industries.filter((k) => q.has(k) && !excluded.industries.has(k));
}

export interface GroupTaggerOpts {
  spy: readonly DailyBar[];
  loadEtf: (symbol: string) => readonly DailyBar[] | null;
  builder: EwIndexBuilder;
  /** 23o3: groups with no tradable members are dropped from the columns (null). Omitted: nothing dropped. */
  excluded?: GroupExclusions;
}

export function newGroupTagger(o: GroupTaggerOpts) {
  const spyS = seriesOf(o.spy);
  const excluded = o.excluded ?? NO_EXCLUSIONS;
  const twins = realTwins();
  const etfs = new Map(groupEtfs().map((e) => [e.etf, e]));
  const idxCache = new Map<string, Series | null>();
  const industrySeries = (key: string): Series | null => {
    if (!idxCache.has(key)) {
      const bars = o.builder.memberCount(key) >= GROUP_MIN_MEMBERS ? o.builder.index([key]) : null;
      idxCache.set(key, bars ? seriesOf(bars) : null);
    }
    return idxCache.get(key)!;
  };
  const ratioCache = new Map<string, { twin: string; at: Map<string, RatioAt> } | null>();
  /** ETF vs its equal-weight twin (real, else synthetic), on the ETF's sessions. */
  const ewOf = (etf: string | null): { twin: string; at: Map<string, RatioAt> } | null => {
    if (!etf) return null;
    if (!ratioCache.has(etf)) {
      let v: { twin: string; at: Map<string, RatioAt> } | null = null;
      const base = etf === GROUPS.size.large ? o.spy : o.loadEtf(etf);
      if (base?.length) {
        const real = twins[etf];
        if (real) {
          const tb = o.loadEtf(real);
          if (tb?.length) v = { twin: real, at: ratioStateSeries(base, tb) };
        } else {
          const e = etfs.get(etf);
          const keys = e ? synthTwinKeys(e, o.builder, excluded) : [];
          const tb = keys.length ? o.builder.index(keys) : null;
          if (tb?.length) v = { twin: `syn:${etf}`, at: ratioStateSeries(base, tb) };
        }
      }
      ratioCache.set(etf, v);
    }
    return ratioCache.get(etf)!;
  };
  const smallBars = o.loadEtf(GROUPS.size.small);
  const small = smallBars?.length ? ratioStateSeries(o.spy, smallBars) : null;
  const grpCache = new Map<string, Features>();

  const stateAt = (r: { at: Map<string, RatioAt> } | null, date: string, label: Record<RatioState, string>) => {
    const s = r?.at.get(date)?.state;
    return s == null ? null : label[s];
  };

  return {
    /** Tags one symbol's trades. `industry` and `sector` are the stock's Yahoo profile (any dash form). */
    tag(trades: readonly FunnelTrade[], industry: string | null | undefined, sectorEtf: string | null, industryEtf: string | null): void {
      const norm = industry ? normalizeIndustry(industry) : null;
      const key = norm && !excluded.industries.has(norm) ? norm : null;
      const idx = key ? industrySeries(key) : null;
      const sec = ewOf(sectorEtf && !excluded.etfs.has(sectorEtf) ? sectorEtf : null);
      const ind = ewOf(industryEtf && !excluded.etfs.has(industryEtf) ? industryEtf : null);
      const mSpy = ewOf(GROUPS.size.large);
      const mQqq = ewOf("QQQ");
      for (const t of trades) {
        const date = t.scanId;
        const f: Features = { grp_industry: key, grp_members: key ? o.builder.memberCount(key) : null };
        const gk = `${key}|${date}`;
        let g = grpCache.get(gk);
        if (!g) {
          g = {};
          const d = idx?.index.get(date);
          if (idx && d != null) {
            const x = seriesFeaturesAt(idx.daily, idx.tfs, d, { spy: spyS.tfs });
            for (const k of Object.keys(x)) g[`${GRP_PREFIX}_${k}`] = x[k];
          }
          grpCache.set(gk, g);
        }
        Object.assign(f, g);
        f.sec_ew_twin = sec?.twin ?? null;
        f.sec_ew_state = stateAt(sec, date, EW_LABEL);
        f.ind_ew_twin = ind?.twin ?? null;
        f.ind_ew_state = stateAt(ind, date, EW_LABEL);
        f.mkt_spy_ew_state = stateAt(mSpy, date, EW_LABEL);
        f.mkt_qqq_ew_state = stateAt(mQqq, date, EW_LABEL);
        const s = small?.get(date);
        f.small_state = s?.state == null ? null : SMALL_LABEL[s.state];
        f.small_ratio_dist = s?.ratio != null && s.sma != null && s.sma > 0 ? s.ratio / s.sma - 1 : null;
        t.groups = f;
      }
    },
  };
}

// ── Coverage report ───────────────────────────────────────────────────────────────────────────────

const f1 = (v: number) => v.toFixed(1);

/**
 * Per ETF and per industry: member stocks, how many passed the 23e base screen per session (mean over
 * the window, and the last session), and "dropped" when none passed on any session (23o3: those groups
 * are left out of the research context columns, see `groupExclusions`, and listed here with the reason).
 * Macro / theme ETFs with no industries in the map can't have members and are listed apart, never dropped.
 */
export function groupCoverageLines(builder: EwIndexBuilder, cov: CoverageCounter, sectorMembers: ReadonlyMap<string, number>, sessions: readonly string[]): string[] {
  const q = new Set(builder.qualifying());
  const ex = groupExclusions(builder, cov, sessions);
  const out: string[] = [
    "## 23o / 23o3 sector and industry groups: tradable-member coverage",
    "",
    `Members: research-universe stocks with a Yahoo sector / industry (the live universe's profiles, then the 23o profile cache). Tradable on D: passes the 23e base screen (price ≥ $5, 63-session average volume ≥ 1M, ATR14 ≥ $1.00) on bars ≤ D. Mean over ${sessions.length} window sessions (${sessions[0] ?? "?"}..${sessions.at(-1) ?? "?"}) and the last session. "dropped" = none passed on any window session (23o3, Chris 2026-12-07): the group is left out of the research context columns (grp_*, sec_ew_*, ind_ew_*) and out of the synthetic twins. Every Finviz / Yahoo sector and industry is otherwise a group: its groups.json ETF where one exists, its synthetic equal-weighted index (≥ 5 members) in the grp_ columns. The live rotation fetch and the live layers are unchanged. Industries are Yahoo's current classification, not point in time.`,
    "",
    "| ETF | group | weight | twin | member stocks | tradable (mean) | tradable (last) | status |",
    "|---|---|---|---|---|---|---|---|",
  ];
  for (const e of groupEtfs()) {
    const keys = e.role === "sector" ? [sectorKey(e.sector!)] : e.industries;
    const members = e.role === "sector" ? sectorMembers.get(e.sector!) ?? 0 : e.industries.reduce((s, k) => s + builder.memberCount(k), 0);
    const c = cov.over(keys, sessions);
    const syn = e.industries.filter((k) => q.has(k));
    const twin = e.twin ?? (syn.length ? `synthetic (${syn.length} ind.)` : "none");
    const group = e.role === "sector" ? `sector: ${e.sector}` : e.industries.length ? e.industries.join("; ") : `${e.kind} (no industry in the map)`;
    let status: string;
    if (e.role !== "sector" && !e.industries.length) status = "no member industries (theme / unmapped)";
    else if (ex.etfs.has(e.etf)) status = "**dropped: no tradable members**";
    else status = "ok";
    out.push(`| ${e.etf} | ${group} | ${e.weight} | ${twin} | ${members} | ${f1(c.mean)} | ${c.latest} | ${status} |`);
  }
  out.push("", `Macro gauges (no member stocks by design, never flagged): ${GROUPS.macroEtfs.join(", ")}.`, "");
  const droppedEtfs = groupEtfs().filter((e) => ex.etfs.has(e.etf)).map((e) => e.etf);
  out.push(
    droppedEtfs.length
      ? `**Dropped from the research context columns (0 member stocks passing the 23e base screen over the window): ${droppedEtfs.join(", ")}.** Chris can add a group back as a line in groups.json.`
      : "No ETF in the map was without tradable members over the window, so none was dropped.",
    "",
  );
  const etfsOf = new Map<string, string[]>();
  for (const e of groupEtfs()) for (const k of e.industries) (etfsOf.get(k) ?? etfsOf.set(k, []).get(k)!).push(e.etf);
  out.push(
    "**Industries** (every Yahoo industry with a member stock; an index needs ≥ 5 members)",
    "",
    "| industry | ETFs | member stocks | synthetic index | tradable (mean) | tradable (last) | status |",
    "|---|---|---|---|---|---|---|",
  );
  for (const k of builder.keys().sort((a, b) => builder.memberCount(b) - builder.memberCount(a) || a.localeCompare(b))) {
    const c = cov.over([k], sessions);
    out.push(`| ${k} | ${etfsOf.get(k)?.join(", ") ?? "none"} | ${builder.memberCount(k)} | ${q.has(k) ? "yes" : "no (< 5)"} | ${f1(c.mean)} | ${c.latest} | ${ex.industries.has(k) ? "**dropped: no tradable members**" : "ok"} |`);
  }
  out.push("");
  const droppedInd = [...ex.industries].sort();
  const droppedSec = [...ex.sectors].sort();
  out.push(
    "**Dropped groups (23o3)**",
    "",
    `- Sectors (no member stock passed the screen over the window, or no member): ${droppedSec.length ? droppedSec.join("; ") : "none"}.`,
    `- Industries (member stocks, none ever passing the screen): ${droppedInd.length ? droppedInd.join("; ") : "none"}.`,
    `- ETFs: ${droppedEtfs.length ? droppedEtfs.join(", ") : "none"}.`,
    "",
  );
  return out;
}

// ── Descriptive splits ────────────────────────────────────────────────────────────────────────────

const r3 = (v: number | null) => (v == null ? "n/a" : v.toFixed(3));
const pct = (v: number | null) => (v == null ? "n/a" : `${(v * 100).toFixed(1)}%`);

export const GROUP_SPLITS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["small_state", ["small_leading", "mixed", "large_leading"]],
  ["mkt_spy_ew_state", ["broad", "mixed", "narrow"]],
  ["mkt_qqq_ew_state", ["broad", "mixed", "narrow"]],
  ["sec_ew_state", ["broad", "mixed", "narrow"]],
  ["ind_ew_state", ["broad", "mixed", "narrow"]],
  ["grp_d_opens_cal", ["up", "mixed", "down"]],
];

/**
 * Each population of a family split by each 23o state at the trigger (stop entry), long and short, full
 * and held out (the newest 30% of the family's trades). Descriptive: no gate and no verdict; a gate on
 * any of these is its own logged try.
 */
export function groupSplitLines(trades: readonly FunnelTrade[], families: ReadonlyArray<readonly [string, readonly string[]]>): string[] {
  const out: string[] = ["## 23o group context splits (descriptive)", "", "Small / large: IWM ÷ SPY with the 22x rule. EW states: equal-weight twin ÷ ETF with the 22x rule (broad = the twin leading). `grp_d_opens_cal`: the industry index's close vs its weekly and monthly opens. No gate and no verdict.", ""];
  for (const [family, pops] of families) {
    const fam = trades.filter((t) => t.arm === "stop" && pops.includes(t.population) && t.groups);
    if (!fam.length) continue;
    const held = new Set(timeSplit(fam).test.map((t) => t.scanId));
    for (const [col, levels] of GROUP_SPLITS) {
      out.push(`**${family}: ${col}**`, "", "| population | dir | state | trades | exp R | win | reached 3R | held-out trades | held-out exp R | held-out win | held-out 3R |", "|---|---|---|---|---|---|---|---|---|---|---|");
      for (const p of pops)
        for (const d of [1, -1] as const)
          for (const lv of [...levels, null]) {
            const ts = fam.filter((t) => t.population === p && t.dir === d && (t.groups?.[col] ?? null) === lv);
            if (!ts.length) continue;
            const a = groupMetrics(ts);
            const h = groupMetrics(ts.filter((t) => held.has(t.scanId)));
            out.push(`| ${p} | ${d === 1 ? "long" : "short"} | ${lv ?? "n/a"} | ${a.trades} | ${r3(a.expectancy)} | ${pct(a.winRate)} | ${pct(a.reached3RRate)} | ${h.trades} | ${r3(h.expectancy)} | ${pct(h.winRate)} | ${pct(h.reached3RRate)} |`);
          }
      out.push("");
    }
  }
  return out;
}

export { CoverageCounter, EwIndexBuilder };
