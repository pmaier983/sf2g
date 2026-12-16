/**
 * /wrapped-audit's "All years" table: one row per year with its status,
 * a published / not-published filter, and a row button that picks the year.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { WrappedYear } from "../../../lib/wrapped";
import { WrappedYearsTable } from "../WrappedYearsTable";

afterEach(cleanup);

const row = (year: number, o: Partial<WrappedYear> = {}): WrappedYear => ({
  year,
  cutoff: `${year}-12-31`,
  generation: 1,
  published_at: null,
  hold: false,
  decks: 10,
  errors: 0,
  released: 0,
  stale: 0,
  ...o,
});
const years = [
  row(2026, { cutoff: "2026-11-30", hold: true, decks: 47, released: 3 }),
  row(2025, { published_at: "2026-12-16T18:15:00Z", decks: 41 }),
  row(2024, { stale: 20, decks: 15 }),
  row(2023, { errors: 2 }),
];
const now = new Date("2026-12-16T19:00:00Z");

function rowsShown() {
  return screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => within(r).getAllByRole("cell")[0].textContent);
}

describe("WrappedYearsTable", () => {
  it("lists every year with its status and counts", () => {
    render(
      <WrappedYearsTable
        years={years}
        now={now}
        selected={2026}
        onSelect={vi.fn()}
      />,
    );
    expect(rowsShown()).toEqual(["2026", "2025", "2024", "2023"]);
    expect(screen.getByText("On hold: publish by hand")).toBeTruthy();
    expect(screen.getByText("Published 2026-12-16")).toBeTruthy();
    expect(screen.getByText("Building: 20 riders left")).toBeTruthy();
    expect(screen.getByText("1 of 4 published")).toBeTruthy();
  });

  it("filters to published or not-published years", () => {
    render(
      <WrappedYearsTable
        years={years}
        now={now}
        selected={2026}
        onSelect={vi.fn()}
      />,
    );
    const filter = screen.getByLabelText("Show");
    fireEvent.change(filter, { target: { value: "published" } });
    expect(rowsShown()).toEqual(["2025"]);
    fireEvent.change(filter, { target: { value: "unpublished" } });
    expect(rowsShown()).toEqual(["2026", "2024", "2023"]);
    fireEvent.change(filter, { target: { value: "errors" } });
    expect(rowsShown()).toEqual(["2023"]);
  });

  it("picks a year to audit", () => {
    const onSelect = vi.fn();
    render(
      <WrappedYearsTable
        years={years}
        now={now}
        selected={2026}
        onSelect={onSelect}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Audit 2025" }));
    expect(onSelect).toHaveBeenCalledWith(2025);
    expect(
      screen
        .getByRole("button", { name: "Audit 2026" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });
});
