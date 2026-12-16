/**
 * The /wrapped page body: every year's Wrapped the signed-in rider has, newest
 * first, as cards that open the deck (WrappedModal, mounted in __root.tsx).
 * Signed out: a Strava connect prompt. Opening never changes the dismissal.
 */
import { useQuery } from "@tanstack/react-query";
import { myWrappedStatusQueryOptions } from "../../queries/wrapped";
import { archetypeTitle } from "../../lib/wrapped-copy";
import { StravaLoginButton } from "../StravaLoginButton";
import { openWrapped } from "./WrappedModal";

export function WrappedYears({ signedIn }: { signedIn: boolean }) {
  const { data, isLoading } = useQuery({
    ...myWrappedStatusQueryOptions(),
    enabled: signedIn,
  });

  if (!signedIn) {
    return (
      <div className="wrapped-years__empty">
        <p>
          Connect Strava to see your SF2G Wrapped for every year you rode, back
          to 2008.
        </p>
        <StravaLoginButton large />
      </div>
    );
  }
  if (isLoading) return <div className="wrapped-years__grid" aria-busy />;
  const years = [...(data ?? [])].sort((a, b) => b.year - a.year);
  if (years.length === 0) {
    return (
      <div className="wrapped-years__empty">
        <p>
          No Wrapped yet. Your first one arrives on 16 December after a year
          with an SF2G.
        </p>
      </div>
    );
  }
  return (
    <ul className="wrapped-years__grid">
      {years.map((s) => (
        <li key={s.year}>
          <button
            type="button"
            className="wrapped-years__card"
            aria-label={`Open your ${s.year} Wrapped`}
            onClick={() => openWrapped(s.year)}
          >
            <span className="wrapped-years__year">{s.year}</span>
            {s.rides != null && (
              <span className="wrapped-years__rides">
                {s.rides} {s.rides === 1 ? "SF2G" : "SF2Gs"}
              </span>
            )}
            {s.archetype && (
              <span className="wrapped-years__title">
                {archetypeTitle(s.archetype, s.route ?? null)}
              </span>
            )}
            <span className="wrapped-years__open" aria-hidden="true">
              Open →
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
