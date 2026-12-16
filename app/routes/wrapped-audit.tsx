/**
 * /wrapped-audit — admin only (every server function calls assertAdmin()).
 * Generate, regenerate and publish a year's SF2G Wrapped, and audit every
 * rider's deck before publishing (docs/wrapped/PLAN.md Phase 3).
 */
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  myWrappedNotesQueryOptions,
  myWrappedPhotosQueryOptions,
  wrappedAuditQueryOptions,
  wrappedForRiderQueryOptions,
  wrappedVotesQueryOptions,
  wrappedYearsQueryOptions,
} from "../queries/wrapped";
import { currentUserQueryOptions } from "../queries/user";
import {
  WRAPPED_FLAGS,
  type VoteChoice,
  type WrappedAuditRow,
  type WrappedFlag,
} from "../lib/wrapped";
import { archetypeTitle } from "../lib/wrapped-copy";
import { openWrapped, WrappedDialog } from "../components/wrapped/WrappedModal";
import { WrappedDeck } from "../components/wrapped/WrappedDeck";
import { WrappedYearsTable } from "../components/wrapped/WrappedYearsTable";

export const Route = createFileRoute("/wrapped-audit")({
  component: WrappedAuditPage,
  head: () => ({
    meta: [
      { title: "Wrapped audit — SF2G" },
      { name: "robots", content: "noindex" },
    ],
  }),
});

type SortKey = "rides" | "name" | "flags" | "archetype";

export function sortAuditRows(
  rows: WrappedAuditRow[],
  key: SortKey,
): WrappedAuditRow[] {
  const out = [...rows];
  switch (key) {
    case "name":
      return out.sort((a, b) => a.name.localeCompare(b.name));
    case "flags":
      return out.sort(
        (a, b) =>
          b.flags.length - a.flags.length || a.name.localeCompare(b.name),
      );
    case "archetype":
      return out.sort((a, b) =>
        (a.archetype ?? "").localeCompare(b.archetype ?? ""),
      );
    default:
      return out.sort((a, b) => (b.rides ?? -1) - (a.rides ?? -1));
  }
}

