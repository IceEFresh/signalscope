import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { barArgs, barReportLines, barVerdict, runBar } from "@/lib/eval/bar";
import type { Scored } from "@/lib/eval/explore-e1";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import type { MacroEvent } from "@/lib/harvester/macro-calendar";
import { assertBarNotRun, assertNotRun, LEDGER_SEED, ledgerLine, parseCandidates, parseLedger, resolvePopulation, VAULT_TO, vaultRowsFor } from "@/lib/eval/vault";
import { appendLedger, readLedger } from "@/lib/eval/vault-run";
import { FIXTURE_PROFILES, writeRoot } from "./fixtures/vault/vault-root";

/** `n` trades spread evenly over 2022–2025, +0.3R against a control of 0: passes all 7 checks at n ≥ 300. */
const trades = (n: number): Scored[] => Array.from({ length: n }, (_, k) => ({ scanId: `${2022 + (k % 4)}-03-01`, r: 0.3, control: 0 }));
const META = { population: "e3:base", label: "base", tries: 1, note: "note", date: "2026-12-14", commit: "abc", from: "2022-03-01", to: "2025-03-01", cuts: { mid: "2024-01-01", heldFrom: "2025-01-01" }, universe: "u" };
const checkRows = (md: string) => md.split("| check | ok |\n|---|---|\n")[1].split("\n\n")[0].split("\n");

describe("23x e3:base and the E3-0 candidate", () => {
  it("resolves to the bare headline base, with no E3 test", () => {
    const p = resolvePopulation("e3:base");
    const t = (atr: number, arm = "stop") => ({ arm, path: { atrEntry: atr }, htf: {} }) as unknown as FunnelTrade;
    expect(p.keep(t(2))).toBe(true);
    expect(p.keep(t(1.2))).toBe(false);
    expect(p.keep(t(2, "pullback"))).toBe(false);
  });

  it("the committed candidates file parses and resolves", () => {
    const cs = parseCandidates(JSON.parse(readFileSync("scripts/vault/candidates-2026-12-14b.json", "utf8")));
    expect(cs.map((c) => [c.id, c.population, c.tries])).toEqual([["E3-0", "e3:base", 1]]);
  });
});

describe("23x bar report and gate", () => {
  it("has the 7 checks and a PASS verdict line when all hold", () => {
    const md = barReportLines(trades(400), META).join("\n");
    expect(checkRows(md)).toHaveLength(7);
    expect(checkRows(md).every((r) => r.endsWith("| yes |"))).toBe(true);
    expect(md).toMatch(/^BAR_VERDICT: PASS$/m);
    expect(md).toContain("| 2022 | 100 | 30.0 |");
    expect(barVerdict(md)).toBe("PASS");
  });

  it("one failed check (299 trades) gives FAIL", () => {
    const md = barReportLines(trades(299), META).join("\n");
    expect(checkRows(md).filter((r) => r.endsWith("| no |"))).toEqual(["| ≥ 300 trades | no |"]);
    expect(barVerdict(md)).toBe("FAIL");
  });

  it("no verdict line, or two, is not a PASS", () => {
    expect(barVerdict("BAR_VERDICT: PASSED")).toBeNull();
    expect(barVerdict("text BAR_VERDICT: PASS")).toBeNull();
    expect(barVerdict("BAR_VERDICT: FAIL\nBAR_VERDICT: PASS\n")).toBeNull();
  });
});

describe("23x --bar", () => {
  it("refuses vault windows and every other mode", () => {
    for (const extra of [["--from", "2016-12-01", "--to", "2021-11-30"], ["--vault"], ["--candidates", "x.json"], ["--explore", "e3"], ["--years", "8"]])
      expect(() => barArgs(["--bar", "e3:base", ...extra])).toThrow(/never the vault window.*Nothing was read/);
    expect(() => barArgs(["--bar", "e3:E3-5"])).toThrow(/no count of tries/);
    expect(() => barArgs(["--bar"])).toThrow(/unknown vault population/);
    expect(barArgs(["--bar", "e3:base"]).tries).toBe(1);
  });

  it("on fixtures: logs one row, then writes a report with no trigger inside the vault window", async () => {
    const root = mkdtempSync(join(tmpdir(), "bar-23x-"));
    writeRoot(root, { from: "2021-12-15", to: "2022-07-01" });
    const logPath = join(root, "log.md");
    const ledgerPath = join(root, "vault", "ledger.jsonl");
    writeFileSync(logPath, "| 33 | older |\n");
    const events = [{ date: "2030-01-01", event: "FOMC", outOfHours: false }] as unknown as MacroEvent[];
    const run = { argv: ["--bar", "e3:base"], root, logPath, ledgerPath, events, commit: "abc", now: new Date("2026-12-14T12:00:00Z") };
    let rowsWhenProfilesLoaded = 0;
    const { reportPath, verdict } = await runBar({ ...run, profiles: async () => ((rowsWhenProfilesLoaded = readFileSync(logPath, "utf8").trim().split("\n").length), FIXTURE_PROFILES) });
    expect(rowsWhenProfilesLoaded).toBe(1);
    const log = readFileSync(logPath, "utf8").trim().split("\n");
    expect(log).toHaveLength(2);
    expect(log[1]).toMatch(/^\| 34 \| 2026-12-14 .*Promotion bar e3:base/);
    expect(reportPath).toBe(join(root, "bar-e3-base-2026-12-14.md"));
    const md = readFileSync(reportPath, "utf8");
    expect(barVerdict(md)).toBe(verdict);
    const from = md.match(/triggers (\d{4}-\d{2}-\d{2}) to/)![1];
    expect(from > VAULT_TO).toBe(true);
    expect(Number(md.match(/^\| whole \| (\d+) /m)![1])).toBeGreaterThan(0);
    expect(readLedger(ledgerPath)).toEqual([{ kind: "bar", population: "e3:base", date: "2026-12-14", commit: "abc", report: reportPath }]);

    // a second bar run, on a later window, is refused before anything is read: by the log and the ledger together,
    // by the ledger alone (the log reset by git checkout), and by the log alone
    let read = 0;
    const again = { ...run, now: new Date("2027-03-01T12:00:00Z"), profiles: async () => (read++, FIXTURE_PROFILES) };
    await expect(runBar(again)).rejects.toThrow(/--bar e3:base already ran \(row 34, ledger 2026-12-14\).*Nothing was read/);
    writeFileSync(logPath, "| 33 | older |\n");
    await expect(runBar(again)).rejects.toThrow(/already ran \(ledger 2026-12-14\)/);
    writeFileSync(logPath, log.join("\n") + "\n");
    await expect(runBar({ ...again, ledgerPath: join(root, "empty.jsonl") })).rejects.toThrow(/already ran \(row 34\)/);
    expect(read).toBe(0);
    expect(readFileSync(logPath, "utf8").trim().split("\n")).toHaveLength(2);
    expect(readLedger(ledgerPath)).toHaveLength(1);
  });
});

