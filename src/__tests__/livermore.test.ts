import { describe, it, expect } from "vitest";
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { simulateExitB } from "@/lib/eval/stp-sim";
import { saturationAt } from "@/lib/eval/moves";
import {
  confirmBreakout,
  datedCloses,
  etfVsSma20,
  leaderSummary,
  rs20Ok,
  rsVsEtf,
  SectorLeaders,
  type LeaderMember,
} from "@/lib/eval/livermore";
import { pairedMean, evaluateFunnel, type Comparison, type FunnelTrade } from "@/lib/eval/funnel-sim";
import { applySectorLeaders } from "@/lib/harvester/universe/stp-live";

type Row = [number, number, number, number] | [number, number, number, number, number];
function weekdayBars(rows: Row[], start = Date.UTC(2025, 0, 6, 14, 30) / 1000): DailyBar[] {
  let t = start;
  return rows.map(([open, high, low, close, volume = 1e6]) => {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86_400;
    const b = { open, high, low, close, volume, time: t };
    t += 86_400;
    return b;
  });
}
const flat = (n: number, c = 100): Row[] => Array.from({ length: n }, () => [c, c + 0.5, c - 0.5, c]);
const atr2 = (bars: readonly DailyBar[]) => bars.map(() => 2);

describe("exit D: hold to the move end", () => {
  // Fill at 100 on bar 1, risk 1 (stop 99); a steady climb reaches 3R by bar 4; a pullback bar would trail exit B
  const rows: Row[] = [[100, 100, 100, 100]];
  for (let k = 1; k <= 30; k++) rows.push([100 + k * 0.5, 100 + k * 0.5 + 0.4, 100 + k * 0.5 - 0.4, 100 + k * 0.5]);
  const bars = weekdayBars(rows);
  const closes = bars.map((b) => b.close);
  const atr = atr2(bars);

  it("exits at the open after the move's end bar, not on a 3R trail", () => {
    const x = simulateExitB(bars, closes, atr, 1, 1, 100, 1, 99, 0.22, "inside", 200, 4, 3, { moveEndAt: 20, noTrail: true });
    expect(x).toMatchObject({ reason: "move_end", exitIndex: 21, exit: bars[21].open });
    expect(x.reached3R).toBe(true);
  });

  it("the stop still wins before the move end; breakeven after an add still applies", () => {
    const r = rows.map((x) => [...x] as Row);
    r[12] = [104, 104.2, 90, 95]; // a crash on bar 12, after adds at +2 and +4 ATR (102, 104)
    const b2 = weekdayBars(r);
    const x = simulateExitB(b2, b2.map((b) => b.close), atr2(b2), 1, 1, 100, 1, 99, 0.22, "inside", 200, 4, 3, { moveEndAt: 25, noTrail: true });
    expect(x.adds).toBeGreaterThanOrEqual(1);
    expect(x.reason).toBe("be_stop"); // breakeven after the add, not the initial stop
    expect(x.exitIndex).toBe(12);
  });

  it("an exhaustion end (Chris 2026-11-30): an intraday breach fills on the end bar at the bar-stop level, not at the next open", () => {
    const r = rows.map((x) => [...x] as Row);
    r[20] = [110, 110.4, 108.5, 109.8]; // trades through 109 intraday
    const b = weekdayBars(r);
    const x = simulateExitB(b, b.map((y) => y.close), atr2(b), 1, 1, 100, 1, 99, 0.22, "inside", 200, 4, 3, { moveEndAt: 20, moveEndStop: 109, noTrail: true });
    expect(x).toMatchObject({ reason: "move_end", exitIndex: 20, exit: 109 });
  });

  it("an exhaustion end: a bar that gaps through the level fills at its open", () => {
    const r = rows.map((x) => [...x] as Row);
    r[20] = [108, 108.5, 107.5, 108.2]; // opens below 109
    const b = weekdayBars(r);
    const x = simulateExitB(b, b.map((y) => y.close), atr2(b), 1, 1, 100, 1, 99, 0.22, "inside", 200, 4, 3, { moveEndAt: 20, moveEndStop: 109, noTrail: true });
    expect(x).toMatchObject({ reason: "move_end", exitIndex: 20, exit: 108 });
  });

  it("other end types (no bar-stop level) keep the next-open exit", () => {
    const x = simulateExitB(bars, closes, atr, 1, 1, 100, 1, 99, 0.22, "inside", 200, 4, 3, { moveEndAt: 20, moveEndStop: null, noTrail: true });
    expect(x).toMatchObject({ reason: "move_end", exitIndex: 21, exit: bars[21].open });
  });

  it("no move end known (still open at the end of data): holds to the 60-session cap or the stop", () => {
    const x = simulateExitB(bars, closes, atr, 1, 1, 100, 1, 99, 0.22, "inside", 200, 4, 3, { moveEndAt: null, noTrail: true });
    expect(["end_of_data", "time_cap"]).toContain(x.reason);
  });
});

