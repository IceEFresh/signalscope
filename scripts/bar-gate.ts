// 23x: the vault gate for scripts/nas/run-base-vault.sh. Exit 0: the bar report says PASS. Exit 3: it doesn't.
// Any other exit (unreadable file) is an error, and the script stops without a vault run.
import { readFileSync } from "node:fs";
import { barVerdict } from "@/lib/eval/bar";

const verdict = barVerdict(readFileSync(process.argv[2], "utf8"));
console.log(`[bar-gate] ${process.argv[2]}: ${verdict ?? "no verdict line"}`);
process.exit(verdict === "PASS" ? 0 : 3);
