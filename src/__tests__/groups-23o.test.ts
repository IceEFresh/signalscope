import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { GROUPS, groupEtfs, normalizeIndustry, primaryIndustryMap, realTwins, sectorEtfMap, twinEtfs } from "@/lib/harvester/universe/groups";
import { INDUSTRY_ETFS, SECTOR_ETFS, industryEtfFor } from "@/lib/harvester/universe/sector-rotation";
import { CoverageCounter, EwIndexBuilder, GROUP_MIN_MEMBERS, INDEX_BASE } from "@/lib/eval/group-index";
import { GROUP_COLS, NO_EXCLUSIONS, groupCoverageLines, groupExclusions, groupSplitLines, newGroupTagger, sectorKey, synthTwinKeys } from "@/lib/eval/group-context";
import { ratioStateSeries } from "@/lib/eval/breadth";
import { funnelTradesCsv } from "@/lib/eval/funnel-report";
import { groupProfiles, mergeProfileCache, missingProfiles } from "@/lib/harvester/universe/profile-cache";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import { LAYER_ETFS } from "@/lib/harvester/universe/harvest-prep";
import { MARKET_ETFS } from "@/lib/harvester/universe/pyramid";
import { ROTATION_ETFS } from "@/lib/harvester/universe/sector-rotation";
import pre23o from "./fixtures/universe/sector-industry-etfs-pre-23o.json";

/** Weekday bars from Mon 2026-01-05 with the given closes (open = previous close). */
function bars(closes: number[], start = 0): DailyBar[] {
  let t = Date.UTC(2026, 0, 5, 14, 30) / 1000;
  const out: DailyBar[] = [];
  let k = 0;
  while (out.length < start + closes.length) {
    if (![0, 6].includes(new Date(t * 1000).getUTCDay())) {
      if (k >= start) {
        const c = closes[k - start];
        const o = k > start ? closes[k - start - 1] : c;
        out.push({ open: o, high: Math.max(o, c) + 0.5, low: Math.min(o, c) - 0.5, close: c, volume: 1e6, time: t });
      } else out.push(null as never);
      k++;
    }
    t += 86_400;
  }
  return out.slice(start);
}
const dateOf = (b: DailyBar) => new Date(b.time! * 1000).toISOString().slice(0, 10);
const flat = (n: number, v = 100) => Array(n).fill(v);
const calendar = bars(flat(60));

describe("23o groups.json is the only sector / industry map", () => {
  it("derives the sector and primary industry maps the callers use", () => {
    expect(SECTOR_ETFS).toEqual(sectorEtfMap());
    expect(INDUSTRY_ETFS).toEqual(primaryIndustryMap());
    expect(Object.keys(SECTOR_ETFS)).toHaveLength(11);
    // Primaries are unchanged by the extra gauges (SOXX, XBI, CIBR)
    expect(industryEtfFor("Semiconductors")).toBe("SMH");
    expect(industryEtfFor("Biotechnology")).toBe("IBB");
    expect(industryEtfFor("Software - Infrastructure")).toBe("XSW");
  });

  it("holds the blue-list additions and a real equal-weight twin for every sector, SPY and QQQ", () => {
    const all = new Set([...groupEtfs().map((e) => e.etf), ...GROUPS.macroEtfs]);
    for (const e of ["SOXX", "XBI", "COPX", "CIBR", "IBIT", "WGMI", "VXX", "USO", "UNG", "GLD", "SLV", "DBA", "IEF", "SHY", "TLH"]) expect(all).toContain(e);
    expect(realTwins()).toMatchObject({ SPY: "RSP", QQQ: "QQEW", XLK: "RSPT", XLF: "RSPF", XLV: "RSPH", XLI: "RSPN", XLP: "RSPS", XLU: "RSPU", XLB: "RSPM", XLY: "RSPD", XLRE: "RSPR", XLC: "RSPC", XLE: "RSPG" });
    expect(twinEtfs()).toHaveLength(13);
    // Every industry in the map is a single normalized string, so "Software - Application" finds XSW's industry
    expect(groupEtfs().find((e) => e.etf === "XSW")!.industries).toContain(normalizeIndustry("Software - Application"));
  });

  it("no other file under src/ maps a Yahoo sector or industry to an ETF", () => {
    const names = [...GROUPS.sectors.map((s) => s.sector), ...Object.keys(primaryIndustryMap())];
    const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pats = names.map((n) => new RegExp(`(["']?)${esc(n)}\\1\\s*:\\s*["'][A-Z]{2,5}["']`));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) {
          if (f !== "__tests__" && f !== "generated") walk(p);
        } else if (/\.(ts|tsx)$/.test(f)) files.push(p);
      }
    };
    walk(join(process.cwd(), "src"));
    const offenders = files.filter((f) => pats.some((re) => re.test(readFileSync(f, "utf8"))));
    expect(offenders).toEqual([]);
    expect(files.some((f) => f.endsWith("sector-rotation.ts"))).toBe(true);
  });
});

