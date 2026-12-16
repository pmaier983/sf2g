/**
 * /wrapped-audit: every Wrapped year at a glance (wrapped_years_overview,
 * migration 069), with a filter, so past years can be checked as the cron
 * builds and publishes them. "Audit" picks the year for the rider table.
 */
import { useState } from "react";
import { wrappedYearStatus, type WrappedYear } from "../../lib/wrapped";

type Filter = "all" | "published" | "unpublished" | "errors";

const STATUS_COLOR: Record<string, string> = {
  published: "var(--color-success, #3fb950)",
  building: "var(--color-warning, #d29922)",
  ready: "var(--color-warning, #d29922)",
  waiting: "var(--color-text-secondary, inherit)",
  held: "var(--color-text-secondary, inherit)",
  empty: "var(--color-error, #f85149)",
};

export function WrappedYearsTable({
  years,
  now,
  selected,
  onSelect,
}: {
  years: WrappedYear[];
  now: Date;
  selected: number;
  onSelect: (year: number) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const published = years.filter((y) => y.published_at).length;
  const shown = years.filter((y) =>
    filter === "published"
      ? !!y.published_at
      : filter === "unpublished"
        ? !y.published_at
        : filter === "errors"
          ? (y.errors ?? 0) > 0
          : true,
  );
  return (
    <section style={{ margin: "16px 0" }}>
      <div
        style={{
          display: "flex",
          gap: 12,
          alignItems: "center",
          flexWrap: "wrap",
          marginBottom: 8,
        }}
      >
        <h2 style={{ margin: 0, fontSize: 18 }}>All years</h2>
        <span>
          {published} of {years.length} published
        </span>
        <label>
          Show{" "}
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as Filter)}
          >
            <option value="all">All years</option>
            <option value="published">Published</option>
            <option value="unpublished">Not published</option>
            <option value="errors">With errors</option>
          </select>
        </label>
      </div>
      <div style={{ overflowX: "auto", maxHeight: 360, overflowY: "auto" }}>
        <table className="data-table" style={{ width: "100%" }}>
          <thead>
            <tr>
              <th>Year</th>
              <th>Status</th>
              <th>Decks</th>
              <th>Errors</th>
              <th>Published to one rider</th>
              <th>Cutoff</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((y) => {
              const status = wrappedYearStatus(y, now);
              return (
                <tr key={y.year}>
                  <td>
                    <b>{y.year}</b>
                  </td>
                  <td style={{ color: STATUS_COLOR[status.kind] }}>
                    {status.label}
                  </td>
                  <td>{y.decks ?? 0}</td>
                  <td>{y.errors ?? 0}</td>
                  <td>{y.released ?? 0}</td>
                  <td>{y.cutoff}</td>
                  <td>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      aria-label={`Audit ${y.year}`}
                      aria-pressed={y.year === selected}
                      onClick={() => onSelect(y.year)}
                    >
                      {y.year === selected ? "Auditing" : "Audit"}
                    </button>
                  </td>
                </tr>
              );
            })}
            {shown.length === 0 && (
              <tr>
                <td colSpan={7}>No years match.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
