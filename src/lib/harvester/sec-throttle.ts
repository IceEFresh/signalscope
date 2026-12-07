/**
 * 23m: a polite SEC EDGAR fetcher for the big backfills. SEC's fair-access limit is 10 requests per
 * second per IP, and the NAS's live harvest shares that IP (Form 4, earnings), so a block here would break
 * the live run too. This one spaces requests at least `minIntervalMs` apart (default 200 ms: ≤ 5/s) and,
 * on a 429 / 403 / 5xx, waits (doubling) and retries up to `retries` times, then throws
 * SecSkipError so the caller skips that item and counts it. Clock and sleeper are injectable.
 */
export const SEC_MIN_INTERVAL_MS = 200;
export const SEC_BACKOFF_MS = 10_000;

export class SecSkipError extends Error {
  constructor(
    readonly url: string,
    readonly status: number | null,
  ) {
    super(`SEC request gave up after retries (${status ?? "network"}): ${url}`);
  }
}

export interface SecThrottleOptions {
  minIntervalMs?: number;
  retries?: number;
  backoffMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const statusOf = (err: unknown): number | null => {
  const m = err instanceof Error ? err.message.match(/\b(\d{3})\b/) : null;
  return m ? Number(m[1]) : null;
};
const retryable = (status: number | null) => status == null || status === 429 || status === 403 || status >= 500;

export class SecThrottle {
  requests = 0;
  backoffs = 0;
  private last = -Infinity;
  private readonly minIntervalMs: number;
  private readonly retries: number;
  private readonly backoffMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  /** `get` throws an Error whose message carries the HTTP status ("edgar 429"), e.g. edgarGetter. */
  constructor(
    private readonly get: (url: string) => Promise<string>,
    opts: SecThrottleOptions = {},
  ) {
    this.minIntervalMs = opts.minIntervalMs ?? SEC_MIN_INTERVAL_MS;
    this.retries = opts.retries ?? 3;
    this.backoffMs = opts.backoffMs ?? SEC_BACKOFF_MS;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async json(url: string): Promise<unknown> {
    return JSON.parse(await this.text(url)) as unknown;
  }

  async text(url: string): Promise<string> {
    let status: number | null = null;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      const wait = this.last + this.minIntervalMs - this.now();
      if (wait > 0) await this.sleep(wait);
      this.last = this.now();
      this.requests++;
      try {
        return await this.get(url);
      } catch (err) {
        status = statusOf(err);
        // A 404 (or any other 4xx) fails at once: the caller decides what it means
        if (!retryable(status)) throw err;
        if (attempt === this.retries) break;
        this.backoffs++;
        await this.sleep(this.backoffMs * 2 ** attempt);
      }
    }
    throw new SecSkipError(url, status);
  }
}
