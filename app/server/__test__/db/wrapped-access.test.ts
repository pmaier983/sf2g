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
  fetchWrappedYearsImpl,
  generateWrappedImpl,
  publishWrappedImpl,
  runWrappedBackfill,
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
    expect(ada.slides_present.at(-1)).toBe("vote");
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
    const w = await fetchMyWrappedImpl({ year: YEAR }, as(RIDER.ada));
    expect(status).toEqual([
      {
        year: YEAR,
        published_at: expect.any(String),
        dismissed: false,
        rides: w!.intro.rides,
        archetype: w!.archetype.key,
        route: w!.archetype.route,
      },
    ]);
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
  it("creates and generates on 1 December, publishes from 16 December", async () => {
    await cleanup();
    const dec1 = new Date("2026-12-01T17:00:00Z");
    let left = await runWrappedTick({ create: true, now: dec1 }, admin);
    for (let i = 0; i < 10 && (left ?? 0) > 0; i++) {
      left = await runWrappedTick({ create: false, now: dec1 }, admin);
    }
    expect(left).toBe(0);
    const row = async () =>
      (
        await service
          .from("wrapped_years")
          .select("cutoff, published_at")
          .eq("year", YEAR)
          .single()
      ).data!;
    expect((await row()).cutoff).toBe("2026-11-30");
    expect((await row()).published_at).toBeNull();
    // 16 Dec 07:00 UTC is still the 15th in LA.
    await runWrappedTick(
      { create: false, now: new Date("2026-12-16T07:00:00Z") },
      admin,
    );
    expect((await row()).published_at).toBeNull();
    await runWrappedTick(
      { create: false, now: new Date("2026-12-16T17:00:00Z") },
      admin,
    );
    expect((await row()).published_at).not.toBeNull();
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

describe("past years (backfill)", () => {
  const PAST = 2025;
  const dec20 = new Date("2026-12-20T17:00:00Z");
  async function cleanupPast() {
    await service.from("wrapped").delete().eq("year", PAST);
    await service.from("wrapped_years").delete().eq("year", PAST);
  }
  async function backfill() {
    let left = 1;
    for (let i = 0; i < 20 && left > 0; i++) {
      left = await runWrappedBackfill({ now: dec20 }, admin);
    }
    return left;
  }
  beforeAll(cleanupPast);
  afterAll(cleanupPast);

  it("generates a past year in batches and publishes it, never as a popup year", async () => {
    await service
      .from("wrapped_years")
      .insert({ year: PAST, cutoff: `${PAST}-12-31` });
    expect(await backfill()).toBe(0);
    const { data: y } = await service
      .from("wrapped_years")
      .select("published_at")
      .eq("year", PAST)
      .single();
    expect(y!.published_at).not.toBeNull();
    const { data: decks } = await service
      .from("wrapped")
      .select("user_id, error")
      .eq("year", PAST);
    expect(decks!.length).toBeGreaterThan(0);
    expect(decks!.filter((d) => d.error)).toEqual([]);
    const status = await fetchMyWrappedStatusImpl(as(decks![0].user_id));
    const past = status.find((s) => s.year === PAST)!;
    expect(past.rides).toBeGreaterThan(0);
    expect(typeof past.archetype).toBe("string");

    const overview = (await fetchWrappedYearsImpl(admin)).find(
      (o) => o.year === PAST,
    )!;
    expect(overview).toMatchObject({
      cutoff: `${PAST}-12-31`,
      hold: false,
      decks: decks!.length,
      errors: 0,
      released: 0,
      stale: 0,
    });
    expect(overview.published_at).not.toBeNull();
  });

  it("regenerates a held past year without publishing it", async () => {
    await service
      .from("wrapped_years")
      .update({ hold: true, published_at: null, generation: 2 })
      .eq("year", PAST);
    expect(await backfill()).toBe(0);
    const { data } = await service
      .from("wrapped")
      .select("generation")
      .eq("year", PAST);
    expect(new Set(data!.map((d) => d.generation))).toEqual(new Set([2]));
    const { data: y } = await service
      .from("wrapped_years")
      .select("published_at")
      .eq("year", PAST)
      .single();
    expect(y!.published_at).toBeNull();
  });

  it("refuses to publish before 16 December", async () => {
    await expect(
      publishWrappedImpl(
        {
          year: 2027,
          published: true,
          now: new Date("2027-12-10T12:00:00Z"),
        },
        admin,
      ),
    ).rejects.toThrow("16 December 2027");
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
      ["wrapped_backfill_tick", {}],
      ["wrapped_years_overview", {}],
      ["wrapped_audit", { p_year: YEAR }],
    ] as const) {
      const { error } = await anon.rpc(fn, args);
      expect(error, fn).not.toBeNull();
    }
  });
});