describe("RS20 vs the sector ETF", () => {
  const stock = weekdayBars(Array.from({ length: 25 }, (_, k) => [100 + k, 100.5 + k, 99.5 + k, 100 + k] as Row));
  const etfUp = (pct: number) => datedCloses(stock.map((b, k) => ({ ...b, close: 100 * (1 + (pct * k) / 20) })));

  it("stock 20-session return minus the ETF's; longs need ≥ 0, shorts ≤ 0; no data passes", () => {
    const i = 24;
    const etf = datedCloses(stock); // the ETF moved exactly like the stock → RS20 0
    void etfUp;
    const rs = rsVsEtf(stock, i, etf, 20)!;
    expect(rs).toBeCloseTo(0, 9);
    expect(rs20Ok(0, 1)).toBe(true);
    expect(rs20Ok(0, -1)).toBe(true);
    expect(rs20Ok(-0.001, 1)).toBe(false);
    expect(rs20Ok(0.001, -1)).toBe(false);
    expect(rsVsEtf(stock, i, null, 20)).toBeNull();
    expect(rs20Ok(null, 1)).toBe(true); // neutral
    expect(rsVsEtf(stock, 10, etf, 20)).toBeNull(); // not enough history
  });
});

describe("failing leaders (two-pass)", () => {
  const sessions = Array.from({ length: 40 }, (_, k) => new Date(Date.UTC(2025, 2, 3 + k)).toISOString().slice(0, 10)).filter((d) => ![0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay()));
  const D = sessions[25];
  const member = (symbol: string, rs: number, ends: Array<[number, number | null]> = []): LeaderMember => ({
    symbol,
    sector: "Tech",
    rs60: new Map([[D, rs]]),
    ends: { 1: ends.map(([e, n]) => ({ endDate: sessions[e], nextKnownDate: n == null ? null : sessions[n] })), [-1]: [] } as LeaderMember["ends"],
  });
  const etfAbove = datedCloses(weekdayBars(Array.from({ length: 30 }, (_, k) => [100 + k, 100.5 + k, 99.5 + k, 100 + k] as Row), Date.UTC(2025, 1, 3, 14, 30) / 1000));
  const leadersWith = (failing: number, extra: LeaderMember[] = [], etf = etfAbove) => {
    const ms = [
      ...Array.from({ length: 5 }, (_, k) => member(`L${k}`, 0.5 - k * 0.01, k < failing ? [[22, null]] : [])),
      ...Array.from({ length: 4 }, (_, k) => member(`M${k}`, 0.1 - k * 0.01)),
      ...extra,
    ];
    return new SectorLeaders(ms, sessions, () => etf);
  };

  it("3 of the 5 leaders failing blocks longs while the ETF is above its sma20; 2 of 5 doesn't", () => {
    const at = (n: number) => leadersWith(n, [], datedCloses(sessions.slice(0, 26).map((d, k) => ({ open: 1, high: 1, low: 1, close: 100 + k, volume: 1, time: Date.parse(`${d}T14:30:00Z`) / 1000 })))).at("Tech", D, 1);
    expect(at(3)).toEqual({ count: 3, block: true, neutral: false });
    expect(at(2)).toEqual({ count: 2, block: false, neutral: false });
  });

  const etfRising = datedCloses(sessions.slice(0, 26).map((d, k) => ({ open: 1, high: 1, low: 1, close: 100 + k, volume: 1, time: Date.parse(`${d}T14:30:00Z`) / 1000 })));
  const etfFalling = datedCloses(sessions.slice(0, 26).map((d, k) => ({ open: 1, high: 1, low: 1, close: 200 - k, volume: 1, time: Date.parse(`${d}T14:30:00Z`) / 1000 })));

  it("fewer than 8 members with data → neutral; no sector → neutral", () => {
    const few = new SectorLeaders(Array.from({ length: 7 }, (_, k) => member(`S${k}`, 0.5 - k * 0.01, [[22, null]])), sessions, () => etfRising);
    expect(few.at("Tech", D, 1)).toEqual({ count: null, block: false, neutral: true });
    expect(few.at(null, D, 1).neutral).toBe(true);
  });

  it("a leader that restarted a move by D isn't counted; a move ending after D isn't seen (look-ahead)", () => {
    const ms = [
      member("L0", 0.5, [[22, null]]),
      member("L1", 0.49, [[22, null]]),
      member("L2", 0.48, [[22, 24]]), // restarted on session 24 ≤ D
      member("L3", 0.47, [[27, null]]), // ends after D
      member("L4", 0.46, [[10, null]]), // ended more than 10 sessions ago
      ...Array.from({ length: 4 }, (_, k) => member(`M${k}`, 0.1)),
    ];
    expect(new SectorLeaders(ms, sessions, () => etfRising).at("Tech", D, 1)).toMatchObject({ count: 2, block: false });
  });

  it("the sector ETF below its sma20 → no long block", () => {
    expect(leadersWith(5, [], etfFalling).at("Tech", D, 1)).toEqual({ count: 5, block: false, neutral: false });
    expect(etfVsSma20(etfRising, D)).toBe(1);
    expect(etfVsSma20(etfFalling, D)).toBe(-1);
  });

  it("shorts mirror: the 5 lowest RS60 with short move ends, ETF below its sma20", () => {
    const ms = [
      ...Array.from({ length: 5 }, (_, k): LeaderMember => ({ ...member(`W${k}`, -0.5 + k * 0.01), ends: { 1: [], [-1]: [{ endDate: sessions[23], nextKnownDate: null }] } as LeaderMember["ends"] })),
      ...Array.from({ length: 4 }, (_, k) => member(`M${k}`, 0.3)),
    ];
    expect(new SectorLeaders(ms, sessions, () => etfFalling).at("Tech", D, -1)).toEqual({ count: 5, block: true, neutral: false });
    expect(new SectorLeaders(ms, sessions, () => etfRising).at("Tech", D, -1).block).toBe(false);
  });

  it("leaderSummary records each completed move's end and the next start", () => {
    const bars = weekdayBars(flat(80));
    const mv = (startBar: number, knownAt: number, endBar: number | null) => ({ startBar, knownAt, endBar }) as never;
    const s = leaderSummary("X", "Tech", bars, { 1: [mv(10, 10, 20), mv(30, 30, 40)], [-1]: [] } as never, null);
    expect(s.ends[1].map((e) => [e.endDate, e.nextKnownDate])).toEqual([
      [new Date(bars[20].time! * 1000).toISOString().slice(0, 10), new Date(bars[30].time! * 1000).toISOString().slice(0, 10)],
      [new Date(bars[40].time! * 1000).toISOString().slice(0, 10), null],
    ]);
    expect(s.rs60.size).toBe(0); // no ETF → no RS60
  });
});

