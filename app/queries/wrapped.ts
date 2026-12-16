/**
 * TanStack Query options for SF2G Wrapped (app/server/wrapped.ts).
 */
import { queryOptions } from "@tanstack/react-query";
import {
  fetchMyWrapped,
  fetchMyWrappedStatus,
  fetchWrappedAudit,
  fetchWrappedForRider,
  fetchWrappedYears,
} from "../server/wrapped";

/** ['wrappedStatus'] — the session rider's published years. */
export function myWrappedStatusQueryOptions() {
  return queryOptions({
    queryKey: ["wrappedStatus"] as const,
    queryFn: () => fetchMyWrappedStatus(),
    staleTime: 600_000,
  });
}

/**
 * ['wrapped', year] — the session rider's snapshot. Immutable once generated.
 * `preview` (admins, /wrapped-audit "Preview as me") also reads an unpublished
 * year; it has its own key and is refetched each time, since regenerating
 * changes it.
 */
export function myWrappedQueryOptions(year: number, preview = false) {
  return queryOptions({
    queryKey: preview
      ? (["wrapped", year, "preview"] as const)
      : (["wrapped", year] as const),
    queryFn: () => fetchMyWrapped({ data: { year, preview } }),
    staleTime: preview ? 0 : Infinity,
    gcTime: 3_600_000,
  });
}

export function wrappedYearsQueryOptions() {
  return queryOptions({
    queryKey: ["wrappedYears"] as const,
    queryFn: () => fetchWrappedYears(),
    staleTime: 0,
  });
}

export function wrappedAuditQueryOptions(year: number) {
  return queryOptions({
    queryKey: ["wrappedAudit", year] as const,
    queryFn: () => fetchWrappedAudit({ data: { year } }),
    staleTime: 0,
  });
}

export function wrappedForRiderQueryOptions(year: number, userId: string) {
  return queryOptions({
    queryKey: ["wrappedForRider", year, userId] as const,
    queryFn: () => fetchWrappedForRider({ data: { year, userId } }),
    staleTime: 60_000,
  });
}

/** ['wrappedNotes', year] — Strava descriptions of the memorable rides; never stored. */
export function myWrappedNotesQueryOptions(year: number, preview = false) {
  return queryOptions({
    queryKey: preview
      ? (["wrappedNotes", year, "preview"] as const)
      : (["wrappedNotes", year] as const),
    queryFn: async () => {
      const { fetchMyWrappedRideNotes } = await import("../server/wrapped");
      return fetchMyWrappedRideNotes({ data: { year, preview } });
    },
    staleTime: Infinity,
    gcTime: 3_600_000,
    retry: false,
  });
}

/** ['wrappedPhotos', year] — Strava photo URLs for the session rider; never stored server-side. */
export function myWrappedPhotosQueryOptions(year: number, preview = false) {
  return queryOptions({
    queryKey: preview
      ? (["wrappedPhotos", year, "preview"] as const)
      : (["wrappedPhotos", year] as const),
    queryFn: async () => {
      const { fetchMyWrappedPhotos } = await import("../server/wrapped");
      return fetchMyWrappedPhotos({ data: { year, preview } });
    },
    staleTime: Infinity,
    gcTime: 3_600_000,
    retry: false,
  });
}

/** ['wrappedVotes', year] — the "more or less next year?" split. */
export function wrappedVotesQueryOptions(year: number) {
  return queryOptions({
    queryKey: ["wrappedVotes", year] as const,
    queryFn: async () => {
      const { fetchWrappedVotes } = await import("../server/wrapped");
      return fetchWrappedVotes({ data: { year } });
    },
    staleTime: 30_000,
  });
}
