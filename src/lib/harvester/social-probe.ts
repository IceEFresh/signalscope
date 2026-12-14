/** Item 23w: the probe behind scripts/probe-social.ts. Read-only. */
import { REDDIT_HEADERS, redditListingUrl } from "./sources/reddit";
import { countTickerRows, TRENDSPIDER_HEADERS, TRENDSPIDER_URL } from "./sources/stocktwits";
import { X_QUERY, xSearchUrl } from "./sources/twitter";
import { stateForBadJson, stateForEmptyPage, stateForHttp, type SocialSource, type SourceState } from "./source-status";

export interface ProbeResult {
  source: SocialSource;
  url: string;
  httpStatus: number | null;
  contentType: string | null;
  body: string;
  state: SourceState;
}

const jsonState = (body: string, contentType: string | null, readable: (j: unknown) => boolean): SourceState => {
  try {
    return readable(JSON.parse(body)) ? "ok" : "parse_error";
  } catch (err) {
    return stateForBadJson(err, contentType);
  }
};

async function probe(
  source: SocialSource,
  url: string,
  headers: Record<string, string>,
  classify: (body: string, contentType: string | null) => SourceState,
  redact: (s: string) => string = (s) => s,
): Promise<ProbeResult> {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    const contentType = res.headers.get("content-type");
    const body = await res.text();
    const state = res.ok ? classify(body, contentType) : stateForHttp(res.status);
    return { source, url, httpStatus: res.status, contentType, body: redact(body).slice(0, 300), state };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { source, url, httpStatus: null, contentType: null, body: redact(message).slice(0, 300), state: "error" };
  }
}

export async function probeSocial(token: string | undefined = process.env.X_BEARER_TOKEN, now: Date = new Date()): Promise<ProbeResult[]> {
  const reddit = await probe("reddit", redditListingUrl("wallstreetbets", "new", 25), REDDIT_HEADERS, (body, type) =>
    jsonState(body, type, (j) => Array.isArray((j as { data?: { children?: unknown } } | null)?.data?.children)),
  );
  const stocktwits = await probe("stocktwits", TRENDSPIDER_URL, TRENDSPIDER_HEADERS, (body) =>
    countTickerRows(body) > 0 ? "ok" : stateForEmptyPage(body),
  );
  // 4 hours back, as the harvester; 10 results, the API minimum, to keep the read small
  const xUrl = xSearchUrl(X_QUERY, 10, new Date(now.getTime() - 4 * 60 * 60 * 1000).toISOString());
  const x: ProbeResult = token
    ? await probe(
        "x",
        xUrl,
        { Authorization: `Bearer ${token}` },
        (body, type) => jsonState(body, type, (j) => !!(j as { data?: unknown; meta?: unknown } | null)?.data || !!(j as { meta?: unknown } | null)?.meta),
        (s) => s.split(token).join("[redacted]").replace(/Bearer\s+\S+/gi, "Bearer [redacted]"),
      )
    : { source: "x", url: xUrl, httpStatus: null, contentType: null, body: "X_BEARER_TOKEN not set, no request sent", state: "disabled" };
  return [reddit, stocktwits, x];
}

export function formatProbe(r: ProbeResult): string {
  return [
    `== ${r.source}: ${r.state}`,
    `url: ${r.url}`,
    `http status: ${r.httpStatus ?? "none"}`,
    `content-type: ${r.contentType ?? "none"}`,
    `body (first 300): ${r.body.replace(/\s+/g, " ")}`,
  ].join("\n");
}
