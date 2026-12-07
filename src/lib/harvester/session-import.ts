/**
 * 23s import plan (docs/WORKFLOW.md 23s): maps validated session answers to `session_ai_*` feature keys.
 * Pure: scripts/import-ai-answers.ts loads the rows and writes the plan. Log only: it never touches aiScore,
 * stage, labels or the `shadow_ai_*` keys.
 */
import type { QueueRequest, SessionAnswer } from "@/lib/ai/session-queue";
import { mapScores } from "./scoring";
import type { AggregatedSymbol } from "./types";

export const SESSION_KEYS = [
  "session_ai_score",
  "session_ai_raw_score",
  "session_ai_sentiment",
  "session_ai_model",
  "session_ai_answered_at",
] as const;

export interface SessionFeatures {
  session_ai_score: number;
  session_ai_raw_score: number;
  session_ai_sentiment: string;
  session_ai_model: string;
  session_ai_answered_at: string;
}

export interface ImportRow {
  id: string;
  features: unknown;
}

export interface ImportCounts {
  /** Rows that get the session keys. */
  matched: number;
  /** Rows that already have `session_ai_score`: left as they are. */
  alreadyPresent: number;
  /** A scored symbol with no ValidatedTicker row in that scan. */
  symbolNotInScan: number;
  /** A request symbol the answer left out (no score, as in the API shadow). */
  notScored: number;
}

export interface ImportPlan {
  updates: Array<{ rowId: string; scanId: string; symbol: string; keys: SessionFeatures }>;
  counts: ImportCounts;
}

/**
 * The minimal AggregatedSymbol `mapScores` needs (the symbol and its signal sources, for the social-only
 * cap), rebuilt from the request's own payload so the cap is the one the harvest would have applied.
 */
export function symbolsFromRequest(req: Pick<QueueRequest, "symbols" | "userMessage">): AggregatedSymbol[] {
  let payload: unknown;
  try {
    payload = JSON.parse(req.userMessage);
  } catch {
    payload = [];
  }
  const bySymbol = new Map<string, string[]>();
  if (Array.isArray(payload)) {
    for (const p of payload) {
      if (p && typeof p === "object" && typeof (p as { symbol?: unknown }).symbol === "string") {
        const src = (p as { sources?: unknown }).sources;
        bySymbol.set((p as { symbol: string }).symbol, Array.isArray(src) ? src.filter((x): x is string => typeof x === "string") : []);
      }
    }
  }
  return req.symbols.map(
    (symbol) =>
      ({
        symbol,
        signals: (bySymbol.get(symbol) ?? []).map((source) => ({ symbol, source })),
      }) as unknown as AggregatedSymbol,
  );
}

const hasSessionScore = (features: unknown): boolean =>
  typeof features === "object" && features !== null && !Array.isArray(features) && "session_ai_score" in features;

/**
 * One update per row that has no `session_ai_score` yet. `rows` is keyed `<scanId>|<symbol>`. Requests that
 * share an id (the same prompt and payload) all take the one answer.
 */
export function planImport(
  requests: Array<Pick<QueueRequest, "id" | "scanId" | "symbols" | "userMessage">>,
  answers: Map<string, SessionAnswer>,
  rows: Map<string, ImportRow>,
): ImportPlan {
  const counts: ImportCounts = { matched: 0, alreadyPresent: 0, symbolNotInScan: 0, notScored: 0 };
  const updates: ImportPlan["updates"] = [];
  const planned = new Set<string>();
  for (const req of requests) {
    const ans = answers.get(req.id);
    if (!ans) continue;
    const syms = symbolsFromRequest(req);
    mapScores(syms, ans.json.scores, () => null).forEach((r, i) => {
      const symbol = syms[i].symbol;
      if (!r) return void counts.notScored++;
      const row = rows.get(`${req.scanId}|${symbol}`);
      if (!row) return void counts.symbolNotInScan++;
      if (planned.has(row.id) || hasSessionScore(row.features)) return void counts.alreadyPresent++;
      planned.add(row.id);
      counts.matched++;
      updates.push({
        rowId: row.id,
        scanId: req.scanId,
        symbol,
        keys: {
          session_ai_score: r.score,
          session_ai_raw_score: r.rawScore ?? r.score,
          session_ai_sentiment: r.sentiment,
          session_ai_model: ans.model,
          session_ai_answered_at: ans.answeredAt,
        },
      });
    });
  }
  return { updates, counts };
}
