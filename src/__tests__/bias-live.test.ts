import { describe, it, expect, vi } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import * as bias from "@/lib/harvester/universe/bias";
import * as e18 from "@/lib/eval/explore-e18";
import { buildTf } from "@/lib/eval/htf-features";
import { biasSummaryLine, biasSymbols, computeLiveBias, fetchBiasMonthly, monthlyChartUrl, postBias } from "@/lib/harvester/universe/bias-live";
import { writeBiasRows, type BiasWriter } from "@/lib/harvester/universe/bias-store";

/** Weekday bars from `start`, one per session; open and close from `fn(i)`. */
function mk(start: string, n: number, fn: (i: number) => { open: number; close: number }): DailyBar[] {
  const out: DailyBar[] = [];
  const d = new Date(`${start}T15:00:00Z`);
  while (out.length < n) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) {
      const { open, close } = fn(out.length);
      out.push({ open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close, volume: 1e6, time: d.getTime() / 1000 });
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
const dateOf = (b: DailyBar) => new Date(b.time! * 1000).toISOString().slice(0, 10);
const nextDay = (date: string) => new Date(new Date(`${date}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
const up = (i: number) => ({ open: 100 + i * 0.5, close: 100.4 + i * 0.5 });
const wavy = (i: number) => ({ open: 200 + i * 0.1 + 12 * Math.sin(i / 9), close: 200.5 + i * 0.1 + 12 * Math.sin((i + 1) / 9) });

describe("23an shared score functions: one definition", () => {
  it("explore-e18 re-exports the very functions the live log uses", () => {
    for (const k of ["biasScore", "biasOf", "maScore", "maWeightedAt", "maSumAt", "htfThirdsAt", "htfScore", "htfMaOf", "htfMaAt", "htfMaScore", "htfMaPart"] as const) {
      expect(e18[k]).toBe(bias[k]);
    }
    expect(e18.E18_THRESHOLD).toBe(bias.BIAS_THRESHOLD);
    expect(e18.E18_CFG).toMatchObject(bias.BIAS_WEIGHTS);
  });
  it("E18 worked example 1: close below the 20, above the 50 and 200 gives 680 / 720", () => {
    const c = [...Array.from({ length: 249 }, (_, i) => 100 + i), 335];
    expect(bias.maWeightedAt(c, 249)).toBe(680);
    expect(bias.maScore(680)).toBeCloseTo(0.9444, 4);
  });
  it("bias thresholds: +0.5 is UP, -0.5 is DOWN, in between CHOP, no score is null", () => {
    expect(bias.biasOf(0.5)).toBe("UP");
    expect(bias.biasOf(-0.5)).toBe("DOWN");
    expect(bias.biasOf(0.49)).toBe("CHOP");
    expect(bias.biasOf(null)).toBeNull();
  });
  it("a missing part makes the score null, never 0", () => {
    expect(bias.biasScore(1, null, 3)).toBeNull();
    expect(bias.biasScore(1, 1, 3)).toBe(1);
  });
});

describe("liveBiasRow", () => {
  it("equals the E18 history series at the same session (live and history agree)", () => {
    for (const fn of [up, wavy]) {
      const bars = mk("2020-01-06", 1100, fn);
      const last = bars[bars.length - 1];
      const row = bias.liveBiasRow("SPY", bars, nextDay(dateOf(last)))!;
      const p = e18.biasSeries(bars).points.get(dateOf(last));
      expect(row.date).toBe(dateOf(last));
      expect(row.score).toBe(e18.pointScore(p));
      expect(row.bias).toBe(e18.pointBias(p));
      expect(row.maScore).toBe(e18.maScore(p!.maW));
      expect(row.htfMaScore).toBe(e18.pointHtfMa(p));
      expect(row.opensScore).toBe(e18.htfScore(p!.htf));
    }
  });
  it("uses the latest completed session: a bar dated today is never read", () => {
    const bars = mk("2020-01-06", 900, up);
    const last = dateOf(bars[bars.length - 1]);
    const asOfLast = bias.liveBiasRow("SPY", bars, nextDay(last))!;
    const partial = bias.liveBiasRow("SPY", bars, last)!; // `last` is "today": its bar is a partial session
    expect(partial.date).toBe(dateOf(bars[bars.length - 2]));
    expect(partial.date < asOfLast.date).toBe(true);
    // a wild bar dated today changes nothing
    const wild = [...bars.slice(0, -1), { ...bars[bars.length - 1], close: 1, open: 1, low: 1, high: 1 }];
    expect(bias.liveBiasRow("SPY", wild, last)).toEqual(partial);
  });
  it("a long uptrend reads UP with every score set", () => {
    const row = bias.liveBiasRow("SPY", mk("2020-01-06", 1100, up), "2030-01-01")!;
    expect(row.bias).toBe("UP");
    expect(row.maScore).toBe(1);
    expect(row.htfMaScore).not.toBeNull();
    expect(row.opensScore).not.toBeNull();
  });
  it("short history gives null scores, not 0, and no bias", () => {
    const row = bias.liveBiasRow("XLC", mk("2024-01-02", 100, up), "2030-01-01")!;
    expect(row.maScore).toBeNull();
    expect(row.htfMaScore).toBeNull();
    expect(row.score).toBeNull();
    expect(row.bias).toBeNull();
    expect(row.htfFallback).toBe(false);
  });
  it("htfFallback is true with 20 to 49 completed months and false with 50 or more", () => {
    expect(bias.liveBiasRow("SPY", mk("2020-01-06", 800, up), "2030-01-01")!.htfFallback).toBe(true);
    expect(bias.liveBiasRow("SPY", mk("2020-01-06", 1100, up), "2030-01-01")!.htfFallback).toBe(false);
  });
  it("no bar before today gives null", () => {
    const bars = mk("2024-01-02", 10, up);
    expect(bias.liveBiasRow("SPY", bars, "2024-01-02")).toBeNull();
    expect(bias.liveBiasRow("SPY", [], "2030-01-01")).toBeNull();
  });
});

/** Completed monthly bars built from daily bars (as Yahoo's 1mo chart would give them), plus an optional forming month. */
const monthlyOf = (daily: DailyBar[]): DailyBar[] => buildTf(daily, "m").bars.map((b, i) => ({ ...b, time: daily[buildTf(daily, "m").first[i]].time }));
const chartJson = (bars: DailyBar[]) => ({
  chart: { result: [{ timestamp: bars.map((b) => b.time), indicators: { quote: [{ open: bars.map((b) => b.open), high: bars.map((b) => b.high), low: bars.map((b) => b.low), close: bars.map((b) => b.close), volume: bars.map((b) => b.volume) }] } }] },
});

describe("23an monthly HTF MA part from the symbol's own monthly chart", () => {
  const long = mk("2010-01-04", 3200, wavy); // ~12.7 years: more than 50 completed months
  const last = long[long.length - 1];
  const today = nextDay(dateOf(last));
  const store = long.slice(-600); // what the live bar store holds (STORE_SESSIONS)
  const monthly = monthlyOf(long);
  const lastKey = dateOf(last).slice(0, 7);

  it("the monthly part equals htfMaOf on monthly closes built from daily bars over the same months, forming month excluded", () => {
    const closes = monthly.filter((b) => dateOf(b).slice(0, 7) < lastKey).map((b) => b.close);
    expect(closes.length).toBeGreaterThanOrEqual(50);
    const row = bias.liveBiasRow("SPY", store, today, monthly)!;
    const wk = bias.htfMaAt(buildTf(store, "w", { calendarWeeks: true }), buildTf(store, "w", { calendarWeeks: true }).bars.map((b) => b.close), store.length - 1);
    const expected = bias.htfMaScore(bias.htfMaOf(closes, closes.length - 1), wk);
    expect(row.htfMaScore).toBe(expected);
    expect(row.htfFallback).toBe(false);
  });
  it("live agrees with E18 on the same session: the store alone would have used the 10/20 fallback", () => {
    const e18Point = e18.biasSeries(long).points.get(dateOf(last))!;
    const withMonthly = bias.liveBiasRow("SPY", store, today, monthly)!;
    expect(withMonthly.htfMaScore).toBeCloseTo(e18.pointHtfMa(e18Point)!, 12);
    const storeOnly = bias.liveBiasRow("SPY", store, today)!;
    expect(storeOnly.htfFallback).toBe(true);
  });
  it("a forming-month bar is dropped: a wild bar for the current month changes nothing", () => {
    const forming: DailyBar = { ...monthly[monthly.length - 1], close: 1, open: 1, low: 1, high: 1 };
    expect(dateOf(forming).slice(0, 7)).toBe(lastKey);
    const base = bias.liveBiasRow("SPY", store, today, monthly.slice(0, -1))!;
    expect(bias.liveBiasRow("SPY", store, today, [...monthly.slice(0, -1), forming])).toEqual(base);
    expect(bias.completedMonthCloses(monthly, dateOf(last))).toHaveLength(monthly.length - 1);
  });
  it("failure path: a failed monthly fetch falls back to the store's months with the flag set, never a made-up part", () => {
    const failed = bias.liveBiasRow("SPY", store, today, null)!;
    const storeOnly = bias.liveBiasRow("SPY", store, today)!;
    expect(failed.htfFallback).toBe(true);
    expect(failed.htfMaScore).toBe(storeOnly.htfMaScore);
    // under 20 completed months from the fetch counts as a failure too
    expect(bias.liveBiasRow("SPY", store, today, monthly.slice(0, 15))!.htfFallback).toBe(true);
  });
  it("20 to 49 completed months from the fetch use the 10/20 pair and set the flag", () => {
    const row = bias.liveBiasRow("SPY", store, today, monthly.slice(-31))!; // 30 completed + the forming month
    expect(bias.completedMonthCloses(monthly.slice(-31), dateOf(last))).toHaveLength(30);
    expect(row.htfFallback).toBe(true);
    expect(row.htfMaScore).not.toBeNull();
  });
  it("computeLiveBias warns for a failed or short monthly fetch and not for a full one", () => {
    const res = computeLiveBias(["SPY", "XLK", "XLE"], () => store, today, (s) => (s === "XLK" ? null : s === "XLE" ? monthly.slice(-31) : monthly));
    expect(res.rows).toHaveLength(3);
    expect(res.warnings.map((w) => w.symbol)).toEqual(["XLK", "XLE"]);
    expect(res.warnings[0].reason).toContain("monthly fetch failed");
    expect(res.warnings[1].reason).toContain("only 30 completed months");
    expect(res.rows.map((r) => r.htfFallback)).toEqual([false, true, true]);
  });
  it("fetchBiasMonthly: one 1mo / 10y request per symbol, a failure or throw maps to null", async () => {
    const urls: string[] = [];
    const fetcher = async (url: string) => {
      urls.push(url);
      if (url.includes("XLK")) return { ok: false as const, status: 429, rateLimited: true };
      if (url.includes("XLE")) throw new Error("boom");
      return { ok: true as const, json: chartJson(monthly) };
    };
    const out = await fetchBiasMonthly(["SPY", "XLK", "XLE"], fetcher);
    expect(urls).toEqual(["SPY", "XLK", "XLE"].map(monthlyChartUrl));
    expect(urls[0]).toContain("interval=1mo&range=10y");
    expect(out.get("SPY")!.length).toBe(monthly.length);
    expect(out.get("XLK")).toBeNull();
    expect(out.get("XLE")).toBeNull();
    // the parsed bars give the same monthly part as the raw ones
    expect(bias.liveBiasRow("SPY", store, today, out.get("SPY"))).toEqual(bias.liveBiasRow("SPY", store, today, monthly));
  });
});

describe("computeLiveBias: fail-soft per symbol", () => {
  const sectors = { Technology: "XLK", Energy: "XLE", Utilities: "XLU" };
  it("a throwing or empty symbol is reported and the rest are computed", () => {
    const good = mk("2020-01-06", 1100, up);
    const res = computeLiveBias(biasSymbols(sectors), (s) => {
      if (s === "XLK") throw new Error("boom");
      if (s === "XLE") return [];
      return good;
    }, "2030-01-01");
    expect(res.rows.map((r) => r.symbol).sort()).toEqual(["SPY", "XLU"]);
    expect(res.failed).toEqual([{ symbol: "XLK", reason: "boom" }, { symbol: "XLE", reason: "no bars" }]);
  });
  it("biasSymbols is SPY plus each sector once", () => {
    expect(biasSymbols(sectors)).toEqual(["SPY", "XLK", "XLE", "XLU"]);
  });
  it("the summary line has the SPY bias and the sector counts", () => {
    const up1 = mk("2020-01-06", 1100, up);
    const res = computeLiveBias(biasSymbols(sectors), (s) => (s === "XLE" ? mk("2024-01-02", 50, up) : up1), "2030-01-01");
    const line = biasSummaryLine(res.rows, sectors);
    expect(line).toContain("SPY UP");
    expect(line).toContain("sectors 2 UP / 0 CHOP / 0 DOWN / 1 n/a of 3");
    expect(biasSummaryLine([], sectors)).toContain("SPY missing");
  });
});

describe("writeBiasRows: upsert", () => {
  const fakeDb = () => {
    const rows = new Map<string, Record<string, unknown>>();
    const db: BiasWriter = {
      async upsert({ where, create, update }) {
        const k = `${where.date_symbol.date}|${where.date_symbol.symbol}`;
        rows.set(k, rows.has(k) ? { ...rows.get(k), ...update } : { ...create });
        return null;
      },
    };
    return { rows, db };
  };
  const row = (symbol: string, score: number | null): bias.LiveBiasRow => ({ date: "2026-12-18", symbol, maScore: score, htfMaScore: score, opensScore: score, score, bias: score == null ? null : "UP", htfFallback: false });
  it("is idempotent: the same session twice leaves one row per symbol", async () => {
    const { rows, db } = fakeDb();
    expect(await writeBiasRows([row("SPY", 0.8), row("XLK", 0.6)], db)).toBe(2);
    expect(await writeBiasRows([row("SPY", 0.8), row("XLK", 0.6)], db)).toBe(2);
    expect(rows.size).toBe(2);
  });
  it("null stays null, never 0", async () => {
    const { rows, db } = fakeDb();
    await writeBiasRows([row("XLC", null)], db);
    expect(rows.get("2026-12-18|XLC")).toMatchObject({ maScore: null, htfMaScore: null, opensScore: null, score: null, bias: null });
  });
  it("a failing row is skipped and the others are stored", async () => {
    const { rows, db } = fakeDb();
    const flaky: BiasWriter = { upsert: (a) => (a.where.date_symbol.symbol === "XLK" ? Promise.reject(new Error("db down")) : db.upsert(a)) };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await writeBiasRows([row("SPY", 0.8), row("XLK", 0.6), row("XLE", 0.1)], flaky)).toBe(2);
    expect(rows.size).toBe(2);
    warn.mockRestore();
  });
});

describe("postBias: a failing post never stops the harvest", () => {
  const rows = [bias.liveBiasRow("SPY", mk("2020-01-06", 300, up), "2030-01-01")!];
  it("a network error returns 0 and warns, without throwing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(postBias("http://x/bias", "k", rows, (() => Promise.reject(new Error("ECONNRESET"))) as unknown as typeof fetch)).resolves.toBe(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
  it("an HTTP error returns 0; success returns the stored count; no rows sends nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bad = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
    const good = (async () => new Response(JSON.stringify({ stored: 1 }), { status: 200 })) as unknown as typeof fetch;
    const never = vi.fn();
    expect(await postBias("http://x/bias", "k", rows, bad)).toBe(0);
    expect(await postBias("http://x/bias", "k", rows, good)).toBe(1);
    expect(await postBias("http://x/bias", "k", [], never as unknown as typeof fetch)).toBe(0);
    expect(never).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