describe("23o phase rule: the live sector / industry mapping is unchanged (fixture = main's hand-built maps at 2bce958)", () => {
  const old = pre23o as { SECTOR_ETFS: Record<string, string>; INDUSTRY_ETFS: Record<string, string>; ROTATION_ETFS: string[] };

  it("gives the same sector ETF for every old sector, and no new sector", () => {
    for (const [sector, etf] of Object.entries(old.SECTOR_ETFS)) expect(SECTOR_ETFS[sector]).toBe(etf);
    expect(Object.keys(SECTOR_ETFS).sort()).toEqual(Object.keys(old.SECTOR_ETFS).sort());
  });

  it("gives the same industry ETF for every old industry key, in every dash form, and adds no primary mapping", () => {
    for (const [industry, etf] of Object.entries(old.INDUSTRY_ETFS)) {
      expect(INDUSTRY_ETFS[industry]).toBe(etf);
      expect(industryEtfFor(industry)).toBe(etf);
      expect(industryEtfFor(industry.replace(/—/g, " - "))).toBe(etf);
      expect(industryEtfFor(industry.replace(/—/g, "–"))).toBe(etf);
    }
    expect(Object.keys(INDUSTRY_ETFS).sort()).toEqual(Object.keys(old.INDUSTRY_ETFS).sort());
  });

  it("keeps the live layer ETFs (alignLayersFor, liveContextFor) exactly as before", () => {
    const oldLayers = [...new Set([...MARKET_ETFS, ...Object.values(old.SECTOR_ETFS), ...Object.values(old.INDUSTRY_ETFS)])];
    expect([...LAYER_ETFS].sort()).toEqual(oldLayers.sort());
  });

  it("the only intentional additions: five live rotation charts (stats only) and the research-only twins", () => {
    expect(ROTATION_ETFS.filter((e) => !old.ROTATION_ETFS.includes(e)).sort()).toEqual(["IBIT", "SOXX", "VXX", "WGMI", "XBI"]);
    expect(old.ROTATION_ETFS.filter((e) => !ROTATION_ETFS.includes(e))).toEqual([]);
    // The twins are fetched for research (simulate-stp --etfs-only), never by the live harvest
    for (const t of twinEtfs()) if (t !== "RSP") expect(ROTATION_ETFS).not.toContain(t);
  });
});

