// 23x: `simulate-aligned --bar <population>`: the promotion bar on the 5-year backfill (src/lib/eval/bar.ts).
// The builder never runs this; Chris runs it on the NAS with scripts/nas/run-base-vault.sh.
import { DEFAULT_OUTPUT_ROOT } from "@/lib/harvester/universe/backfill";
import { researchLayers } from "@/lib/harvester/universe/profile-cache";
import { macroCalendar } from "@/lib/harvester/macro-calendar";
import { commitId } from "@/lib/eval/commit";
import { runBar } from "@/lib/eval/bar";
import { LEDGER_PATH } from "@/lib/eval/vault";
import { liveProfiles } from "./vault-run";

export async function runBarCli(argv: readonly string[]): Promise<void> {
  const { reportPath, verdict } = await runBar({
    argv,
    root: DEFAULT_OUTPUT_ROOT,
    logPath: "scripts/backtesting-experiments.md",
    ledgerPath: LEDGER_PATH,
    // the research-run layer profiles, as the 5-year exploration and the vault run use (23o2)
    profiles: async () => researchLayers(await liveProfiles(), false).profiles,
    events: macroCalendar(),
    commit: commitId(),
    progress: (n, of) => {
      if (n % 200 === 0) console.log(`[bar] ${n}/${of} symbols`);
    },
  });
  console.log(`[bar] ${verdict}. Report: ${reportPath}`);
}
