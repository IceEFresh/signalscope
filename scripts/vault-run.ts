// 23v: the vault run (PHASE3-PREREG "Research protocol"; docs/WORKFLOW.md 23b, 23v). Called by
// `simulate-aligned --vault --candidates <file>`; nothing else in simulate-aligned runs. Order:
//   1. the candidates file, every population resolved (an unknown name refuses), and the report name (23aa): an existing
//      report refuses, before any data is read;
//   2. the experiment log and the ledger (scripts/output/vault/ledger.jsonl, 23x): a candidate id that already has a
//      vault row (pending included) or a ledger line refuses;
//   3. the coverage preflight: counts only, no result; below 95% of the 5-year run's coverage it stops;
//   4. one ledger line and one "vault run" row per candidate, result pending, written before the simulation;
//   5. the simulation on scripts/output/vault only (window 2016-12-01 to 2021-11-30, the 5-year run's feature code);
//   6. scripts/output/vault-<date>-<ids>.md (23aa) with only the allowed sections, then the rows' results filled in.
// The builder never runs this; Chris runs it on the NAS with scripts/nas/run-vault.sh.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DEFAULT_OUTPUT_ROOT, VAULT_ROOT, vaultWindowArg } from "@/lib/harvester/universe/backfill";
import { loadUniverse, loadUniverseProfiles, type UniverseProfiles } from "@/lib/harvester/universe/store";
import { researchLayers } from "@/lib/harvester/universe/profile-cache";
import { macroCalendar } from "@/lib/harvester/macro-calendar";
import { commitId } from "@/lib/eval/commit";
import { lastExperimentNumber } from "@/lib/eval/report";
import { assertNotRun, assertReportFree, fillVaultRow, ledgerLine, parseCandidates, populationTrades, preflightCheck, regimeCoverage, resolvePopulation, VAULT_FROM, VAULT_TO, vaultExperimentRow, vaultReportLines, vaultReportPath, vaultVerdict, type VaultCandidate, type VaultVerdict } from "@/lib/eval/vault";
import { appendLedger, coverageShares, e3BaseTrades, readLedger, regimeDates, rootDispersionRegime, windowSessions } from "@/lib/eval/vault-run";

const LOG_PATH = "scripts/backtesting-experiments.md";