describe("23o synthetic equal-weighted index", () => {
  it("is the mean of the members' one-session returns, starting at 100", () => {
    const b = new EwIndexBuilder(calendar);
    // Five members: +10%, 0, 0, 0, −10% on session 1, then flat
    const r = [1.1, 1, 1, 1, 0.9];
    for (const x of r) b.add("Ind", bars([100, 100 * x, ...flat(58, 100 * x)]));
    const idx = b.index(["Ind"])!;
    expect(dateOf(idx[0])).toBe(dateOf(calendar[1]));
    expect(idx[0].close).toBeCloseTo(INDEX_BASE, 10);
    expect(idx[0].volume).toBeCloseTo(5 * 100 * 1e6 + 0, -2);
    // Day 1 return mean = 0 → level unchanged; the opens are the prior closes (ratio 1)
    expect(idx[0].open).toBeCloseTo(100, 10);
    expect(idx[0].high).toBeGreaterThanOrEqual(idx[0].close);
  });

  it("compounds the mean return: +2% then −1% average gives 100 × 1.02 × 0.99", () => {
    const b = new EwIndexBuilder(calendar);
    for (let m = 0; m < 5; m++) b.add("Ind", bars([50, 50, 51, 50.49, ...flat(56, 50.49)]));
    const idx = b.index(["Ind"])!;
    expect(idx[0].close).toBeCloseTo(100, 10); // session 1: 50 → 50
    expect(idx[1].close).toBeCloseTo(102, 10); // session 2: +2%
    expect(idx[2].close).toBeCloseTo(102 * 0.99, 10); // session 3: −1%
  });

  it("excludes a member missing a bar that day (and the next), never counting it as a zero return", () => {
    const b = new EwIndexBuilder(calendar);
    for (let m = 0; m < 4; m++) b.add("Ind", bars([100, ...flat(59, 100)]));
    // The fifth member rises 10% a day but has no bar on session 3
    const up = bars(Array.from({ length: 60 }, (_, j) => 100 * 1.1 ** j));
    b.add("Ind", up.filter((_, j) => j !== 3));
    const idx = b.index(["Ind"])!;
    const on = (j: number) => idx.find((x) => dateOf(x) === dateOf(calendar[j]))!;
    const ret = (j: number) => on(j).close / on(j - 1).close - 1;
    expect(ret(2)).toBeCloseTo(0.1 / 5, 10); // all five contribute
    expect(ret(3)).toBeCloseTo(0, 10); // the fifth is missing: four flat members, not five with a 0 for it
    expect(ret(4)).toBeCloseTo(0, 10); // its prior close (session 3) is missing too: still excluded
    expect(ret(5)).toBeCloseTo(0.1 / 5, 10); // back
  });

  it("needs ≥ 5 member stocks for an index, and starts on the first session with ≥ 5 contributors", () => {
    const b = new EwIndexBuilder(calendar);
    for (let m = 0; m < GROUP_MIN_MEMBERS - 1; m++) b.add("Four", bars(flat(60)));
    expect(b.index(["Four"])).toBeNull();
    expect(b.qualifying()).not.toContain("Four");
    // Five members, but the fifth lists from session 10: the index starts there
    const c = new EwIndexBuilder(calendar);
    for (let m = 0; m < 4; m++) c.add("Late", bars(flat(60)));
    c.add("Late", bars(flat(50), 10));
    const idx = c.index(["Late"])!;
    expect(dateOf(idx[0])).toBe(dateOf(calendar[11])); // its first one-session return is on session 11
    expect(c.qualifying()).toEqual(["Late"]);
  });

  it("a twin over several industries is the equal-weighted union of their members", () => {
    const b = new EwIndexBuilder(calendar);
    for (let m = 0; m < 5; m++) b.add("A", bars([100, 110, ...flat(58, 110)]));
    for (let m = 0; m < 5; m++) b.add("B", bars([100, 100, ...flat(58, 100)]));
    expect(b.index(["A", "B"])![0].close).toBeCloseTo(105, 10);
  });

  it("has no look-ahead: changing bars after D leaves the index at D unchanged", () => {
    const mk = (tail: number) => {
      const b = new EwIndexBuilder(calendar);
      for (let m = 0; m < 5; m++) b.add("Ind", bars([...Array.from({ length: 30 }, (_, j) => 100 + j + m), ...flat(30, tail)]));
      return b.index(["Ind"])!;
    };
    const a = mk(50);
    const z = mk(500);
    for (let j = 0; j < 28; j++) expect(z[j]).toEqual(a[j]);
  });
});

describe("23o ratio state (the 22x rule on any pair) and size rotation", () => {
  it("above / below / mixed on twin ÷ ETF, with the SMA for the distance", () => {
    const base = bars(flat(40));
    const rising = bars(Array.from({ length: 40 }, (_, j) => 100 * (1 + 0.001 * j)));
    const s = ratioStateSeries(base, rising).get(dateOf(base[39]))!;
    expect(s.state).toBe("above");
    expect(s.sma).toBeCloseTo((1 + 0.001 * (20 + 39) / 2), 10);
    expect(ratioStateSeries(base, bars(flat(40))).get(dateOf(base[39]))!.state).toBe("mixed");
    expect(ratioStateSeries(base, bars(flat(40))).get(dateOf(base[23]))!.state).toBeNull();
  });
});

