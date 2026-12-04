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

/** ['wrapped', year] — the session rider's snapshot. Immutable once generated. */
export function myWrappedQueryOptions(year: number) {
  return queryOptions({
    queryKey: ["wrapped", year] as const,
    queryFn: () => fetchMyWrapped({ data: { year } }),
    staleTime: Infinity,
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

/** ['wrappedPhotos', year] — Strava photo URLs for the session rider; never stored server-side. */
export function myWrappedPhotosQueryOptions(year: number) {
  return queryOptions({
    queryKey: ["wrappedPhotos", year] as const,
    queryFn: async () => {
      const { fetchMyWrappedPhotos } = await import("../server/wrapped");
      return fetchMyWrappedPhotos({ data: { year } });
    },
    staleTime: Infinity,
    gcTime: 3_600_000,
    retry: false,
  });
}
