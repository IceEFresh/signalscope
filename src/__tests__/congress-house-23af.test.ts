/**
 * 23af: live CONGRESS signals from the House Clerk PTR feed, Capitol Trades as the fallback.
 * Fixtures only (the trimmed 2026 index and a clean electronic PTR), no network.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { fetchPtrParsed, houseLiveFeed, newCongressBuys, pdfText, type HouseCache, type HouseFeed, type PtrFiling } from "@/lib/harvester/house-ptr";
import { congressTxKey, fetchCapitolSignals, fetchCongressSignals, houseCongressSignals, houseMemberName } from "@/lib/harvester/sources/congress";
import { resetSourceStatuses, sourceStatuses } from "@/lib/harvester/source-status";
import { aggregateSignals, deduplicateCongressSignals, extractTxIdsFromUrls } from "@/lib/harvester/index";
import { defaultScore } from "@/lib/harvester/scoring";
import type { RawSignal } from "@/lib/harvester/types";

const fx = (f: string) => readFileSync(join(__dirname, "fixtures", f));
const INDEX_2026 = new Uint8Array(fx("house/2026FD-trimmed.zip"));
const PTR_CLEAN = new Uint8Array(fx("house/ptr-clean-20033918.pdf")); // filed 2026-02-02: AAPL P, IBP S, JPM P, KR P
const CAPITOL_HTML = fx("congress/capitol-trades-2026-02-04.html").toString("utf8"); // MSFT buy, NVDA sell

function memCache(): HouseCache {
  const bytes = new Map<string, Uint8Array>();
  const json = new Map<string, unknown>();
  return {
    readBytes: (n) => bytes.get(n) ?? null,
    writeBytes: (n, d) => void bytes.set(n, d),
    readJson: (n) => json.get(n) ?? null,
    writeJson: (n, j) => void json.set(n, j),
  };
}

/** Fixture House server: the 2026 index and the clean PTR; everything else 404s. */
function houseGet() {
  return vi.fn(async (url: string) => {
    // fresh copies: pdf.js detaches the buffer it is given
    if (url.endsWith("/financial-pdfs/2026FD.zip")) return new Uint8Array(INDEX_2026);
    if (url.endsWith("/ptr-pdfs/2026/20033918.pdf")) return new Uint8Array(PTR_CLEAN);
    return null;
  });
}

function feedAt(today: string, get = houseGet()) {
  const parse = vi.fn((f: PtrFiling) => fetchPtrParsed(f, get, memCache(), pdfText));
  return { feed: houseLiveFeed(today, get, memCache(), parse), get, parse };
}

const failingFeed = (today = "2026-02-05"): HouseFeed => ({
  today,
  filings: async () => {
    throw new Error("house 503");
  },
  parse: async () => null,
  events: async () => {
    throw new Error("house 503");
  },
});

const resp = (status: number, body = "") => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k: string) => (k.toLowerCase() === "retry-after" ? "0" : null) },
  text: async () => body,
});

const mockFetch = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockReset();
  resetSourceStatuses();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function capitolSignals(): Promise<RawSignal[]> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-02-05T13:30:00Z"));
  mockFetch.mockResolvedValueOnce(resp(200, CAPITOL_HTML));
  const r = await fetchCapitolSignals();
  vi.useRealTimers();
  return r.signals;
}

describe("House PTR signals", () => {
  it("an index plus a parsed PTR gives purchases as CONGRESS signals with the Capitol-era shape", async () => {
    const { feed } = feedAt("2026-02-05");
    const { signals, ptrs, failed } = await houseCongressSignals(feed);
    expect([ptrs, failed]).toEqual([1, 0]);
    expect(signals.map((s) => s.symbol)).toEqual(["AAPL", "JPM", "KR"]);
    expect(signals[0]).toEqual({
      symbol: "AAPL",
      source: "CONGRESS",
      title: "Congress buy: Rep. David J. Taylor purchased AAPL",
      body: "Rep. David J. Taylor bought ~$8,000.5 of AAPL. Trade date: 2026-01-16, disclosed: 2026-02-02. Reporting gap: 17 days. Source: House Clerk PTR 20033918.",
      url: "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20033918.pdf#row=0",
      author: "Rep. David J. Taylor",
      office: "house",
      purchaseValue: 8000.5,
      filedAt: "2026-02-02",
      filingKey: "congress:house:20033918:0",
      reportingGapDays: 17,
    });
    const capitol = await capitolSignals();
    expect(capitol).toHaveLength(1);
    for (const s of signals) expect(Object.keys(s).sort()).toEqual(Object.keys(capitol[0]).sort());
  });

  it("sales are excluded (IBP, row 1, is a sale)", async () => {
    const { signals } = await houseCongressSignals(feedAt("2026-02-05").feed);
    expect(signals.some((s) => s.symbol === "IBP")).toBe(false);
    expect(signals.map((s) => s.url?.split("#")[1])).toEqual(["row=0", "row=2", "row=3"]);
  });

  it("7-day disclosure window on the filing date; a filing dated after today never counts", async () => {
    expect((await houseCongressSignals(feedAt("2026-02-09").feed)).signals).toHaveLength(3); // filed 02-02, 7 days back
    expect((await houseCongressSignals(feedAt("2026-02-10").feed)).signals).toHaveLength(0);
    expect((await houseCongressSignals(feedAt("2026-02-01").feed)).signals).toHaveLength(0);
  });

  it("member names read 'First Last'", () => {
    expect(houseMemberName("Taylor, David J. (OH02)")).toBe("David J. Taylor");
    expect(houseMemberName("Odd Name")).toBe("Odd Name");
  });

  it("cross-run dedup keys: Capitol txId unchanged, House doc and row", () => {
    const house = "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20033918.pdf#row=2";
    expect(congressTxKey(house)).toBe("house:20033918:2");
    expect(congressTxKey("https://www.capitoltrades.com/trades?ticker=MSFT&txId=123")).toBe("123");
    const sig = (url: string): RawSignal => ({ symbol: "JPM", source: "CONGRESS", url });
    const seen = extractTxIdsFromUrls([house]);
    expect(deduplicateCongressSignals([sig(house), sig(house.replace("row=2", "row=3"))], seen).map((s) => s.url)).toEqual([house.replace("row=2", "row=3")]);
  });
});

