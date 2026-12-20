/**
 * Shared rides ("rode together") and group rides, against the local fixture
 * database. Throwaway riders ride on dates after the fixture window
 * (fixtures end 2026-10-15) and are removed afterwards, so no golden moves.
 *
 * The rule (migration 051): two riders rode together when, on the same date
 * and route, in the same direction, their rides started at most 30 minutes
 * apart and at least half of the shorter ride follows the other's track.
 * Each ride pairs with at most one ride of each other rider (the closest
 * start), so a morning commute and an evening return are never mixed.
 *
 * Production regressions behind these tests: every refresh after
 * 2026-10-24 hit the 8 s statement timeout (all pairs in one statement), and
 * the old overlap score sampled 25 points against 50 and called same-group
 * rides "apart" (0.12 for two riders who started the same minute).
 */
import polyline from "@mapbox/polyline";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LOCAL_SUPABASE } from "../../../test/local-supabase";
import { RIDER } from "../../../test/characterize";
import { runJob } from "../../sync-drain";
import { drainRidePairs } from "../../cron";
import { fetchGroupRideDetailImpl } from "../../group-rides";

const db = createClient(LOCAL_SUPABASE.url, LOCAL_SUPABASE.serviceRoleKey);

const DAY = "2027-03-02";
const RETURN_DAY = "2027-03-03";
const BIG_DAY = "2027-03-09";
const STRAVA_BASE = 1_900_000_000;
const user = (n: number) =>
  `00000000-0000-4000-8000-0000000005${String(n).padStart(2, "0")}`;
const USERS = Array.from({ length: 32 }, (_, i) => user(i + 1));

// ---------------------------------------------------------------------------
// Geometry: SF → Peninsula corridor, densified like a Strava summary polyline
// ---------------------------------------------------------------------------
type LatLng = [number, number];
const SF: LatLng = [37.7599, -122.4148];
const CORRIDOR: LatLng[] = [
  SF,
  [37.7083, -122.4554],
  [37.6417, -122.4602],
  [37.5594, -122.3655],
  [37.4979, -122.3105],
  [37.4469, -122.2306],
];
const PALO_ALTO: LatLng = [37.4419, -122.143];
const MOUNTAIN_VIEW: LatLng = [37.3861, -122.0839];

function metres(a: LatLng, b: LatLng): number {
  const dy = (b[0] - a[0]) * 110_574;
  const dx = (b[1] - a[1]) * 88_210;
  return Math.hypot(dx, dy);
}

/**
 * Points every `step` m along the waypoints (the first at `offset` m), plus
 * both ends — different steps and offsets give the same road sampled
 * differently, like two riders' GPS units.
 */