describe("saturation end rule", () => {
  // Bar 25: volume 2.5× average, high at the move high (110), close in the lower half
  const base = (over: Partial<{ v: number; high: number; close: number }> = {}) => {
    const rows: Row[] = flat(30);
    rows[25] = [109, over.high ?? 110, 106, over.close ?? 107, over.v ?? 2.5e6];
    const bars = weekdayBars(rows);
    return saturationAt(bars, atr2(bars), 25, 1, 110);
  };
  it("all three together end the move; each failing alone doesn't", () => {
    expect(base()).toBe(true);
    expect(base({ v: 2e6 })).toBe(false); // volume not > 2× average
    expect(base({ high: 108.9 })).toBe(false); // more than 0.5 ATR (1.0) below the move high
    expect(base({ close: 108.5 })).toBe(false); // close in the upper half (mid 108)
    expect(base({ high: 109.1 })).toBe(true); // within 0.5 ATR
  });
  it("short mirror: a low near the move low, close in the upper half", () => {
    const rows: Row[] = flat(30);
    rows[25] = [91, 94, 90, 93, 2.5e6];
    const bars = weekdayBars(rows);
    expect(saturationAt(bars, atr2(bars), 25, -1, 90)).toBe(true);
    expect(saturationAt(bars, atr2(bars), 25, -1, 88)).toBe(false);
  });
});

