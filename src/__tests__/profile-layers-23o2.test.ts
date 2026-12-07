import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { groupProfiles, layerCoverage, layerLine, layerProfiles, type ProfileCacheFile } from "@/lib/harvester/universe/profile-cache";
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