const argOf = (argv: readonly string[], name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

/** The vault run's arguments: --vault --candidates <file>; --from / --to, if given, must be the vault window. */
export function vaultArgs(argv: readonly string[]): { candidatesFile: string } {
  const candidatesFile = argOf(argv, "--candidates");
  if (!candidatesFile) throw new Error("--vault needs --candidates <file> (PHASE3-PREREG \"Research protocol\"). Nothing was read.");
  const vw = vaultWindowArg(argv);
  if (vw && (vw.from !== VAULT_FROM || vw.to !== VAULT_TO)) throw new Error(`--vault runs only ${VAULT_FROM} to ${VAULT_TO} (got ${vw.from} to ${vw.to}). Nothing was read.`);
  if (argv.includes("--explore") || argv.includes("--forward") || argv.includes("--years")) throw new Error("--vault runs alone: no --explore, --forward or --years. Nothing was read.");
  return { candidatesFile };
}

export async function liveProfiles(): Promise<UniverseProfiles> {
  try {
    const u = await loadUniverse();
    return u ? await loadUniverseProfiles(u.id) : {};
  } catch (err) {
    console.warn(`[vault] no live universe profiles (${err instanceof Error ? err.message : err}); the 23o profile cache only`);
    return {};
  }
}

export async function runVault(argv: readonly string[]): Promise<void> {
  // 1. candidates and populations, before any data
  const { candidatesFile } = vaultArgs(argv);
  const candidates: VaultCandidate[] = parseCandidates(JSON.parse(readFileSync(candidatesFile, "utf8")));
  const pops = candidates.map((c) => [c, resolvePopulation(c.population)] as const);
  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  const reportPath = vaultReportPath(DEFAULT_OUTPUT_ROOT, candidates, date);
  assertReportFree(reportPath);
  // 2. one run per candidate: the experiment log and the ledger
  const md = readFileSync(LOG_PATH, "utf8");
  assertNotRun(md, candidates, readLedger());

  // 3. coverage preflight (counts only)
  const live = await liveProfiles();
  // The research-run layer profiles: live universe, then the 23o cache in scripts/output (backfill-research-profiles
  // --from / --to adds the vault-only symbols to it), exactly as the 5-year run's (23o2)
  const layers = researchLayers(live, false);
  const vault = coverageShares(VAULT_ROOT, layers.profiles, now);
  const five = coverageShares(DEFAULT_OUTPUT_ROOT, layers.profiles, now);
  const pf = preflightCheck(vault, five);
  console.log(`[vault] preflight (counts only): vault ${vault.window}, ${vault.withBars}/${vault.symbols} research symbols with bars, ${vault.sessions} sessions; 5-year ${five.window}, ${five.withBars}/${five.symbols}, ${five.sessions} sessions`);
  for (const l of pf.lines) console.log(`[vault] ${l}`);
  if (!pf.ok) throw new Error(`preflight: vault coverage below 95% of the 5-year run's. Missing: ${pf.missing.join("; ")}. Run scripts/nas/run-vault.sh's data steps; no row was written and nothing was simulated.`);
  // 23ac: a regime population also needs SPY and the sector ETFs from 2015-11 (counts only)
  const needsRegime = pops.some(([, p]) => p.regime);
  if (needsRegime) {
    const rc = regimeCoverage(regimeDates(VAULT_ROOT, now), VAULT_TO);
    for (const l of rc.lines) console.log(`[vault] ${l}`);
    if (!rc.ok) throw new Error(`preflight: regime warm-up coverage is short. Missing: ${rc.missing.join("; ")}. Run scripts/nas/run-vault.sh's data steps; no row was written and nothing was simulated.`);
  }

  // 4. the rows, before the simulation
  const commit = commitId();
  const n0 = lastExperimentNumber(md) + 1;
  appendLedger(candidates.map((c) => ledgerLine({ kind: "vault", id: c.id, date, commit })).join(""));
  appendFileSync(LOG_PATH, (md.endsWith("\n") ? "" : "\n") + candidates.map((c, k) => vaultExperimentRow(c, { number: n0 + k, date, commit, reportPath })).join("\n") + "\n");
  console.log(`[vault] logged rows ${n0}-${n0 + candidates.length - 1} (result pending) in ${LOG_PATH}`);

  // 5. the simulation, vault root only
  const sessionList = windowSessions(VAULT_ROOT, VAULT_FROM, VAULT_TO, now);
  const t0 = Date.now();
  const regime = needsRegime ? rootDispersionRegime(VAULT_ROOT, now) : undefined;
  const simulate = (controlRegime?: typeof regime) =>
    e3BaseTrades({
      root: VAULT_ROOT,
      sessionList,
      profiles: layers.profiles,
      events: macroCalendar(),
      now,
      controlRegime,
      progress: (n, of) => {
        if (n % 200 === 0) console.log(`[vault] ${n}/${of} symbols, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      },
    });
  // A regime population is simulated again with in-regime controls (the trades are the base's)
  const plain = pops.some(([, p]) => !p.regime) ? simulate() : undefined;
  const inRegime = needsRegime ? simulate(regime) : undefined;
  const { research } = (plain ?? inRegime)!;
  const mid = sessionList[Math.floor(sessionList.length / 2)] ?? "";
  const results: Array<{ candidate: VaultCandidate; verdict: VaultVerdict }> = pops.map(([c, p]) => ({ candidate: c, verdict: vaultVerdict(populationTrades(p, (p.regime ? inRegime! : plain!).trades, regime), mid) }));

  // 6. the report and the rows' results
  mkdirSync(DEFAULT_OUTPUT_ROOT, { recursive: true });
  writeFileSync(reportPath, vaultReportLines(results, { date, commit, from: sessionList[0] ?? "", to: sessionList.at(-1) ?? "", mid, survivorship: research.file.survivorship }).join("\n"));
  let log = readFileSync(LOG_PATH, "utf8");
  for (const { candidate: c, verdict: v } of results)
    log = fillVaultRow(log, c.id, v.keep ? "keep" : "drop", `${v.keep ? "KEEP" : "DROP"}: ${v.whole.n} trades, net ${v.whole.exp?.toFixed(3) ?? "–"}R vs control ${v.whole.control?.toFixed(3) ?? "–"}R; half 1 ${v.half1.exp?.toFixed(3) ?? "–"}R vs ${v.half1.control?.toFixed(3) ?? "–"}R, half 2 ${v.half2.exp?.toFixed(3) ?? "–"}R vs ${v.half2.control?.toFixed(3) ?? "–"}R. Report ${reportPath}.`);
  writeFileSync(LOG_PATH, log);
  console.log(`[vault] ${results.map(({ candidate: c, verdict: v }) => `${c.id} ${v.keep ? "KEEP" : "DROP"}`).join(", ")}. Report: ${reportPath}`);
}