describe("23o group tagger", () => {
  const spy = bars(Array.from({ length: 300 }, (_, j) => 100 + j * 0.1));
  const etf = (closes: number[]) => bars(closes);
  const up = (n: number, r: number) => Array.from({ length: n }, (_, j) => 100 * (1 + r) ** j);
  const etfs: Record<string, DailyBar[]> = {
    XLK: etf(flat(300)),
    RSPT: etf(up(300, 0.001)), // equal weight leading: broad
    SMH: etf(up(300, 0.002)), // the cap-weighted ETF beats its synthetic twin: narrow
    QQQ: etf(flat(300)),
    QQEW: etf(up(300, -0.001)),
    RSP: etf(flat(300)), // flat while SPY rises: RSP ÷ SPY falls, narrow
    IWM: etf(spy.map((b) => b.close)), // tracks SPY: mixed
  };
  const build = (smhSemis: number) => {
    const b = new EwIndexBuilder(spy);
    for (let m = 0; m < smhSemis; m++) b.add(normalizeIndustry("Semiconductors"), bars(flat(300, 50 + m)));
    for (let m = 0; m < 3; m++) b.add("Tiny Industry", bars(flat(300)));
    return b;
  };
  const trade = (j: number) => ({ scanId: dateOf(spy[j]) }) as unknown as FunnelTrade;

  it("writes every GROUP_COLS column: the industry index's 23j tools, the EW states and the size state", () => {
    const b = build(6);
    const g = newGroupTagger({ spy, loadEtf: (s) => etfs[s] ?? null, builder: b });
    const t = trade(280);
    g.tag([t], "Semiconductors", "XLK", "SMH");
    for (const k of Object.keys(t.groups!)) expect(GROUP_COLS).toContain(k);
    expect(t.groups).toMatchObject({ grp_industry: "Semiconductors", grp_members: 6, sec_ew_twin: "RSPT", sec_ew_state: "broad", ind_ew_twin: "syn:SMH", ind_ew_state: "narrow", mkt_spy_ew_state: "narrow", mkt_qqq_ew_state: "narrow", small_state: "mixed" });
    expect(t.groups!.grp_d_ma_stack).not.toBeUndefined();
    expect(t.groups!.small_ratio_dist).toBeCloseTo(0, 10);
    expect(synthTwinKeys(groupEtfs().find((e) => e.etf === "SMH")!, b)).toEqual(["Semiconductors"]);
  });

  it("small_state labels: IWM leading → small_leading, lagging → large_leading", () => {
    const b = build(6);
    const lead = newGroupTagger({ spy, loadEtf: (s) => (s === "IWM" ? bars(spy.map((x, j) => x.close * 1.001 ** j)) : etfs[s] ?? null), builder: b });
    const lag = newGroupTagger({ spy, loadEtf: (s) => (s === "IWM" ? bars(spy.map((x, j) => x.close * 0.999 ** j)) : etfs[s] ?? null), builder: b });
    const t1 = trade(200);
    const t2 = trade(200);
    lead.tag([t1], null, null, null);
    lag.tag([t2], null, null, null);
    expect(t1.groups!.small_state).toBe("small_leading");
    expect(t1.groups!.small_ratio_dist as number).toBeGreaterThan(0);
    expect(t2.groups!.small_state).toBe("large_leading");
  });

  it("an industry under 5 members gets null grp_ columns, and a missing twin gives null states", () => {
    const b = build(6);
    const g = newGroupTagger({ spy, loadEtf: (s) => (s === "RSPT" ? null : etfs[s] ?? null), builder: b });
    const t = trade(280);
    g.tag([t], "Tiny Industry", "XLK", null);
    expect(t.groups!.grp_members).toBe(3);
    expect(t.groups!.grp_d_ma_stack ?? null).toBeNull();
    expect(t.groups!.sec_ew_state).toBeNull();
    expect(t.groups!.ind_ew_state).toBeNull();
  });

  it("has no look-ahead: bars after D don't change any column at D", () => {
    const cut = 250;
    const tagWith = (tail: number) => {
      const b = new EwIndexBuilder(spy);
      for (let m = 0; m < 6; m++) b.add("Semiconductors", bars([...up(cut + 1, 0.001 * (m + 1)), ...flat(300 - cut - 1, tail)]));
      const changed = (x: DailyBar[]) => bars([...x.slice(0, cut + 1).map((y) => y.close), ...flat(x.length - cut - 1, tail)]);
      const g = newGroupTagger({ spy, loadEtf: (s) => (etfs[s] ? changed(etfs[s]) : null), builder: b });
      const t = trade(cut);
      g.tag([t], "Semiconductors", "XLK", "SMH");
      return t.groups;
    };
    expect(tagWith(1)).toEqual(tagWith(1000));
  });
});

