/**
 * 23g Exploration E4: room calibration (docs/WORKFLOW.md 23g; PHASE3-PREREG "Research protocol").
 * Measurement only, no gate. For every `p3k3_all` trade (exit B), the room to resistance in R under
 * each estimator, all from bars ≤ D, against what the trade then did (23a `mfe_r`, net R):
 *   (a) the nearest confirmed k = 2 swing high above the entry (shorts: swing low below);
 *   (b) the 60-session high;  (d) the 252-session high;
 *   (c) the usual move remaining: median completed move × ATR − (entry − move low), as P3-0l;
 *   (e) the nearest active bearish fair value gap above the entry, daily or weekly (23j's definition).
 * R is the planned risk |entry − stop| of the setup. No level beyond the entry is "open air".
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import type { Pivot } from "@/lib/harvester/universe/swings";
import type { Dir } from "./stp-sim";
import type { FunnelTrade } from "./funnel-sim";
import { funnelTradesCsv } from "./funnel-report";

export const E4_ESTIMATORS = ["swing", "high60", "usual", "high252", "fvg"] as const;
export type E4Estimator = (typeof E4_ESTIMATORS)[number];
export const E4_LABEL: Record<E4Estimator, string> = {
  swing: "(a) nearest confirmed k = 2 swing high above the entry",
  high60: "(b) 60-session high",
  usual: "(c) usual move remaining (median completed move × ATR − (entry − move low))",
  high252: "(d) 252-session high",
  fvg: "(e) nearest active bearish fair value gap above the entry, daily or weekly (23j)",
};

export const E4_TRIES = 5;

/** Room in R, "open_air" (no level beyond the entry) or null (can't be computed, e.g. no move profile). */
export type Room = number | "open_air" | null;
export type E4Rooms = Record<E4Estimator, Room>;

const extremeRoom = (bars: readonly DailyBar[], d: number, n: number, dir: Dir, entry: number, risk: number): Room => {
  if (d < 0 || d >= bars.length) return null;
  let ext = dir === 1 ? -Infinity : Infinity;
  for (let k = Math.max(0, d - n + 1); k <= d; k++) ext = dir === 1 ? Math.max(ext, bars[k].high) : Math.min(ext, bars[k].low);
  const room = dir * (ext - entry);
  return room > 0 ? room / risk : "open_air";
};

/**
 * The four estimators at D for a setup (entry, stop). `usualRoom` is the price room from the usual
 * move (median size × ATR − (entry − move low)), or null without a move profile.
 */
export function e4Rooms(args: {
  bars: readonly DailyBar[];
  pivots: readonly Pivot[];
  d: number;
  dir: Dir;
  entry: number;
  stop: number;
  usualRoom: number | null;
  /** (e): every active opposing fair value gap at D, daily and weekly (23j activeFvgs), as its near and far side; undefined = not computed. */
  fvgZones?: ReadonlyArray<{ near: number; far: number }>;
}): E4Rooms {
  const { bars, pivots, d, dir, entry, stop } = args;
  const risk = dir * (entry - stop);
  if (!(risk > 0)) return { swing: null, high60: null, usual: null, high252: null, fvg: null };
  // (e): an entry inside an active opposing gap (near side at or behind the entry, far side beyond it) has room 0
  const fvgRooms = args.fvgZones?.map((z) => (dir * (z.near - entry) > 0 ? dir * (z.near - entry) : dir * (z.far - entry) > 0 ? 0 : -1)).filter((r) => r >= 0);
  let swing: number | null = null;
  for (const p of pivots)
    if (p.confirmedAt <= d && p.kind === (dir === 1 ? "high" : "low") && dir * (p.price - entry) > 0) {
      const r = dir * (p.price - entry);
      if (swing == null || r < swing) swing = r;
    }
  return {
    swing: swing == null ? "open_air" : swing / risk,
    high60: extremeRoom(bars, d, 60, dir, entry, risk),
    usual: args.usualRoom == null ? null : args.usualRoom / risk,
    high252: extremeRoom(bars, d, 252, dir, entry, risk),
    fvg: fvgRooms == null ? null : fvgRooms.length ? Math.min(...fvgRooms) / risk : "open_air",
  };
}

export const E4_BUCKETS = ["< 1R", "1–2R", "2–3R", "3–5R", "≥ 5R", "open air", "n/a"] as const;
export type E4Bucket = (typeof E4_BUCKETS)[number];
export function bucketOf(r: Room): E4Bucket {
  if (r === "open_air") return "open air";
  if (r == null) return "n/a";
  return r < 1 ? "< 1R" : r < 2 ? "1–2R" : r < 3 ? "2–3R" : r < 5 ? "3–5R" : "≥ 5R";
}

