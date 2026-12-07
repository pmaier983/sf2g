/**
 * SF2G Wrapped server logic (docs/wrapped/PLAN.md §4, Phase 3). The
 * createServerFn wrappers live in ./wrapped.ts and load this module only
 * inside their handlers, so none of it reaches the client bundle.
 *
 * Rider functions take the rider id from the signed session, never from
 * input; no session → null / empty. Admin functions start with
 * `await assertAdmin()`. Each function makes exactly one Supabase request
 * (one RPC in migration 058).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "../lib/supabase";
import { getSessionData } from "../lib/session";
import { todayInLA } from "../lib/dates";
import type { Database } from "../lib/database.generated";
import type {
  WrappedAuditRow,
  WrappedData,
  WrappedStatus,
  WrappedYear,
} from "../lib/wrapped";

type Db = SupabaseClient<Database>;

export interface WrappedDeps {
  db: () => Db;
  sessionUserId: () => Promise<string | null>;
}

export const defaultWrappedDeps: WrappedDeps = {
  db: () => createServiceClient(),
  sessionUserId: async () => (await getSessionData())?.userId ?? null,
};

export function parseYear(input: unknown): number {
  const y = Number((input as { year?: unknown } | null)?.year);
  if (!Number.isInteger(y) || y < 2015 || y > 2100) {
    throw new Error("year must be an integer year");
  }
  return y;
}

// ---------------------------------------------------------------------------
// Rider (session-bound)
// ---------------------------------------------------------------------------

export async function fetchMyWrappedStatusImpl(
  deps: WrappedDeps = defaultWrappedDeps,
): Promise<WrappedStatus[]> {
  const userId = await deps.sessionUserId();
  if (!userId) return [];
  const { data, error } = await deps
    .db()
    .rpc("wrapped_status", { p_user: userId });
  if (error) throw new Error(`wrapped_status: ${error.message}`);
  return (data ?? []).map((r) => ({
    year: r.year,
    published_at: r.published_at,
    dismissed: r.dismissed,
  }));
}

/**
 * `preview` (admin only: the wrapper in ./wrapped.ts calls assertAdmin()
 * first) also returns the session rider's snapshot for an unpublished year,
 * for "Preview as me" on /wrapped-audit. Still the session rider's own deck.
 */
export async function fetchMyWrappedImpl(
  input: { year: number; preview?: boolean },
  deps: WrappedDeps = defaultWrappedDeps,
): Promise<WrappedData | null> {
  const userId = await deps.sessionUserId();
  if (!userId) return null;
  const { data, error } = await deps.db().rpc("wrapped_for_rider", {
    p_user: userId,
    p_year: input.year,
    ...(input.preview ? { p_include_unpublished: true } : {}),
  });
  if (error) throw new Error(`wrapped_for_rider: ${error.message}`);
  return (data as unknown as WrappedData | null) ?? null;
}

export async function dismissWrappedImpl(
  input: { year: number },
  deps: WrappedDeps = defaultWrappedDeps,
): Promise<{ ok: boolean }> {
  const userId = await deps.sessionUserId();
  if (!userId) return { ok: false };
  const { data, error } = await deps.db().rpc("dismiss_wrapped", {
    p_user: userId,
    p_year: input.year,
  });
  if (error) throw new Error(`dismiss_wrapped: ${error.message}`);
  return { ok: data === true };
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export interface GenerateRequest {
  year: number;
  /** YYYY-MM-DD within `year`; omitted = keep the stored one (30 Nov for a new year). */
  cutoff?: string;
  /** Bump the generation so every rider is recomputed. */
  regenerate?: boolean;
}

export function validateGenerate(input: unknown): GenerateRequest {
  const year = parseYear(input);
  const o = (input ?? {}) as Record<string, unknown>;
  let cutoff: string | undefined;
  if (typeof o.cutoff === "string" && o.cutoff) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(o.cutoff) ||
      !o.cutoff.startsWith(`${year}-`)
    ) {
      throw new Error("cutoff must be YYYY-MM-DD inside the year");
    }
    cutoff = o.cutoff;
  }
  return { year, cutoff, regenerate: o.regenerate === true };
}