describe("23o coverage report and splits", () => {
  it("averages tradable members over the window, reads the last session, and flags an ETF with none", () => {
    const b = new EwIndexBuilder(calendar);
    for (let m = 0; m < 5; m++) b.add("Semiconductors", bars(flat(60)));
    b.add("Copper", bars(flat(60)));
    const cov = new CoverageCounter();
    const sessions = calendar.slice(50).map(dateOf);
    for (const d of sessions.slice(0, 5)) {
      cov.pass("Semiconductors", d);
      cov.pass("Semiconductors", d);
    }
    cov.pass("Semiconductors", sessions[9]);
    cov.pass(sectorKey("Technology"), sessions[9]);
    expect(cov.over(["Semiconductors"], sessions)).toEqual({ mean: 1.1, latest: 1, total: 11 });
    const lines = groupCoverageLines(b, cov, new Map([["Technology", 5]]), sessions).join("\n");
    expect(lines).toMatch(/\| SMH \| Semiconductors; Semiconductor Equipment & Materials \| cap \| synthetic \(1 ind\.\) \| 5 \| 1\.1 \| 1 \| ok \|/);
    expect(lines).toMatch(/\| XLK \| sector: Technology \| cap \| RSPT \| 5 \| 0\.1 \| 1 \| ok \|/);
    expect(lines).toMatch(/\| COPX \| Copper \| cap \| none \| 1 \| 0\.0 \| 0 \| \*\*dropped: no tradable members\*\* \|/);
    expect(lines).toMatch(/\| LIT \| unmapped \(no industry in the map\) .*no member industries/);
    expect(lines).toMatch(/Dropped from the research context columns .*COPX/);
    expect(lines).not.toMatch(/Dropped from the research context columns .*LIT/);
  });

  it("splits a family by each state, and the trades CSV carries GROUP_COLS when tagged", () => {
    const t = { population: "p3k3_all", arm: "stop", dir: 1, scanId: "2026-03-02", scanStart: new Date("2026-03-02T21:00:00Z"), netR: 1, controlNetR: 0, groups: { small_state: "small_leading" }, eventTiers: [] } as unknown as FunnelTrade;
    const lines = groupSplitLines([t], [["P3-0k3", ["p3k3_all"]]]).join("\n");
    expect(lines).toContain("**P3-0k3: small_state**");
    expect(lines).toMatch(/\| p3k3_all \| long \| small_leading \| 1 \|/);
    const header = funnelTradesCsv([t]).split("\n")[0].split(",");
    for (const c of GROUP_COLS) expect(header).toContain(c);
    expect(funnelTradesCsv([{ ...t, groups: undefined } as FunnelTrade]).split("\n")[0]).not.toContain("grp_industry");
  });
});

describe("23o profile cache", () => {
  it("fetches only symbols with no profile anywhere, keeps cached entries, records empties and lets the live universe win", () => {
    const live = { AAA: { sector: "Technology", industry: "Semiconductors" } };
    const cache = { builtAt: "x", profiles: { BBB: { sector: "Energy", industry: "Oil & Gas E&P" } }, empty: ["CCC"] };
    expect(missingProfiles(["AAA", "BBB", "CCC", "DDD"], live, cache)).toEqual(["DDD"]);
    expect(missingProfiles(["AAA", "BBB", "CCC", "DDD"], live, cache, true)).toEqual(["CCC", "DDD"]);
    const next = mergeProfileCache(cache, new Map([["DDD", { sector: "Healthcare", industry: "Biotechnology" }], ["BBB", { sector: "X", industry: "Y" }]]), ["DDD", "EEE"], "t");
    expect(next.profiles.BBB).toEqual({ sector: "Energy", industry: "Oil & Gas E&P" });
    expect(next.profiles.DDD.industry).toBe("Biotechnology");
    expect(next.empty).toEqual(["CCC", "EEE"]);
    expect(groupProfiles({ BBB: { sector: "Live", industry: "L" } }, next).BBB.sector).toBe("Live");
  });
});