describe("fetchCongressSignals: House first, Capitol Trades only as the fallback", () => {
  it("House works: Capitol Trades is never called; status ok", async () => {
    const capitol = vi.fn();
    const out = await fetchCongressSignals({ house: feedAt("2026-02-05").feed, capitol });
    expect(out).toHaveLength(3);
    expect(capitol).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(sourceStatuses().congress).toMatchObject({ status: "ok", hits: 3 });
  });

  it("House index fails: Capitol Trades is called and its signals returned", async () => {
    const capitolSig: RawSignal = { symbol: "MSFT", source: "CONGRESS", url: "https://www.capitoltrades.com/trades?ticker=MSFT&txId=1" };
    const capitol = vi.fn(async () => ({ signals: [capitolSig], status: { status: "ok" as const, hits: 1, detail: "capitoltrades" } }));
    expect(await fetchCongressSignals({ house: failingFeed(), capitol })).toEqual([capitolSig]);
    expect(capitol).toHaveBeenCalledTimes(1);
    expect(sourceStatuses().congress).toMatchObject({ status: "ok", hits: 1 });
    expect(sourceStatuses().congress?.detail).toContain("house failed (house 503)");
  });

  it("every PTR in the window failing counts as a House failure", async () => {
    const get = vi.fn(async (url: string) => (url.endsWith("2026FD.zip") ? new Uint8Array(INDEX_2026) : null)); // PDF missing
    const capitol = vi.fn(async () => ({ signals: [], status: { status: "ok" as const, hits: 0 } }));
    await fetchCongressSignals({ house: feedAt("2026-02-05", get).feed, capitol });
    expect(capitol).toHaveBeenCalledTimes(1);
  });

  it("House has no PTRs in the window: a genuine zero, no fallback", async () => {
    const capitol = vi.fn();
    expect(await fetchCongressSignals({ house: feedAt("2026-03-30").feed, capitol })).toEqual([]);
    expect(capitol).not.toHaveBeenCalled();
    expect(sourceStatuses().congress).toMatchObject({ status: "ok", hits: 0 });
  });

  it("House fails and Capitol Trades returns 429 twice (one retry): status blocked, harvest goes on", async () => {
    mockFetch.mockResolvedValue(resp(429));
    expect(await fetchCongressSignals({ house: failingFeed() })).toEqual([]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(sourceStatuses().congress).toMatchObject({ status: "blocked", hits: 0 });
  });

  it("a fallback that throws gives error, never a throw", async () => {
    await expect(fetchCongressSignals({ house: failingFeed(), capitol: async () => Promise.reject(new Error("boom")) })).resolves.toEqual([]);
    expect(sourceStatuses().congress).toMatchObject({ status: "error" });
  });
});

describe("scoring and the watch read the same House events", () => {
  it("a House-sourced buy gets the same default score as a Capitol-sourced one (base 52, no age penalty)", async () => {
    const [house] = (await houseCongressSignals(feedAt("2026-02-05").feed)).signals;
    const [capitol] = await capitolSignals();
    const h = aggregateSignals([house])[0];
    const c = aggregateSignals([{ ...capitol, symbol: house.symbol }])[0];
    expect(h.medianSignalAgeHrs).toBeNull();
    expect(defaultScore(h).score).toBe(defaultScore(c).score);
    expect(defaultScore(h).score).toBe(52);
  });

  it("watch hits and CONGRESS signals come from one fetch of the same filings", async () => {
    const { feed, get, parse } = feedAt("2026-02-05");
    const signals = await fetchCongressSignals({ house: feed, capitol: vi.fn() });
    const sessions = ["2026-01-29", "2026-01-30", "2026-02-02", "2026-02-03", "2026-02-04"];
    const { events } = await feed.events(sessions);
    expect(newCongressBuys(events, "2026-02-02")).toEqual(new Set(signals.map((s) => s.symbol)));
    expect(get.mock.calls.filter(([u]) => u.endsWith("2026FD.zip"))).toHaveLength(1); // index read once
    // each PTR parsed once (the fixture index also lists two PTRs filed later in 2026, read by events only)
    expect(parse.mock.calls.filter(([f]) => f.docId === "20033918")).toHaveLength(1);
    expect(new Set(parse.mock.calls.map(([f]) => f.docId)).size).toBe(parse.mock.calls.length);
  });
});
