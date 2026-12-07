// 23s: imports Claude session answers into ValidatedTicker.features (docs/WORKFLOW.md 23s; log only).
//
// NAS (after unpacking ai-answers.tgz into scripts/output/ai-answers):
//   docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" \
//     harvester npx tsx scripts/import-ai-answers.ts \
//     --answers scripts/output/ai-answers --queue scripts/output/ai-queue [--dry-run]
//
// Validates first (scripts/ai-session/validate.ts rules); only valid answers are imported. Each answer is
// matched by id to its request's scanId and symbols and mapped through mapScores (the social-only cap), as the
// API shadow is. Writes session_ai_score, session_ai_raw_score, session_ai_sentiment, session_ai_model and
// session_ai_answered_at only where session_ai_score is absent, so a re-run changes nothing. Never touches
// aiScore, stage, labels or shadow_ai_*. No migration: features is Json?.
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { loadAnswers, loadQueue, validateAnswers, validationLines } from "@/lib/ai/session-queue";
import { planImport, type ImportRow } from "@/lib/harvester/session-import";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const answersDir = arg("--answers");
  const queueDir = arg("--queue");
  const dryRun = process.argv.includes("--dry-run");
  if (!answersDir || !queueDir) {
    console.error("usage: npx tsx scripts/import-ai-answers.ts --answers <dir> --queue <dir> [--dry-run]");
    process.exit(2);
  }
  const q = loadQueue(queueDir);
  const a = loadAnswers(answersDir);
  const v = validateAnswers(a.answers, q.requests);
  for (const u of q.unreadable) console.log(`unreadable request ${u.file}: ${u.error}`);
  for (const line of validationLines(v, a.unreadable)) console.log(line);

  const answered = q.requests.filter((r) => v.valid.has(r.id));
  const scanIds = [...new Set(answered.map((r) => r.scanId))];
  const rows = new Map<string, ImportRow>();
  for (let i = 0; i < scanIds.length; i += 200) {
    const found = await prisma.validatedTicker.findMany({
      where: { scanId: { in: scanIds.slice(i, i + 200) } },
      select: { id: true, scanId: true, symbol: true, features: true },
    });
    for (const r of found) rows.set(`${r.scanId}|${r.symbol}`, { id: r.id, features: r.features });
  }
  const plan = planImport(answered, v.valid, rows);

  let written = 0;
  let raced = 0;
  if (!dryRun) {
    for (const u of plan.updates) {
      // jsonb || merge, guarded on the key, so a concurrent harvest write or a second import can't clobber it.
      // A null or non-object features value starts from {}.
      const n = await prisma.$executeRaw`
        UPDATE "ValidatedTicker"
        SET "features" = (CASE WHEN jsonb_typeof("features") = 'object' THEN "features" ELSE '{}'::jsonb END)
          || ${JSON.stringify(u.keys)}::jsonb
        WHERE "id" = ${u.rowId}
          AND NOT (COALESCE(jsonb_typeof("features"), '') = 'object' AND "features" ? 'session_ai_score')`;
      if (n > 0) written++;
      else raced++;
    }
  }
  await prisma.$disconnect();

  const c = plan.counts;
  console.log(dryRun ? "dry run: nothing written" : `written: ${written}`);
  console.log(`matched: ${c.matched}`);
  console.log(`already present: ${c.alreadyPresent + raced}`);
  console.log(`invalid: ${v.invalid.length + a.unreadable.length}`);
  console.log(`unknown id: ${v.extra.length}`);
  console.log(`symbol not in the scan: ${c.symbolNotInScan}`);
  console.log(`not scored by the answer: ${c.notScored}`);
  console.log(`requests with no answer: ${v.missing.length}`);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
