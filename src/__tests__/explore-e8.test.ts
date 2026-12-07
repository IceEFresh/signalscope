import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import { funnelTradesCsv } from "@/lib/eval/funnel-report";
import { atrSeries } from "@/lib/eval/stp-sim";
import { companyFactsUrl, parseSharesOutstanding, sharesOutstandingAt } from "@/lib/harvester/shares-outstanding";
import { isSqueezeDay, squeezeColsAt, squeezeSeries, SQUEEZE_COLS } from "@/lib/eval/squeeze";
import { parseSplits, splitFactor, splitFactorAfter } from "@/lib/harvester/splits";
import { E8_F19, E8_TRIES, e8ExperimentRow, e8Lines, f19Setups, newHigh20, quintileCuts } from "@/lib/eval/explore-e8";

function days(n: number, f: (k: number) => [number, number, number, number], volume = 1e6): DailyBar[] {
  let t = Date.parse("2025-01-06T14:30:00Z") / 1000;
  return Array.from({ length: n }, (_, k) => {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86_400;
    const [open, high, low, close] = f(k);
    const b = { open, high, low, close, volume, time: t };
    t += 86_400;
    return b;
  });
}

describe("23m shares outstanding (EDGAR company facts)", () => {
  const facts = {
    facts: {
      dei: {
        EntityCommonStockSharesOutstanding: {
          units: {
            shares: [
              { end: "2024-10-25", val: 1000, accn: "a1", fy: 2024, fp: "Q3", form: "10-Q", filed: "2024-11-01" },
              // two classes in one filing (no class dimension): summed
              { end: "2025-02-10", val: 600, accn: "a2", form: "10-K", filed: "2025-02-20" },
              { end: "2025-02-10", val: 500, accn: "a2", form: "10-K", filed: "2025-02-20" },
              // an older end in the same filing is dropped
              { end: "2024-12-31", val: 999, accn: "a2", form: "10-K", filed: "2025-02-20" },
              { end: "bad", val: 1, accn: "a3", filed: "2025-03-01" },
              { end: "2025-04-20", val: -5, accn: "a4", filed: "2025-05-01" },
            ],
          },
        },
      },
    },
  };

  it("one row per filing, classes with the same end summed, oldest first", () => {
    expect(parseSharesOutstanding(facts)).toEqual([
      { filed: "2024-11-01", end: "2024-10-25", shares: 1000, form: "10-Q" },
      { filed: "2025-02-20", end: "2025-02-10", shares: 1100, form: "10-K" },
    ]);
    expect(parseSharesOutstanding({})).toEqual([]);
    expect(companyFactsUrl("0000320193")).toBe("https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json");
  });

  it("is used from the session after the filing date, never on it", () => {
    const rows = parseSharesOutstanding(facts);
    expect(sharesOutstandingAt(rows, "2024-11-01")).toBeNull();
    expect(sharesOutstandingAt(rows, "2024-11-04")?.shares).toBe(1000);
    expect(sharesOutstandingAt(rows, "2025-02-20")?.shares).toBe(1000);
    expect(sharesOutstandingAt(rows, "2025-02-21")?.shares).toBe(1100);
  });
});