describe("confirmed breakout filters", () => {
  // 20 flat bars (range high 100.5), ATR 2: clearance needs close ≥ 101
  const brk = (bar: Row, dir: 1 | -1 = 1) => {
    const rows: Row[] = flat(25);
    rows[22] = bar;
    const bars = weekdayBars(rows);
    return confirmBreakout(bars, atr2(bars), 22, dir);
  };
  it("volume ≥ 1.5×, close ≥ range high + 0.25 ATR, close in the top 25%: all pass; each alone failing fails", () => {
    expect(brk([100.5, 101.6, 100.4, 101.5, 1.6e6])).toMatchObject({ volume: true, clearance: true, closeTop: true, all: true });
    expect(brk([100.5, 101.6, 100.4, 101.5, 1.4e6])).toMatchObject({ volume: false, all: false });
    expect(brk([100.5, 100.95, 100.0, 100.9, 1.6e6])).toMatchObject({ clearance: false, all: false });
    expect(brk([100.5, 102.5, 100.4, 101.5, 1.6e6])).toMatchObject({ closeTop: false, all: false });
    expect(brk([100.5, 101.6, 100.4, 101.5, 1.6e6]).relvol).toBeCloseTo(1.6, 6);
  });
  it("short mirror: a close below the range low − 0.25 ATR, in the bottom 25%", () => {
    expect(brk([99.5, 99.6, 98.4, 98.5, 1.6e6], -1)).toMatchObject({ all: true });
    expect(brk([99.5, 99.6, 98.4, 99.3, 1.6e6], -1).all).toBe(false);
  });
});

describe("paired exit D vs exit B comparison", () => {
  const t = (date: string, symbol: string, pop: string, netR: number): FunnelTrade =>
    ({ population: pop, arm: "stop", dir: 1, type: "inside", symbol, scanId: date, scanStart: new Date(`${date}T21:00:00Z`), fillDate: date, exitDate: date, netR, grossR: netR, controlNetR: null }) as unknown as FunnelTrade;
  it("pairs by symbol, trigger date, direction and type; the mean is of the differences", () => {
    const sel = [t("2025-01-02", "A", "p3k4_exitD", 2), t("2025-01-03", "B", "p3k4_exitD", -1), t("2025-01-06", "C", "p3k4_exitD", 1)];
    const bench = [t("2025-01-02", "A", "p3k4", 1), t("2025-01-03", "B", "p3k4", 0)];
    expect(pairedMean(sel, bench)).toEqual({ pairs: 2, mean: 0 });
  });
  it("needs the minimum held-out pairs (INSUFFICIENT otherwise)", () => {
    const c: Comparison = { id: "p3k4:exitD-vs-exitB:long", label: "x", kind: "paired", sel: (x) => x.population === "p3k4_exitD", bench: (x) => x.population === "p3k4", provisional: true };
    const r = evaluateFunnel([t("2025-01-02", "A", "p3k4_exitD", 2), t("2025-01-02", "A", "p3k4", 1)], [c]);
    expect(r[0].verdict).toBe("INSUFFICIENT");
    expect(r[0].reason).toContain("held-out pairs");
  });
});

describe("live failing-leaders post-pass", () => {
  const D = "2025-03-31";
  const row = (symbol: string, rs: number, failed: boolean, cand = true) => ({ symbol, sessionDate: D, features: { rs60_sector: rs, move_failed_recent_long: failed, move_failed_recent_short: false, p3k4_candidate: cand, p3k4_brk_candidate: false } as Record<string, unknown> });
  const etfUp = weekdayBars(Array.from({ length: 30 }, (_, k) => [100 + k, 100.5 + k, 99.5 + k, 100 + k] as Row), Date.parse(`${D}T14:30:00Z`) / 1000 - 41 * 86_400);
  it("≥ 3 failing leaders with the ETF above sma20 turns the sector's long candidates off and logs the count", () => {
    const last = etfUp.at(-1)!;
    const sessionDate = new Date(last.time! * 1000).toISOString().slice(0, 10);
    const rows = [row("L0", 0.5, true), row("L1", 0.4, true), row("L2", 0.3, true), row("L3", 0.2, false), row("L4", 0.1, false), row("M0", 0, false), row("M1", -0.1, false), row("M2", -0.2, false)].map((r) => ({ ...r, sessionDate }));
    const blocked = applySectorLeaders(rows, () => "Tech", () => etfUp);
    expect(blocked).toBe(8);
    expect(rows.every((r) => r.features.p3k4_candidate === false && r.features.sector_leaders_failing === 3)).toBe(true);
    // 7 rows: neutral, untouched
    const seven = rows.slice(0, 7).map((r) => ({ ...r, features: { ...r.features, p3k4_candidate: true, sector_leaders_failing: undefined } }));
    expect(applySectorLeaders(seven, () => "Tech", () => etfUp)).toBe(0);
    expect(seven[0].features.sector_leaders_failing).toBeUndefined();
  });
});
