/**
 * SF2G Wrapped numbers (migration 058) against the local database.
 *
 * Two layers:
 *  1. Coverage: compute_wrapped for EVERY fixture rider in 2026 returns a
 *     valid document (no SQL error, required fields present).
 *  2. A throwaway scenario in 2030 (prev window 2029), far from the fixture
 *     years, so no golden moves: riders A–G with known speeds, shared rides,
 *     Mussel Rock efforts, a deauthorized rider and a one-ride rider. Numbers
 *     are recomputed independently from the inserted rows where practical.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOCAL_SUPABASE } from "../../../test/local-supabase";
import { RIDER } from "../../../test/characterize";
import {
  MUSSEL_ROCK_SEGMENT_ID,
  slidesFor,
  type WrappedData,
} from "../../../lib/wrapped";

const db = createClient(LOCAL_SUPABASE.url, LOCAL_SUPABASE.serviceRoleKey);
const anon = createClient(LOCAL_SUPABASE.url, LOCAL_SUPABASE.anonKey);

const YEAR = 2030;
const CUTOFF = "2030-11-30";
const uid = (n: number) =>
  `00000000-0000-4000-8000-0000000007${String(n).padStart(2, "0")}`;
const U = {
  a: uid(1),
  b: uid(2),
  c: uid(3),
  d: uid(4),
  e: uid(5), // deauthorized
  f: uid(6),
  g: uid(7),
};
const ALL_USERS = Object.values(U);
const NAMES: Record<string, [string, string]> = {
  [U.a]: ["Wren", "Anchor"],
  [U.b]: ["Wes", "Puller"],
  [U.c]: ["Wyn", "Scenic"],
  [U.d]: ["Wade", "Newbie"],
  [U.e]: ["Wil", "Gone"],
  [U.f]: ["Wim", "Steady"],
  [U.g]: ["Wally", "Steady"],
};

let seq = 0;
const rideId = (n: number) =>
  `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;

interface TestRide {
  id: string;
  user_id: string;
  strava_activity_id: number;
  name: string;
  ride_date: string;
  start_date: string;
  route_category: string;
  distance_meters: number;
  moving_time_seconds: number;
  elapsed_time_seconds: number;
  elevation_gain_meters: number;
  average_watts: number | null;
  device_watts: boolean | null;
  average_heartrate: number | null;
  kilojoules: number | null;
  is_hidden: boolean;
  is_private: boolean;
  kudos_count: number | null;
  comment_count: number | null;
  photo_count: number | null;
  pr_count: number | null;
  destination_company: string | null;
  segment_efforts_fetched_at: string | null;
  athlete_count: number | null;
}

const rides: TestRide[] = [];
function ride(
  user: string,
  date: string,
  opts: Partial<TestRide> & { speed?: number } = {},
): TestRide {
  seq++;
  const dist = opts.distance_meters ?? 58_000;
  const speed = opts.speed ?? 7.5;
  const moving = Math.round(dist / speed);
  const r: TestRide = {
    id: rideId(seq),
    user_id: user,
    strava_activity_id: 1_800_000_000 + seq,
    name: `Test ride ${seq}`,
    ride_date: date,
    // 06:00 PST/PDT ≈ 14:00 UTC
    start_date: `${date}T14:00:00Z`,
    route_category: "skyline",
    distance_meters: dist,
    moving_time_seconds: moving,
    elapsed_time_seconds: moving + 300,
    elevation_gain_meters: 900,
    average_watts: null,
    device_watts: null,
    average_heartrate: null,
    kilojoules: null,
    is_hidden: false,
    is_private: false,
    kudos_count: 3,
    comment_count: 0,
    photo_count: 0,
    pr_count: 0,
    destination_company: null,
    segment_efforts_fetched_at: "2025-01-01T00:00:00Z",
    athlete_count: null,
    ...Object.fromEntries(Object.entries(opts).filter(([k]) => k !== "speed")),
  } as TestRide;
  rides.push(r);
  return r;
}

const pairs: [TestRide, TestRide][] = [];
function together(x: TestRide, y: TestRide) {
  pairs.push([x, y]);
}

/** Tuesdays from `start`, `n` of them, 7 days apart. */
function weekly(start: string, n: number): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T12:00:00Z`);
  for (let i = 0; i < n; i++) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 7);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Scenario
// ---------------------------------------------------------------------------
// A, 2029: 8 skyline rides + one on the previous cutoff (counts) + one the day after (doesn't).
for (const date of weekly("2029-02-07", 8)) {
  ride(U.a, date, {
    speed: 7.0,
    average_watts: 190,
    device_watts: true,
    average_heartrate: 152,
    kilojoules: 1500,
  });
}
ride(U.a, "2029-11-30", { speed: 7.0 });
ride(U.a, "2029-12-01", { speed: 7.0 });

// A, 2030: 5 rides with B (A fast), 5 with C (A slow), 10 solo getting faster.
const withB = weekly("2030-02-06", 5).map((date) => {
  const a = ride(U.a, date, { speed: 8.5, destination_company: "apple" });
  // B's power: source unknown (device_watts null) — counts for most watts.
  const b = ride(U.b, date, {
    speed: 8.5,
    destination_company: "apple",
    average_watts: 260,
  });
  together(a, b);
  return a;
});
const withC = weekly("2030-03-12", 5).map((date) => {
  const a = ride(U.a, date, { speed: 7.0, destination_company: "apple" });
  // C's power is Strava's estimate (device_watts false) — left out.
  const c = ride(U.c, date, {
    speed: 7.0,
    average_watts: 400,
    device_watts: false,
  });
  together(a, c);
  return a;
});
weekly("2030-04-16", 10).forEach((date, i) => {
  ride(U.a, date, {
    speed: 7.2 + i * 0.1,
    average_watts: 200 + i * 4,
    device_watts: true,
    average_heartrate: 150 - i,
    kilojoules: 1800,
    destination_company: "apple",
    photo_count: i === 9 ? 2 : 0,
    // Strava: alone on the first three, someone else (not SF2G) on the fourth.
    athlete_count: i < 3 ? 1 : i === 3 ? 2 : null,
  });
});
const epicRide = ride(U.a, "2030-07-04", {
  route_category: "royale",
  distance_meters: 170_000,
  speed: 6.5,
  kudos_count: 40,
  comment_count: 6,
  photo_count: 3,
});
ride(U.a, "2030-07-11", { route_category: "hmbw", distance_meters: 80_000 });
ride(U.a, "2030-07-18", { distance_meters: 400_000, is_hidden: true });
ride(U.a, "2030-07-25", { distance_meters: 300_500, is_private: true });
const onCutoff = ride(U.a, CUTOFF, { speed: 7.5 });
ride(U.a, "2030-12-01", { speed: 7.5 });

// B: one 2029 ride (not first-year) + 3 solo 2030 rides.
ride(U.b, "2029-05-02", { speed: 8 });
weekly("2030-06-04", 3).forEach((d) => ride(U.b, d, { speed: 7.5 }));
// C: 2 solo rides + a 2029 ride.
ride(U.c, "2029-05-02", { speed: 7 });
weekly("2030-06-04", 2).forEach((d) => ride(U.c, d, { speed: 7.0 }));
// D: a single bayway ride, first year.
ride(U.d, "2030-05-14", { route_category: "bayway", distance_meters: 50_000 });
// E (deauthorized): 30 rides, 3 shared with A — must not appear anywhere.
weekly("2030-01-02", 30).forEach((d) => ride(U.e, d, { speed: 9.5 }));
withB.slice(0, 3).forEach((a) => {
  const e = ride(U.e, a.ride_date, { speed: 8.5 });
  together(a, e);
});
// F and G: 8 skyline rides each → tie with B (8) for #2 on Skyline.
// F's last two 2030 rides have no segment efforts fetched (6 of 8 = 75 %),
// so F's Mussel Rock is not shown.
for (const u of [U.f, U.g]) {
  ride(u, "2029-05-02", { speed: 7 });
  weekly("2030-01-09", 8).forEach((d, i) =>
    ride(u, d, {
      speed: 7.0,
      ...(u === U.g ? { average_watts: 250 } : {}),
      segment_efforts_fetched_at:
        u === U.f && i >= 6 ? null : "2025-01-01T00:00:00Z",
    }),
  );
}

// Mussel Rock efforts (seconds, Strava pr_rank). C is fastest but not opted
// in. B's 600 was no PR on Strava (B was faster before joining SF2G).
const MUSSEL: [string, string, number, number | null][] = [
  [U.a, "2029-03-07", 700, 1],
  [U.a, "2030-04-16", 680, 1],
  [U.a, "2030-05-14", 650, 1],
  [U.a, "2030-06-11", 640, 1],
  [U.a, "2030-08-06", 660, 3],
  [U.b, "2030-06-04", 600, null],
  [U.f, "2030-01-09", 720, 1],
  [U.g, "2030-01-09", 800, 1],
  [U.c, "2030-06-04", 500, 1],
];
const OPTED_IN = new Set([U.a, U.b, U.f, U.g]);
// Every effort needs a ride on its date.
for (const [user, date] of MUSSEL) {
  if (
    !rides.some(
      (r) =>
        r.user_id === user &&
        r.ride_date === date &&
        r.route_category === "skyline",
    )
  ) {
    ride(user, date, { speed: 7.5 });
  }
}

const GROUP_ID = "test-wrapped-group-1";
let insertedSegment = false;

async function check<T>(p: PromiseLike<{ data: T; error: unknown }>) {
  const { data, error } = await p;
  if (error) throw new Error(JSON.stringify(error));
  return data;
}

async function cleanup() {
  await db.from("wrapped").delete().in("user_id", ALL_USERS);
  await db.from("wrapped_years").delete().eq("year", YEAR);
  await db.from("ride_pairs").delete().in("rider1_id", ALL_USERS);
  await db.from("ride_pairs").delete().in("rider2_id", ALL_USERS);
  await db.from("group_rides").delete().eq("id", GROUP_ID);
  await db.from("users").delete().in("id", ALL_USERS);
  await db
    .from("ride_pair_dirty_dates")
    .delete()
    .gte("ride_date", "2029-01-01")
    .lte("ride_date", "2030-12-31");
  await db.from("app_errors").delete().eq("scope", "wrapped");
  if (insertedSegment) {
    await db.from("segments").delete().eq("id", MUSSEL_ROCK_SEGMENT_ID);
  }
}

beforeAll(async () => {
  await cleanup();
  await check(
    db.from("users").insert(
      ALL_USERS.map((id, i) => ({
        id,
        strava_id: 1_800_000 + i,
        first_name: NAMES[id][0],
        last_name: NAMES[id][1],
        strava_access_token: "x",
        strava_refresh_token: "x",
        strava_token_expires_at: "2030-01-01T00:00:00Z",
        segment_board_hidden: !OPTED_IN.has(id),
        deauthorized_at: id === U.e ? "2025-01-01T00:00:00Z" : null,
      })),
    ),
  );
  await check(db.from("rides").insert(rides));
  await check(
    db.from("ride_pairs").insert(
      pairs.map(([x, y]) => {
        const [p, q] = x.user_id < y.user_id ? [x, y] : [y, x];
        return {
          ride1_id: p.id,
          ride2_id: q.id,
          rider1_id: p.user_id,
          rider2_id: q.user_id,
          ride_date: p.ride_date,
          route_category: p.route_category,
          start_gap_seconds: 0,
          shared_share: 1,
          rode_together: true,
          tracks_md5: "test",
        };
      }),
    ),
  );
  // B's first shared ride with A is a group ride of 2.
  const bRide = rides.find(
    (r) => r.user_id === U.b && r.ride_date === withB[0].ride_date,
  )!;
  await check(
    db.from("group_rides").insert({
      id: GROUP_ID,
      ride_date: withB[0].ride_date,
      route_category: "skyline",
      rider_count: 2,
    }),
  );
  await check(
    db.from("group_ride_members").insert([
      { group_ride_id: GROUP_ID, user_id: U.a, ride_id: withB[0].id },
      { group_ride_id: GROUP_ID, user_id: U.b, ride_id: bRide.id },
    ]),
  );
  const seg = await check(
    db.from("segments").select("id").eq("id", MUSSEL_ROCK_SEGMENT_ID),
  );
  if (!seg?.length) {
    insertedSegment = true;
    await check(
      db.from("segments").insert({
        id: MUSSEL_ROCK_SEGMENT_ID,
        name: "Mussel Rock (test)",
        distance_meters: 1500,
        average_grade: 6,
        start_latlng: [37.66, -122.49],
        end_latlng: [37.65, -122.48],
        direction: "south",
        corridor: "skyline",
      }),
    );
  }
  // segment_bests keeps each rider's best per year (migration 062), with how
  // many efforts that year there were and how many Strava marked a PR.
  const bests = new Map<string, Record<string, unknown>>();
  MUSSEL.forEach(([user, date, secs, prRank], i) => {
    const r = rides.find(
      (x) =>
        x.user_id === user &&
        x.ride_date === date &&
        x.route_category === "skyline",
    )!;
    const year = Number(date.slice(0, 4));
    const key = `${user}:${year}`;
    const prev = bests.get(key);
    const pr = prRank === 1 ? 1 : 0;
    if (!prev) {
      bests.set(key, {
        segment_id: MUSSEL_ROCK_SEGMENT_ID,
        user_id: user,
        year,
        effort_id: 1_800_000_000 + i,
        ride_id: r.id,
        ride_date: date,
        elapsed_time_seconds: secs,
        effort_count: 1,
        strava_pr_count: pr,
        first_ride_date: date,
      });
      return;
    }
    prev.effort_count = (prev.effort_count as number) + 1;
    prev.strava_pr_count = (prev.strava_pr_count as number) + pr;
    if (secs < (prev.elapsed_time_seconds as number)) {
      Object.assign(prev, {
        effort_id: 1_800_000_000 + i,
        ride_id: r.id,
        ride_date: date,
        elapsed_time_seconds: secs,
      });
    }
  });
  await check(db.from("segment_bests").insert([...bests.values()]));
  // Inserting rides marked their dates dirty; nothing should recompute them.
  await db
    .from("ride_pair_dirty_dates")
    .delete()
    .gte("ride_date", "2029-01-01")
    .lte("ride_date", "2030-12-31");
});

afterAll(cleanup);

async function compute(user: string, year = YEAR, cutoff?: string) {
  const { data, error } = await db.rpc("compute_wrapped", {
    p_user: user,
    p_year: year,
    ...(cutoff ? { p_cutoff: cutoff } : {}),
  });
  if (error) throw new Error(JSON.stringify(error));
  return data as unknown as WrappedData | null;
}

/** Eligible SF2G rides of a rider in a window, from the inserted rows. */
function eligible(user: string, from: string, to: string) {
  return rides.filter(
    (r) =>
      r.user_id === user &&
      !r.is_hidden &&
      !r.is_private &&
      r.ride_date >= from &&
      r.ride_date <= to,
  );
}

function expectValid(w: WrappedData) {
  expect(w.version).toBe(1);
  expect(typeof w.year).toBe("number");
  expect(w.rider.user_id).toBeTruthy();
  expect(w.rider.name).toBeTruthy();
  expect(w.intro.rides).toBeGreaterThan(0);
  expect(w.intro.main_route).toBeTruthy();
  expect(w.archetype.key).toBeTruthy();
  expect(w.archetype.route).toBe(w.intro.main_route);
  expect(Array.isArray(w.share_of_riding.badges)).toBe(true);
  expect(Array.isArray(w.podiums)).toBe(true);
  expect(w.community.riders).toBeGreaterThan(0);
  expect(w.summary.name).toBe(w.rider.name);
  expect(w.summary.rides).toBe(w.intro.rides);
  expect(Array.isArray(w.flags)).toBe(true);
  expect(typeof w.backgrounds).toBe("object");
  const slides = slidesFor(w);
  expect(slides[0]).toBe("intro");
  expect(slides.at(-1)).toBe("vote");
}

describe("coverage: every fixture rider in 2026", () => {
  it("returns valid WrappedData for every rider with an SF2G ride", async () => {
    const users = await check(db.from("users").select("id, deauthorized_at"));
    let built = 0;
    for (const u of users!) {
      if (ALL_USERS.includes(u.id)) continue;
      const w = await compute(u.id, 2026);
      if (u.id === RIDER.gus || u.id === RIDER.hal) {
        // Gus has no rides; Hal disconnected Strava.
        expect(w).toBeNull();
        continue;
      }
      expect(w, u.id).not.toBeNull();
      expectValid(w!);
      built++;
    }
    expect(built).toBeGreaterThanOrEqual(6);
  });

  it("app/test/wrapped-fixture.json matches the fixture database", async () => {
    // Component tests render this real snapshot (Ben, 2026).
    //   SF2G_WRITE_UI_FIXTURES=1 pnpm test:db -- wrapped   # regenerate
    const out = resolve(__dirname, "../../../test/wrapped-fixture.json");
    const fresh = await compute(RIDER.ben, 2026);
    const json = JSON.stringify(fresh, null, 2) + "\n";
    if (process.env.SF2G_WRITE_UI_FIXTURES === "1" || !existsSync(out)) {
      writeFileSync(out, json);
    }
    expect(JSON.parse(json)).toEqual(JSON.parse(readFileSync(out, "utf8")));
  });

  it("is not callable by the anon key", async () => {
    const { error } = await anon.rpc("compute_wrapped", {
      p_user: RIDER.ada,
      p_year: 2026,
    });
    expect(error).not.toBeNull();
    const t = await anon.from("wrapped").select("*");
    expect(t.data ?? []).toEqual([]);
  });
});

describe("2030 scenario", () => {
  let a: WrappedData;
  beforeAll(async () => {
    a = (await compute(U.a))!;
  });

  it("uses the Mussel Rock segment 16921962", () => {
    expect(MUSSEL_ROCK_SEGMENT_ID).toBe(16921962);
    expect(a.fitness?.mussel_rock?.segment_id).toBe(16921962);
  });

  it("counts the cutoff day, not the day after, and drops hidden and private rides", () => {
    const cur = eligible(U.a, "2030-01-01", CUTOFF);
    expect(a.intro.rides).toBe(cur.length);
    expect(a.intro.distance_meters).toBeCloseTo(
      cur.reduce((s, r) => s + r.distance_meters, 0),
      0,
    );
    expect(cur.some((r) => r.id === onCutoff.id)).toBe(true);
    expect(a.flags).not.toContain("extreme_distance");
    // Previous window ends one year before the cutoff (2029-11-30 counts).
    const prev = eligible(U.a, "2029-01-01", "2029-11-30");
    const row = a.yoy!.rows.find((r) => r.key === "rides")!;
    expect(row).toEqual({
      key: "rides",
      current: cur.length,
      previous: prev.length,
    });
    expect(prev.length).toBe(9);
  });

  it("an earlier cutoff moves both windows", async () => {
    const w = (await compute(U.a, YEAR, "2030-06-30"))!;
    expect(w.cutoff).toBe("2030-06-30");
    expect(w.intro.rides).toBe(
      eligible(U.a, "2030-01-01", "2030-06-30").length,
    );
    const prev = w.yoy!.rows.find((r) => r.key === "rides")!.previous;
    expect(prev).toBe(eligible(U.a, "2029-01-01", "2029-06-30").length);
  });

  it("fills every yoy row", () => {
    const keys = a.yoy!.rows.map((r) => r.key);
    expect(keys).toEqual([
      "rides",
      "distance_meters",
      "elevation_meters",
      "moving_seconds",
      "ride_days",
      "avg_speed_mps",
      "longest_week_streak",
      "routes_ridden",
      "longest_ride_meters",
      "partners",
      "shared_rides",
      "biggest_group",
      "avg_real_watts",
      "earliest_start_minute",
      "kudos",
    ]);
    const get = (k: string) => a.yoy!.rows.find((r) => r.key === k)!;
    expect(get("routes_ridden")).toMatchObject({ current: 3, previous: 1 });
    expect(get("partners")).toMatchObject({ current: 2, previous: 0 });
    expect(get("shared_rides")).toMatchObject({ current: 10, previous: 0 });
    expect(get("longest_ride_meters").current).toBe(170000);
    expect(get("avg_real_watts").previous).toBe(190);
    expect(get("biggest_group").current).toBe(2);
    expect(a.yoy!.thin_previous).toBe(false);
  });

  it("finds the tow truck and the coffee-pace partner", () => {
    expect(a.puller?.partner.user_id).toBe(U.b);
    expect(a.puller?.shared_rides).toBe(5);
    expect(a.puller?.delta_mps).toBeCloseTo(1.5, 3);
    expect(a.scenic?.partner.user_id).toBe(U.c);
    expect(a.scenic?.delta_mps).toBeCloseTo(-1.5, 3);
    const chips = Object.fromEntries(
      a.crew!.top.map((m) => [m.user_id, m.chip]),
    );
    expect(chips[U.b]).toBe("puller");
    expect(chips[U.c]).toBe("scenic");
  });

  it("counts the riders each rider tows, with a leaderboard", async () => {
    // A rode 1.5 m/s faster with B (B tows A); B rode 1.0 m/s faster with A
    // (8.5 vs 7.5 alone, A tows B). C rode at A's pace: tows nobody.
    expect(a.tow?.riders).toBe(1);
    const l = a.tow!.ladder;
    expect(l).toMatchObject({ archetype: "tow", metric: "tow_riders" });
    expect(l.rows.map((r) => [r.user_id, r.value, r.rank, r.me])).toEqual([
      [U.a, 1, 1, true],
      [U.b, 1, 1, false],
    ]);
    expect(JSON.stringify(l)).not.toContain(U.e);
    expect(slidesFor(a).indexOf("tow")).toBe(slidesFor(a).indexOf("crew") + 1);
    // The leaderboard is personal: C rode only with A, so C's has A alone,
    // too few to show (B tows A but never rode with C).
    const c = (await compute(U.c))!;
    expect(c.crew).not.toBeNull();
    expect(c.tow ?? null).toBeNull();
  });

  it("leaves the deauthorized rider out of every list", async () => {
    expect(await compute(U.e)).toBeNull();
    const json = JSON.stringify(a);
    expect(json).not.toContain(U.e);
    expect(a.crew!.partner_count).toBe(2);
    const b = (await compute(U.b))!;
    expect(JSON.stringify(b)).not.toContain(U.e);
  });

  it("ranks podiums with competition ranking and ties", async () => {
    // F: #2 by Skyline rides (tied with B and G), #1 earliest (all tied),
    // #3 fastest — only the best two Skyline podiums are kept.
    const f = (await compute(U.f))!;
    const fSky = f.podiums.filter((p) => p.route === "skyline");
    expect(fSky.map((p) => [p.category, p.rank])).toEqual([
      ["earliest", 1],
      ["most_rides", 2],
    ]);
    const sky = fSky.find((p) => p.category === "most_rides")!;
    expect(sky.top.map((t) => [t.user_id, t.rank])).toEqual([
      [U.a, 1],
      [U.g, 2], // ties are listed by name: Wally, Wes, Wim
      [U.b, 2],
      [U.f, 2],
    ]);
    const c = (await compute(U.c))!;
    expect(
      c.podiums.find(
        (p) => p.category === "most_rides" && p.route === "skyline",
      ),
    ).toBeUndefined(); // rank 5
  });

  it("ranks most watts by average watts, leaving out Strava's estimates", async () => {
    // B 260 (source unknown), G 250 (unknown), A 218 (power meter); C's 400
    // are Strava estimates and do not count.
    const b = (await compute(U.b))!;
    const w = b.podiums.find(
      (p) => p.category === "most_watts" && p.route === "skyline",
    )!;
    expect(w.top.map((t) => [t.user_id, t.value, t.rank])).toEqual([
      [U.b, 260, 1],
      [U.g, 250, 2],
      [U.a, 218, 3],
    ]);
  });

  it("ranks memorable rides by kudos and comments, with who was there", () => {
    const m = a.memorable!.rides;
    expect(m.map((r) => r.score)).toEqual(
      [...m.map((r) => r.score)].sort((x, y) => y - x),
    );
    // The epic ride: 40 kudos + 3 x 6 comments.
    expect(m[0].score).toBe(58);
    const shared = m.find((r) => r.group_size > 1);
    if (shared) expect(shared.riders?.length).toBeGreaterThan(0);
    for (const r of m) expect(Array.isArray(r.riders)).toBe(true);
  });

  it("fills the community wall and stats", () => {
    const c = a.community;
    expect(c.people!.map((p) => p.user_id)).not.toContain(U.e);
    expect(c.people!.length).toBe(c.riders);
    expect(c.solo_rides).toBeGreaterThan(0);
    expect(c.busiest_weekday?.rides).toBeGreaterThan(0);
    expect(c.busiest_month?.rides).toBeGreaterThan(0);
    expect(c.busiest_day?.riders).toBeGreaterThanOrEqual(2);
  });

  it("ranks Mussel Rock among opted-in riders with segment data only", () => {
    // F (720) is opted in but has efforts for only 75 % of its Skyline rides.
    const m = a.podiums.find((p) => p.category === "mussel_rock")!;
    expect(m.top.map((t) => [t.user_id, t.value])).toEqual([
      [U.b, 600],
      [U.a, 640],
      [U.g, 800],
    ]);
    expect(m.rank).toBe(2);
    // PRs are Strava's (pr_rank 1 on upload): 680, 650 and 640. Only the
    // year's best is stored (062), so the timeline shows that one.
    expect(a.fitness!.mussel_rock).toMatchObject({
      best_seconds: 640,
      efforts: 4,
      is_pr: true,
      new_bests: 3,
    });
    expect(a.fitness!.mussel_rock).not.toHaveProperty("first_seconds");
    expect(
      a
        .fitness!.pr_timeline.items.filter((i) => i.kind === "mussel_rock")
        .map((i) => i.value),
    ).toEqual([640]);
    expect(a.fitness!.headline?.key).not.toBe("mussel_rock");
  });

  it("trusts Strava's PR flag, not the efforts stored here", async () => {
    // B has no earlier effort stored, but Strava did not mark 600 as a PR.
    const b = (await compute(U.b))!;
    expect(b.fitness?.mussel_rock ?? null).toMatchObject({
      best_seconds: 600,
      is_pr: false,
      new_bests: 0,
    });
  });

  it("hides Mussel Rock when under 90 % of Skyline rides have segment data", async () => {
    const f = (await compute(U.f))!;
    expect(f.fitness?.mussel_rock ?? null).toBeNull();
    expect(f.flags).toContain("mussel_rock_partial");
    expect(a.flags).not.toContain("mussel_rock_partial");
  });

  it("counts solo rides from SF2G pairs and Strava's athlete count", () => {
    const shared = new Set(pairs.flatMap(([x, y]) => [x, y]).map((r) => r.id));
    const cur = eligible(U.a, "2030-01-01", CUTOFF);
    const sf2g = cur.filter((r) => !shared.has(r.id));
    expect(a.solo).toMatchObject({
      rides: cur.length,
      sf2g_solo: sf2g.length,
      strava_solo: 3,
      strava_known: 4,
      both_solo: 3,
    });
    // Podium: no SF2G partner and Strava saw nobody else (or doesn't say).
    const l = a.solo!.ladder!;
    expect(l.metric).toBe("solo_both");
    const me = l.rows.find((r) => r.me)!;
    expect(me.value).toBe(
      sf2g.filter((r) => (r.athlete_count ?? 1) === 1).length,
    );
    expect(l.rows.map((r) => r.value)).toEqual(
      [...l.rows.map((r) => r.value)].sort((x, y) => y - x),
    );
    expect(l.rows.length).toBeLessThanOrEqual(11);
    expect(JSON.stringify(l)).not.toContain(U.e);
    // No solo slide: its leaderboard sits on the podiums slide.
    expect(slidesFor(a)).toContain("podiums");
  });

  it("applies archetype precedence and the part-time subline", async () => {
    expect(a.archetype.key).toBe("route_hero");
    expect(a.archetype.secondary).toBe("route_royalty");
    // One leaderboard per archetype shown, ranked by what earned it.
    expect(a.archetype.ladders.map((l) => [l.archetype, l.metric])).toEqual([
      ["route_hero", "speed"],
      ["route_royalty", "route_rides"],
    ]);
    expect(a.archetype.ladders[1].rows[0]).toMatchObject({
      user_id: U.a,
      rank: 1,
      me: true,
    });
    for (const l of a.archetype.ladders) {
      expect(l.rows.length).toBeGreaterThanOrEqual(2);
      expect(l.rows.some((r) => r.me)).toBe(true);
    }
    const d = (await compute(U.d))!;
    expect(d.archetype.key).toBe("fresh_legs");
    expect(d.yoy).toBeNull();
    expect(d.intro.first_year).toBe(true);
  });

  it("gives a one-ride rider the short deck", async () => {
    const d = (await compute(U.d))!;
    expectValid(d);
    expect(d.summary.short).toBe(true);
    expect(d.fitness).toBeNull();
    expect(d.epic).toBeNull();
    expect(d.memorable).toBeNull();
    expect(d.crew).toBeNull();
    expect(d.puller).toBeNull();
    expect(d.scenic).toBeNull();
    expect(d.effect).toBeNull();
    expect(d.intro.highlight_ride?.route).toBe("bayway");
    expect(d.flags).toEqual(
      expect.arrayContaining([
        "short_deck",
        "no_partners",
        "no_power",
        "no_photos",
      ]),
    );
    // Everyone gets the solo stat (on the summary), even a short deck.
    expect(d.solo).toMatchObject({ rides: 1, sf2g_solo: 1 });
    expect(d.tow ?? null).toBeNull();
    expect(slidesFor(d)).toEqual([
      "intro",
      "archetype",
      "community",
      "summary",
      "vote",
    ]);
  });

  it("calls out the epic ride and the weird route", () => {
    expect(a.epic!.ride.strava_activity_id).toBe(epicRide.strava_activity_id);
    expect(a.epic!.tier).toBe("crazy");
    expect(a.epic!.weird_routes).toEqual([
      { route: "royale", rides: 1, riders: 1 },
    ]);
    expect(a.epic!.community_rank).toBe(1);
    expect(a.memorable!.rides[0].strava_activity_id).toBe(
      epicRide.strava_activity_id,
    );
    expect(a.memorable!.rides[0].reasons).toEqual(
      expect.arrayContaining(["epic", "longest", "first_on_route"]),
    );
    expect(a.memorable!.rides[0]).toMatchObject({
      elevation_meters: expect.any(Number),
      moving_seconds: epicRide.moving_time_seconds,
    });
  });

  it("shows fitness progress within the year", () => {
    const f = a.fitness!;
    expect(f.route).toBe("skyline");
    expect(f.watts_estimated).toBe(false);
    expect(f.by_month.length).toBeGreaterThanOrEqual(3);
    expect(f.improvements.map((i) => i.key)).toEqual(
      expect.arrayContaining(["speed", "time_to_office"]),
    );
    expect(f.improvements.map((i) => i.key)).not.toContain("mussel_rock");
    expect(f.vs_previous).not.toBeNull();
    expect(f.office?.company).toBe("apple");
  });

  it("returns null fitness under 6 main-route rides", async () => {
    const c = (await compute(U.c))!;
    // C has 7 skyline rides of 58 km at 7 m/s (≈ 2.3 h), so fitness exists;
    // with an early cutoff only the 5 shared rides count.
    expect(c.fitness).not.toBeNull();
    const early = (await compute(U.c, YEAR, "2030-04-30"))!;
    expect(early.intro.rides).toBe(5);
    expect(early.fitness).toBeNull();
  });

  it("picks photo backgrounds only from rides with photos", () => {
    const withPhotos = new Set(
      eligible(U.a, "2030-01-01", CUTOFF)
        .filter((r) => (r.photo_count ?? 0) > 0)
        .map((r) => r.strava_activity_id),
    );
    const used = Object.values(a.backgrounds);
    expect(used.length).toBeGreaterThan(0);
    for (const id of used) expect(withPhotos.has(id!)).toBe(true);
    expect(a.backgrounds.epic).toBe(epicRide.strava_activity_id);
    // Two photo rides: neither may serve more than its share while one is unused.
    expect(new Set(used).size).toBe(2);
  });
});

describe("generate_wrapped", () => {
  it("generates every stale rider, keeps dismissal across regeneration", async () => {
    await check(
      db
        .from("wrapped_years")
        .insert({ year: YEAR, cutoff: CUTOFF, generation: 1 }),
    );
    let remaining = 1;
    let calls = 0;
    while (remaining > 0 && calls < 20) {
      const { data, error } = await db.rpc("generate_wrapped", {
        p_year: YEAR,
        p_limit: 3,
      });
      expect(error).toBeNull();
      remaining = data as number;
      calls++;
    }
    expect(remaining).toBe(0);
    const rows = await check(
      db
        .from("wrapped")
        .select("user_id, generation, data, error")
        .eq("year", YEAR),
    );
    const ids = rows!.map((r) => r.user_id).sort();
    expect(ids).toEqual([U.a, U.b, U.c, U.d, U.f, U.g].sort());
    expect(rows!.every((r) => r.error === null && r.data !== null)).toBe(true);

    await check(
      db
        .from("wrapped")
        .update({ dismissed_at: "2030-12-02T00:00:00Z" })
        .eq("year", YEAR)
        .eq("user_id", U.a),
    );
    await check(
      db.from("wrapped_years").update({ generation: 2 }).eq("year", YEAR),
    );
    const { data: left } = await db.rpc("generate_wrapped", {
      p_year: YEAR,
      p_limit: 100,
    });
    expect(left).toBe(0);
    const row = await check(
      db
        .from("wrapped")
        .select("generation, dismissed_at")
        .eq("year", YEAR)
        .eq("user_id", U.a)
        .single(),
    );
    expect(row!.generation).toBe(2);
    expect(row!.dismissed_at).not.toBeNull();
  });

  it("fails for a year without a wrapped_years row", async () => {
    const { error } = await db.rpc("generate_wrapped", {
      p_year: 1999,
      p_limit: 1,
    });
    expect(error).not.toBeNull();
  });
});

describe("per-rider publish and the next-year vote", () => {
  // Uses the rows generate_wrapped wrote above; the year is unpublished.
  it("publishes one rider's deck alone, and hides it again", async () => {
    const status = async () =>
      (await db.rpc("wrapped_status", { p_user: U.b })).data as unknown[];
    expect(await status()).toEqual([]);
    const { data: ok } = await db.rpc("admin_wrapped_release", {
      p_user: U.b,
      p_year: YEAR,
      p_released: true,
    });
    expect(ok).toBe(true);
    expect(await status()).toHaveLength(1);
    const { data: deck } = await db.rpc("wrapped_for_rider", {
      p_user: U.b,
      p_year: YEAR,
    });
    expect(deck).not.toBeNull();
    const { data: other } = await db.rpc("wrapped_for_rider", {
      p_user: U.c,
      p_year: YEAR,
    });
    expect(other).toBeNull();
    await db.rpc("admin_wrapped_release", {
      p_user: U.b,
      p_year: YEAR,
      p_released: false,
    });
    expect(await status()).toEqual([]);
    const { error } = await anon.rpc("admin_wrapped_release", {
      p_user: U.b,
      p_year: YEAR,
      p_released: true,
    });
    expect(error).not.toBeNull();
  });

  it("keeps one vote per rider and returns the split with faces", async () => {
    type R = {
      mine: string | null;
      more: { count: number; riders: { user_id: string }[] };
      less: { count: number; riders: { user_id: string }[] };
    };
    const vote = async (u: string, c: string) => {
      const { data, error } = await db.rpc("wrapped_vote", {
        p_user: u,
        p_year: YEAR,
        p_choice: c,
      });
      if (error) throw new Error(error.message);
      return data as unknown as R;
    };
    await vote(U.a, "more");
    await vote(U.b, "less");
    const r = await vote(U.b, "more"); // changed their mind
    expect(r.mine).toBe("more");
    expect(r.more.count).toBe(2);
    expect(r.less.count).toBe(0);
    expect(r.more.riders[0].user_id).toBe(U.b); // the rider first
    const { error: bad } = await db.rpc("wrapped_vote", {
      p_user: U.e,
      p_year: YEAR,
      p_choice: "more",
    });
    expect(bad).not.toBeNull(); // no Wrapped
    const { error: anonErr } = await anon.rpc("wrapped_vote_results", {
      p_user: U.a,
      p_year: YEAR,
    });
    expect(anonErr).not.toBeNull();
  });
});

describe("admin_wrapped_refresh_strava", () => {
  it("queues a history re-fetch per active rider and the year's missing segment efforts", async () => {
    const before = await check(
      db
        .from("sync_jobs")
        .select("id")
        .order("id", { ascending: false })
        .limit(1),
    );
    const maxId = before?.[0]?.id ?? 0;
    try {
      // F's two unfetched rides were already queued by the insert trigger.
      await db
        .from("sync_jobs")
        .delete()
        .eq("kind", "segment_efforts")
        .in("user_id", [U.f]);
      const { data, error } = await db.rpc("admin_wrapped_refresh_strava", {
        p_year: YEAR,
      });
      expect(error).toBeNull();
      expect(data).toMatchObject({ segment_efforts: 2 });
      const jobs = await check(
        db
          .from("sync_jobs")
          .select("kind, user_id, payload")
          .gt("id", maxId)
          .in("user_id", ALL_USERS),
      );
      const backfill = new Set(
        jobs!.filter((j) => j.kind === "backfill").map((j) => j.user_id),
      );
      expect(backfill.has(U.a)).toBe(true);
      // This year only: the drain stops paging at 1 January.
      const aJob = jobs!.find(
        (j) => j.kind === "backfill" && j.user_id === U.a,
      );
      expect((aJob!.payload as { until?: number }).until).toBe(
        Date.UTC(YEAR, 0, 1) / 1000,
      );
      expect(backfill.has(U.e)).toBe(false); // deauthorized
      const segRides = jobs!
        .filter((j) => j.kind === "segment_efforts")
        .map((j) => (j.payload as { ride_id: string }).ride_id)
        .sort();
      expect(segRides).toEqual(
        rides
          .filter(
            (r) =>
              r.user_id === U.f &&
              r.segment_efforts_fetched_at === null &&
              r.ride_date.startsWith("2030"),
          )
          .map((r) => r.id)
          .sort(),
      );
      const { error: anonErr } = await anon.rpc(
        "admin_wrapped_refresh_strava",
        {
          p_year: YEAR,
        },
      );
      expect(anonErr).not.toBeNull();
    } finally {
      await db.from("sync_jobs").delete().gt("id", maxId);
    }
  });

  it("covers every later year from an earlier one, and no earlier year", async () => {
    const before = await check(
      db
        .from("sync_jobs")
        .select("id")
        .order("id", { ascending: false })
        .limit(1),
    );
    const maxId = before?.[0]?.id ?? 0;
    const unfetched = rides
      .filter(
        (r) =>
          r.user_id === U.f &&
          r.segment_efforts_fetched_at === null &&
          r.ride_date.startsWith(String(YEAR)),
      )
      .map((r) => r.id)
      .sort();
    const queued = async () =>
      (await check(
        db
          .from("sync_jobs")
          .select("payload")
          .eq("kind", "segment_efforts")
          .eq("user_id", U.f)
          .eq("status", "queued"),
      ))!
        .map((j) => (j.payload as { ride_id: string }).ride_id)
        .sort();
    try {
      await db
        .from("sync_jobs")
        .delete()
        .eq("kind", "segment_efforts")
        .in("user_id", [U.f]);
      // A later year's refresh leaves this year's rides alone.
      const later = await db.rpc("admin_wrapped_refresh_strava", {
        p_year: YEAR + 1,
      });
      expect(later.error).toBeNull();
      expect(await queued()).toEqual([]);
      // An earlier year's refresh queues them.
      const earlier = await db.rpc("admin_wrapped_refresh_strava", {
        p_year: YEAR - 5,
      });
      expect(earlier.error).toBeNull();
      expect(await queued()).toEqual(unfetched);
    } finally {
      await db.from("sync_jobs").delete().gt("id", maxId);
    }
  });
});
