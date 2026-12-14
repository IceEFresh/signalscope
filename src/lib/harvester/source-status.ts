/**
 * Item 23w (log and ops only): a per-run status for the social sources, so "0 hits"
 * can be told apart from blocked, changed or unreachable. Never read by scoring.
 * Kept in a JSON file beside the watchlist (no migration).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const SOCIAL_SOURCES = ["reddit", "stocktwits", "x"] as const;
export type SocialSource = (typeof SOCIAL_SOURCES)[number];
export type SourceState = "ok" | "disabled" | "blocked" | "parse_error" | "error";
export interface SourceStatus {
  status: SourceState;
  hits: number;
  detail?: string;
}
export type SourceStatuses = Partial<Record<SocialSource, SourceStatus>>;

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

export function reportSourceStatus(source: SocialSource, status: SourceStatus): void {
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
