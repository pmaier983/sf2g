/**
 * /wrapped — every year's SF2G Wrapped for the signed-in rider.
 *
 * A new year launches on 16 December (migration 068); past years back to
 * 2008 are generated in the background by the 5-minute cron. One request
 * (wrapped_status) for the list; each deck loads when its card is opened.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { currentUserQueryOptions } from "../queries/user";
import { WrappedYears } from "../components/wrapped/WrappedYears";
import "../styles/wrapped.css";

export const Route = createFileRoute("/wrapped")({
  component: WrappedPage,
  head: () => ({
    meta: [
      { title: "SF2G Wrapped" },
      {
        name: "description",
        content:
          "Your year of SF2G, every year: rides, crews, podiums and the rides people still talk about. A new Wrapped arrives every 16 December.",
      },
    ],
  }),
});

function WrappedPage() {
  // Session-dependent: render after hydration, like the Wrapped modal.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const { data: user, isLoading } = useQuery({
    ...currentUserQueryOptions(),
    enabled: mounted,
  });
  return (
    <div className="container wrapped-years">
      <header className="wrapped-years__header">
        <h1>
          <span aria-hidden="true">🎁</span> SF2G Wrapped
        </h1>
        <p>Your year of SF2G, every year. A new one arrives on 16 December.</p>
      </header>
      {mounted && !isLoading && <WrappedYears signedIn={!!user} />}
    </div>
  );
}
