import { describe, it, expect } from "vitest";
import { DEFAULT_OUTPUT_ROOT, outputRoot, VAULT_ROOT, VAULT_TAIL_DAYS, vaultWindowArg, WARMUP_DAYS } from "@/lib/harvester/universe/backfill";

describe("23b vault window (--from / --to)", () => {
  const at = (d: string) => Date.parse(`${d}T12:00:00Z`) / 1000;

  it("no flags → null and the default root (the 5-year runs are unchanged)", () => {
    expect(vaultWindowArg(["--years", "5"])).toBeNull();
    expect(outputRoot(null)).toBe(DEFAULT_OUTPUT_ROOT);
    expect(DEFAULT_OUTPUT_ROOT).toBe("scripts/output");
  });

  it("the vault window: sessions from --from to --to inclusive, 300 warm-up days before, a 120-day exit tail after, its own root", () => {
    const w = vaultWindowArg(["--from", "2016-12-01", "--to", "2021-11-30"])!;
    expect(w).toMatchObject({ from: "2016-12-01", to: "2021-11-30", since: "2016-11-30", until: "2021-11-30", fetchFrom: "2016-02-05" });
    expect(w.period1).toBe(at("2016-12-01") - WARMUP_DAYS * 86_400);
    expect(w.period2).toBe(at("2021-11-30") + VAULT_TAIL_DAYS * 86_400);
    expect(outputRoot(w)).toBe(VAULT_ROOT);
    expect(VAULT_ROOT).toBe("scripts/output/vault");
    expect(vaultWindowArg(["--from", "2016-12-01", "--to", "2021-11-30"], 120)!.fetchFrom).toBe("2016-08-03");
  });

  it("--from and --to go together, as dates in order", () => {
    expect(() => vaultWindowArg(["--from", "2016-12-01"])).toThrow(/go together/);
    expect(() => vaultWindowArg(["--to", "2021-11-30"])).toThrow(/go together/);
    expect(() => vaultWindowArg(["--from", "2016-12", "--to", "2021-11-30"])).toThrow(/YYYY-MM-DD/);
    expect(() => vaultWindowArg(["--from", "2021-11-30", "--to", "2016-12-01"])).toThrow(/before/);
  });
});
