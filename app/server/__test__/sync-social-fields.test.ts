import { describe, it, expect } from "vitest";
import { activityToRideInsert } from "../sync";
import type { StravaActivitySummary } from "../../lib/strava";

const base: StravaActivitySummary = {
  id: 1,
  name: "SF2G",
  type: "Ride",
  sport_type: "Ride",
  distance: 70000,
  moving_time: 9000,
  elapsed_time: 9600,
  total_elevation_gain: 900,
  start_date: "2026-06-01T13:00:00Z",
  start_date_local: "2026-06-01T06:00:00Z",
  timezone: "(GMT-08:00) America/Los_Angeles",
  start_latlng: null,
  end_latlng: null,
  average_speed: 7.7,
  max_speed: 18,
  map: { id: "a1", summary_polyline: null, resource_state: 2 },
  commute: true,
  manual: false,
  private: false,
  trainer: false,
};

describe("activityToRideInsert — social and achievement fields", () => {
  it("stores kudos, comments, photos, group size, PRs and device_watts", () => {
    const ride = activityToRideInsert("u1", {
      ...base,
      kudos_count: 42,
      comment_count: 5,
      total_photo_count: 3,
      athlete_count: 8,
      pr_count: 2,
      achievement_count: 6,
      average_watts: 210,
      device_watts: true,
    });
    expect(ride).toMatchObject({
      kudos_count: 42,
      comment_count: 5,
      photo_count: 3,
      athlete_count: 8,
      pr_count: 2,
      achievement_count: 6,
      device_watts: true,
    });
  });

  it("stores nulls when Strava omits them, and keeps estimated power apart", () => {
    const ride = activityToRideInsert("u1", {
      ...base,
      average_watts: 180,
      device_watts: false,
    });
    expect(ride).toMatchObject({
      kudos_count: null,
      comment_count: null,
      photo_count: null,
      athlete_count: null,
      pr_count: null,
      achievement_count: null,
      device_watts: false,
    });
    expect(activityToRideInsert("u1", base).device_watts).toBeNull();
  });
});
