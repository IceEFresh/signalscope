import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RawSignal } from "@/lib/harvester/types";

vi.mock("@/lib/x-api-log", () => ({ logXApiCall: vi.fn() }));

const { fetchRedditSignals } = await import("@/lib/harvester/sources/reddit");
const { fetchStockTwitsSignals } = await import("@/lib/harvester/sources/stocktwits");
const { fetchTwitterSignals } = await import("@/lib/harvester/sources/twitter");
const { fetchTradestie, parseTradestie, wsbFeatures, withWsbFeatures, TRADESTIE_URL } = await import("@/lib/harvester/sources/tradestie");
const { awGetter, awLive, awSourceStatus } = await import("@/lib/harvester/apewisdom");
const { probeSocial, probeStateForHttp } = await import("@/lib/harvester/social-probe");
const { feedSourceHealth, resetSourceStatuses, sourceEnabled, sourceStatuses, StatusTally } = await import("@/lib/harvester/source-status");
const { candidateKeys, EXCLUDED_KEYS } = await import("@/lib/eval/features");

const fx = (dir: string, name: string) => readFileSync(join(__dirname, "fixtures", dir, name), "utf8");
const respond = (body: string, status = 200, type = "application/json") => () =>
  Promise.resolve(new Response(body, { status, headers: { "content-type": type } }));
const stub = (impl: (url: string) => Promise<Response>) => vi.stubGlobal("fetch", vi.fn(impl));
const AT = new Date("2026-12-14T13:30:00.000Z");

async function run<T>(p: () => Promise<T>): Promise<T> {
  const result = p();
  await vi.runAllTimersAsync();
  return result;
}

beforeEach(() => {
  vi.useFakeTimers();
  resetSourceStatuses();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Tradestie source (23z)", () => {
  it("reads the top-50 list with one request to the API", async () => {
    stub(respond(fx("tradestie", "reddit-ok.json")));
    const live = await run(() => fetchTradestie(() => AT));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(TRADESTIE_URL);
    expect(live.status).toEqual({ status: "ok", hits: 4 });
    expect(live.fetchedAt).toBe(AT.toISOString());
  });

  it("an empty array is ok with zero hits, and every ticker gets nulls", async () => {
    stub(respond("[]"));
    const live = await run(() => fetchTradestie(() => AT));
    expect(live.status).toEqual({ status: "ok", hits: 0 });
    expect(wsbFeatures(live, "GME")).toEqual({ wsb_comments: null, wsb_sentiment: null, wsb_sentiment_score: null, wsb_fetched_at: AT.toISOString() });
  });

  it("an HTML error page is a parse_error, and the keys stay off", async () => {
    stub(respond(fx("tradestie", "error.html"), 200, "text/html"));
    const live = await run(() => fetchTradestie(() => AT));
    expect(live.status).toMatchObject({ status: "parse_error", hits: 0 });
    expect(live.bySymbol).toBeNull();
    expect(wsbFeatures(live, "GME")).toEqual({});
  });

  it("a challenge page is blocked", async () => {
    stub(respond("<title>Just a moment...</title>", 200, "text/html"));
    expect((await run(() => fetchTradestie(() => AT))).status.status).toBe("blocked");
  });

  it("429 goes through the shared retry, then is blocked", async () => {
    stub(respond("Too Many Requests", 429, "text/plain"));
    const live = await run(() => fetchTradestie(() => AT));
    expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1);
    expect(live.status).toMatchObject({ status: "blocked", hits: 0 });
    expect(live.bySymbol).toBeNull();
  });

  it("a network failure is an error and never throws", async () => {
    stub(() => Promise.reject(new TypeError("fetch failed")));
    expect((await run(() => fetchTradestie(() => AT))).status.status).toBe("error");
  });

  it("maps fields: sentiment lower-cased, unknown sentiment null, share classes dashed, a missing ticker null not 0", () => {
    const bySymbol = parseTradestie(JSON.parse(fx("tradestie", "reddit-ok.json")))!;
    const live = { bySymbol, fetchedAt: AT.toISOString(), status: { status: "ok" as const, hits: bySymbol.size } };
    expect(wsbFeatures(live, "GME")).toEqual({ wsb_comments: 412, wsb_sentiment: "bullish", wsb_sentiment_score: 0.183, wsb_fetched_at: AT.toISOString() });
    expect(wsbFeatures(live, "SPY")).toMatchObject({ wsb_sentiment: "bearish", wsb_sentiment_score: -0.072 });
    expect(wsbFeatures(live, "BRK-B")).toMatchObject({ wsb_comments: 31 });
    expect(wsbFeatures(live, "AMC")).toMatchObject({ wsb_comments: 7, wsb_sentiment: null, wsb_sentiment_score: null });
    expect(wsbFeatures(live, "TSLA")).toEqual({ wsb_comments: null, wsb_sentiment: null, wsb_sentiment_score: null, wsb_fetched_at: AT.toISOString() });
    expect(parseTradestie({ error: "x" })).toBeNull();
  });

  it("adds wsb_* to every signal ticker without overwriting a key, and adds nothing when the fetch failed", () => {
    const bySymbol = parseTradestie(JSON.parse(fx("tradestie", "reddit-ok.json")))!;
    const live = { bySymbol, fetchedAt: AT.toISOString(), status: { status: "ok" as const, hits: 4 } };
    const bars = { GME: { rsi14: 61, wsb_comments: 1 } };
    const out = withWsbFeatures(bars, ["GME", "NEWCO", "GME"], live);
    expect(out.GME).toMatchObject({ rsi14: 61, wsb_comments: 1, wsb_sentiment: "bullish" });
    expect(out.NEWCO).toMatchObject({ wsb_comments: null, wsb_fetched_at: AT.toISOString() });
    expect(bars).toEqual({ GME: { rsi14: 61, wsb_comments: 1 } });
    expect(withWsbFeatures(bars, ["GME"], { ...live, bySymbol: null })).toEqual(bars);
  });
});

