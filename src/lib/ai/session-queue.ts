/**
 * 23s: offline Claude shadow scoring (docs/WORKFLOW.md 23s; Chris, 2026-12-06: "I'd like to prove out our
 * approach before investing money"). Log only.
 *
 * With SHADOW_SCORING=queue the PR 1d shadow call is not sent to the API. Each 15-symbol batch request is
 * written to `<AI_QUEUE_DIR>/<scan ET date>/<scanId>-<batch>.json` instead, a Claude session answers it
 * (scripts/ai-session/README.md), and scripts/import-ai-answers.ts writes `session_ai_*` into
 * ValidatedTicker.features. This module holds the queue file format, the request id and the answer
 * validation, shared by the harvest, the validate script and the import. It imports nothing from the
 * harvester, so scoring.ts can import it without a cycle.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SCORES_SCHEMA } from "./shadow";

export const QUEUE_CALL_POINT = "scoring_shadow" as const;
export const DEFAULT_QUEUE_DIR = "scripts/output/ai-queue";

export function queueDir(env: Record<string, string | undefined> = process.env): string {
  return env.AI_QUEUE_DIR?.trim() || DEFAULT_QUEUE_DIR;
}

/** The first 16 hex characters of sha256(system prompt + user message). */
export function queueRequestId(systemPrompt: string, userMessage: string): string {
  return createHash("sha256").update(systemPrompt + userMessage).digest("hex").slice(0, 16);
}

/** YYYY-MM-DD in America/New_York. */
export function etDate(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export interface QueueRequest {
  id: string;
  scanId: string;
  batch: number;
  callPoint: typeof QUEUE_CALL_POINT;
  createdAt: string;
  symbols: string[];
  systemPrompt: string;
  userMessage: string;
  schema: typeof SCORES_SCHEMA;
}

export function buildQueueRequest(args: {
  scanId: string;
  batch: number;
  symbols: string[];
  systemPrompt: string;
  userMessage: string;
  now?: Date;
}): QueueRequest {
  return {
    id: queueRequestId(args.systemPrompt, args.userMessage),
    scanId: args.scanId,
    batch: args.batch,
    callPoint: QUEUE_CALL_POINT,
    createdAt: (args.now ?? new Date()).toISOString(),
    symbols: args.symbols,
    systemPrompt: args.systemPrompt,
    userMessage: args.userMessage,
    schema: SCORES_SCHEMA,
  };
}

/** `<scanId>-<batch>.json`, with anything outside [A-Za-z0-9_-] in the scan id replaced. */
export function queueFileName(scanId: string, batch: number): string {
  return `${scanId.replace(/[^A-Za-z0-9_-]/g, "_")}-${batch}.json`;
}

/** Writes one request under `<dir>/<ET date of createdAt>/`. Throws on a write failure (the caller warns). */
export async function writeQueueRequest(req: QueueRequest, dir: string = queueDir()): Promise<string> {
  const sub = join(dir, etDate(new Date(req.createdAt)));
  await mkdir(sub, { recursive: true });
  const path = join(sub, queueFileName(req.scanId, req.batch));
  await writeFile(path, JSON.stringify(req, null, 2) + "\n", "utf8");
  return path;
}

// ---------------------------------------------------------------- answers

export interface SessionAnswer {
  id: string;
  model: string;
  answeredAt: string;
  json: { scores: Array<{ symbol: string; score: number; sentiment: "bullish" | "bearish" | "neutral"; reasoning: string }> };
}

const SENTIMENTS = SCORES_SCHEMA.properties.scores.items.properties.sentiment.enum as readonly string[];
const ITEM_KEYS = Object.keys(SCORES_SCHEMA.properties.scores.items.properties);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Reasons `json` breaks SCORES_SCHEMA (required keys, types, the sentiment enum, no extra keys). Empty = valid. */
export function schemaErrors(json: unknown): string[] {
  const errs: string[] = [];
  if (!isObj(json)) return ["json is not an object"];
  for (const k of Object.keys(json)) if (k !== "scores") errs.push(`unexpected key "${k}"`);
  if (!Array.isArray(json.scores)) return [...errs, "scores is not an array"];
  json.scores.forEach((it, i) => {
    if (!isObj(it)) return void errs.push(`scores[${i}] is not an object`);
    for (const k of Object.keys(it)) if (!ITEM_KEYS.includes(k)) errs.push(`scores[${i}] unexpected key "${k}"`);
    if (typeof it.symbol !== "string") errs.push(`scores[${i}].symbol is not a string`);
    if (typeof it.score !== "number" || !Number.isFinite(it.score)) errs.push(`scores[${i}].score is not a number`);
    if (typeof it.sentiment !== "string" || !SENTIMENTS.includes(it.sentiment)) errs.push(`scores[${i}].sentiment is not one of ${SENTIMENTS.join("/")}`);
    if (typeof it.reasoning !== "string") errs.push(`scores[${i}].reasoning is not a string`);
  });
  return errs;
}

/**
 * Every reason an answer can't be imported against its request: the answer envelope, SCORES_SCHEMA,
 * scores in 0–100, symbols in the request and not repeated. Empty = valid.
 */
export function answerErrors(answer: unknown, req: Pick<QueueRequest, "id" | "symbols">): string[] {
  if (!isObj(answer)) return ["answer is not an object"];
  const errs: string[] = [];
  if (answer.id !== req.id) errs.push(`id ${String(answer.id)} does not match request ${req.id}`);
  if (typeof answer.model !== "string" || answer.model.trim() === "") errs.push("model is missing");
  if (typeof answer.answeredAt !== "string" || Number.isNaN(Date.parse(answer.answeredAt))) errs.push("answeredAt is not a date");
  const schema = schemaErrors(answer.json);
  errs.push(...schema);
  if (schema.length > 0) return errs;
  const allowed = new Set(req.symbols);
  const seen = new Set<string>();
  for (const s of (answer.json as SessionAnswer["json"]).scores) {
    if (!allowed.has(s.symbol)) errs.push(`symbol ${s.symbol} is not in the request`);
    if (seen.has(s.symbol)) errs.push(`symbol ${s.symbol} is repeated`);
    seen.add(s.symbol);
    if (s.score < 0 || s.score > 100) errs.push(`score ${s.score} for ${s.symbol} is outside 0-100`);
  }
  return errs;
}

export interface ValidationReport {
  valid: Map<string, SessionAnswer>;
  /** Request ids with no answer file. */
  missing: string[];
  invalid: Array<{ id: string; file?: string; errors: string[] }>;
  /** Answers whose id matches no request. */
  extra: Array<{ id: string; file?: string }>;
}

/**
 * Checks every answer against its request. Requests are matched by id; two requests with the same id
 * (an identical prompt and payload) are the same question, so one answer serves both.
 */
export function validateAnswers(
  answers: Array<{ file?: string; answer: unknown }>,
  requests: Array<Pick<QueueRequest, "id" | "symbols">>,
): ValidationReport {
  const reqById = new Map(requests.map((r) => [r.id, r]));
  const out: ValidationReport = { valid: new Map(), missing: [], invalid: [], extra: [] };
  const answered = new Set<string>();
  for (const { file, answer } of answers) {
    const id = isObj(answer) && typeof answer.id === "string" ? answer.id : "";
    const req = reqById.get(id);
    if (!req) {
      out.extra.push({ id: id || "(no id)", file });
      continue;
    }
    if (answered.has(id)) {
      out.invalid.push({ id, file, errors: ["a second answer for this id"] });
      continue;
    }
    answered.add(id);
    const errors = answerErrors(answer, req);
    if (errors.length > 0) out.invalid.push({ id, file, errors });
    else out.valid.set(id, answer as unknown as SessionAnswer);
  }
  for (const id of reqById.keys()) if (!answered.has(id)) out.missing.push(id);
  return out;
}

// ---------------------------------------------------------------- files

function jsonFiles(dir: string, recursive: boolean): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory() && recursive) out.push(...jsonFiles(p, true));
    else if (e.isFile() && e.name.endsWith(".json")) out.push(p);
  }
  return out.sort();
}

