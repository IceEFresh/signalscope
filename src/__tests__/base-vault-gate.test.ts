import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { barArgs, barReportLines, barVerdict, runBar } from "@/lib/eval/bar";
import type { Scored } from "@/lib/eval/explore-e1";
import type { FunnelTrade } from "@/lib/eval/funnel-sim";
import type { MacroEvent } from "@/lib/harvester/macro-calendar";
import { parseCandidates, resolvePopulation, VAULT_TO } from "@/lib/eval/vault";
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
    writeFileSync(logPath, "| 33 | older |\n");
    const events = [{ date: "2030-01-01", event: "FOMC", outOfHours: false }] as unknown as MacroEvent[];
    const run = { argv: ["--bar", "e3:base"], root, logPath, events, commit: "abc", now: new Date("2026-12-14T12:00:00Z") };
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
  });
});
