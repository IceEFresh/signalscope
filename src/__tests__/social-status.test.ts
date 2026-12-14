import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/x-api-log", () => ({ logXApiCall: vi.fn() }));

const { fetchRedditSignals } = await import("@/lib/harvester/sources/reddit");
const { fetchStockTwitsSignals } = await import("@/lib/harvester/sources/stocktwits");
const { fetchTwitterSignals } = await import("@/lib/harvester/sources/twitter");
const { probeSocial, formatProbe } = await import("@/lib/harvester/social-probe");
const { resetSourceStatuses, sourceStatuses, saveSourceStatusRun, readSourceStatusRuns, SOURCE_STATUS_KEEP } = await import("@/lib/harvester/source-status");
const { watchSourceHealth } = await import("@/lib/harvester/watchlist");

const fixture = (name: string) => readFileSync(join(__dirname, "fixtures/social", name), "utf8");
const respond = (body: string, status = 200, type = "application/json") => () =>
  Promise.resolve(new Response(body, { status, headers: { "content-type": type } }));
const stub = (impl: () => Promise<Response>) => vi.stubGlobal("fetch", vi.fn(impl));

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

describe("social source status (23w)", () => {
  it.each([
    ["reddit JSON", respond(fixture("reddit-ok.json")), "ok"],
    ["reddit 429", respond("Too Many Requests", 429, "text/plain"), "blocked"],
    ["reddit HTML block page", respond(fixture("reddit-block.html"), 200, "text/html"), "blocked"],
    ["reddit changed shape", respond("{}"), "parse_error"],
    ["reddit network failure", () => Promise.reject(new TypeError("fetch failed")), "error"],
  ])("%s", async (_name, impl, expected) => {
    vi.stubEnv("REDDIT_SCRAPER", "on"); // 23z: off by default
    stub(impl);
    const signals = await run(fetchRedditSignals);
    expect(sourceStatuses().reddit).toMatchObject({ status: expected, hits: signals.length });
  });

  it.each([
    ["trendspider page", fixture("trendspider-ok.html"), "ok", 1],
    ["trendspider page without ticker rows", fixture("trendspider-missing.html"), "parse_error", 0],
    ["challenge page", "<title>Just a moment...</title>", "blocked", 0],
  ])("%s", async (_name, html, expected, hits) => {
    vi.stubEnv("STOCKTWITS_SOURCE", "on"); // 23z: off by default
    stub(respond(html, 200, "text/html"));
    await run(fetchStockTwitsSignals);
    expect(sourceStatuses().stocktwits).toMatchObject({ status: expected, hits });
  });

  it("x with no token is disabled and sends nothing", async () => {
    vi.stubEnv("X_BEARER_TOKEN", "");
    stub(respond("{}"));
    await run(fetchTwitterSignals);
    expect(sourceStatuses().x?.status).toBe("disabled");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["x 401", respond(fixture("x-401.json"), 401), "blocked"],
    ["x no matches", respond('{"meta":{"result_count":0}}'), "ok"],
  ])("%s", async (_name, impl, expected) => {
    vi.stubEnv("X_BEARER_TOKEN", "test-token");
    stub(impl);
    await run(fetchTwitterSignals);
    expect(sourceStatuses().x?.status).toBe(expected);
  });
});

describe("watchSourceHealth with statuses (23w)", () => {
  const scans = ["s3", "s2", "s1"].map((scanId) => ({ scanId, bySource: {} }));
  const runs = scans.map(({ scanId }, i) => ({
    at: `2026-12-1${3 - i}T12:30:00.000Z`,
    scanId,
    sources: {
      reddit: { status: "blocked" as const, hits: 0, detail: "HTTP 403" },
      stocktwits: { status: "ok" as const, hits: 0 },
      x: { status: "disabled" as const, hits: 0 },
    },
  }));

  it("warns on blocked, not on disabled or an ok zero", () => {
    const { lines, warnings } = watchSourceHealth(scans, runs);
    const all = warnings.join("\n");
    expect(all).toContain("reddit: blocked");
    expect(all).not.toContain("stocktwits");
    expect(all).not.toContain("[watch] x:");
    expect(all).toContain("insider: zero hits");
    expect(lines[0]).toContain("reddit 0 (blocked)");
    expect(lines.join("\n")).toContain("INFO [watch] x: disabled");
  });

  it("does not warn before 3 runs in a row", () => {
    expect(watchSourceHealth(scans, runs.slice(0, 2)).warnings.join("\n")).not.toContain("reddit");
  });
});

describe("status history and probe (23w)", () => {
  it("keeps the newest runs and replaces a run by its start time", () => {
    const dir = mkdtempSync(join(tmpdir(), "status-"));
    const path = join(dir, "s.json");
    for (let i = 0; i < SOURCE_STATUS_KEEP + 2; i++) saveSourceStatusRun({ at: new Date(i * 1000).toISOString(), sources: {} }, path);
    const newest = new Date((SOURCE_STATUS_KEEP + 1) * 1000).toISOString();
    saveSourceStatusRun({ at: newest, scanId: "s", sources: {} }, path);
    const saved = readSourceStatusRuns(path);
    expect(saved).toHaveLength(SOURCE_STATUS_KEEP);
    expect(saved[0]).toMatchObject({ at: newest, scanId: "s" });
    rmSync(dir, { recursive: true });
  });

  it("redacts the token and classifies each source", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => respond(`denied for Bearer secret-token at ${url.slice(8, 20)}`, 403, "text/plain")()));
    const results = await run(() => probeSocial("secret-token"));
    expect(results.map((r) => r.state)).toEqual(["blocked", "blocked", "blocked", "blocked", "blocked"]);
    expect(formatProbe(results[2])).not.toContain("secret-token");
  });
});
