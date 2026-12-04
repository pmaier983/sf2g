/**
 * SF2G Wrapped server functions (docs/wrapped/PLAN.md §4, Phase 3).
 *
 * Rider functions take the rider id from the signed session, never from
 * input; no session → null / empty. Admin functions start with
 * `await assertAdmin()`. Each function makes exactly one Supabase request
 * (one RPC in migration 053).
 */
import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "../lib/supabase";
import { assertAdmin } from "../lib/admin";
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

function parseYear(input: unknown): number {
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

export async function fetchMyWrappedImpl(
  input: { year: number },
  deps: WrappedDeps = defaultWrappedDeps,
): Promise<WrappedData | null> {
  const userId = await deps.sessionUserId();
  if (!userId) return null;
  const { data, error } = await deps.db().rpc("wrapped_for_rider", {
    p_user: userId,
    p_year: input.year,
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

export const fetchMyWrappedStatus = createServerFn({ method: "GET" }).handler(
  () => fetchMyWrappedStatusImpl(),
);

export const fetchMyWrapped = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => ({ year: parseYear(input) }))
  .handler(({ data }) => fetchMyWrappedImpl(data));

export const dismissWrapped = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => ({ year: parseYear(input) }))
  .handler(({ data }) => dismissWrappedImpl(data));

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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const generateWrapped = createServerFn({ method: "POST" })
  .inputValidator(validateGenerate)
  .handler(async ({ data }) => {
    await assertAdmin();
    return generateWrappedImpl(data);
  });

export const publishWrapped = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => ({
    year: parseYear(input),
    published: (input as { published?: unknown }).published === true,
  }))
  .handler(async ({ data }) => {
    await assertAdmin();
    return publishWrappedImpl(data);
  });

export const fetchWrappedYears = createServerFn({ method: "GET" }).handler(
  async () => {
    await assertAdmin();
    return fetchWrappedYearsImpl();
  },
);

export const fetchWrappedAudit = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => ({ year: parseYear(input) }))
  .handler(async ({ data }) => {
    await assertAdmin();
    return fetchWrappedAuditImpl(data);
  });

export const fetchWrappedForRider = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => {
    const userId = String((input as { userId?: unknown }).userId ?? "");
    if (!UUID.test(userId)) throw new Error("userId must be a uuid");
    return { year: parseYear(input), userId };
  })
  .handler(async ({ data }) => {
    await assertAdmin();
    return fetchWrappedForRiderImpl(data);
  });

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
