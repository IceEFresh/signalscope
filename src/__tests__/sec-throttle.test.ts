import { describe, it, expect } from "vitest";
import { SecSkipError, SecThrottle } from "@/lib/harvester/sec-throttle";

/** A fake clock: sleeping advances it, so spacing and backoff are checked without waiting. */
function clock() {
  let t = 1_000_000;
  const waits: number[] = [];
  return { now: () => t, sleep: async (ms: number) => { waits.push(ms); t += ms; }, waits, calls: [] as number[], tick: () => t };
}

describe("23m SEC throttle", () => {
  it("spaces requests at least 200 ms apart (≤ 5 a second)", async () => {
    const c = clock();
    const th = new SecThrottle(async () => { c.calls.push(c.tick()); return "{}"; }, { now: c.now, sleep: c.sleep });
    for (let i = 0; i < 6; i++) await th.json(`u${i}`);
    const gaps = c.calls.slice(1).map((x, i) => x - c.calls[i]);
    expect(gaps.every((g) => g >= 200)).toBe(true);
    expect(th.requests).toBe(6);
    expect(6 / ((c.calls.at(-1)! - c.calls[0]) / 1000 + 0.2)).toBeLessThanOrEqual(5.01);
  });

  it("backs off on 429 and 403, then succeeds", async () => {
    const c = clock();
    const seq = ["edgar 429", "edgar 403", "ok"];
    const th = new SecThrottle(async () => { const s = seq.shift()!; if (s !== "ok") throw new Error(s); c.calls.push(c.tick()); return '{"a":1}'; }, { now: c.now, sleep: c.sleep, backoffMs: 1000 });
    expect(await th.json("u")).toEqual({ a: 1 });
    expect(th.backoffs).toBe(2);
    expect(c.waits).toContain(1000); // first backoff
    expect(c.waits).toContain(2000); // doubled
  });

  it("gives up after 3 retries with SecSkipError (4 requests), so the caller skips and counts the CIK", async () => {
    const c = clock();
    const th = new SecThrottle(async () => { throw new Error("edgar 429"); }, { now: c.now, sleep: c.sleep, backoffMs: 1000 });
    await expect(th.text("u")).rejects.toBeInstanceOf(SecSkipError);
    expect(th.requests).toBe(4);
    expect(th.backoffs).toBe(3);
    expect(c.waits.filter((w) => w >= 1000)).toEqual([1000, 2000, 4000]);
  });

  it("a 404 fails at once with the original error (no retry, no backoff)", async () => {
    const c = clock();
    const th = new SecThrottle(async () => { throw new Error("edgar 404"); }, { now: c.now, sleep: c.sleep });
    await expect(th.text("u")).rejects.toThrow("edgar 404");
    expect(th.requests).toBe(1);
    expect(th.backoffs).toBe(0);
  });
});
