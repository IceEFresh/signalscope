/**
 * 23q proof of no change: exit B (simulateExitB) on a deterministic set of long and short entries over
 * a fixed random walk, with and without macro events and an earnings session, adds in reach, and the 3R
 * trail. Uses only main's API (ae44111), so the same file run on main produced exitb-default-main.json;
 * the test reruns it on this branch and compares the JSON byte for byte.
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { atrSeries, barFudge, simulateExitB, type ExitExtras } from "@/lib/eval/stp-sim";

export function walkBars(n = 400, seed = 23): DailyBar[] {
  let s = seed;
  const r = () => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const out: DailyBar[] = [];
  let c = 50;
  for (let k = 0; k < n; k++) {
    const o = c + (r() - 0.5) * 0.8;
    c = Math.max(5, o + (r() - 0.48) * 3);
    out.push({ open: o, high: Math.max(o, c) + r() * 1.2, low: Math.min(o, c) - r() * 1.2, close: c, volume: Math.round(5e5 + r() * 2e6), time: Date.UTC(2024, 0, 1) / 1000 + k * 86_400 });
  }
  return out;
}

/** Every case's exit, as JSON. `extra` is merged into each case's extras (the test passes a never-firing E11 rule). */
export function exitBCases(extra: Partial<ExitExtras> = {}, strip: (x: object) => object = (x) => x): string {
  const bars = walkBars();
  const closes = bars.map((b) => b.close);
  const atr = atrSeries(bars);
  const out: object[] = [];
  for (let i = 30; i < bars.length - 5; i += 7)
    for (const dir of [1, -1] as const) {
      const a = atr[i] ?? 1;
      const fudge = barFudge(a) ?? 0.02;
      const f = i + 1;
      const fill = dir === 1 ? bars[i].high + fudge : bars[i].low - fudge;
      const stop = dir === 1 ? bars[i].low - fudge : bars[i].high + fudge;
      const risk = Math.abs(fill - stop);
      const events = new Set([f + 3, f + 11, f + 25]);
      for (const ex of [undefined, { eventBefore: events }, { eventBefore: events, earningsAt: f + 9 }, { eventBefore: events, eventRule: "v1" as const }]) {
        const x = simulateExitB(bars, closes, atr, f, dir, fill, risk, stop, fudge, "butn", 200, 2 * a, 3, ex || Object.keys(extra).length ? { ...(ex ?? {}), ...extra } : undefined);
        out.push(strip({ i, dir, ex: ex ? Object.keys(ex) : null, ...x }));
      }
    }
  return JSON.stringify(out);
}