describe("23m squeeze columns", () => {
  const bars = days(70, () => [10, 11, 9, 10], 2e6);
  const sessions = bars.map((b) => barDateOf(b)!);
  const settlement = sessions[5];
  const si = [{ settlement, current: 300_000, previous: 200_000, avgDailyVolume: 1 }];
  const shares = [{ filed: sessions[0], end: sessions[0], shares: 1_000_000, form: "10-Q" }];

  it("short interest from its publication session (the 7th session after settlement), never before", () => {
    const sq = squeezeSeries(bars, si, shares, sessions, []);
    expect(sq[11]).toBeNull();
    expect(sq[12]).toMatchObject({ si_pct_out: 30, si_change: 50, si_settlement: settlement, si_age_days: 0 });
    expect(isSqueezeDay(sq[11])).toBe(false);
    expect(isSqueezeDay(sq[12])).toBe(true);
  });

  it("days_to_cover is short interest ÷ the 20-session average volume ending at D (our bars, not FINRA's)", () => {
    const sq = squeezeSeries(bars, si, shares, sessions, []);
    expect(sq[12]?.days_to_cover).toBeNull(); // fewer than 20 bars
    expect(sq[25]?.days_to_cover).toBe(0.15); // 300k ÷ 2M
  });

  it("days_to_cover is null when any of the 20 volumes is missing, and recovers once it leaves the window", () => {
    const b = bars.map((x, k) => (k === 10 ? ({ ...x, volume: null as unknown as number }) : x));
    const sq = squeezeSeries(b, si, shares, sessions, []);
    expect(sq[25]?.days_to_cover).toBeNull();
    expect(sq[29]?.days_to_cover).toBeNull(); // bar 10 is still inside bars 10..29
    expect(sq[30]?.days_to_cover).toBe(0.15);
    expect(sq[25]?.si_pct_out).toBe(30); // only days_to_cover is affected
  });

  it("no split list (the fetch failed) nulls every squeeze column", () => {
    const sq = squeezeSeries(bars, si, shares, sessions, null);
    expect(sq).toHaveLength(bars.length);
    expect(sq.every((x) => x === null)).toBe(true);
  });

  it("a 1:10 reverse split between the filing and the SI report: shares come to the new basis (si_pct_out ×10)", () => {
    // 100M raw shares filed at sessions[0]; 1:10 reverse split at sessions[3]; the report (settlement
    // sessions[5]) is in post-split shares: 3M → 3M ÷ 10M = 30%, not 3%
    const sh = [{ filed: sessions[0], end: sessions[0], shares: 100_000_000, form: "10-Q" }];
    const rep = [{ settlement, current: 3_000_000, previous: 2_000_000, avgDailyVolume: 1 }];
    const split = [{ date: sessions[3], ratio: 0.1 }];
    expect(squeezeSeries(bars, rep, sh, sessions, [])[12]?.si_pct_out).toBe(3);
    const sq = squeezeSeries(bars, rep, sh, sessions, split);
    expect(sq[12]?.si_pct_out).toBe(30);
    expect(isSqueezeDay(sq[12])).toBe(true);
    // the split sits before the settlement: previous is on another basis, so no change is given
    expect(sq[12]?.si_change).toBeNull();
  });

  it("a 2:1 split inside the 20-session volume window: days_to_cover on one basis", () => {
    // Adjusted bars (constant 1M a day); SI of 1M raw shares settled before the split at sessions[22],
    // D = sessions[30]: SI at D's basis is 2M, so 2 days to cover, not 1
    const b = days(70, () => [10, 11, 9, 10], 1e6);
    const rep = [{ settlement, current: 1_000_000, previous: null, avgDailyVolume: 1 }];
    const sh = [{ filed: sessions[0], end: sessions[0], shares: 10_000_000, form: "10-Q" }];
    const split = [{ date: sessions[22], ratio: 2 }];
    expect(squeezeSeries(b, rep, sh, sessions, [])[30]?.days_to_cover).toBe(1);
    const sq = squeezeSeries(b, rep, sh, sessions, split);
    expect(sq[30]?.days_to_cover).toBe(2);
    expect(sq[30]?.si_pct_out).toBe(10); // shares were filed before the split too: both ×2
    // a split after D is a unit conversion only: SI 1M raw, adjusted volume 1M → D's basis volume 0.5M
    const later = squeezeSeries(b, rep, sh, sessions, [{ date: sessions[40], ratio: 2 }]);
    expect(later[30]?.days_to_cover).toBe(2);
    expect(later[30]?.si_pct_out).toBe(10);
  });

  it("splits are dated: strictly after the as-of date, up to D", () => {
    const sp = [{ date: "2025-03-03", ratio: 2 }, { date: "2025-06-02", ratio: 0.5 }];
    expect(splitFactor(sp, "2025-03-03", "2025-06-30")).toBe(0.5);
    expect(splitFactor(sp, "2025-03-02", "2025-06-01")).toBe(2);
    expect(splitFactorAfter(sp, "2025-03-03")).toBe(0.5);
    expect(splitFactorAfter(sp, "2024-01-01")).toBe(1);
  });

  it("parseSplits reads the Yahoo events=split block (ET date, new ÷ old), drops bad entries", () => {
    const json = { chart: { result: [{ events: { splits: {
      "1750000000": { date: 1750000000, numerator: 1, denominator: 10, splitRatio: "1:10" },
      "1700000000": { date: 1700000000, numerator: 2, denominator: 1, splitRatio: "2:1" },
      "1710000000": { date: 1710000000, numerator: 0, denominator: 1 },
    } } }] } };
    expect(parseSplits(json)).toEqual([{ date: "2023-11-14", ratio: 2 }, { date: "2025-06-15", ratio: 0.1 }]);
    expect(parseSplits({ chart: { result: [{}] } })).toEqual([]);
    expect(parseSplits(null)).toEqual([]);
  });

  it("no shares outstanding → si_pct_out null, not a candidate day", () => {
    const sq = squeezeSeries(bars, si, [], sessions, []);
    expect(sq[25]).toMatchObject({ si_pct_out: null, so_age_days: null });
    expect(isSqueezeDay(sq[25])).toBe(false);
  });

  it("the short-float screens use si_pct_out as the proxy; null without it", () => {
    const sq = squeezeSeries(bars, si, shares, sessions, []);
    const atr = atrSeries(bars);
    const c = squeezeColsAt(bars, atr, 65, sq[65]);
    expect(c.f16_proxy).toBe(true);
    expect(c.f18_proxy).toBe(false); // flat: close not above the 20 and 50 SMA
    const none = squeezeColsAt(bars, atr, 65, null);
    expect(none.f16_proxy).toBeNull();
    expect(Object.keys(c)).toEqual([...SQUEEZE_COLS]);
  });
});

