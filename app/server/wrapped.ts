/**
 * SF2G Wrapped server functions (docs/wrapped/PLAN.md §4, Phase 3).
 *
 * Thin createServerFn wrappers: the logic is in ./wrapped-impl.ts, loaded
 * only inside handlers so it never reaches the client bundle. Rider functions
 * take the rider id from the signed session, never from input. Admin
 * functions start with `await assertAdmin()`.
 */
import { createServerFn } from "@tanstack/react-start";
import { assertAdmin } from "../lib/admin";

const impl = () => import("./wrapped-impl");

function yearOf(input: unknown): number {
  const y = Number((input as { year?: unknown } | null)?.year);
  if (!Number.isInteger(y) || y < 2015 || y > 2100) {
    throw new Error("year must be an integer year");
  }
  return y;
}

/** Year plus `preview` (admin only: unpublished years, see wrapped-impl). */
function riderInput(input: unknown) {
  return {
    year: yearOf(input),
    preview: (input as { preview?: unknown } | null)?.preview === true,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// --- Rider (session-bound) ---------------------------------------------------

export const fetchMyWrappedStatus = createServerFn({ method: "GET" }).handler(
  async () => (await impl()).fetchMyWrappedStatusImpl(),
);

export const fetchMyWrapped = createServerFn({ method: "GET" })
  .inputValidator(riderInput)
  .handler(async ({ data }) => {
    if (data.preview) await assertAdmin();
    return (await impl()).fetchMyWrappedImpl(data);
  });

export const dismissWrapped = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => ({ year: yearOf(input) }))
  .handler(async ({ data }) => (await impl()).dismissWrappedImpl(data));

export const fetchMyWrappedPhotos = createServerFn({ method: "GET" })
  .inputValidator(riderInput)
  .handler(async ({ data }) => {
    if (data.preview) await assertAdmin();
    return (await impl()).fetchMyWrappedPhotosImpl(data);
  });

export const fetchMyWrappedRideNotes = createServerFn({ method: "GET" })
  .inputValidator(riderInput)
  .handler(async ({ data }) => {
    if (data.preview) await assertAdmin();
    return (await impl()).fetchMyWrappedRideNotesImpl(data);
  });

export const fetchWrappedPhotoBytes = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => {
    const id = Number(
      (input as { strava_activity_id?: unknown }).strava_activity_id,
    );
    if (!Number.isSafeInteger(id) || id <= 0)
      throw new Error("bad activity id");
    return { ...riderInput(input), strava_activity_id: id };
  })
  .handler(async ({ data }) => {
    if (data.preview) await assertAdmin();
    return (await impl()).fetchWrappedPhotoBytesImpl(data);
  });

export const fetchWrappedAvatarBytes = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => {
    const raw = (input as { urls?: unknown }).urls;
    const urls = (Array.isArray(raw) ? raw : [])
      .filter((u): u is string => typeof u === "string" && u.length < 1000)
      .slice(0, 50);
    return { ...riderInput(input), urls };
  })
  .handler(async ({ data }) => {
    if (data.preview) await assertAdmin();
    return (await impl()).fetchWrappedAvatarBytesImpl(data);
  });

export const fetchWrappedVotes = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => ({ year: yearOf(input) }))
  .handler(async ({ data }) => (await impl()).fetchWrappedVotesImpl(data));

export const castWrappedVote = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => ({
    year: yearOf(input),
    choice: (input as { choice?: unknown }).choice,
  }))
  .handler(async ({ data }) => {
    const m = await impl();
    return m.castWrappedVoteImpl({
      year: data.year,
      choice: m.parseVoteChoice(data),
    });
  });

// --- Admin -------------------------------------------------------------------

export const releaseWrapped = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => {
    const o = (input ?? {}) as { userId?: unknown; released?: unknown };
    if (typeof o.userId !== "string" || !UUID.test(o.userId))
      throw new Error("userId must be a UUID");
    return {
      year: yearOf(input),
      userId: o.userId,
      released: o.released === true,
    };
  })
  .handler(async ({ data }) => {
    await assertAdmin();
    return (await impl()).releaseWrappedImpl(data);
  });

export const generateWrapped = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => input)
  .handler(async ({ data }) => {
    await assertAdmin();
    const m = await impl();
    return m.generateWrappedImpl(m.validateGenerate(data));
  });

export const publishWrapped = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => ({
    year: yearOf(input),
    published: (input as { published?: unknown }).published === true,
  }))
  .handler(async ({ data }) => {
    await assertAdmin();
    return (await impl()).publishWrappedImpl(data);
  });

export const refreshWrappedStrava = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => ({ year: yearOf(input) }))
  .handler(async ({ data }) => {
    await assertAdmin();
    return (await impl()).refreshWrappedStravaImpl(data);
  });

export const fetchWrappedYears = createServerFn({ method: "GET" }).handler(
  async () => {
    await assertAdmin();
    return (await impl()).fetchWrappedYearsImpl();
  },
);

export const fetchWrappedAudit = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => ({ year: yearOf(input) }))
  .handler(async ({ data }) => {
    await assertAdmin();
    return (await impl()).fetchWrappedAuditImpl(data);
  });

export const fetchWrappedForRider = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => {
    const userId = String((input as { userId?: unknown }).userId ?? "");
    if (!UUID.test(userId)) throw new Error("userId must be a uuid");
    return { year: yearOf(input), userId };
  })
  .handler(async ({ data }) => {
    await assertAdmin();
    return (await impl()).fetchWrappedForRiderImpl(data);
  });
