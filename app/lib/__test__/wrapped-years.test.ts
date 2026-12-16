/**
 * The audit page's per-year status line (wrappedYearStatus).
 */
import { describe, expect, it } from "vitest";
import { wrappedYearStatus, type WrappedYear } from "../wrapped";

const y = (o: Partial<WrappedYear>): WrappedYear => ({
  year: 2025,
  cutoff: "2025-12-31",
  generation: 1,
  published_at: null,
  hold: false,
  decks: 41,
  errors: 0,
  released: 0,
  stale: 0,
  ...o,
});
const dec20 = new Date("2026-12-20T18:00:00Z");

describe("wrappedYearStatus", () => {
  it("a published year shows its LA publish date", () => {
    // 17 Dec 03:00 UTC is still the 16th in LA.
    expect(
      wrappedYearStatus(y({ published_at: "2026-12-17T03:00:00Z" }), dec20),
    ).toEqual({ kind: "published", label: "Published 2026-12-16" });
  });

  it("a year with stale riders is still building, even when held", () => {
    expect(wrappedYearStatus(y({ stale: 26, hold: true }), dec20)).toEqual({
      kind: "building",
      label: "Building: 26 riders left",
    });
    expect(wrappedYearStatus(y({ stale: 1 }), dec20).label).toBe(
      "Building: 1 rider left",
    );
  });

  it("a complete year is held, waiting for 16 December, or about to publish", () => {
    expect(wrappedYearStatus(y({ hold: true }), dec20)).toEqual({
      kind: "held",
      label: "On hold: publish by hand",
    });
    expect(
      wrappedYearStatus(
        y({ year: 2027, cutoff: "2027-11-30" }),
        new Date("2027-12-10T18:00:00Z"),
      ),
    ).toEqual({ kind: "waiting", label: "Publishes on 16 December" });
    expect(wrappedYearStatus(y({}), dec20)).toEqual({
      kind: "ready",
      label: "Publishes within 5 minutes",
    });
  });

  it("a year without decks says so", () => {
    expect(wrappedYearStatus(y({ decks: 0 }), dec20)).toEqual({
      kind: "empty",
      label: "No decks yet",
    });
  });
});