describe("23o2: WGMI tied to the bitcoin miners' Yahoo industry (Chris, 2026-12-07)", () => {
  it("covers Capital Markets as a theme gauge, without changing the primary (IAI) or the live layer list", () => {
    const wgmi = groupEtfs().find((e) => e.etf === "WGMI");
    expect(wgmi).toMatchObject({ role: "extra", kind: "theme", industries: ["Capital Markets"] });
    expect(industryEtfFor("Capital Markets")).toBe("IAI");
    expect(primaryIndustryMap()["Capital Markets"]).toBe("IAI");
    expect(Object.values(INDUSTRY_ETFS)).not.toContain("WGMI");
  });

  it("counts Capital Markets members in WGMI's coverage row, so it is no longer an industry-less theme", () => {
    const b = new EwIndexBuilder(calendar);
    for (let m = 0; m < 5; m++) b.add("Capital Markets", bars(flat(60)));
    const cov = new CoverageCounter();
    const sessions = calendar.slice(50).map(dateOf);
    for (const d of sessions) cov.pass("Capital Markets", d);
    const lines = groupCoverageLines(b, cov, new Map(), sessions).join("\n");
    expect(lines).toMatch(/\| WGMI \| Capital Markets \|.*\| 1\.0 \| 1 \| ok \|/);
    expect(lines).toMatch(/\| IAI \| Capital Markets \|.*\| 1\.0 \| 1 \| ok \|/);
    expect(lines).not.toMatch(/Flagged for Chris .*WGMI/);
  });
});

