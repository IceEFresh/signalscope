import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { groupProfiles, layerCoverage, layerLine, layerProfiles, researchLayers, type ProfileCacheFile } from "@/lib/harvester/universe/profile-cache";
import { alignLayersFor, LAYER_ETFS, liveContextFor } from "@/lib/harvester/universe/harvest-prep";
import { MARKET_ETFS } from "@/lib/harvester/universe/pyramid";
import { SECTOR_ETFS, INDUSTRY_ETFS } from "@/lib/harvester/universe/sector-rotation";
import type { UniverseProfiles } from "@/lib/harvester/universe/store";

// 23o2 (Chris, 2026-12-07, answer B to the 23o question 3): the research profile cache feeds the P3-0k
// sector / industry layers in research runs; the live harvest and F1 / F2 are unchanged.
const live: UniverseProfiles = {
  AAPL: { sector: "Technology", industry: "Consumer Electronics" },
  XOM: { sector: "Energy", industry: "Oil & Gas Integrated" },
};
const cache: ProfileCacheFile = {
  builtAt: "2026-12-07T00:00:00Z",
  profiles: {
    // a stale cache entry for a live symbol never wins
    AAPL: { sector: "Communication Services", industry: "Internet Content & Information" },
    MARA: { sector: "Financial Services", industry: "Capital Markets" },
  },
  empty: ["ZZZZ"],
};

describe("23o2 layerProfiles", () => {
  it("live+cache: the live universe first, the cache only for symbols it lacks", () => {
    const p = layerProfiles(live, cache, "live+cache");
    expect(p.AAPL).toEqual(live.AAPL);
    expect(p.XOM).toEqual(live.XOM);
    expect(p.MARA).toEqual({ sector: "Financial Services", industry: "Capital Markets" });
    expect(p.ZZZZ).toBeUndefined();
    // the same profiles the 23o groups, E11 and E12 already read
    expect(p).toEqual(groupProfiles(live, cache));
  });

  it("live (--live-layers) is the pre-23o2 basis: exactly the live universe", () => {
    expect(layerProfiles(live, cache, "live")).toBe(live);
  });

  it("with no cache file, live+cache falls back to the live universe", () => {
    expect(layerProfiles(live, null, "live+cache")).toEqual(live);
  });
});

describe("23o2 layer coverage line", () => {
  it("counts each run symbol once, by where its layer profile came from", () => {
    const cov = layerCoverage(["AAPL", "XOM", "MARA", "ZZZZ"], live, layerProfiles(live, cache, "live+cache"));
    expect(cov).toEqual({ live: 2, cache: 1, none: 1 });
    expect(layerCoverage(["AAPL", "MARA"], live, live)).toEqual({ live: 1, cache: 0, none: 1 });
  });

  it("states the basis in the report header", () => {
    expect(layerLine("live+cache", { live: 2, cache: 1, none: 1 }, true)).toBe(
      "Sector / industry layers: live universe, then the research profile cache (23o2); 2 symbols from the live universe, 1 from the cache, 1 with neither (those layers count as not aligned).",
    );
    expect(layerLine("live+cache", { live: 2, cache: 0, none: 2 }, false)).toMatch(/live universe only: no backfill-profiles\.json/);
    expect(layerLine("live", { live: 2, cache: 0, none: 2 }, true)).toMatch(/live universe only \(--live-layers\)/);
  });
});

// Opaque per-ETF markers stand in for the alignment / state series: the tests only check which ETF a layer reads.
const marker = (etf: string) => ({ etf }) as never;
const byEtf = new Map(LAYER_ETFS.map((e) => [e, new Map([["2026-12-04", marker(e)]])]));