describe("source switches (23z)", () => {
  it("defaults: reddit and stocktwits off, x on (still needs a token)", () => {
    expect(sourceEnabled("REDDIT_SCRAPER", {})).toBe(false);
    expect(sourceEnabled("STOCKTWITS_SOURCE", {})).toBe(false);
    expect(sourceEnabled("X_SOURCE", {})).toBe(true);
    expect(sourceEnabled("REDDIT_SCRAPER", { REDDIT_SCRAPER: " ON " })).toBe(true);
    expect(sourceEnabled("X_SOURCE", { X_SOURCE: "off" })).toBe(false);
    expect(sourceEnabled("STOCKTWITS_SOURCE", { STOCKTWITS_SOURCE: "maybe" })).toBe(false);
  });

  it.each([
    ["reddit", "REDDIT_SCRAPER", fetchRedditSignals, undefined],
    ["reddit", "REDDIT_SCRAPER", fetchRedditSignals, "off"],
    ["stocktwits", "STOCKTWITS_SOURCE", fetchStockTwitsSignals, undefined],
    ["stocktwits", "STOCKTWITS_SOURCE", fetchStockTwitsSignals, "off"],
    ["x", "X_SOURCE", fetchTwitterSignals, "off"],
  ] as const)("%s with %s=%s sends nothing and is disabled", async (source, name, fn, value) => {
    vi.stubEnv("X_BEARER_TOKEN", "test-token");
    if (value) vi.stubEnv(name, value);
    else delete process.env[name];
    stub(respond(fx("social", "reddit-ok.json")));
    expect(await run(fn)).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(sourceStatuses()[source]).toEqual({ status: "disabled", hits: 0, detail: `${name}=off` });
  });

  it("REDDIT_SCRAPER=on reads the fixture as before", async () => {
    vi.stubEnv("REDDIT_SCRAPER", "on");
    stub(respond(fx("social", "reddit-ok.json")));
    const signals = await run(fetchRedditSignals);
    expect(signals.map((s) => s.symbol)).toContain("ABCD");
    expect(sourceStatuses().reddit).toMatchObject({ status: "ok", hits: signals.length });
  });

  it("STOCKTWITS_SOURCE=on reads the fixture as before", async () => {
    vi.stubEnv("STOCKTWITS_SOURCE", "on");
    stub(respond(fx("social", "trendspider-ok.html"), 200, "text/html"));
    await run(fetchStockTwitsSignals);
    expect(sourceStatuses().stocktwits).toMatchObject({ status: "ok", hits: 1 });
  });

  it("X_SOURCE=on with a token sends the request as before", async () => {
    vi.stubEnv("X_SOURCE", "on");
    vi.stubEnv("X_BEARER_TOKEN", "test-token");
    stub(respond('{"meta":{"result_count":0}}'));
    await run(fetchTwitterSignals);
    expect(fetch).toHaveBeenCalled();
    expect(sourceStatuses().x?.status).toBe("ok");
  });

  it("X_SOURCE unset without a token is disabled as before", async () => {
    vi.stubEnv("X_BEARER_TOKEN", "");
    stub(respond("{}"));
    await run(fetchTwitterSignals);
    expect(fetch).not.toHaveBeenCalled();
    expect(sourceStatuses().x).toMatchObject({ status: "disabled", detail: "X_BEARER_TOKEN not set" });
  });
});

