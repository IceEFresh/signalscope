import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { parseNasdaqTraded } from "@/lib/harvester/universe/symbol-directory";
import { baseScreenOn, LIVE_SCREEN_BASE, RESEARCH_SCREEN_BASE, researchScreensOn, screensOn } from "@/lib/harvester/universe/finviz-screens";
import { baseScreenSessions, loadResearchUniverse, RESEARCH_UNIVERSE_FILE, researchDirectory, universeLine } from "@/lib/harvester/universe/research-universe";
import { atrGe1, UNIVERSE_CSV_COLS, universeCsvCells } from "@/lib/eval/stp-sim";

const dir = readFileSync(join(__dirname, "fixtures/universe/nasdaqtraded-research-sample.txt"), "utf8");

/** 64 weekday bars: volume `vol` on bars 0..62, then bar 63 (D) closing at `close`. */
function series(vol: number, close: number): DailyBar[] {
  const t0 = Date.UTC(2025, 0, 6, 14, 30) / 1000;
  return Array.from({ length: 64 }, (_, k) => {
    const c = k === 63 ? close : 20;
    return { open: c, high: c + 1, low: c - 1, close: c, volume: vol, time: t0 + k * 86_400 * (k % 5 === 4 ? 3 : 1) };
  });
}
const atrAt = (v: number) => Array.from({ length: 64 }, () => v);

describe("23e research directory", () => {
  it("keeps NYSE / Nasdaq / NYSE American common stock; drops other venues, funds, ETFs, units, warrants, preferreds, rights and test issues", () => {
    expect(researchDirectory(parseNasdaqTraded(dir)).map((l) => l.symbol)).toEqual(["AAPL", "BRK-B", "IMO", "O"]);
  });
});

describe("23e research base screen (price ≥ $5, average volume ≥ 1M, ATR14 ≥ $1.50)", () => {
  it("passes exactly at each cutoff and fails just under", () => {
    expect(baseScreenOn(series(1_000_000, 5), 63, atrAt(1.5), RESEARCH_SCREEN_BASE)).toBe(true);
    expect(baseScreenOn(series(999_999, 5), 63, atrAt(1.5), RESEARCH_SCREEN_BASE)).toBe(false);
    expect(baseScreenOn(series(1_000_000, 4.99), 63, atrAt(1.5), RESEARCH_SCREEN_BASE)).toBe(false);
    expect(baseScreenOn(series(1_000_000, 5), 63, atrAt(1.49), RESEARCH_SCREEN_BASE)).toBe(false);
    expect(baseScreenOn(series(1_000_000, 5), 62, atrAt(1.5), RESEARCH_SCREEN_BASE)).toBeNull(); // 63 prior sessions needed
  });

  it("the live base is unchanged: > 2M and > $1.50, no price floor", () => {
    expect(baseScreenOn(series(2_000_000, 1), 63, atrAt(2), LIVE_SCREEN_BASE)).toBe(false);
    expect(baseScreenOn(series(2_000_001, 1), 63, atrAt(2), LIVE_SCREEN_BASE)).toBe(true);
    expect(baseScreenOn(series(2_000_001, 1), 63, atrAt(1.5), LIVE_SCREEN_BASE)).toBe(false);
    expect(screensOn(series(1_500_000, 10), 63, atrAt(2)).base).toBe(false);
    expect(researchScreensOn(series(1_500_000, 10), 63, atrAt(2)).base).toBe(true);
  });

  it("counts passing sessions inside the window only", () => {
    const bars = series(1_000_000, 5);
    const d = new Date(bars[63].time! * 1000).toISOString().slice(0, 10);
    expect(baseScreenSessions(bars, atrAt(1.5), new Set([d]))).toBe(1);
    expect(baseScreenSessions(bars, atrAt(1.5), new Set(["1999-01-04"]))).toBe(0);
  });
});

describe("23e trade columns and the universe file", () => {
  it("atr_ge_1 from ATR14 at D; in_old_universe as recorded", () => {
    expect(UNIVERSE_CSV_COLS).toEqual(["in_old_universe", "atr_ge_1"]);
    expect(atrGe1({ atrEntry: 1, riskAtr: null, mfeR: null, maeR: null, barsToMfe: null, postStopMfeR10: null })).toBe(true);
    expect(atrGe1({ atrEntry: 0.99, riskAtr: null, mfeR: null, maeR: null, barsToMfe: null, postStopMfeR10: null })).toBe(false);
    expect(universeCsvCells({ inOldUniverse: false })).toEqual([false, null]);
  });

  it("loads the research universe for a root; absent → null (old universe)", () => {
    const root = mkdtempSync(join(tmpdir(), "ru-"));
    expect(loadResearchUniverse(root)).toBeNull();
    expect(universeLine(null, 26)).toContain("old");
    writeFileSync(
      join(root, RESEARCH_UNIVERSE_FILE),
      JSON.stringify({ rule: "r", window: { from: "2021-12-01", to: "2026-11-27" }, builtAt: "", directoryCount: 4, eligible: 4, fetched: 2, failed: 0, symbols: ["AAPL", "IMO"], oldUniverse: ["AAPL"], counts: { before: 1, after: 2, added: 1, oldUniverseNotPassing: 0 }, survivorship: "s" }),
    );
    const u = loadResearchUniverse(root)!;
    expect([...u.symbols]).toEqual(["AAPL", "IMO"]);
    expect(u.oldUniverse?.has("IMO")).toBe(false);
    expect(universeLine(u, 2)).toContain("2 symbols passed");
  });
});
