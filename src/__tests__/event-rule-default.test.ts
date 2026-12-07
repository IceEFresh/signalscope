/**
 * 23p2 (Chris, 2026-12-07): exit B's default macro event rule is v1 again, the P3-0j tiers (bar stop at
 * ≥ 2R, breakeven at ≥ 1 ATR14), as E10 ran it as (a). The 23p rule (be1atr) becomes an E10 alternative.
 * F1 / F2 pin v1 explicitly and are unchanged.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_EVENT_RULE } from "@/lib/eval/stp-sim";
import { fwdSimOptions } from "@/lib/eval/forward-sim";
import { exitBCases } from "./fixtures/e11/exitb-cases";

type Case = { i: number; dir: number; ex: string[] | null } & Record<string, unknown>;
const cases = (): Case[] => JSON.parse(exitBCases());
const withoutEx = ({ ex, ...rest }: Case) => {
  void ex;
  return rest;
};

describe("23p2: exit B's default event rule is v1", () => {
  it("the default is v1", () => {
    expect(DEFAULT_EVENT_RULE).toBe("v1");
  });

  it("the default equals an explicit v1 trade for trade on the exit-B fixture (106 entries, long and short)", () => {
    const all = cases();
    const dflt = all.filter((c) => JSON.stringify(c.ex) === JSON.stringify(["eventBefore"]));
    const v1 = all.filter((c) => JSON.stringify(c.ex) === JSON.stringify(["eventBefore", "eventRule"]));
    expect(dflt).toHaveLength(106);
    expect(dflt.map(withoutEx)).toEqual(v1.map(withoutEx));
    expect(dflt.some((c) => (c.eventTiers as string[]).includes("event_bar"))).toBe(true); // the 2R bar stop is live
  });

  it("against the 23p default (be1atr, main @ ae44111), only default-rule exits change; v1, no-extras and earnings cases are byte-identical", () => {
    const before: Case[] = JSON.parse(readFileSync(join(__dirname, "fixtures/e11/exitb-23p-be1atr.json"), "utf8"));
    const now = cases();
    expect(now).toHaveLength(before.length);
    const changed = now.filter((c, k) => JSON.stringify(c) !== JSON.stringify(before[k]));
    expect(changed.length).toBeGreaterThan(0);
    for (const c of changed) expect(c.ex).toEqual(["eventBefore"]);
    // the explicit v1 cases are what F1 / F2 run: unchanged
    const v1 = (xs: Case[]) => xs.filter((c) => JSON.stringify(c.ex) === JSON.stringify(["eventBefore", "eventRule"]));
    expect(JSON.stringify(v1(now))).toBe(JSON.stringify(v1(before)));
  });

  it("F1 / F2 still pin v1 on their trades and controls", () => {
    for (const p of ["fwd_all", "fwd_butn_long"] as const) {
      const o = fwdSimOptions(p);
      expect(o.exit!({} as never)).toEqual({ eventRule: "v1" });
      expect(o.controlExit).toEqual({ eventRule: "v1" });
    }
  });
});