describe("ApeWisdom status (23z)", () => {
  const page = fx("apewisdom", "all-stocks-p1.json");
  it("ok with the all-stocks ticker count", async () => {
    stub((url) => respond(url.includes("all-stocks") ? page : '{"pages":1,"results":[]}')());
    const tally = new StatusTally();
    const aw = await run(() => awLive(awGetter(0, tally)));
    expect(awSourceStatus(aw, tally)).toMatchObject({ status: "ok", hits: aw.stocks!.size });
    expect(aw.stocks!.size).toBeGreaterThan(0);
  });

  it("403 on every request is blocked", async () => {
    stub(respond("denied", 403, "text/plain"));
    const tally = new StatusTally();
    const aw = await run(() => awLive(awGetter(0, tally)));
    expect(awSourceStatus(aw, tally)).toMatchObject({ status: "blocked", hits: 0 });
  });

  it("a changed shape is a parse_error", async () => {
    stub(respond('{"data":[]}'));
    const tally = new StatusTally();
    const aw = await run(() => awLive(awGetter(0, tally)));
    expect(awSourceStatus(aw, tally)).toMatchObject({ status: "parse_error", hits: 0 });
  });
});

describe("feed health (23z)", () => {
  const runAt = (i: number, apewisdom: object, tradestie?: object) => ({
    at: `2026-12-1${4 - i}T12:30:00.000Z`,
    sources: { apewisdom, ...(tradestie ? { tradestie } : {}) },
  });

  it("warns after 3 runs in a row with zero hits, blocked or parse_error", () => {
    const runs = [
      runAt(0, { status: "ok", hits: 0 }, { status: "blocked", hits: 0, detail: "HTTP 403" }),
      runAt(1, { status: "parse_error", hits: 0 }, { status: "parse_error", hits: 0 }),
      runAt(2, { status: "blocked", hits: 0 }, { status: "ok", hits: 0 }),
    ] as Parameters<typeof feedSourceHealth>[0];
    const { lines, warnings } = feedSourceHealth(runs);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("apewisdom");
    expect(warnings[1]).toContain("tradestie");
    expect(lines).toContain("[sources] tradestie: blocked (0) [HTTP 403]");
  });

  it("does not warn before 3 runs, or when one of the 3 had hits", () => {
    const ok = { status: "ok", hits: 603 };
    const zero = { status: "ok", hits: 0 };
    const two = [runAt(0, zero, zero), runAt(1, zero, zero)] as Parameters<typeof feedSourceHealth>[0];
    expect(feedSourceHealth(two).warnings).toEqual([]);
    const three = [runAt(0, zero, zero), runAt(1, ok, zero), runAt(2, zero)] as Parameters<typeof feedSourceHealth>[0];
    expect(feedSourceHealth(three).warnings).toEqual([]);
  });

  it("says when a feed has no status yet", () => {
    expect(feedSourceHealth([]).lines).toEqual(["INFO [sources] apewisdom: no status recorded yet", "INFO [sources] tradestie: no status recorded yet"]);
  });
});