describe("23m E8 triggers and report", () => {
  it("F19 day: a new 20-day high; buy-stop at the high + fudge, stop at the low − fudge, long only", () => {
    const b = days(30, (k) => (k === 25 ? [10, 12, 9.8, 11.8] : [10, 10.5, 9.5, 10]));
    expect(newHigh20(b, 25)).toBe(true);
    expect(newHigh20(b, 26)).toBe(false);
    const s = f19Setups("X", b, atrSeries(b)).filter((x) => x.i === 25);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ type: E8_F19, dir: 1 });
    expect(s[0].entry).toBeCloseTo(12 + s[0].fudge, 9);
    expect(s[0].stop).toBeCloseTo(9.8 - s[0].fudge, 9);
  });

  it("quintile cuts need 5 values", () => {
    expect(quintileCuts([1, 2, 3])).toBeNull();
    expect(quintileCuts([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toEqual([3, 5, 7, 9]);
  });

  const t = (scanId: string, netR: number, type: string, atrEntry: number, dtc: number, change: number) =>
    ({
      population: "e8_squeeze",
      arm: "stop",
      symbol: `S${scanId}`,
      scanId,
      type,
      dir: 1,
      netR,
      controlNetR: 0,
      path: { atrEntry },
      squeeze: { si_pct_out: 25, days_to_cover: dtc, si_change: change, si_age_days: 3, so_age_days: 40, si_settlement: "2025-01-15", f07_proxy: null, f16_proxy: true, f17_proxy: true, f18_proxy: false, f19_proxy: type === E8_F19 },
      e8Triggers: type,
      eventTiers: [],
    }) as unknown as FunnelTrade;

  it("reports the headline table, splits, top 20 and the vault note; one try", () => {
    const trades = Array.from({ length: 12 }, (_, k) => t(`2025-0${(k % 9) + 1}-10`, k - 3, ["butn", "chop_brk", E8_F19][k % 3], k === 0 ? 1.2 : 2, k, k % 2 ? 5 : -5));
    const lines = e8Lines(trades, { date: "2026-12-01", commit: "abc", from: "2025-01-01", to: "2025-09-30", symbols: 12, cuts: { mid: "2025-05-01", heldFrom: "2025-07-01" } }).join("\n");
    expect(lines).toContain("| E8, all (headline) | 11 |");
    expect(lines).toContain("atr_ge_1_50 false ($1.00–$1.50, all bands view) | 1 |");
    expect(lines).toContain("trigger: F19 day (new 20-day high)");
    expect(lines).toContain("days_to_cover Q1");
    expect(lines).toContain("GME");
    expect(lines).toContain("Count of tries: 1");
    expect(E8_TRIES).toBe(1);
  });

  it("the trades CSV carries the squeeze columns on E8 runs only", () => {
    const csv = funnelTradesCsv([t("2025-01-10", 1, "butn", 2, 3, 1)]);
    expect(csv.split("\n")[0]).toContain("si_pct_out,days_to_cover,si_change,si_age_days,so_age_days,si_settlement,f07_proxy,f16_proxy,f17_proxy,f18_proxy,f19_proxy,e8_triggers");
    expect(funnelTradesCsv([{ ...t("2025-01-10", 1, "butn", 2, 3, 1), squeeze: undefined } as FunnelTrade]).split("\n")[0]).not.toContain("si_pct_out");
  });

  it("the experiment row is logged pending", () => {
    expect(e8ExperimentRow({ number: 40, date: "2026-12-01", commit: "abc", reportPath: "scripts/output/explore-e8-2026-12-01.md" })).toMatch(/^\| 40 \| 2026-12-01 \| abc .*Exploration E8 short-squeeze longs \| pending/);
  });
});