/** Every request under the queue dir (the date folders included). Unreadable files are listed, not thrown. */
export function loadQueue(dir: string): { requests: Array<QueueRequest & { file: string }>; unreadable: Array<{ file: string; error: string }> } {
  const requests: Array<QueueRequest & { file: string }> = [];
  const unreadable: Array<{ file: string; error: string }> = [];
  for (const file of jsonFiles(dir, true)) {
    try {
      const r = JSON.parse(readFileSync(file, "utf8")) as QueueRequest;
      if (typeof r?.id !== "string" || typeof r.scanId !== "string" || !Array.isArray(r.symbols) || typeof r.userMessage !== "string") {
        unreadable.push({ file, error: "not a queue request" });
      } else requests.push({ ...r, file });
    } catch (err) {
      unreadable.push({ file, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { requests, unreadable };
}

/** Every `*.json` in the answers dir (and below). A file that isn't JSON is listed as unreadable. */
export function loadAnswers(dir: string): { answers: Array<{ file: string; answer: unknown }>; unreadable: Array<{ file: string; error: string }> } {
  const answers: Array<{ file: string; answer: unknown }> = [];
  const unreadable: Array<{ file: string; error: string }> = [];
  for (const file of jsonFiles(dir, true)) {
    try {
      answers.push({ file, answer: JSON.parse(readFileSync(file, "utf8")) });
    } catch (err) {
      unreadable.push({ file, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { answers, unreadable };
}

/** Plain-text summary of a validation, shared by validate.ts and the import. */
export function validationLines(v: ValidationReport, unreadable: Array<{ file: string; error: string }> = []): string[] {
  const lines = [
    `valid: ${v.valid.size}`,
    `missing (request with no answer): ${v.missing.length}`,
    `invalid: ${v.invalid.length + unreadable.length}`,
    `extra (answer with no request): ${v.extra.length}`,
  ];
  for (const u of unreadable) lines.push(`  unreadable ${u.file}: ${u.error}`);
  for (const i of v.invalid) lines.push(`  invalid ${i.id}${i.file ? ` (${i.file})` : ""}: ${i.errors.join("; ")}`);
  for (const e of v.extra) lines.push(`  extra ${e.id}${e.file ? ` (${e.file})` : ""}`);
  for (const m of v.missing) lines.push(`  missing ${m}`);
  return lines;
}
