import { describe, expect, it } from "vitest";
import { planPull } from "./pull-plan";

describe("planPull", () => {
  it("applies the checkout's newer migrations after the load", () => {
    expect(planPull(["001", "002", "003"], ["001", "002"])).toEqual({
      applied: ["001", "002"],
      pending: ["003"],
      outOfOrder: [],
      unknown: [],
    });
  });

  it("keeps lower-numbered migrations production lacks out of the reset", () => {
    // 2026-12-04: production went from 052 to 058 without the segment branch's
    // 053-056. 055 drops a table the dump still has, so it must run after it.
    const plan = planPull(
      ["052", "053", "055", "057", "058", "059"],
      ["052", "057", "058"],
    );
    expect(plan.applied).toEqual(["052", "057", "058"]);
    expect(plan.pending).toEqual(["053", "055", "059"]);
    expect(plan.outOfOrder).toEqual(["053", "055"]);
  });

  it("reports every production migration without a file here", () => {
    // 057 is missing even though the newest version, 058, is present.
    expect(planPull(["052", "058"], ["052", "057", "058"]).unknown).toEqual([
      "057",
    ]);
  });
});