describe("23o3: groups with no tradable members are dropped from the research columns (Chris, 2026-12-07)", () => {
  const sessions = calendar.slice(50).map(dateOf);
  const up = (n: number, r: number) => Array.from({ length: n }, (_, j) => 100 * (1 + r) ** j);
  /** Semiconductors: 6 members, 1 passing on one session. Copper: 1 member, none passing. Technology sector passes, Basic Materials does not. */
  const setup = () => {
    const b = new EwIndexBuilder(calendar);
    for (let m = 0; m < 6; m++) b.add("Semiconductors", bars(flat(60, 50 + m)));
    b.add("Copper", bars(flat(60)));
    const cov = new CoverageCounter();
    cov.pass("Semiconductors", sessions[3]);
    cov.pass(sectorKey("Technology"), sessions[3]);
    return { b, cov };
  };

  it("drops a group with 0 passing members over the window and keeps one with at least 1", () => {
    const { b, cov } = setup();
    const ex = groupExclusions(b, cov, sessions);
    expect(ex.industries.has("Copper")).toBe(true);
    expect(ex.industries.has("Semiconductors")).toBe(false);
    expect(ex.etfs.has("COPX")).toBe(true);
    expect(ex.etfs.has("SMH")).toBe(false);
    expect(ex.sectors.has("Basic Materials")).toBe(true);
    expect(ex.sectors.has("Technology")).toBe(false);
    expect(ex.etfs.has("XLK")).toBe(false);
    expect(ex.etfs.has("XLB")).toBe(true);
  });

  it("a pass on any one session keeps the group, even a session far from the last", () => {
    const { b, cov } = setup();
    cov.pass("Copper", sessions[0]);
    expect(groupExclusions(b, cov, sessions).industries.has("Copper")).toBe(false);
    expect(groupExclusions(b, cov, sessions).etfs.has("COPX")).toBe(false);
  });

  it("never drops a theme / unmapped ETF with no industry in the map, and drops nothing for an empty window", () => {
    const { b, cov } = setup();
    expect(groupExclusions(b, cov, sessions).etfs.has("LIT")).toBe(false);
    expect(groupExclusions(b, cov, [])).toBe(NO_EXCLUSIONS);
  });

  it("lists what was dropped, and why, in the report", () => {
    const { b, cov } = setup();
    const lines = groupCoverageLines(b, cov, new Map([["Technology", 6]]), sessions).join("\n");
    expect(lines).toMatch(/\*\*Dropped groups \(23o3\)\*\*/);
    expect(lines).toMatch(/- Industries \(member stocks, none ever passing the screen\): Copper\./);
    expect(lines).toMatch(/- Sectors .*: .*Basic Materials/);
    expect(lines).toMatch(/- ETFs: .*COPX/);
    expect(lines).toMatch(/\| Copper \| COPX \| 1 \| no \(< 5\) \| 0\.0 \| 0 \| \*\*dropped: no tradable members\*\* \|/);
    expect(lines).toMatch(/\| Semiconductors \| SMH, SOXX \| 6 \| yes \| .* \| ok \|/);
  });

  it("the tagger writes null group columns for a dropped industry and ETF, and the same values as before for a kept one", () => {
    const spy = bars(Array.from({ length: 300 }, (_, j) => 100 + j * 0.1));
    const etfs: Record<string, DailyBar[]> = { XLK: bars(flat(300)), RSPT: bars(up(300, 0.001)), SMH: bars(up(300, 0.002)), QQQ: bars(flat(300)), QQEW: bars(up(300, -0.001)), RSP: bars(flat(300)), IWM: bars(spy.map((b) => b.close)) };
    const b = new EwIndexBuilder(spy);
    for (let m = 0; m < 6; m++) b.add("Semiconductors", bars(flat(300, 50 + m)));
    const trade = () => ({ scanId: dateOf(spy[280]) }) as unknown as FunnelTrade;
    const mk = (excluded?: Parameters<typeof newGroupTagger>[0]["excluded"]) => newGroupTagger({ spy, loadEtf: (s) => etfs[s] ?? null, builder: b, excluded });
    const kept = trade();
    mk().tag([kept], "Semiconductors", "XLK", "SMH");
    const keptWithEmptyExclusions = trade();
    mk(NO_EXCLUSIONS).tag([keptWithEmptyExclusions], "Semiconductors", "XLK", "SMH");
    expect(keptWithEmptyExclusions.groups).toEqual(kept.groups);
    expect(kept.groups).toMatchObject({ grp_industry: "Semiconductors", sec_ew_state: "broad", ind_ew_state: "narrow" });

    const dropped = trade();
    mk({ industries: new Set(["Semiconductors"]), sectors: new Set(), etfs: new Set(["XLK", "SMH"]) }).tag([dropped], "Semiconductors", "XLK", "SMH");
    expect(dropped.groups).toMatchObject({ grp_industry: null, grp_members: null, sec_ew_twin: null, sec_ew_state: null, ind_ew_twin: null, ind_ew_state: null });
    expect(dropped.groups!.grp_d_ma_stack ?? null).toBeNull();
    // the market and size columns don't depend on a stock group
    expect(dropped.groups!.small_state).toBe(kept.groups!.small_state);
    expect(dropped.groups!.mkt_spy_ew_state).toBe(kept.groups!.mkt_spy_ew_state);
    for (const k of Object.keys(dropped.groups!)) expect(GROUP_COLS).toContain(k);
  });

  it("leaves a dropped industry out of its ETF's synthetic twin", () => {
    const { b } = setup();
    const smh = groupEtfs().find((e) => e.etf === "SMH")!;
    expect(synthTwinKeys(smh, b)).toEqual(["Semiconductors"]);
    expect(synthTwinKeys(smh, b, { industries: new Set(["Semiconductors"]), sectors: new Set(), etfs: new Set() })).toEqual([]);
  });

  it("does not touch the groups map or the live rotation fetch lists", () => {
    const before = JSON.stringify({ g: GROUPS, rot: ROTATION_ETFS, sec: SECTOR_ETFS, ind: INDUSTRY_ETFS, layers: LAYER_ETFS });
    const { b, cov } = setup();
    const ex = groupExclusions(b, cov, sessions);
    groupCoverageLines(b, cov, new Map(), sessions);
    expect(ex.etfs.size).toBeGreaterThan(0);
    expect(JSON.stringify({ g: GROUPS, rot: ROTATION_ETFS, sec: SECTOR_ETFS, ind: INDUSTRY_ETFS, layers: LAYER_ETFS })).toBe(before);
  });
});
