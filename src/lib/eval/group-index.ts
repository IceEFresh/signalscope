/**
 * 23o: synthetic equal-weighted industry indices and tradable-member coverage (WORKFLOW 23o; log only).
 *
 * Index arithmetic, on a session calendar (SPY's sessions):
 * - A member contributes on session t only when it has a bar on t AND on the session before t, so every
 *   contribution is a one-session return. A member missing a bar is excluded that day (and the next,
 *   whose prior close is missing), never counted as a zero return.
 * - The day's index ratios are the means over the contributors of open / prior close, high / prior
 *   close, low / prior close and close / prior close. The index bar is the prior index close × those
 *   ratios (high and low widened to contain the open and close). Volume is the contributors' summed
 *   dollar volume (close × shares). Equal weight shows breadth of flow rather than one mega-cap.
 * - An industry gets an index only with ≥ GROUP_MIN_MEMBERS member stocks. The index starts (at 100)
 *   on the first session with ≥ GROUP_MIN_MEMBERS contributors; after that a session with no
 *   contributor has no bar.
 * Everything at D uses bars ≤ D. Membership is Yahoo's current classification (not point in time).
 */
import type { DailyBar } from "@/lib/harvester/universe/bar-metrics";
import { barDateOf } from "@/lib/harvester/universe/backfill";

export const GROUP_MIN_MEMBERS = 5;
export const INDEX_BASE = 100;

interface DayAcc {
  n: number;
  o: number;
  h: number;
  l: number;
  c: number;
  dv: number;
}

const finitePos = (v: number | null | undefined): v is number => v != null && Number.isFinite(v) && v > 0;

export class EwIndexBuilder {
  private readonly prevOf = new Map<string, string>();
  private readonly days = new Map<string, Map<string, DayAcc>>();
  private readonly members = new Map<string, number>();

  /** `calendar`: the session bars (SPY), whose dates and times the index bars take. */
  constructor(private readonly calendar: readonly DailyBar[]) {
    let prev: string | null = null;
    for (const b of calendar) {
      const d = barDateOf(b);
      if (!d) continue;
      if (prev) this.prevOf.set(d, prev);
      prev = d;
    }
  }

  /** Adds one member stock's daily bars to a group key (an industry). */
  add(key: string, bars: readonly DailyBar[]): void {
    this.members.set(key, (this.members.get(key) ?? 0) + 1);
    let byDate = this.days.get(key);
    if (!byDate) this.days.set(key, (byDate = new Map()));
    for (let i = 1; i < bars.length; i++) {
      const b = bars[i];
      const p = bars[i - 1];
      const d = barDateOf(b);
      if (!d || this.prevOf.get(d) !== barDateOf(p)) continue;
      const pc = p.close;
      if (!finitePos(pc) || !finitePos(b.close) || !finitePos(b.high) || !finitePos(b.low)) continue;
      const open = finitePos(b.open) ? b.open : b.close;
      let a = byDate.get(d);
      if (!a) byDate.set(d, (a = { n: 0, o: 0, h: 0, l: 0, c: 0, dv: 0 }));
      a.n++;
      a.o += open / pc;
      a.h += b.high / pc;
      a.l += b.low / pc;
      a.c += b.close / pc;
      a.dv += Number.isFinite(b.volume) ? b.close * b.volume : 0;
    }
  }

  memberCount(key: string): number {
    return this.members.get(key) ?? 0;
  }

  keys(): string[] {
    return [...this.members.keys()].sort();
  }

  /** Keys with at least `min` member stocks (the ones that get an index). */
  qualifying(min = GROUP_MIN_MEMBERS): string[] {
    return this.keys().filter((k) => this.memberCount(k) >= min);
  }

  /**
   * The equal-weighted index over the union of `keys`' members (one key for an industry; several for an
   * ETF's synthetic twin). Null when the union has fewer than `min` members or never reaches `min`
   * contributors on a session.
   */
  index(keys: readonly string[], min = GROUP_MIN_MEMBERS): DailyBar[] | null {
    const ks = [...new Set(keys)].filter((k) => this.members.has(k));
    if (ks.reduce((s, k) => s + this.memberCount(k), 0) < min) return null;
    const out: DailyBar[] = [];
    let level = INDEX_BASE;
    let started = false;
    for (const cb of this.calendar) {
      const d = barDateOf(cb);
      if (!d) continue;
      const a: DayAcc = { n: 0, o: 0, h: 0, l: 0, c: 0, dv: 0 };
      for (const k of ks) {
        const x = this.days.get(k)?.get(d);
        if (!x) continue;
        a.n += x.n;
        a.o += x.o;
        a.h += x.h;
        a.l += x.l;
        a.c += x.c;
        a.dv += x.dv;
      }
      if (!started) {
        if (a.n < min) continue;
        started = true;
      }
      if (a.n === 0) continue;
      const open = (level * a.o) / a.n;
      const close = (level * a.c) / a.n;
      out.push({
        time: cb.time,
        open,
        high: Math.max((level * a.h) / a.n, open, close),
        low: Math.min((level * a.l) / a.n, open, close),
        close,
        volume: a.dv,
      });
      level = close;
    }
    return out.length ? out : null;
  }
}

/**
 * Coverage: per group key (industry or sector), the number of member stocks passing the research base
 * screen on each session. Averaged over the window and read on its last session by the report.
 */
export class CoverageCounter {
  private readonly counts = new Map<string, Map<string, number>>();

  /** One member passed the base screen on `date`. */
  pass(key: string, date: string): void {
    let m = this.counts.get(key);
    if (!m) this.counts.set(key, (m = new Map()));
    m.set(date, (m.get(date) ?? 0) + 1);
  }

  /** Summed over `keys` (an ETF's industries), per window session: mean, last-session value and the total. */
  over(keys: readonly string[], sessions: readonly string[]): { mean: number; latest: number; total: number } {
    let total = 0;
    const at = (d: string) => keys.reduce((s, k) => s + (this.counts.get(k)?.get(d) ?? 0), 0);
    for (const d of sessions) total += at(d);
    const last = sessions.at(-1);
    return { mean: sessions.length ? total / sessions.length : 0, latest: last ? at(last) : 0, total };
  }
}
