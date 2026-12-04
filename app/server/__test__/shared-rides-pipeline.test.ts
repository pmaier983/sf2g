/**
 * Shared rides ("rode together") pipeline — queue behaviour and the group
 * ride detail, with Supabase mocked. The SQL itself is covered by
 * app/server/__test__/db/shared-rides.test.ts against the fixture database.
 *
 * Regressions pinned here (production, 2026-10-24 → 2026-12-03):
 *  - every `refresh_views` job failed on the 8 s statement timeout (one
 *    unbounded refresh of all pairs), yet `recompute_groups` still ran after
 *    each tick, so group rides were rebuilt from stale pairs for six weeks;
 *  - a group ride's detail page listed every ride its riders logged that day
 *    on that route, so an evening return showed up as an extra rider.
 */
import { describe, expect, it, vi } from "vitest";

const anonRpc = vi.fn();
const anonFrom = vi.fn();
vi.mock("../../lib/supabase", () => ({
  createAnonClient: () => ({ rpc: anonRpc, from: anonFrom }),
  createServiceClient: () => {
    throw new Error("service client not expected in this test");
  },
}));

const { DRAIN_BUDGET, drainSyncJobs, runJob } = await import("../sync-drain");
const { fetchGroupRideDetailImpl, groupRideId } =
  await import("../group-rides");

type Rpc = (
  fn: string,
  args?: unknown,
) => Promise<{ data: unknown; error: { message: string } | null }>;

function fakeServiceClient(rpc: Rpc) {
  const updates: unknown[] = [];
  return {
    client: {
      rpc: vi.fn(rpc),
      from: () => ({
        update: (row: unknown) => ({
          eq: async () => {
            updates.push(row);
            return { error: null };
          },
        }),
      }),
    },
    updates,
  };
}

describe("refresh_views job: bounded shared-ride steps", () => {
  it("keeps a step's pair budget small enough for production's 8 s statement timeout", () => {
    // Production scored ~30 ms per pair (2026-12-04 backfill: 499 pairs in
    // 15.3 s), so a step must stay well under ~250 pairs.
    expect(DRAIN_BUDGET.PAIRS_PER_STEP * 30).toBeLessThanOrEqual(3_000);
  });

  it("runs one budgeted process_ride_pairs step and re-queues while dates remain", async () => {
    const { client } = fakeServiceClient(async () => ({
      data: { dates: 4, pairs_scored: 180, remaining_dates: 12 },
      error: null,
    }));
    const outcome = await runJob(
      { id: 1, kind: "refresh_views" } as never,
      client as never,
    );
    expect(client.rpc).toHaveBeenCalledTimes(1);
    expect(client.rpc).toHaveBeenCalledWith("process_ride_pairs", {
      p_max_pairs: DRAIN_BUDGET.PAIRS_PER_STEP,
    });
    expect(outcome.status).toBe("requeue");
    expect(outcome.detail).toMatch(/12 dates left/);
  });

  it("finishes when no dirty dates remain", async () => {
    const { client } = fakeServiceClient(async () => ({
      data: { dates: 2, pairs_scored: 3, remaining_dates: 0 },
      error: null,
    }));
    const outcome = await runJob(
      { id: 1, kind: "refresh_views" } as never,
      client as never,
    );
    expect(outcome.status).toBe("done");
  });

  it("fails loudly when the step fails", async () => {
    const { client } = fakeServiceClient(async () => ({
      data: null,
      error: { message: "canceling statement due to statement timeout" },
    }));
    await expect(
      runJob({ id: 1, kind: "refresh_views" } as never, client as never),
    ).rejects.toThrow(/process_ride_pairs: canceling statement/);
  });

  it("never queues a separate recompute_groups (groups are rebuilt per date inside the step)", async () => {
    for (const refreshFails of [false, true]) {
      const { client } = fakeServiceClient(async (fn) =>
        fn === "claim_sync_jobs"
          ? {
              data: [
                { id: 1, kind: "refresh_views", attempts: 1 },
                { id: 2, kind: "webhook_activity", attempts: 1, user_id: "u" },
              ],
              error: null,
            }
          : { data: true, error: null },
      );
      await drainSyncJobs({
        supabase: client as never,
        subrequests: () => 0,
        now: () => Date.parse("2026-12-03T18:00:00Z"),
        run: async (job) => {
          if (job.kind === "refresh_views" && refreshFails) {
            throw new Error("process_ride_pairs: boom");
          }
          return { status: "done", detail: "ok", ridesChanged: false };
        },
      });
      const enqueued = client.rpc.mock.calls
        .filter(([fn]) => fn === "enqueue_sync_job")
        .map(([, args]) => (args as { p_kind: string }).p_kind);
      expect(enqueued, `refresh fails: ${refreshFails}`).not.toContain(
        "recompute_groups",
      );
    }
  });
});