/** Spearman rank correlation (average ranks for ties); null with fewer than 3 pairs or no spread. */
export function spearman(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  const rank = (v: readonly number[]) => {
    const idx = v.slice(0, n).map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]);
    const r = new Array<number>(n);
    for (let i = 0; i < n; ) {
      let j = i;
      while (j + 1 < n && idx[j + 1][0] === idx[i][0]) j++;
      for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2 + 1;
      i = j + 1;
    }
    return r;
  };
  const rx = rank(xs);
  const ry = rank(ys);
  const mean = (n + 1) / 2;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (rx[i] - mean) * (ry[i] - mean);
    sxx += (rx[i] - mean) ** 2;
    syy += (ry[i] - mean) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

const median = (v: readonly number[]) => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const f = (x: number | null, d = 3) => (x == null ? "–" : x.toFixed(d));
const pct = (x: number | null) => (x == null ? "–" : `${(x * 100).toFixed(1)}%`);

/** The E4 report: one bucket table per estimator, on the headline trades given. */
export function e4Lines(trades: readonly FunnelTrade[], meta: { date: string; commit: string; from: string; to: string; symbols: number; universe?: string; split?: number }): string[] {
  const out: string[] = [
    `# Exploration E4: room calibration (${meta.date}, ${meta.commit})`,
    "",
    ...(meta.universe ? [meta.universe, ""] : []),
    `Exploration on the 5-year backfill (docs/WORKFLOW.md 23g). Measurement only, no gate. Triggers ${meta.from} to ${meta.to}, ${meta.symbols} symbols. Every \`p3k3_all\` trade (P3-0k3 triggers and v2 size, stop entry, exit B with the event and earnings rules), headline subset: ATR14 at D ≥ $1.50${meta.split != null ? ` (${meta.split} trades in the $1.00–$1.50 split are left out)` : ""}. Count of tries: ${E4_TRIES}.`,
    "",
    "Room is in R of the setup's planned risk, from bars ≤ D. `mfe_r` (23a) is the best excursion from the fill to the exit. Spearman is predicted room vs `mfe_r` over trades with a numeric room (open air and n/a left out). Estimator (e): an entry inside an active opposing fair value gap has room 0 (it falls in the < 1R bucket, not open air).",
    "",
  ];
  for (const e of E4_ESTIMATORS) {
    const rows = trades.filter((t) => t.e4Room);
    const num = rows.filter((t) => typeof t.e4Room![e] === "number" && t.path?.mfeR != null);
    const rho = spearman(num.map((t) => t.e4Room![e] as number), num.map((t) => t.path!.mfeR!));
    out.push(`## ${E4_LABEL[e]}`, "", `Spearman (room vs mfe_r): ${f(rho)} over ${num.length} trades.`, "", "| predicted room | trades | reached 3R (mfe_r ≥ 3) | median mfe_r | net exp R |", "|---|---|---|---|---|");
    for (const b of E4_BUCKETS) {
      const ts = rows.filter((t) => bucketOf(t.e4Room![e]) === b);
      const mfe = ts.map((t) => t.path?.mfeR).filter((x): x is number => x != null);
      out.push(
        `| ${b} | ${ts.length} | ${pct(mfe.length ? mfe.filter((x) => x >= 3).length / mfe.length : null)} | ${f(median(mfe), 2)} | ${f(ts.length ? ts.reduce((s, t) => s + t.netR, 0) / ts.length : null)} |`,
      );
    }
    out.push("");
  }
  out.push("Measurement only. Choosing one estimator as a gate later is its own logged try.", "");
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "/");

/** The pre-run experiment-log row for one estimator. */
export function e4ExperimentRow(e: E4Estimator, meta: { number: number; date: string; commit: string; reportPath: string }): string {
  const desc = `EXPLORATION E4 (23g), room calibration, measurement only, logged before the run: ${E4_LABEL[e]} on every p3k3_all trade (headline ATR ≥ $1.50), bucketed in R against mfe_r and net R, with the Spearman correlation. Tries: ${E4_TRIES}. Result: ${meta.reportPath}.`;
  return `| ${meta.number} | ${meta.date} | ${meta.commit} | n/a | n/a | n/a | n/a | Exploration E4 ${e} | pending | n/a | n/a | n/a | n/a | ${cell(desc)} |`;
}

/** The trades CSV (funnel columns) plus one room column per estimator ("open_air" or a number in R). */
export function e4TradesCsv(trades: readonly FunnelTrade[]): string {
  const lines = funnelTradesCsv(trades).trimEnd().split("\n");
  const cellOf = (r: Room | undefined) => (r == null ? "" : String(r));
  return [`${lines[0]},${E4_ESTIMATORS.map((e) => `room_${e}`).join(",")}`, ...lines.slice(1).map((l, k) => `${l},${E4_ESTIMATORS.map((e) => cellOf(trades[k].e4Room?.[e])).join(",")}`)].join("\n") + "\n";
}
