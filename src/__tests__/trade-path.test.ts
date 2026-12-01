import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { PATH_CSV_COLS, pathCsvCells, tradePath } from "@/lib/eval/stp-sim";

const bar = (high: number, low: number, close = (high + low) / 2): DailyBar => ({ open: close, high, low, close, volume: 1e6, time: 0 });

describe("23a trade path (log only)", () => {
  // Fill 100 on bar 1, risk 2 (stop 98); exit on bar 4
  const bars = [bar(100, 99), bar(101, 99), bar(104, 100), bar(103, 97.5), bar(99, 97.8), ...Array.from({ length: 12 }, (_, k) => bar(100 + k, 99 + k))];

  it("MFE / MAE in R of the initial risk over the fill bar through the exit bar; bars to MFE; ATR at D and risk in ATR", () => {
    expect(tradePath(bars, 1, 4, 1, 100, 2, 1.6, "stop")).toMatchObject({ atrEntry: 1.6, riskAtr: 1.25, mfeR: 2, maeR: -1.25, barsToMfe: 1 });
  });

  it("bars after the exit never enter MFE / MAE", () => {
    const p = tradePath(bars, 1, 2, 1, 100, 2, 1.6, "time");
    expect(p.mfeR).toBe(2);
    expect(p.maeR).toBe(-0.5); // bar 3's 97.5 is after the exit
  });

  it("post_stop_mfe_r_10: stop / stop_gap / be_stop only, the 10 sessions after the exit bar from the original fill; null with fewer than 10 left", () => {
    expect(tradePath(bars, 1, 4, 1, 100, 2, 1.6, "stop").postStopMfeR10).toBe((109 - 100) / 2); // bars 5..14: highs 100..109
    expect(tradePath(bars, 1, 4, 1, 100, 2, 1.6, "be_stop").postStopMfeR10).toBe(4.5);
    expect(tradePath(bars, 1, 4, 1, 100, 2, 1.6, "trail_stop").postStopMfeR10).toBeNull();
    expect(tradePath(bars, 1, bars.length - 10, 1, 100, 2, 1.6, "stop").postStopMfeR10).toBeNull(); // 9 sessions left
    expect(tradePath(bars, 1, bars.length - 11, 1, 100, 2, 1.6, "stop").postStopMfeR10).not.toBeNull(); // exactly 10
  });

  it("shorts mirrored; missing ATR or risk → nulls, never a throw", () => {
    const s = tradePath(bars, 1, 4, -1, 100, 2, null, "stop");
    expect(s).toMatchObject({ atrEntry: null, riskAtr: null, mfeR: 1.25, maeR: -2, barsToMfe: 2 });
    expect(tradePath(bars, 1, 4, 1, 100, 0, 1.6, "stop")).toMatchObject({ mfeR: null, maeR: null, postStopMfeR10: null });
    expect(PATH_CSV_COLS).toEqual(["atr_entry", "risk_atr", "mfe_r", "mae_r", "bars_to_mfe", "post_stop_mfe_r_10"]);
    expect(pathCsvCells(undefined)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });
});
