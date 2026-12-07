// 23s: checks session answers against their queued requests (docs/WORKFLOW.md 23s, procedure in
// scripts/ai-session/README.md). Offline, no DB.
//
//   npx tsx scripts/ai-session/validate.ts <answers dir> <queue dir>
//
// Checks every answer against SCORES_SCHEMA, that every symbol is in its request, that no symbol repeats and
// that every score is in 0-100. Prints the valid, missing, invalid and extra counts with one line per problem.
// Exit code 1 when any answer is invalid or unreadable, 0 otherwise (missing and extra are reported only).
import { loadAnswers, loadQueue, validateAnswers, validationLines } from "@/lib/ai/session-queue";

function main() {
  const [answersDir, queueDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (!answersDir || !queueDir) {
    console.error("usage: npx tsx scripts/ai-session/validate.ts <answers dir> <queue dir>");
    process.exit(2);
  }
  const q = loadQueue(queueDir);
  const a = loadAnswers(answersDir);
  const v = validateAnswers(a.answers, q.requests);
  console.log(`requests: ${q.requests.length} (${new Set(q.requests.map((r) => r.id)).size} distinct ids), answers: ${a.answers.length + a.unreadable.length}`);
  for (const u of q.unreadable) console.log(`  unreadable request ${u.file}: ${u.error}`);
  for (const line of validationLines(v, a.unreadable)) console.log(line);
  process.exit(v.invalid.length + a.unreadable.length > 0 ? 1 : 0);
}

main();
