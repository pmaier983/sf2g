/**
 * Wrapped server functions against the local database: publishing gates
 * what riders see, the audit sees everything, dismissal is per rider and
 * survives regeneration, and the API roles cannot reach the table.
 */
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOCAL_SUPABASE } from "../../../test/local-supabase";
import { RIDER } from "../../../test/characterize";
import { createServiceClient } from "../../../lib/supabase";
import {
  dismissWrappedImpl,
  fetchMyWrappedImpl,
  fetchMyWrappedStatusImpl,
  fetchWrappedAuditImpl,
  fetchWrappedForRiderImpl,
  generateWrappedImpl,
  publishWrappedImpl,
  runWrappedTick,
  type WrappedDeps,
} from "../../wrapped-impl";

const YEAR = 2026;
const anon = createClient(LOCAL_SUPABASE.url, LOCAL_SUPABASE.anonKey);
const service = createServiceClient();
const as = (userId: string | null): WrappedDeps => ({
  db: () => service,
  sessionUserId: async () => userId,
});
const admin = as(null);

async function cleanup() {
  await service.from("wrapped").delete().eq("year", YEAR);
  await service.from("wrapped_years").delete().eq("year", YEAR);
}

beforeAll(async () => {
  await cleanup();
  let remaining = 1;
  for (let i = 0; i < 10 && remaining > 0; i++) {
    ({ remaining } = await generateWrappedImpl({ year: YEAR }, admin));
  }
  expect(remaining).toBe(0);
});
afterAll(cleanup);

describe("before publishing", () => {
  it("riders see nothing", async () => {
    expect(await fetchMyWrappedStatusImpl(as(RIDER.ada))).toEqual([]);
    expect(await fetchMyWrappedImpl({ year: YEAR }, as(RIDER.ada))).toBeNull();
    expect(await dismissWrappedImpl({ year: YEAR }, as(RIDER.ada))).toEqual({
      ok: false,
    });
  });

  it("the audit sees every rider, with slides and flags", async () => {
    const rows = await fetchWrappedAuditImpl({ year: YEAR }, admin);
    const ids = rows.map((r) => r.user_id);
    expect(ids).toContain(RIDER.ada);
    expect(ids).not.toContain(RIDER.hal); // deauthorized
    expect(ids).not.toContain(RIDER.gus); // no rides
    const ada = rows.find((r) => r.user_id === RIDER.ada)!;
    expect(ada.slides_present[0]).toBe("intro");
    expect(ada.slides_present.at(-1)).toBe("summary");
    expect(ada.stale).toBe(false);
    expect(ada.error).toBeNull();
    const w = await fetchWrappedForRiderImpl(
      { year: YEAR, userId: RIDER.ada },
      admin,
    );
    expect(w?.rider.user_id).toBe(RIDER.ada);
  });
});

describe("after publishing", () => {
  beforeAll(async () => {
    await publishWrappedImpl({ year: YEAR, published: true }, admin);
  });

  it("each rider sees only their own wrapped", async () => {
    const status = await fetchMyWrappedStatusImpl(as(RIDER.ada));
    expect(status).toEqual([
      { year: YEAR, published_at: expect.any(String), dismissed: false },
    ]);
    const w = await fetchMyWrappedImpl({ year: YEAR }, as(RIDER.ada));
    expect(w?.rider.user_id).toBe(RIDER.ada);
    expect(await fetchMyWrappedImpl({ year: YEAR }, as(null))).toBeNull();
  });

  it("dismissal is per rider and survives regeneration", async () => {
    expect(await dismissWrappedImpl({ year: YEAR }, as(RIDER.ada))).toEqual({
      ok: true,
    });
    expect((await fetchMyWrappedStatusImpl(as(RIDER.ben)))[0].dismissed).toBe(
      false,
    );
    let remaining = (
      await generateWrappedImpl({ year: YEAR, regenerate: true }, admin)
    ).remaining;
    for (let i = 0; i < 10 && remaining > 0; i++) {
      ({ remaining } = await generateWrappedImpl({ year: YEAR }, admin));
    }
    expect((await fetchMyWrappedStatusImpl(as(RIDER.ada)))[0].dismissed).toBe(
      true,
    );
  });

  it("unpublishing hides it again", async () => {
    await publishWrappedImpl({ year: YEAR, published: false }, admin);
    expect(await fetchMyWrappedStatusImpl(as(RIDER.ben))).toEqual([]);
  });
});