describe("probe (23z)", () => {
  it("files HTTP 404 as blocked; other codes as before", () => {
    expect(probeStateForHttp(404)).toBe("blocked");
    expect(probeStateForHttp(502)).toBe("error");
    expect(probeStateForHttp(200)).toBe("ok");
  });

  it("adds ApeWisdom and Tradestie, and the reddit 404 is blocked", async () => {
    stub((url) => {
      const host = new URL(url).hostname;
      if (host === "old.reddit.com") return respond("Not Found", 404, "text/plain")();
      if (host === "apewisdom.io") return respond(fx("apewisdom", "all-stocks-p1.json"))();
      if (url === TRADESTIE_URL) return respond(fx("tradestie", "reddit-ok.json"))();
      return respond("bad gateway", 502, "text/html")();
    });
    const results = await run(() => probeSocial(undefined));
    expect(Object.fromEntries(results.map((r) => [r.source, r.state]))).toEqual({
      reddit: "blocked",
      stocktwits: "error",
      x: "disabled",
      apewisdom: "ok",
      tradestie: "ok",
    });
  });
});

describe("Phase 3 harness: wsb family (23z)", () => {
  it("tests the 3 wsb keys and never the fetch time", () => {
    const attrs = { wsb_comments: 4, wsb_sentiment: "bullish", wsb_sentiment_score: 0.1, wsb_fetched_at: AT.toISOString() };
    const keys = candidateKeys([{ scanId: "s", scanStart: AT, symbol: "X", ret: {}, excess: {}, attrs }]);
    expect(keys).toEqual(["wsb_comments", "wsb_sentiment", "wsb_sentiment_score"]);
    expect(EXCLUDED_KEYS.has("wsb_fetched_at")).toBe(true);
  });
});

describe("aggregation and scores unchanged by wsb_* (23z)", () => {
  it("aggregateSignals and defaultScore give the same result, and the signals are untouched", async () => {
    vi.doMock("@/lib/prisma", () => ({ prisma: {}, createDevPrismaClient: vi.fn() }));
    const { aggregateSignals } = await import("@/lib/harvester/index");
    const { defaultScore } = await import("@/lib/harvester/scoring");
    vi.stubEnv("REDDIT_SCRAPER", "on");
    stub(respond(fx("social", "reddit-ok.json")));
    const reddit = await run(fetchRedditSignals);
    const signals: RawSignal[] = [
      ...reddit,
      { symbol: "GME", source: "REDDIT", title: "GME to the moon", upvotes: 50, commentCount: 40, postAge: 2, sortType: "hot" },
      { symbol: "GME", source: "SEC_INSIDER", title: "Form 4 purchase" },
      { symbol: "SPY", source: "OPTIONS_FLOW", premium: 1_000_000, optionType: "call" } as RawSignal,
    ];
    const before = JSON.parse(JSON.stringify(signals));
    const scores = () => aggregateSignals(signals).map((a) => ({ symbol: a.symbol, n: a.signals.length, score: defaultScore(a) }));
    const base = scores();
    const live = { bySymbol: parseTradestie(JSON.parse(fx("tradestie", "reddit-ok.json"))), fetchedAt: AT.toISOString(), status: { status: "ok" as const, hits: 4 } };
    const feats = withWsbFeatures({ GME: { rsi14: 61 } }, signals.map((s) => s.symbol), live);
    expect(Object.keys(feats).sort()).toEqual(["ABCD", "GME", "SPY"]);
    expect(scores()).toEqual(base);
    expect(signals).toEqual(before);
  });
});