/** One batch; call again while `remaining > 0`. */
export async function generateWrappedImpl(
  req: GenerateRequest,
  deps: WrappedDeps = defaultWrappedDeps,
): Promise<{ remaining: number }> {
  const { data, error } = await deps.db().rpc("admin_generate_wrapped", {
    p_year: req.year,
    ...(req.cutoff ? { p_cutoff: req.cutoff } : {}),
    p_regenerate: req.regenerate === true,
    p_limit: 10,
  });
  if (error) throw new Error(`admin_generate_wrapped: ${error.message}`);
  return { remaining: data ?? 0 };
}

export async function publishWrappedImpl(
  input: { year: number; published: boolean },
  deps: WrappedDeps = defaultWrappedDeps,
): Promise<WrappedYear | null> {
  const { data, error } = await deps
    .db()
    .from("wrapped_years")
    .update({ published_at: input.published ? new Date().toISOString() : null })
    .eq("year", input.year)
    .select("*")
    .maybeSingle();
  if (error) throw new Error(`publish wrapped: ${error.message}`);
  return data;
}

export async function fetchWrappedYearsImpl(
  deps: WrappedDeps = defaultWrappedDeps,
): Promise<WrappedYear[]> {
  const { data, error } = await deps
    .db()
    .from("wrapped_years")
    .select("*")
    .order("year", { ascending: false });
  if (error) throw new Error(`wrapped_years: ${error.message}`);
  return data ?? [];
}

export async function fetchWrappedAuditImpl(
  input: { year: number },
  deps: WrappedDeps = defaultWrappedDeps,
): Promise<WrappedAuditRow[]> {
  const { data, error } = await deps
    .db()
    .rpc("wrapped_audit", { p_year: input.year });
  if (error) throw new Error(`wrapped_audit: ${error.message}`);
  return (data as unknown as WrappedAuditRow[]) ?? [];
}

export async function fetchWrappedForRiderImpl(
  input: { year: number; userId: string },
  deps: WrappedDeps = defaultWrappedDeps,
): Promise<WrappedData | null> {
  const { data, error } = await deps.db().rpc("wrapped_for_rider", {
    p_user: input.userId,
    p_year: input.year,
    p_include_unpublished: true,
  });
  if (error) throw new Error(`wrapped_for_rider: ${error.message}`);
  return (data as unknown as WrappedData | null) ?? null;
}

// ---------------------------------------------------------------------------
// Cron
// ---------------------------------------------------------------------------

/**
 * Called by the 1 December cron (create = true) and by every 5-minute tick in
 * December (LA), where it is one cheap RPC that returns 0 once the year is
 * generated. Publishes automatically once nothing is stale, unless held.
 */
export async function runWrappedTick(
  opts: { create: boolean; now?: Date },
  deps: Pick<WrappedDeps, "db"> = defaultWrappedDeps,
): Promise<number | null> {
  const today = todayInLA(opts.now ?? new Date());
  if (!opts.create && today.slice(5, 7) !== "12") return null;
  const year = Number(today.slice(0, 4));
  const { data, error } = await deps.db().rpc("wrapped_tick", {
    p_year: year,
    p_create: opts.create,
    p_limit: 10,
  });
  if (error) throw new Error(`wrapped_tick: ${error.message}`);
  return data ?? 0;
}

// ---------------------------------------------------------------------------
// Photos (Phase 6): fetched from Strava with the rider's own token when the
// modal opens; never stored. Any failure → no photos (slides keep gradients).
// ---------------------------------------------------------------------------

/** At most this many Strava calls per request (Worker limit: 50 subrequests). */
export const MAX_PHOTO_RIDES = 10;

export interface WrappedPhotos {
  strava_activity_id: number;
  urls: string[];
}

export interface PhotoDeps extends WrappedDeps {
  token: (userId: string) => Promise<string>;
  fetch: typeof fetch;
}

export const defaultPhotoDeps: PhotoDeps = {
  ...defaultWrappedDeps,
  token: async (userId) => {
    const { ensureValidToken } = await import("../lib/strava-oauth");
    return ensureValidToken(userId);
  },
  fetch: (...args) => fetch(...args),
};

/** Rides whose photos the deck can use: backgrounds first, then memorable. */
export function photoRideIds(data: WrappedData): number[] {
  const ids = [
    ...Object.values(data.backgrounds),
    ...(data.memorable?.rides ?? [])
      .filter((r) => (r.photo_count ?? 0) > 0)
      .map((r) => r.strava_activity_id),
  ].filter((x): x is number => typeof x === "number");
  return [...new Set(ids)].slice(0, MAX_PHOTO_RIDES);
}

