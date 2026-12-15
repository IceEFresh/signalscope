/**
 * Item 23w (log and ops only): a per-run status for the social sources, so "0 hits"
 * can be told apart from blocked, changed or unreachable. Never read by scoring.
 * Kept in a JSON file beside the watchlist (no migration).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const SOCIAL_SOURCES = ["reddit", "stocktwits", "x"] as const;
export type SocialSource = (typeof SOCIAL_SOURCES)[number];
/** 23z: the free mention feeds read after the signal fetch (log only, no signals). */
export const FEED_SOURCES = ["apewisdom", "tradestie"] as const;
export type FeedSource = (typeof FEED_SOURCES)[number];
/** 23af: signal sources with a status (congress: House Clerk PTRs, Capitol Trades as the fallback). */
export const SIGNAL_STATUS_SOURCES = ["congress"] as const;
export type SignalStatusSource = (typeof SIGNAL_STATUS_SOURCES)[number];
export type StatusSource = SocialSource | FeedSource | SignalStatusSource;
export type SourceState = "ok" | "disabled" | "blocked" | "parse_error" | "error";
export interface SourceStatus {
  status: SourceState;
  hits: number;
  detail?: string;
}
export type SourceStatuses = Partial<Record<StatusSource, SourceStatus>>;

/** 23z: on/off switches for the social sources. Unset or unrecognised means the default. */
export type SourceSwitch = "REDDIT_SCRAPER" | "STOCKTWITS_SOURCE" | "X_SOURCE";
/** Reddit and StockTwits default to off (dead on the 2026-12-14 probe); X stays on, and still needs X_BEARER_TOKEN. */
export const SOURCE_SWITCH_DEFAULTS: Readonly<Record<SourceSwitch, boolean>> = { REDDIT_SCRAPER: false, STOCKTWITS_SOURCE: false, X_SOURCE: true };

export function sourceEnabled(name: SourceSwitch, env: Record<string, string | undefined> = process.env): boolean {
  const v = env[name]?.trim().toLowerCase();
  if (v === "on") return true;
  if (v === "off") return false;
  return SOURCE_SWITCH_DEFAULTS[name];
}

/** The status of a source switched off: no request was sent. */
export const switchedOff = (name: SourceSwitch): SourceStatus => ({ status: "disabled", hits: 0, detail: `${name}=off` });

export function stateForHttp(status: number): SourceState {
  if (status >= 200 && status < 300) return "ok";
  return status === 401 || status === 403 || status === 429 ? "blocked" : "error";
}

/** A body that failed to parse where JSON was expected: an HTML page is a block, anything else a shape change. */
export function stateForBadJson(err: unknown, contentType: string | null | undefined): SourceState {
  if (!(err instanceof SyntaxError)) return "error";
  return /html/i.test(contentType ?? "") || err.message.includes("<") ? "blocked" : "parse_error";
}

const CHALLENGE = /just a moment|attention required|cf-challenge|challenge-platform|captcha|access denied/i;

/** For an HTML page that yielded nothing: a challenge page is a block, anything else a changed page. */
export function stateForEmptyPage(html: string): SourceState {
  return CHALLENGE.test(html) ? "blocked" : "parse_error";
}

/**
 * Collects the outcome of a source's requests in one run. Any readable response makes the
 * run `ok` (the detail keeps the failure count); otherwise the commonest failure wins.
 */
export class StatusTally {
  private good = 0;
  private readonly bad = new Map<string, { state: SourceState; n: number }>();

  ok(): void {
    this.good++;
  }

  fail(state: SourceState, reason: string): void {
    const key = `${state}: ${reason}`;
    const entry = this.bad.get(key) ?? { state, n: 0 };
    entry.n++;
    this.bad.set(key, entry);
  }

  result(hits: number): SourceStatus {
    const failures = [...this.bad].sort((a, b) => b[1].n - a[1].n);
    const failed = failures.reduce((sum, [, f]) => sum + f.n, 0);
    const detail = failed ? `${failed}/${failed + this.good} requests failed (${failures.map(([k, f]) => `${k} x${f.n}`).join(", ")})` : undefined;
    const status: SourceState = this.good > 0 || failed === 0 ? "ok" : failures[0][1].state;
    return { status, hits, ...(detail ? { detail } : {}) };
  }
}

let current: SourceStatuses = {};

export function resetSourceStatuses(): void {
  current = {};
}

export function reportSourceStatus(source: StatusSource, status: SourceStatus): void {
  current[source] = status;
}

export function sourceStatuses(): SourceStatuses {
  return { ...current };
}

export function sourceStatusLine(statuses: SourceStatuses): { line: string; warn: boolean } {
  const parts = SOCIAL_SOURCES.map((s) => {
    const st = statuses[s];
    return st ? `${s}=${st.status}(${st.hits})${st.detail ? ` [${st.detail}]` : ""}` : `${s}=unreported`;
  });
  const warn = SOCIAL_SOURCES.some((s) => statuses[s]?.status === "blocked" || statuses[s]?.status === "parse_error");
  return { line: `[sources] status: ${parts.join(" ")}`, warn };
}

export interface SourceStatusRun {
  at: string;
  scanId?: string;
  sources: SourceStatuses;
}

/** Runs kept in the file. */
export const SOURCE_STATUS_KEEP = 30;

export const sourceStatusFile = () => process.env.SOURCE_STATUS_FILE || "data/watchlist/source-status.json";

/** Newest first; a missing or unreadable file is an empty history. */
export function readSourceStatusRuns(path: string = sourceStatusFile()): SourceStatusRun[] {
  try {
    if (!existsSync(path)) return [];
    const data: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(data) ? data.filter((r): r is SourceStatusRun => !!r && typeof r.at === "string" && !!r.sources) : [];
  } catch {
    return [];
  }
}

/** Adds the run, or replaces the one with the same `at` (to attach its scanId). */
export function saveSourceStatusRun(run: SourceStatusRun, path: string = sourceStatusFile()): void {
  const runs = [run, ...readSourceStatusRuns(path).filter((r) => r.at !== run.at)]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, SOURCE_STATUS_KEEP);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(runs));
}

/**
 * 23z: health of the mention feeds (ApeWisdom, Tradestie), newest run first. Warns when each of the
 * last ZERO_HIT_RUNS runs that recorded the feed had zero hits or was `blocked` / `parse_error`.
 */
export const FEED_WARN_RUNS = 3;

export function feedSourceHealth(runs: readonly SourceStatusRun[]): { lines: string[]; warnings: string[] } {
  const lines: string[] = [];
  const warnings: string[] = [];
  for (const f of FEED_SOURCES) {
    const history = runs.filter((r) => r.sources[f]).map((r) => r.sources[f]!);
    if (history.length === 0) {
      lines.push(`INFO [sources] ${f}: no status recorded yet`);
      continue;
    }
    const latest = history[0];
    const detail = latest.detail ? ` [${latest.detail}]` : "";
    lines.push(`[sources] ${f}: ${latest.status} (${latest.hits})${detail}`);
    const recent = history.slice(0, FEED_WARN_RUNS);
    if (recent.length === FEED_WARN_RUNS && recent.every((s) => s.hits === 0 || s.status === "blocked" || s.status === "parse_error"))
      warnings.push(`WARNING [sources] ${f}: zero hits, blocked or unreadable in each of the last ${FEED_WARN_RUNS} runs${detail}`);
  }
  return { lines, warnings };
}