function track(waypoints: LatLng[], step: number, offset = 0): LatLng[] {
  const cumulative = [0];
  for (let i = 1; i < waypoints.length; i++) {
    cumulative.push(cumulative[i - 1] + metres(waypoints[i - 1], waypoints[i]));
  }
  const total = cumulative[cumulative.length - 1];
  const out: LatLng[] = [waypoints[0]];
  let seg = 1;
  for (let d = offset % step || step; d < total; d += step) {
    while (cumulative[seg] < d) seg++;
    const [a, b] = [waypoints[seg - 1], waypoints[seg]];
    const t =
      (d - cumulative[seg - 1]) / (cumulative[seg] - cumulative[seg - 1]);
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  out.push(waypoints[waypoints.length - 1]);
  return out;
}

/** Cached streams, so the detail page never calls Strava. */
async function cacheStreams(rideIds: string[]) {
  const { error } = await db.from("ride_streams").insert(
    rideIds.map((ride_id) => ({
      ride_id,
      latlng_stream: [],
      time_stream: [],
    })),
  );
  if (error) throw new Error(`ride_streams: ${error.message}`);
}

const toPaloAlto = [...CORRIDOR, PALO_ALTO];
const toMountainView = [...CORRIDOR, MOUNTAIN_VIEW];

let rideSeq = 0;
async function addRide(
  n: number,
  date: string,
  hhmm: string,
  path: LatLng[],
  over: Record<string, unknown> = {},
): Promise<string> {
  // Pacific Standard Time in March before DST (UTC-8).
  const [hh, mm] = hhmm.split(":").map(Number);
  const start = new Date(`${date}T00:00:00Z`);
  start.setUTCHours(hh + 8, mm);
  const { data, error } = await db
    .from("rides")
    .insert({
      user_id: user(n),
      strava_activity_id: STRAVA_BASE + ++rideSeq,
      name: `shared-rides test ${rideSeq}`,
      ride_date: date,
      start_date: start.toISOString(),
      route_category: "bayway",
      distance_meters: 60_000,
      moving_time_seconds: 9_000,
      elapsed_time_seconds: 10_000,
      average_speed_mps: 6.6,
      start_latlng: path[0],
      end_latlng: path[path.length - 1],
      summary_polyline: polyline.encode(path),
      segment_efforts_fetched_at: new Date().toISOString(),
      ...over,
    } as never)
    .select("id")
    .single();
  if (error) throw new Error(`insert ride: ${error.message}`);
  return (data as { id: string }).id;
}

async function pairsOn(date: string) {
  const { data, error } = await db
    .from("visible_ride_pairs")
    .select("ride1_id, ride2_id, rider1_id, rider2_id")
    .eq("ride_date", date);
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function groupsOn(date: string) {
  const { data, error } = await db
    .from("group_rides")
    .select("id, rider_count, group_ride_members(user_id, ride_id)")
    .eq("ride_date", date);
  if (error) throw new Error(error.message);
  return (data ?? []) as Array<{
    id: string;
    rider_count: number;
    group_ride_members: Array<{ user_id: string; ride_id: string | null }>;
  }>;
}

const pairKey = (a: string, b: string) => [a, b].sort().join("|");

async function clearTestRides() {
  await db
    .from("rides")
    .delete()
    .gte("strava_activity_id", STRAVA_BASE)
    .lt("strava_activity_id", STRAVA_BASE + 100_000);
  await drainRidePairs(db as never);
}

beforeAll(async () => {
  const { data: ada } = await db
    .from("users")
    .select("*")
    .eq("id", RIDER.ada)
    .single();
  const { display_name: _generated, ...row } = ada!;
  const { error } = await db.from("users").insert(
    USERS.map((id, i) => ({
      ...row,
      id,
      strava_id: 7_900_000 + i,
      username: `shared-${i + 1}`,
      first_name: "Pair",
      last_name: `Tester ${i + 1}`,
    })),
  );
  if (error) throw new Error(`test riders: ${error.message}`);
});

afterAll(async () => {
  await db.from("users").delete().in("id", USERS);
  await drainRidePairs(db as never);
  await db.from("sync_jobs").delete().gte("id", 0);
});

beforeEach(clearTestRides);

describe("who rode together", () => {
  it("pairs riders who start together and share the route but ride to different offices", async () => {
    // Different GPS sampling too: 210 m vs 340 m between points, offset.
    const a = await addRide(1, DAY, "06:00", track(toPaloAlto, 210));
    const b = await addRide(2, DAY, "06:00", track(toMountainView, 340, 120));
    await drainRidePairs(db as never);

    expect(
      (await pairsOn(DAY)).map((p) => pairKey(p.ride1_id, p.ride2_id)),
    ).toEqual([pairKey(a, b)]);
    const groups = await groupsOn(DAY);
    expect(groups).toHaveLength(1);
    expect(groups[0].rider_count).toBe(2);
  });

  it("pairs a rider who recorded only part of the shared route", async () => {
    const full = await addRide(1, DAY, "06:00", track(toPaloAlto, 200));
    const partial = await addRide(
      3,
      DAY,
      "06:06",
      track(CORRIDOR.slice(0, 3), 200),
      { distance_meters: 15_000 },
    );
    await drainRidePairs(db as never);
    expect(
      (await pairsOn(DAY)).map((p) => pairKey(p.ride1_id, p.ride2_id)),
    ).toEqual([pairKey(full, partial)]);
  });

  it("does not pair starts more than 30 minutes apart, even when the rides overlap in time", async () => {
    await addRide(1, DAY, "06:00", track(toPaloAlto, 200));
    await addRide(2, DAY, "06:45", track(toPaloAlto, 200));
    await drainRidePairs(db as never);
    expect(await pairsOn(DAY)).toEqual([]);
    expect(await groupsOn(DAY)).toEqual([]);
  });

  it("does not pair riders going opposite ways at the same time", async () => {
    await addRide(1, DAY, "06:00", track(toPaloAlto, 200));
    await addRide(2, DAY, "06:00", track([...toPaloAlto].reverse(), 200));
    await drainRidePairs(db as never);
    expect(await pairsOn(DAY)).toEqual([]);
  });

  it("does not pair riders on different roads in the same corridor", async () => {
    await addRide(1, DAY, "06:00", track(toPaloAlto, 200));
    // Same start and end, a parallel line ~3 km east for most of the way.
    const east = toPaloAlto.map(
      ([lat, lng], i, all): LatLng =>
        i === 0 || i === all.length - 1 ? [lat, lng] : [lat, lng + 0.035],
    );
    await addRide(2, DAY, "06:00", track(east, 200));
    await drainRidePairs(db as never);
    expect(await pairsOn(DAY)).toEqual([]);
  });

  it("hidden and private rides never pair", async () => {
    await addRide(1, DAY, "06:00", track(toPaloAlto, 200));
    await addRide(2, DAY, "06:00", track(toPaloAlto, 200), { is_hidden: true });
    await addRide(3, DAY, "06:00", track(toPaloAlto, 200), {
      is_private: true,
    });
    await drainRidePairs(db as never);
    expect(await pairsOn(DAY)).toEqual([]);
  });

  it("scores a track with a GPS jump within one quick step, and still pairs it", async () => {
    // Production, 2026-12-17 → 20: a 2014 summary polyline jumps 1,090 km to
    // eastern Washington and back. Densifying both legs took ~70 s, so every
    // refresh_views step that included its date hit the 8 s statement timeout.
    const path = track(toPaloAlto, 200);
    const WASHINGTON: LatLng = [47.29449, -119.37696];
    const glitched = [...path.slice(0, 20), WASHINGTON, ...path.slice(20)];
    const a = await addRide(1, DAY, "06:00", glitched);
    const b = await addRide(2, DAY, "06:03", track(toPaloAlto, 260, 90));

    const started = Date.now();
    const outcome = await runJob(
      { id: 0, kind: "refresh_views" } as never,
      db as never,
    );
    expect(Date.now() - started).toBeLessThan(6_000);
    expect(outcome.status).toBe("done");
    expect(
      (await pairsOn(DAY)).map((p) => pairKey(p.ride1_id, p.ride2_id)),
    ).toEqual([pairKey(a, b)]);
  });
});

describe("two rides on one date (morning commute, evening return)", () => {
  it("pairs morning with morning and evening with evening, never across", async () => {
    // Ada's morning recording ran on all day (elapsed 10 h): under the old
    // time-window rule it overlapped everyone's evening ride.
    const adaAm = await addRide(
      1,
      RETURN_DAY,
      "06:00",
      track(toPaloAlto, 200),
      {
        elapsed_time_seconds: 36_000,
      },
    );
    const benAm = await addRide(2, RETURN_DAY, "06:03", track(toPaloAlto, 260));
    const back = [...toPaloAlto].reverse();
    const adaPm = await addRide(1, RETURN_DAY, "16:20", track(back, 200));
    const benPm = await addRide(2, RETURN_DAY, "16:25", track(back, 230));
    const camPm = await addRide(3, RETURN_DAY, "16:22", track(back, 250));
    await drainRidePairs(db as never);

    const pairs = (await pairsOn(RETURN_DAY)).map((p) =>
      pairKey(p.ride1_id, p.ride2_id),
    );
    expect(pairs.sort()).toEqual(
      [
        pairKey(adaAm, benAm),
        pairKey(adaPm, benPm),
        pairKey(adaPm, camPm),
        pairKey(benPm, camPm),
      ].sort(),
    );

    const groups = await groupsOn(RETURN_DAY);
    expect(groups.map((g) => g.rider_count).sort()).toEqual([2, 3]);
    const morning = groups.find((g) => g.rider_count === 2)!;
    expect(morning.group_ride_members.map((m) => m.ride_id).sort()).toEqual(
      [adaAm, benAm].sort(),
    );

    // The detail page shows exactly the group's rides.
    await cacheStreams([adaAm, benAm, adaPm, benPm, camPm]);
    const detail = await fetchGroupRideDetailImpl({
      id: morning.id,
      date: RETURN_DAY,
      route: "bayway",
      riderIds: [user(1), user(2)],
    });
    expect(detail.riders.map((r) => r.ride.id).sort()).toEqual(
      [adaAm, benAm].sort(),
    );
  });

  it("gives the same riders' morning and evening groups different ids", async () => {
    const back = [...toPaloAlto].reverse();
    const am = [
      await addRide(1, RETURN_DAY, "06:00", track(toPaloAlto, 200)),
      await addRide(2, RETURN_DAY, "06:02", track(toPaloAlto, 240)),
    ];
    const pm = [
      await addRide(1, RETURN_DAY, "16:30", track(back, 200)),
      await addRide(2, RETURN_DAY, "16:31", track(back, 240)),
    ];
    await drainRidePairs(db as never);
    const groups = await groupsOn(RETURN_DAY);
    expect(groups).toHaveLength(2);
    expect(new Set(groups.map((g) => g.id)).size).toBe(2);
    const rideSets = groups
      .map((g) =>
        g.group_ride_members
          .map((m) => m.ride_id)
          .sort()
          .join(","),
      )
      .sort();
    expect(rideSets).toEqual([am.sort().join(","), pm.sort().join(",")].sort());

    await cacheStreams([...am, ...pm]);
    for (const g of groups) {
      const detail = await fetchGroupRideDetailImpl({
        id: g.id,
        date: RETURN_DAY,
        route: "bayway",
        riderIds: [user(1), user(2)],
      });
      expect(detail.riders).toHaveLength(2);
    }
  });
});

describe("keeping pairs fresh", () => {
  it("a deleted ride removes its pairs and group on the next refresh", async () => {
    await addRide(1, DAY, "06:00", track(toPaloAlto, 200));
    const b = await addRide(2, DAY, "06:00", track(toPaloAlto, 250));
    await drainRidePairs(db as never);
    expect(await groupsOn(DAY)).toHaveLength(1);

    await db.from("rides").delete().eq("id", b);
    await drainRidePairs(db as never);
    expect(await pairsOn(DAY)).toEqual([]);
    expect(await groupsOn(DAY)).toEqual([]);
  });

  it("reclassifying a ride out of the route removes it from the group", async () => {
    await addRide(1, DAY, "06:00", track(toPaloAlto, 200));
    await addRide(2, DAY, "06:00", track(toPaloAlto, 250));
    const c = await addRide(3, DAY, "06:05", track(toPaloAlto, 230));
    await drainRidePairs(db as never);
    expect((await groupsOn(DAY))[0].rider_count).toBe(3);

    await db.from("rides").update({ route_category: "other" }).eq("id", c);
    await drainRidePairs(db as never);
    expect((await groupsOn(DAY))[0].rider_count).toBe(2);
  });

  it("a renamed rider shows the new name on their group rides", async () => {
    await addRide(1, DAY, "06:00", track(toPaloAlto, 200));
    await addRide(2, DAY, "06:00", track(toPaloAlto, 250));
    await drainRidePairs(db as never);
    await db.from("users").update({ last_name: "Renamed" }).eq("id", user(2));
    const { data } = await db
      .from("group_ride_members")
      .select("display_name")
      .eq("user_id", user(2));
    expect(data?.map((m) => m.display_name)).toEqual(["Pair Renamed"]);
    await db.from("users").update({ last_name: "Tester 2" }).eq("id", user(2));
  });

  it("a big backlog drains in bounded refresh_views steps, each well under the 8 s statement timeout", async () => {
    // 32 riders leaving together: 496 candidate pairs on one date, plus
    // pairs on two more dates — more than the old single refresh could
    // score within 8 s.
    for (const date of [BIG_DAY, DAY, RETURN_DAY]) {
      for (let n = 1; n <= USERS.length; n++) {
        await addRide(
          n,
          date,
          `06:${String(n % 20).padStart(2, "0")}`,
          track(n % 2 ? toPaloAlto : toMountainView, 180 + (n % 7) * 25, n * 7),
        );
      }
    }
    let steps = 0;
    for (;;) {
      const started = Date.now();
      const outcome = await runJob(
        { id: 0, kind: "refresh_views" } as never,
        db as never,
      );
      expect(Date.now() - started, `step ${steps}`).toBeLessThan(6_000);
      steps++;
      if (outcome.status === "done") break;
      expect(steps).toBeLessThan(200);
    }
    const pairs = await pairsOn(BIG_DAY);
    expect(pairs.length).toBe((32 * 31) / 2);
    const groups = await groupsOn(BIG_DAY);
    expect(groups.map((g) => g.rider_count)).toEqual([32]);
  }, 180_000);
});

describe("consistency on the fixture database", () => {
  it("every group's member rides are linked by rode-together pairs, and every pair is in a group", async () => {
    await drainRidePairs(db as never);
    const [{ data: pairs }, { data: members }] = await Promise.all([
      db.from("visible_ride_pairs").select("ride1_id, ride2_id, ride_date"),
      db.from("group_ride_members").select("group_ride_id, ride_id"),
    ]);
    const groupOfRide = new Map<string, string>();
    for (const m of members ?? []) {
      expect(m.ride_id, "member without a ride").not.toBeNull();
      groupOfRide.set(m.ride_id!, m.group_ride_id);
    }
    for (const p of pairs ?? []) {
      const g1 = groupOfRide.get(p.ride1_id!);
      expect(g1, `pair ${p.ride1_id}/${p.ride2_id} has no group`).toBeTruthy();
      expect(groupOfRide.get(p.ride2_id!)).toBe(g1);
    }
    // Each group is connected by its pairs (union-find over pair edges).
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      const p = parent.get(x) ?? x;
      if (p === x) return x;
      const r = find(p);
      parent.set(x, r);
      return r;
    };
    for (const p of pairs ?? [])
      parent.set(find(p.ride1_id!), find(p.ride2_id!));
    const rootsByGroup = new Map<string, Set<string>>();
    for (const m of members ?? []) {
      const s = rootsByGroup.get(m.group_ride_id) ?? new Set<string>();
      s.add(find(m.ride_id!));
      rootsByGroup.set(m.group_ride_id, s);
    }
    for (const [g, roots] of rootsByGroup) {
      expect(roots.size, `group ${g} is not connected`).toBe(1);
    }
  });

  it("the fixture group days are all found", async () => {
    // scripts/gen-fixtures.ts GROUP_DAYS: same route, same minute. Fay's
    // 2026-09-29 ride is hidden, so that group is Ada and Dee.
    const expected: Array<[string, number]> = [
      ["2026-10-13", 3],
      ["2026-10-06", 2],
      ["2026-09-29", 2],
      ["2026-08-18", 2],
      ["2025-06-10", 2],
      ["2024-05-14", 2],
    ];
    for (const [date, riders] of expected) {
      const groups = await groupsOn(date);
      expect(
        groups.some((g) => g.rider_count >= riders),
        `${date}: ${JSON.stringify(groups.map((g) => g.rider_count))}`,
      ).toBe(true);
    }
  });

  it("nothing is left to process after the drain", async () => {
    await drainRidePairs(db as never);
    const { count } = await db
      .from("ride_pair_dirty_dates" as never)
      .select("*", { count: "exact", head: true });
    expect(count).toBe(0);
  });
});