describe("cron", () => {
  it("creates, generates and publishes unless held", async () => {
    await cleanup();
    const dec1 = new Date("2026-12-01T17:00:00Z");
    let left = await runWrappedTick({ create: true, now: dec1 }, admin);
    for (let i = 0; i < 10 && (left ?? 0) > 0; i++) {
      left = await runWrappedTick({ create: false, now: dec1 }, admin);
    }
    expect(left).toBe(0);
    const { data } = await service
      .from("wrapped_years")
      .select("cutoff, published_at")
      .eq("year", YEAR)
      .single();
    expect(data!.cutoff).toBe("2026-11-30");
    expect(data!.published_at).not.toBeNull();
  });

  it("does not publish a held year", async () => {
    await cleanup();
    await service
      .from("wrapped_years")
      .insert({ year: YEAR, cutoff: "2026-11-30", hold: true });
    const dec2 = new Date("2026-12-02T17:00:00Z");
    for (let i = 0; i < 10; i++) {
      if ((await runWrappedTick({ create: false, now: dec2 }, admin)) === 0)
        break;
    }
    const { data } = await service
      .from("wrapped_years")
      .select("published_at")
      .eq("year", YEAR)
      .single();
    expect(data!.published_at).toBeNull();
  });

  it("never publishes a year an admin started from the audit page", async () => {
    // Testing a deploy before launch: generate by hand, then the December
    // ticks must leave it unpublished until the admin clicks Publish.
    await cleanup();
    let { remaining } = await generateWrappedImpl({ year: YEAR }, admin);
    for (let i = 0; i < 10 && remaining > 0; i++) {
      ({ remaining } = await generateWrappedImpl({ year: YEAR }, admin));
    }
    const dec4 = new Date("2026-12-04T17:00:00Z");
    expect(await runWrappedTick({ create: false, now: dec4 }, admin)).toBe(0);
    // Even the 1 December cron leaves an existing held year alone.
    await runWrappedTick({ create: true, now: dec4 }, admin);
    const { data } = await service
      .from("wrapped_years")
      .select("published_at, hold")
      .eq("year", YEAR)
      .single();
    expect(data).toEqual({ published_at: null, hold: true });

    await publishWrappedImpl({ year: YEAR, published: true }, admin);
    expect(
      (await fetchMyWrappedStatusImpl(as(RIDER.ben))).map((s) => s.year),
    ).toContain(YEAR);
  });
});

describe("API roles", () => {
  it("cannot read the tables or call the functions", async () => {
    expect((await anon.from("wrapped").select("*")).data ?? []).toEqual([]);
    expect((await anon.from("wrapped_years").select("*")).data ?? []).toEqual(
      [],
    );
    for (const [fn, args] of [
      ["wrapped_status", { p_user: RIDER.ada }],
      ["wrapped_for_rider", { p_user: RIDER.ada, p_year: YEAR }],
      ["dismiss_wrapped", { p_user: RIDER.ada, p_year: YEAR }],
      ["generate_wrapped", { p_year: YEAR }],
      ["admin_generate_wrapped", { p_year: YEAR }],
      ["wrapped_tick", { p_year: YEAR }],
      ["wrapped_audit", { p_year: YEAR }],
    ] as const) {
      const { error } = await anon.rpc(fn, args);
      expect(error, fn).not.toBeNull();
    }
  });
});
