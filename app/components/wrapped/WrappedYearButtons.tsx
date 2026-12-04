/**
 * "2026 Wrapped" buttons for the rider's OWN profile: one per published year.
 * Reopening never changes the dismissal.
 */
import { useQuery } from "@tanstack/react-query";
import { myWrappedStatusQueryOptions } from "../../queries/wrapped";
import { openWrapped } from "./WrappedModal";

export function WrappedYearButtons() {
  const { data } = useQuery(myWrappedStatusQueryOptions());
  if (!data || data.length === 0) return null;
  return (
    <div className="wrapped-year-buttons">
      {data.map((s) => (
        <button
          key={s.year}
          type="button"
          className="wrapped-year-button"
          onClick={() => openWrapped(s.year)}
        >
          {s.year} Wrapped
        </button>
      ))}
    </div>
  );
}