describe("group ride detail: one ride per member", () => {
  const ADA = "00000000-0000-4000-8000-000000000001";
  const BEN = "00000000-0000-4000-8000-000000000002";
  const ride = (id: string, user: string, start: string) => ({
    id,
    user_id: user,
    ride_date: "2026-10-13",
    route_category: "skyline",
    start_date: start,
    strava_activity_id: Number(id.slice(-4)),
  });
  const adaMorning = ride("r-ada-0600", ADA, "2026-10-13T13:00:00Z");
  const adaEvening = ride("r-ada-1630", ADA, "2026-10-13T23:30:00Z");
  const benMorning = ride("r-ben-0602", BEN, "2026-10-13T13:02:00Z");

  function mockAnon(memberRides: unknown[]) {
    anonRpc.mockReset();
    anonFrom.mockReset();
    anonRpc.mockImplementation(async (fn: string) =>
      fn === "get_group_ride_rides"
        ? { data: memberRides, error: null }
        : { data: null, error: { message: `unexpected rpc ${fn}` } },
    );
    const chain = (rows: unknown[]) => {
      const q = {
        select: () => q,
        in: () => q,
        eq: () => q,
        order: () => q,
        then: (resolve: (v: unknown) => void) =>
          resolve({ data: rows, error: null }),
      };
      return q;
    };
    anonFrom.mockImplementation((table: string) => {
      if (table === "users") {
        return chain([
          { id: ADA, display_name: "Ada", avatar_url: null },
          { id: BEN, display_name: "Ben", avatar_url: null },
        ]);
      }
      if (table === "ride_streams") {
        // Every ride's streams are cached: no Strava calls.
        return chain(
          [adaMorning, adaEvening, benMorning].map((r) => ({
            ride_id: r.id,
            latlng_stream: [],
            time_stream: [],
            watts_stream: null,
            heartrate_stream: null,
          })),
        );
      }
      // The old query: every ride of these riders on that date and route.
      return chain([adaMorning, benMorning, adaEvening]);
    });
  }

  it("shows the group's member rides, not a member's evening return", async () => {
    mockAnon([adaMorning, benMorning]);
    const id = await groupRideId("2026-10-13", "skyline", [ADA, BEN]);
    const detail = await fetchGroupRideDetailImpl({
      id,
      date: "2026-10-13",
      route: "skyline",
      riderIds: [ADA, BEN],
    });
    expect(detail.riders.map((r) => r.ride.id)).toEqual([
      "r-ada-0600",
      "r-ben-0602",
    ]);
    expect(anonRpc).toHaveBeenCalledWith("get_group_ride_rides", {
      p_id: id,
      p_date: "2026-10-13",
      p_route: "skyline",
      p_rider_ids: [ADA, BEN],
    });
    // rpc + users + ride_streams: within the 3-request budget.
    expect(anonFrom.mock.calls.map(([t]) => t)).toEqual([
      "users",
      "ride_streams",
    ]);
  });

  it("opens a second group of the same riders on the same day (evening ride together)", async () => {
    mockAnon([adaEvening, benMorning]);
    // Not the date:route:riders hash, but a stored group: the rides come
    // back, so the page opens.
    const detail = await fetchGroupRideDetailImpl({
      id: "0123456789abcdef",
      date: "2026-10-13",
      route: "skyline",
      riderIds: [ADA, BEN],
    });
    expect(detail.riders).toHaveLength(2);
    expect(anonRpc).toHaveBeenCalledWith(
      "get_group_ride_rides",
      expect.objectContaining({ p_rider_ids: [] }),
    );
  });

  it("rejects an unknown id whose riders don't match it", async () => {
    mockAnon([]);
    await expect(
      fetchGroupRideDetailImpl({
        id: "0123456789abcdef",
        date: "2026-10-13",
        route: "skyline",
        riderIds: [ADA, BEN],
      }),
    ).rejects.toThrow(/mismatch/i);
  });
});