describe("23x vault and bar ledger", () => {
  const CAND = parseCandidates(JSON.parse(readFileSync("scripts/vault/candidates-2026-12-14.json", "utf8")))[0];
  const LOG_HEAD = "| # | date |\n|---|---|\n";

  it("the ledger alone blocks a vault re-run (the experiment log reset); other ids and bar lines don't", () => {
    expect(CAND.id).toBe("E3-5");
    const ledger = parseLedger(ledgerLine(LEDGER_SEED));
    expect(() => assertNotRun(LOG_HEAD, [CAND], ledger)).toThrow(/already run in the vault.*E3-5 \(ledger 2026-12-14\).*Nothing was read/);
    expect(() => assertNotRun(LOG_HEAD, [{ ...CAND, id: "E3-0", population: "e3:base" }], ledger)).not.toThrow();
    const bar = parseLedger(ledgerLine({ kind: "bar", population: "e3:base", date: "2026-12-15", commit: "x", report: "r.md" }));
    expect(() => assertNotRun(LOG_HEAD, [{ ...CAND, id: "E3-0", population: "e3:base" }], bar)).not.toThrow();
    expect(() => assertBarNotRun(LOG_HEAD, "e3:base", ledger)).not.toThrow();
    expect(() => assertBarNotRun(LOG_HEAD, "e3:base", bar)).toThrow(/already ran \(ledger 2026-12-15\)/);
  });

  it("the committed experiment log holds E3-5's row 33 with the verdict only, so a fresh clone refuses it too", () => {
    const md = readFileSync("scripts/backtesting-experiments.md", "utf8");
    expect(vaultRowsFor(md, "E3-5")).toEqual([33]);
    expect(() => assertNotRun(md, [CAND])).toThrow(/E3-5 \(row 33\)/);
    const row = md.split("\n").find((l) => l.startsWith("| 33 |"))!;
    expect(row).toContain("| vault run | drop |");
    expect(row).toContain("Result: DROP: fewer than 200 trades; half 1 not positive or above control.");
    expect(row.split("Result: ")[1]).toBe("DROP: fewer than 200 trades; half 1 not positive or above control. |");
  });

  it("parses a missing file as empty, skips blank lines, and refuses a malformed line", () => {
    expect(parseLedger(null)).toEqual([]);
    expect(parseLedger("\n" + ledgerLine(LEDGER_SEED) + "\n")).toEqual([LEDGER_SEED]);
    expect(() => parseLedger("not json\n")).toThrow(/line 1 is not JSON/);
    expect(() => parseLedger(ledgerLine(LEDGER_SEED) + '{"kind":"vault"}\n')).toThrow(/line 2 is not a vault or bar entry/);
  });

  it("the NAS scripts seed exactly LEDGER_SEED's line and grep the lines ledgerLine writes", () => {
    for (const f of ["scripts/nas/run-vault.sh", "scripts/nas/run-base-vault.sh"]) {
      const sh = readFileSync(f, "utf8");
      expect(sh).toContain(`echo '${ledgerLine(LEDGER_SEED).trim()}' >> "$LEDGER"`);
      expect(ledgerLine(LEDGER_SEED)).toContain(sh.match(/grep -qF '([^']+)' "\$LEDGER"/)![1]);
    }
    const bar = ledgerLine({ kind: "bar", population: "e3:base", date: "d", commit: "c", report: "scripts/output/bar-e3-base-d.md" });
    expect(bar).toContain(readFileSync("scripts/nas/run-base-vault.sh", "utf8").match(/grep -F '([^']+)' "\$LEDGER"/)![1]);
    expect(bar).toContain('"report":"scripts/output/bar-e3-base-d.md"');
  });

  it("appends without rewriting, creating the folder", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ledger-23x-")), "vault", "ledger.jsonl");
    appendLedger(ledgerLine(LEDGER_SEED), path);
    appendLedger(ledgerLine({ kind: "vault", id: "E3-0", date: "2026-12-20", commit: "y" }), path);
    expect(readLedger(path).map((e) => (e.kind === "vault" ? e.id : e.population))).toEqual(["E3-5", "E3-0"]);
  });
});