interface StravaPhoto {
  urls?: Record<string, string>;
}

async function stravaPhotoUrls(
  deps: PhotoDeps,
  token: string,
  activityId: number,
): Promise<string[]> {
  const res = await deps.fetch(
    `https://www.strava.com/api/v3/activities/${activityId}/photos?size=1200&photo_sources=true`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) return [];
  const photos = (await res.json()) as StravaPhoto[];
  return (Array.isArray(photos) ? photos : [])
    .map((p) => p.urls?.["1200"] ?? Object.values(p.urls ?? {})[0])
    .filter(
      (u): u is string => typeof u === "string" && u.startsWith("https://"),
    );
}

export async function fetchMyWrappedPhotosImpl(
  input: { year: number; preview?: boolean },
  deps: PhotoDeps = defaultPhotoDeps,
): Promise<WrappedPhotos[]> {
  const data = await fetchMyWrappedImpl(input, deps);
  if (!data) return [];
  const userId = data.rider.user_id;
  const ids = photoRideIds(data);
  if (ids.length === 0) return [];
  let token: string;
  try {
    token = await deps.token(userId);
  } catch {
    return [];
  }
  const results = await Promise.all(
    ids.map(async (id) => {
      try {
        return {
          strava_activity_id: id,
          urls: await stravaPhotoUrls(deps, token, id),
        };
      } catch {
        return { strava_activity_id: id, urls: [] };
      }
    }),
  );
  return results.filter((r) => r.urls.length > 0);
}

/**
 * One photo as a data URL, for share images (Strava's photo host may not
 * send CORS headers, and a canvas cannot export a cross-origin image). The
 * URL is re-derived server-side for the session rider; the id must be one of
 * that rider's own photo rides.
 */
export async function fetchWrappedPhotoBytesImpl(
  input: { year: number; strava_activity_id: number; preview?: boolean },
  deps: PhotoDeps = defaultPhotoDeps,
): Promise<string | null> {
  const data = await fetchMyWrappedImpl(
    { year: input.year, preview: input.preview },
    deps,
  );
  if (!data || !photoRideIds(data).includes(input.strava_activity_id)) {
    return null;
  }
  try {
    const token = await deps.token(data.rider.user_id);
    const [url] = await stravaPhotoUrls(deps, token, input.strava_activity_id);
    if (!url) return null;
    const res = await deps.fetch(url);
    if (!res.ok) return null;
    const type = res.headers.get("content-type") ?? "image/jpeg";
    if (!type.startsWith("image/")) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > 4_000_000) return null;
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) {
      bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    }
    return `data:${type};base64,${btoa(bin)}`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Ride notes: the Strava description of each memorable ride, fetched live with
// the session rider's own token (descriptions are not synced). Never stored.
// Any failure → no notes; the slide shows the stored details only.
// ---------------------------------------------------------------------------

export const MAX_NOTE_CHARS = 280;

export interface WrappedRideNote {
  strava_activity_id: number;
  description: string;
}

/** Trim, collapse blank lines, cap the length on a word boundary. */
export function cleanDescription(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw
    .replace(/\s*\n\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return null;
  if (s.length <= MAX_NOTE_CHARS) return s;
  const cut = s.slice(0, MAX_NOTE_CHARS);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > MAX_NOTE_CHARS * 0.6 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}

export async function fetchMyWrappedRideNotesImpl(
  input: { year: number; preview?: boolean },
  deps: PhotoDeps = defaultPhotoDeps,
): Promise<WrappedRideNote[]> {
  const data = await fetchMyWrappedImpl(input, deps);
  const ids = (data?.memorable?.rides ?? [])
    .map((r) => r.strava_activity_id)
    .slice(0, 3);
  if (!data || ids.length === 0) return [];
  let token: string;
  try {
    token = await deps.token(data.rider.user_id);
  } catch {
    return [];
  }
  const notes = await Promise.all(
    ids.map(async (id) => {
      try {
        const res = await deps.fetch(
          `https://www.strava.com/api/v3/activities/${id}?include_all_efforts=false`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (!res.ok) return null;
        const body = (await res.json()) as { description?: unknown };
        const description = cleanDescription(body.description);
        return description ? { strava_activity_id: id, description } : null;
      } catch {
        return null;
      }
    }),
  );
  return notes.filter((n): n is WrappedRideNote => n !== null);
}
