// 23s: offline Claude shadow scoring (docs/WORKFLOW.md 23s). Fixtures under fixtures/ai-session; no network.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AggregatedSymbol } from "@/lib/harvester/types";

vi.mock("@/lib/prisma", () => ({ prisma: { aiCostLog: { create: vi.fn().mockResolvedValue({}) } } }));
vi.mock("@/lib/ai", () => ({ chatJSON: vi.fn() }));

const { shadowScoringMode, shadowScoringEnabled } = await import("@/lib/ai/shadow");
const q = await import("@/lib/ai/session-queue");
const { scoreSymbolBatchShadow, SCORING_SYSTEM_PROMPT, buildScoringPayload } = await import("@/lib/harvester/scoring");
const { planImport, symbolsFromRequest, SESSION_KEYS } = await import("@/lib/harvester/session-import");

const FX = join(__dirname, "fixtures", "ai-session");

function agg(symbol: string, sources: string[] = ["REDDIT", "STOCKTWITS"]): AggregatedSymbol {
  return {
    symbol,
    signals: sources.map((source) => ({ symbol, source: source as never, title: "t" })),
    sourceCount: sources.length,
    weightedSourceScore: sources.length,
    subredditCount: 1,
    totalUpvotes: 10,
    totalComments: 2,
    avgVelocity: 1,
    momentum: { risingCount: 0, freshCount: 0, recentCount: 0, commentDerivedCount: 0, staleCount: 0 },
    medianSignalAgeHrs: 2,
  };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ai-queue-"));
  vi.stubEnv("ANTHROPIC_API_KEY", "test");
  vi.stubEnv("SHADOW_SCORING", "queue");
  vi.stubEnv("AI_QUEUE_DIR", dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("shadowScoringMode", () => {
  it("queue wins over an Anthropic key, and works without one", () => {
    expect(shadowScoringMode({ SHADOW_SCORING: "queue", ANTHROPIC_API_KEY: "k" })).toBe("queue");
    expect(shadowScoringMode({ SHADOW_SCORING: "queue" })).toBe("queue");
    expect(shadowScoringEnabled()).toBe(false); // the API shadow is off in queue mode
  });
  it("unset or off keeps today's behaviour", () => {
    expect(shadowScoringMode({ ANTHROPIC_API_KEY: "k" })).toBe("api");
    expect(shadowScoringMode({ SHADOW_SCORING: "", ANTHROPIC_API_KEY: "k" })).toBe("api");
    expect(shadowScoringMode({ SHADOW_SCORING: "off", ANTHROPIC_API_KEY: "k" })).toBe("off");
    expect(shadowScoringMode({ SHADOW_SCORING: "OFF", ANTHROPIC_API_KEY: "k" })).toBe("api"); // exact strings, as main
    expect(shadowScoringMode({ SHADOW_SCORING: "Queue", ANTHROPIC_API_KEY: "k" })).toBe("api");
    expect(shadowScoringMode({})).toBe("off");
  });
});

describe("queue mode in scoreSymbolBatchShadow", () => {
  it("writes the request under the scan's ET date with a stable id and never calls the client", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const call = vi.fn();
    const batch = [agg("AAA"), agg("BBB", ["SEC_INSIDER"])];
    const out = await scoreSymbolBatchShadow(batch, undefined, undefined, "scan_1", call, 2);
    expect(out.size).toBe(0);
    expect(call).not.toHaveBeenCalled();

    const days = readdirSync(dir);
    expect(days).toEqual([q.etDate(new Date())]);
    const files = readdirSync(join(dir, days[0]));
    expect(files).toEqual(["scan_1-2.json"]);
    const req = JSON.parse(readFileSync(join(dir, days[0], files[0]), "utf8"));
    const userMessage = JSON.stringify(buildScoringPayload(batch));
    expect(req).toMatchObject({
      scanId: "scan_1",
      batch: 2,
      callPoint: "scoring_shadow",
      symbols: ["AAA", "BBB"],
      systemPrompt: SCORING_SYSTEM_PROMPT,
      userMessage,
    });
    expect(req.schema).toEqual(JSON.parse(JSON.stringify((await import("@/lib/ai/shadow")).SCORES_SCHEMA)));
    const expectedId = createHash("sha256").update(SCORING_SYSTEM_PROMPT + userMessage).digest("hex").slice(0, 16);
    expect(req.id).toBe(expectedId);
    expect(req.id).toMatch(/^[0-9a-f]{16}$/);
    expect(Number.isNaN(Date.parse(req.createdAt))).toBe(false);

    // Same prompt and payload → the same id (createdAt differs).
    await scoreSymbolBatchShadow(batch, undefined, undefined, "scan_2", call, 0);
    const again = JSON.parse(readFileSync(join(dir, days[0], "scan_2-0.json"), "utf8"));
    expect(again.id).toBe(expectedId);
  });

  it("a write failure only warns and never throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = vi.fn().mockRejectedValue(new Error("EACCES"));
    await expect(scoreSymbolBatchShadow([agg("AAA")], undefined, undefined, "s", vi.fn(), 0, failing)).resolves.toEqual(new Map());
    expect(failing).toHaveBeenCalledTimes(1);

    // The real writer against an unwritable path (a file where the dir should be).
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "x");
    vi.stubEnv("AI_QUEUE_DIR", join(blocker, "sub"));
    await expect(scoreSymbolBatchShadow([agg("AAA")], undefined, undefined, "s")).resolves.toEqual(new Map());
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0][0])).toMatch(/queue write failed/);
  });

  it("off or unset with no key writes nothing; the API path is unchanged with a key", async () => {
    vi.stubEnv("SHADOW_SCORING", "off");
    const call = vi.fn();
    expect((await scoreSymbolBatchShadow([agg("AAA")], undefined, undefined, "s", call)).size).toBe(0);
    vi.stubEnv("SHADOW_SCORING", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect((await scoreSymbolBatchShadow([agg("AAA")], undefined, undefined, "s", call)).size).toBe(0);
    expect(call).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual([]);

    vi.stubEnv("ANTHROPIC_API_KEY", "k");
    call.mockResolvedValue({ json: { scores: [{ symbol: "AAA", score: 40, sentiment: "neutral", reasoning: "" }] }, model: "m", cost: 0 });
    const out = await scoreSymbolBatchShadow([agg("AAA")], undefined, undefined, "s", call);
    expect(out.get("AAA")).toEqual({ score: 40, rawScore: 40, sentiment: "neutral", model: "m" });
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("etDate and file names", () => {
  it("uses the New York date, not UTC", () => {
    expect(q.etDate(new Date("2026-12-08T03:30:00Z"))).toBe("2026-12-07"); // 22:30 ET the day before
    expect(q.etDate(new Date("2026-12-08T13:45:00Z"))).toBe("2026-12-08");
    expect(q.etDate(new Date("2026-07-01T03:59:00Z"))).toBe("2026-06-30"); // EDT
  });
  it("keeps the scan id safe as a file name", () => {
    expect(q.queueFileName("cmabc123", 4)).toBe("cmabc123-4.json");
    expect(q.queueFileName("a/../b", 0)).toBe("a____b-0.json");
  });
});

describe("validate (fixtures)", () => {
  const queue = q.loadQueue(join(FX, "queue"));
  const answers = q.loadAnswers(join(FX, "answers"));
  const [r0, r1, r2] = queue.requests;

  it("the fixture requests carry the id of their own prompt and payload", () => {
    expect(queue.requests).toHaveLength(3);
    expect(queue.unreadable).toEqual([]);
    for (const r of queue.requests) expect(r.id).toBe(q.queueRequestId(r.systemPrompt, r.userMessage));
  });

  it("reports the valid, missing, invalid and extra", () => {
    const v = q.validateAnswers(answers.answers, queue.requests);
    expect([...v.valid.keys()]).toEqual([r0.id]);
    expect(v.missing).toEqual([r2.id]);
    expect(v.invalid.map((i) => i.id)).toEqual([r1.id]);
    expect(v.extra.map((e) => e.id)).toEqual(["0000000000000000"]);
    const lines = q.validationLines(v);
    expect(lines.slice(0, 4)).toEqual(["valid: 1", "missing (request with no answer): 1", "invalid: 1", "extra (answer with no request): 1"]);
  });

  it("rejects a schema break", () => {
    const base = { id: r1.id, model: "m", answeredAt: "2026-12-09T00:00:00Z" };
    const errs = (json: unknown) => q.answerErrors({ ...base, json }, r1);
    expect(errs({ scores: [{ symbol: "DDD", score: 10, sentiment: "positive", reasoning: "" }] }).join()).toMatch(/sentiment/);
    expect(errs({ scores: [{ symbol: "DDD", score: 10, sentiment: "bullish", reasoning: "", confidence: 1 }] }).join()).toMatch(/unexpected key "confidence"/);
    expect(errs({ scores: [{ symbol: "DDD", score: 10, sentiment: "bullish" }] }).join()).toMatch(/reasoning/);
    expect(errs({ scores: [{ symbol: "DDD", score: "10", sentiment: "bullish", reasoning: "" }] }).join()).toMatch(/score is not a number/);
    expect(errs({ scores: {} }).join()).toMatch(/not an array/);
    expect(errs({ scores: [], extra: 1 }).join()).toMatch(/unexpected key "extra"/);
    expect(q.answerErrors({ ...base, model: "", json: { scores: [] } }, r1).join()).toMatch(/model/);
    expect(q.answerErrors({ ...base, answeredAt: "yesterday", json: { scores: [] } }, r1).join()).toMatch(/answeredAt/);
  });

  it("rejects an out-of-range score, an unknown symbol and a repeated one", () => {
    const base = { id: r1.id, model: "m", answeredAt: "2026-12-09T00:00:00Z" };
    const s = (symbol: string, score: number) => ({ symbol, score, sentiment: "bullish", reasoning: "" });
    expect(q.answerErrors({ ...base, json: { scores: [s("DDD", 140)] } }, r1).join()).toMatch(/outside 0-100/);
    expect(q.answerErrors({ ...base, json: { scores: [s("DDD", -1)] } }, r1).join()).toMatch(/outside 0-100/);
    expect(q.answerErrors({ ...base, json: { scores: [s("ZZZ", 10)] } }, r1).join()).toMatch(/ZZZ is not in the request/);
    expect(q.answerErrors({ ...base, json: { scores: [s("DDD", 10), s("DDD", 20)] } }, r1).join()).toMatch(/repeated/);
    expect(q.answerErrors({ ...base, json: { scores: [s("DDD", 0), s("EEE", 100)] } }, r1)).toEqual([]);
  });

  it("a second answer for the same id is invalid, and an unreadable file is listed", () => {
    const a = answers.answers.find((x) => (x.answer as { id: string }).id === r0.id)!;
    const v = q.validateAnswers([a, a], queue.requests);
    expect(v.valid.size).toBe(1);
    expect(v.invalid[0].errors).toEqual(["a second answer for this id"]);
    const tmpAns = mkdtempSync(join(tmpdir(), "ai-ans-"));
    writeFileSync(join(tmpAns, "bad.json"), "{ not json");
    expect(q.loadAnswers(tmpAns).unreadable).toHaveLength(1);
    rmSync(tmpAns, { recursive: true, force: true });
  });
});

describe("import plan (fixtures)", () => {
  const queue = q.loadQueue(join(FX, "queue"));
  const answers = q.loadAnswers(join(FX, "answers"));
  const v = q.validateAnswers(answers.answers, queue.requests);
  const answered = queue.requests.filter((r) => v.valid.has(r.id));

  const rows = () =>
    new Map<string, { id: string; features: unknown; aiScore: number }>([
      ["scan_a|AAA", { id: "row_aaa", features: { ret_5d: 0.1, shadow_ai_score: 33 }, aiScore: 41 }],
      ["scan_a|BBB", { id: "row_bbb", features: null, aiScore: 66 }],
      ["scan_a|CCC", { id: "row_ccc", features: {}, aiScore: 20 }],
    ]);

  // The SQL in scripts/import-ai-answers.ts: merge the keys into an object, only where session_ai_score is absent.
  const apply = (rs: ReturnType<typeof rows>, plan: ReturnType<typeof planImport>) => {
    for (const u of plan.updates) {
      const row = [...rs.values()].find((r) => r.id === u.rowId)!;
      const f = row.features && typeof row.features === "object" ? (row.features as Record<string, unknown>) : {};
      if ("session_ai_score" in f) continue;
      row.features = { ...f, ...u.keys };
    }
  };

  it("rebuilds the symbols and their sources from the request payload", () => {
    const syms = symbolsFromRequest(answered[0]);
    expect(syms.map((s) => s.symbol)).toEqual(["AAA", "BBB", "CCC"]);
    expect(syms[1].signals.map((s) => s.source)).toEqual(["SEC_INSIDER", "REDDIT"]);
  });

  it("writes the five session keys through mapScores (social-only cap) and nothing else", () => {
    const rs = rows();
    const plan = planImport(answered, v.valid, rs);
    expect(plan.counts).toEqual({ matched: 2, alreadyPresent: 0, symbolNotInScan: 0, notScored: 1 });
    const byRow = new Map(plan.updates.map((u) => [u.rowId, u.keys]));
    expect(byRow.get("row_aaa")).toEqual({
      session_ai_score: 50, // social only: capped like the API shadow
      session_ai_raw_score: 80,
      session_ai_sentiment: "bullish",
      session_ai_model: "claude-opus-5-5",
      session_ai_answered_at: "2026-12-09T02:00:00.000Z",
    });
    expect(byRow.get("row_bbb")).toMatchObject({ session_ai_score: 72, session_ai_raw_score: 72 });
    for (const u of plan.updates) expect(Object.keys(u.keys).sort()).toEqual([...SESSION_KEYS].sort());

    apply(rs, plan);
    expect(rs.get("scan_a|AAA")!.features).toMatchObject({ ret_5d: 0.1, shadow_ai_score: 33, session_ai_score: 50 });
    expect(rs.get("scan_a|AAA")!.aiScore).toBe(41); // aiScore untouched
    expect(rs.get("scan_a|BBB")!.aiScore).toBe(66);
    expect(rs.get("scan_a|CCC")!.features).toEqual({}); // CCC not scored by the answer
  });

  it("is idempotent: a re-run changes nothing", () => {
    const rs = rows();
    apply(rs, planImport(answered, v.valid, rs));
    const snapshot = JSON.stringify([...rs.values()]);
    const again = planImport(answered, v.valid, rs);
    expect(again.updates).toEqual([]);
    expect(again.counts).toMatchObject({ matched: 0, alreadyPresent: 2 });
    apply(rs, again);
    expect(JSON.stringify([...rs.values()])).toBe(snapshot);
  });

  it("only absent keys: a row that already has session_ai_score keeps it", () => {
    const rs = rows();
    rs.get("scan_a|AAA")!.features = { session_ai_score: 12, session_ai_model: "earlier" };
    const plan = planImport(answered, v.valid, rs);
    expect(plan.updates.map((u) => u.rowId)).toEqual(["row_bbb"]);
    expect(plan.counts.alreadyPresent).toBe(1);
  });

  it("skips unknown ids and counts symbols with no row in the scan", () => {
    const rs = rows();
    rs.delete("scan_a|BBB");
    // The extra answer (unknown id) and the invalid one never reach the plan.
    const plan = planImport(queue.requests, v.valid, rs);
    expect(plan.updates.map((u) => u.rowId)).toEqual(["row_aaa"]);
    expect(plan.counts).toEqual({ matched: 1, alreadyPresent: 0, symbolNotInScan: 1, notScored: 1 });
    expect(v.valid.has("0000000000000000")).toBe(false);
  });
});

describe("unset or off is byte-identical to main (fixture recorded on main 23a1783)", () => {
  // shadow-main-23a1783.json holds main's exact shadow-call arguments and result for this batch, recorded by running
  // main's scoreSymbolBatchShadow with SHADOW_SCORING unset, "off" and "OFF" (Anthropic key set). If the scoring prompt
  // or payload changes on purpose in a later item, re-record it on that item's base.
  const rec = JSON.parse(readFileSync(join(FX, "shadow-main-23a1783.json"), "utf8")).out as Record<
    string,
    { calls: unknown[][]; result: Array<[string, unknown]> }
  >;
  const mk = (symbol: string, sources: string[], up: number): AggregatedSymbol => ({
    symbol,
    signals: sources.map((source, i) => ({ symbol, source: source as never, title: `${symbol} title ${i}` })),
    sourceCount: sources.length,
    weightedSourceScore: sources.length,
    subredditCount: 2,
    totalUpvotes: up,
    totalComments: 7,
    avgVelocity: 1.5,
    momentum: { risingCount: 1, freshCount: 0, recentCount: 1, commentDerivedCount: 0, staleCount: 0 },
    medianSignalAgeHrs: 4,
  });
  const batch = [mk("AAA", ["REDDIT", "STOCKTWITS"], 120), mk("BBB", ["SEC_INSIDER"], 0)];
  const f = new Map([["AAA", { price: 12.5, marketCap: 1.2e9, shortFloat: 0.18, exchange: "NMS", fiftyTwoWeekRange: "8 - 14" }]]) as never;
  const n = new Map([["BBB", { isNovel: true, daysSinceFirstSeen: null, priorAppearances: 0 }]]) as never;
  const answer = {
    json: { scores: [{ symbol: "AAA", score: 77, sentiment: "bullish", reasoning: "r" }, { symbol: "BBB", score: 64, sentiment: "neutral", reasoning: "r" }] },
    model: "m",
    cost: 0,
  };

  for (const label of ["unset", "off", "OFF"]) {
    it(`SHADOW_SCORING ${label}: same call arguments, same result, no queue write`, async () => {
      if (label === "unset") vi.stubEnv("SHADOW_SCORING", undefined as unknown as string);
      else vi.stubEnv("SHADOW_SCORING", label);
      vi.stubEnv("ANTHROPIC_API_KEY", "test");
      const call = vi.fn().mockResolvedValue(answer);
      const write = vi.fn();
      const m = await scoreSymbolBatchShadow(batch, f, n, "scan_main", call, 0, write);
      expect(JSON.parse(JSON.stringify(call.mock.calls))).toEqual(rec[label].calls);
      expect(JSON.stringify(call.mock.calls)).toBe(JSON.stringify(rec[label].calls)); // byte for byte
      expect([...m.entries()]).toEqual(rec[label].result);
      expect(write).not.toHaveBeenCalled();
      expect(readdirSync(dir)).toEqual([]);
    });
  }
});
