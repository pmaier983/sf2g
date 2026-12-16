/**
 * Wrapped on the rider's OWN profile: the newest published year, and a link
 * to /wrapped when there are more. Reopening never changes the dismissal.
 */
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { myWrappedStatusQueryOptions } from "../../queries/wrapped";
import { openWrapped } from "./WrappedModal";

export function WrappedYearButtons() {
  const { data } = useQuery(myWrappedStatusQueryOptions());
  if (!data || data.length === 0) return null;
  const newest = Math.max(...data.map((s) => s.year));
  return (
    <div className="wrapped-year-buttons">
      <button
        type="button"
        className="wrapped-year-button"
        onClick={() => openWrapped(newest)}
      >
        {newest} Wrapped
      </button>
      {data.length > 1 && (
        <Link to="/wrapped" className="wrapped-year-link">
          All {data.length} years →
        </Link>
      )}
    </div>
  );
}
