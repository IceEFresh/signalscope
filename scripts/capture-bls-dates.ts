// 23b: capture BLS release dates (NFP, CPI, PPI) from the archived-release index pages, for the macro
// calendar's vault years. BLS asks automated clients to identify themselves with a contact in the
// User-Agent; this uses BLS_USER_AGENT, else SEC_USER_AGENT (the NAS .env), and makes 3 requests.
//
//   npx tsx scripts/capture-bls-dates.ts [--from 2016-11-01] [--to 2021-10-31]
//
// Writes scripts/output/bls-release-dates.json (rows in the calendar's format, plus month gaps per
// kind). It never edits the checked-in calendar; the rows go in by PR after a look at the gaps.
//
// NAS: scripts/nas/run-e2.sh runs it (step "BLS release dates").
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { BLS_INDEX_URL, BLS_KINDS, blsArchiveRows, blsMonthGaps, type BlsKind, type BlsRow } from "@/lib/harvester/bls-archive";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const from = arg("--from") ?? "2016-11-01";
  const to = arg("--to") ?? "2021-10-31";
  const ua = process.env.BLS_USER_AGENT || process.env.SEC_USER_AGENT;
  if (!ua) throw new Error("BLS_USER_AGENT or SEC_USER_AGENT must be set (BLS asks for a contact in the User-Agent)");
  const rows: BlsRow[] = [];
  const gaps: Record<string, ReturnType<typeof blsMonthGaps>> = {};
  let failed = 0;
  for (const kind of Object.keys(BLS_KINDS) as BlsKind[]) {
    const url = BLS_INDEX_URL(kind);
    const res = await fetch(url, { headers: { "User-Agent": ua, Accept: "text/html", "Accept-Language": "en-US" } });
    if (!res.ok) {
      console.error(`[bls] ${kind}: HTTP ${res.status} from ${url}`);
      failed++;
      continue;
    }
    const got = blsArchiveRows(await res.text(), kind, from, to);
    gaps[kind] = blsMonthGaps(got, from, to);
    rows.push(...got);
    console.log(`[bls] ${kind}: ${got.length} releases ${from}..${to}; months missing: ${gaps[kind].missing.join(" ") || "none"}; months with 2+: ${gaps[kind].multiple.join(" ") || "none"}`);
    await new Promise((r) => setTimeout(r, 1500));
  }
  mkdirSync("scripts/output", { recursive: true });
  const out = "scripts/output/bls-release-dates.json";
  writeFileSync(out, JSON.stringify({ from, to, capturedAt: new Date().toISOString(), gaps, events: rows.sort((a, b) => a.date.localeCompare(b.date) || a.event.localeCompare(b.event)) }, null, 2) + "\n");
  console.log(`[bls] ${rows.length} rows → ${out}`);
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