function WrappedAuditPage() {
  const qc = useQueryClient();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [cutoff, setCutoff] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [flag, setFlag] = useState<WrappedFlag | "errors" | "">("");
  const [sort, setSort] = useState<SortKey>("rides");
  const [viewing, setViewing] = useState<string | null>(null);

  // Refreshes every minute while the cron is still building a year.
  const years = useQuery({
    ...wrappedYearsQueryOptions(),
    refetchInterval: (q) =>
      q.state.data?.some((y) => (y.stale ?? 0) > 0) ? 60_000 : false,
  });
  const audit = useQuery(wrappedAuditQueryOptions(year));
  const yearRow = years.data?.find((y) => y.year === year) ?? null;

  const rows = useMemo(() => {
    let r = audit.data ?? [];
    if (flag === "errors") r = r.filter((x) => x.error);
    else if (flag) r = r.filter((x) => x.flags.includes(flag));
    return sortAuditRows(r, sort);
  }, [audit.data, flag, sort]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["wrappedYears"] });
    qc.invalidateQueries({ queryKey: ["wrappedAudit", year] });
    qc.invalidateQueries({ queryKey: ["wrappedForRider", year] });
  };

  const release = async (row: WrappedAuditRow, released: boolean) => {
    if (
      released &&
      !window.confirm(
        `Publish ${row.name}'s ${year} Wrapped to them now? It opens for them on their next visit.`,
      )
    )
      return;
    setBusy(`release:${row.user_id}`);
    setMessage(null);
    try {
      const { releaseWrapped } = await import("../server/wrapped");
      const { ok } = await releaseWrapped({
        data: { year, userId: row.user_id, released },
      });
      setMessage(
        ok
          ? released
            ? `Published to ${row.name}.`
            : `Hidden from ${row.name} again.`
          : `${row.name} has no generated Wrapped.`,
      );
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const generate = async (regenerate: boolean) => {
    if (
      regenerate &&
      !window.confirm(`Recompute every rider's ${year} Wrapped?`)
    )
      return;
    setBusy(regenerate ? "regenerate" : "generate");
    setMessage(null);
    try {
      const { generateWrapped } = await import("../server/wrapped");
      let { remaining } = await generateWrapped({
        data: { year, cutoff: cutoff || undefined, regenerate },
      });
      let batches = 1;
      while (remaining > 0 && batches < 100) {
        setMessage(`${remaining} riders left…`);
        ({ remaining } = await generateWrapped({ data: { year } }));
        batches++;
      }
      setMessage(
        remaining === 0
          ? "Generated every rider."
          : `${remaining} riders still stale.`,
      );
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const publish = async (published: boolean) => {
    if (
      published &&
      !window.confirm(
        `Publish ${year}? Every rider sees it on /wrapped, and it pops up once for them until 15 January.`,
      )
    ) {
      return;
    }
    setBusy("publish");
    try {
      const { publishWrapped } = await import("../server/wrapped");
      await publishWrapped({ data: { year, published } });
      setMessage(published ? "Published." : "Unpublished.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const refreshStrava = async () => {
    if (
      !window.confirm(
        `Re-fetch every rider's rides from 1 January ${year} to today from Strava, and the missing Mussel Rock times for those years? It fills photo counts (ride photos on the slides), Strava's solo count, kudos and power-meter flags for ${year} and every later year. The sync queue works through it within Strava's rate limits, newest rides first; going back many years takes a few days. Regenerate each year afterwards.`,
      )
    )
      return;
    setBusy("strava");
    try {
      const { refreshWrappedStrava } = await import("../server/wrapped");
      const r = await refreshWrappedStrava({ data: { year } });
      setMessage(
        `Queued ${r.backfill} history re-fetches and ${r.segment_efforts} segment fetches.`,
      );
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const viewingIndex = rows.findIndex((r) => r.user_id === viewing);
  const viewingRow = viewingIndex >= 0 ? rows[viewingIndex] : null;

  return (
    <div
      className="container"
      style={{ padding: "var(--space-5) var(--space-4)" }}
    >
      <h1>SF2G Wrapped audit</h1>
      {audit.error && (
        <p role="alert" style={{ color: "var(--color-error)" }}>
          {audit.error instanceof Error ? audit.error.message : "Not allowed."}
        </p>
      )}

      {years.data && years.data.length > 0 && (
        <WrappedYearsTable
          years={years.data}
          now={new Date()}
          selected={year}
          onSelect={(y) => {
            setYear(y);
            setFlag("");
            setViewing(null);
          }}
        />
      )}

      <section
        style={{
          display: "flex",
          gap: 12,
          flexWrap: "wrap",
          alignItems: "end",
          margin: "16px 0",
        }}
      >
        <label>
          Year{" "}
          <input
            type="number"
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
            style={{ width: 90 }}
          />
        </label>
        <label>
          Cutoff{" "}
          <input
            type="date"
            value={cutoff}
            placeholder={`${year}-11-30`}
            onChange={(e) => setCutoff(e.target.value)}
          />
        </label>
        <button
          className="btn btn--primary btn--sm"
          disabled={!!busy}
          onClick={() => generate(false)}
        >
          {busy === "generate" ? "Generating…" : "Generate Wrapped"}
        </button>
        <button
          className="btn btn--ghost btn--sm"
          disabled={!!busy}
          onClick={() => generate(true)}
        >
          {busy === "regenerate" ? "Regenerating…" : "Regenerate everyone"}
        </button>
        <button
          className="btn btn--ghost btn--sm"
          disabled={!!busy || !yearRow}
          onClick={() => publish(!yearRow?.published_at)}
        >
          {yearRow?.published_at ? "Unpublish" : "Publish"}
        </button>
        <button
          className="btn btn--ghost btn--sm"
          disabled={!!busy || !yearRow}
          title="Your own deck in the real rider modal, with photos and sharing. Records no dismissal."
          onClick={() => openWrapped(year, { preview: true })}
        >
          Preview as me
        </button>
        <button
          className="btn btn--ghost btn--sm"
          disabled={!!busy}
          title="Queue Strava re-fetches: solo counts, kudos, photo counts and Mussel Rock efforts"
          onClick={refreshStrava}
        >
          {busy === "strava" ? "Queuing…" : "Refresh Strava data"}
        </button>
      </section>
      <p>
        {yearRow
          ? `Cutoff ${yearRow.cutoff} · generation ${yearRow.generation} · ${
              yearRow.published_at
                ? `published ${yearRow.published_at.slice(0, 10)}`
                : "not published"
            }${yearRow.hold ? " · on hold (the cron will not publish)" : ""}`
          : "Not generated yet."}
        {message && (
          <>
            {" "}
            · <b>{message}</b>
          </>
        )}
      </p>

      <section
        style={{ display: "flex", gap: 12, margin: "12px 0", flexWrap: "wrap" }}
      >
        <label>
          Flag{" "}
          <select
            value={flag}
            onChange={(e) =>
              setFlag(e.target.value as WrappedFlag | "errors" | "")
            }
          >
            <option value="">All riders ({audit.data?.length ?? 0})</option>
            <option value="errors">Generation errors</option>
            {WRAPPED_FLAGS.map((f) => (
              <option key={f} value={f}>
                {f} (
                {audit.data?.filter((r) => r.flags.includes(f)).length ?? 0})
              </option>
            ))}
          </select>
        </label>
        <label>
          Sort{" "}
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
          >
            <option value="rides">Most rides</option>
            <option value="name">Name</option>
            <option value="flags">Most flags</option>
            <option value="archetype">Archetype</option>
          </select>
        </label>
      </section>

      <div style={{ overflowX: "auto" }}>
        <table className="data-table" style={{ width: "100%" }}>
          <thead>
            <tr>
              <th>Rider</th>
              <th>Rides</th>
              <th>Archetype</th>
              <th>Slides</th>
              <th>Flags</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.user_id}>
                <td>{r.name}</td>
                <td>{r.rides ?? "–"}</td>
                <td>
                  {r.archetype
                    ? archetypeTitle(r.archetype, null).replace("SF2G ", "")
                    : "–"}
                </td>
                <td>{r.slides_present.length}</td>
                <td style={{ fontSize: 12 }}>{r.flags.join(", ")}</td>
                <td style={{ fontSize: 12 }}>
                  {r.error ? `error: ${r.error}` : r.stale ? "stale" : "ok"}
                  {r.released ? " · published to rider" : ""}
                  {r.dismissed ? " · seen" : ""}
                </td>
                <td style={{ whiteSpace: "nowrap" }}>
                  {!yearRow?.published_at && (
                    <button
                      className="btn btn--ghost btn--sm"
                      disabled={!r.rides || !!busy}
                      onClick={() => release(r, !r.released)}
                      title={
                        r.released
                          ? "Hide this rider's Wrapped again"
                          : "Publish this rider's Wrapped to them alone"
                      }
                    >
                      {r.released ? "Unpublish" : "Publish to rider"}
                    </button>
                  )}
                  <button
                    className="btn btn--ghost btn--sm"
                    disabled={!!r.error && !r.rides}
                    onClick={() => setViewing(r.user_id)}
                  >
                    View
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {viewingRow && (
        <AuditViewer
          year={year}
          row={viewingRow}
          onClose={() => setViewing(null)}
          onPrev={
            viewingIndex > 0
              ? () => setViewing(rows[viewingIndex - 1].user_id)
              : undefined
          }
          onNext={
            viewingIndex < rows.length - 1
              ? () => setViewing(rows[viewingIndex + 1].user_id)
              : undefined
          }
        />
      )}
    </div>
  );
}

/**
 * Read-only modal: no dismissal, no analytics, plain names. Photos only on
 * the admin's own deck (they are fetched with the session rider's token).
 */
function AuditViewer({
  year,
  row,
  onClose,
  onPrev,
  onNext,
}: {
  year: number;
  row: WrappedAuditRow;
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const { data, isLoading } = useQuery(
    wrappedForRiderQueryOptions(year, row.user_id),
  );
  const { data: me } = useQuery(currentUserQueryOptions());
  const { data: votes } = useQuery(wrappedVotesQueryOptions(year));
  const own = !!me && me.id === row.user_id;
  const { data: photoList } = useQuery({
    ...myWrappedPhotosQueryOptions(year, true),
    enabled: own,
  });
  const photos = useMemo(
    () =>
      own
        ? new Map((photoList ?? []).map((p) => [p.strava_activity_id, p.urls]))
        : undefined,
    [own, photoList],
  );
  // Ride descriptions come from Strava with the viewer's own token, so only
  // the admin's own deck has them here (as in "Preview as me").
  const { data: noteList } = useQuery({
    ...myWrappedNotesQueryOptions(year, true),
    enabled: own && !!data?.memorable,
  });
  const notes = useMemo(
    () =>
      own
        ? new Map(
            (noteList ?? []).map((n) => [n.strava_activity_id, n.description]),
          )
        : undefined,
    [own, noteList],
  );
  const qc = useQueryClient();
  const castVote = useMutation({
    mutationFn: async (choice: VoteChoice) => {
      const { castWrappedVote } = await import("../server/wrapped");
      return castWrappedVote({ data: { year, choice } });
    },
    onSuccess: (results) =>
      qc.setQueryData(wrappedVotesQueryOptions(year).queryKey, results),
  });
  return (
    <WrappedDialog
      open
      onClose={onClose}
      label={`Audit: ${row.name}'s ${year} Wrapped`}
    >
      <div className="wr-audit-banner">
        <button
          type="button"
          onClick={onPrev}
          disabled={!onPrev}
          aria-label="Previous rider"
        >
          ‹
        </button>
        Auditing {row.name}
        <button
          type="button"
          onClick={onNext}
          disabled={!onNext}
          aria-label="Next rider"
        >
          ›
        </button>
      </div>
      {data ? (
        <WrappedDeck
          data={data}
          links={false}
          photos={photos}
          notes={notes}
          vote={
            own
              ? {
                  results: votes,
                  onVote: (c) => castVote.mutate(c),
                  busy: castVote.isPending,
                }
              : { results: votes }
          }
        />
      ) : (
        <div className="wr-loading">
          {isLoading ? "Loading…" : "No snapshot."}
        </div>
      )}
    </WrappedDialog>
  );
}