describe("23o2: the live harvest is unchanged", () => {
  it("LAYER_ETFS is still the market ETFs, the sector SPDRs and the primary industry ETFs (no theme such as WGMI)", () => {
    expect(new Set(LAYER_ETFS)).toEqual(new Set([...MARKET_ETFS, ...Object.values(SECTOR_ETFS), ...Object.values(INDUSTRY_ETFS)]));
    expect(LAYER_ETFS).not.toContain("WGMI");
  });

  it("alignLayersFor / liveContextFor give a live symbol the same layers whatever the cache holds (they never read it)", () => {
    const before = alignLayersFor("AAPL", live, byEtf);
    const ctx = liveContextFor("AAPL", live, byEtf as never);
    expect(before.sector?.get("2026-12-04")).toEqual({ etf: "XLK" });
    expect(before.industry).toBeNull(); // Consumer Electronics has no primary industry ETF
    expect(ctx.sectorEtf).toBe("XLK");
    // the research merge keeps AAPL's live profile, so even a research run gives the same layers
    const research = researchLayers(live, false, "unused", cache).profiles;
    expect(alignLayersFor("AAPL", research, byEtf)).toEqual(before);
    expect(liveContextFor("AAPL", research, byEtf as never)).toEqual(ctx);
  });

  it("no live-harvest module imports the profile cache", () => {
    for (const f of ["scripts/run-harvest-remote.ts", "src/lib/harvester/universe/harvest-prep.ts", "src/lib/harvester/index.ts", "src/lib/harvester/universe/snapshot.ts", "src/lib/harvester/universe/sector-rotation.ts"]) {
      expect(readFileSync(join(process.cwd(), f), "utf8")).not.toMatch(/profile-cache/);
    }
  });
});

describe("23o2: a directory symbol with only a cached profile", () => {
  it("gets its sector and industry ETFs in a research run, and none with --live-layers (the old lookup)", () => {
    const withCache = researchLayers(live, false, "unused", cache);
    const l = alignLayersFor("MARA", withCache.profiles, byEtf);
    expect(l.sector?.get("2026-12-04")).toEqual({ etf: "XLF" });
    expect(l.industry?.get("2026-12-04")).toEqual({ etf: "IAI" });
    const old = researchLayers(live, true, "unused", cache);
    expect(old.profiles).toBe(live);
    expect(alignLayersFor("MARA", old.profiles, byEtf)).toMatchObject({ sector: null, industry: null });
  });

  it("reports the coverage line per run", () => {
    expect(researchLayers(live, false, "unused", cache).line(["AAPL", "MARA", "ZZZZ"])).toMatch(/1 symbols from the live universe, 1 from the cache, 1 with neither/);
    expect(researchLayers(live, false, "unused", null).line(["MARA"])).toMatch(/no backfill-profiles\.json/);
  });
});

describe("23o2: forward tests F1 / F2 keep the old lookup", () => {
  const fwd = readFileSync(join(process.cwd(), "scripts/forward-run.ts"), "utf8");
  it("forward-run.ts reads no profile at all: no cache, no universe profiles, no layers", () => {
    expect(fwd).not.toMatch(/profile-cache|loadUniverseProfiles|researchLayers/);
    expect(fwd).toContain("const noLayers = { industry: null, sector: null, market: [null, null, null] };");
  });
  it("simulate-aligned dispatches --forward before any layer profile is built", () => {
    const src = readFileSync(join(process.cwd(), "scripts/simulate-aligned.ts"), "utf8");
    const fwdAt = src.indexOf("return runForward(process.argv)");
    expect(fwdAt).toBeGreaterThan(0);
    expect(src.indexOf("researchLayers(profiles")).toBeGreaterThan(fwdAt);
  });
});

describe("23o2 simulate-funnel and simulate-stp wiring", () => {
  for (const f of ["scripts/simulate-funnel.ts", "scripts/simulate-stp.ts"]) {
    it(`${f} reads the layers from researchLayers and logs the coverage line`, () => {
      const src = readFileSync(join(process.cwd(), f), "utf8");
      expect(src).toMatch(/const layers23o2 = researchLayers\(profiles, process\.argv\.includes\("--live-layers"\)\);/);
      expect(src).toMatch(/const prof = layers23o2\.profiles\[sym(bol)?\];/);
      expect(src).not.toMatch(/=\s*profiles\[sym(bol)?\]/);
      expect(src).toMatch(/layers23o2\.line\(symbols\)/);
    });
  }
});

describe("23o2 simulate-aligned wiring", () => {
  const src = readFileSync(join(process.cwd(), "scripts/simulate-aligned.ts"), "utf8");
  it("the layers and the sector reads take lProfiles, never the live-only map", () => {
    expect(src).toContain("const prof = lProfiles[symbol];");
    expect(src).toContain("const sector = lProfiles[symbol]?.sector;");
    expect(src).not.toMatch(/=\s*profiles\[symbol\]/);
  });
  it("every exploration report and CSV name carries the --tag suffix", () => {
    const paths = src.match(/explore-e\d+-\$\{e\d+\.date\}[^`]*/g) ?? [];
    expect(paths.length).toBeGreaterThan(20);
    for (const p of paths) expect(p).toMatch(/\$\{runTag\}/);
  });
});
