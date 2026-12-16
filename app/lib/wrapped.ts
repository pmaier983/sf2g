/**
 * SF2G Wrapped: the per-rider yearly snapshot (docs/wrapped/PLAN.md §5).
 *
 * These types mirror exactly what `wrapped_build` (migration 058) returns.
 * Units are SI: meters, seconds, m/s. Dates are "YYYY-MM-DD" (LA calendar).
 */
import { todayInLA } from "./dates";

export type RouteKey =
  | "bayway"
  | "skyline"
  | "hmbw"
  | "royale"
  | "fleaway"
  | "mebw"
  | "febw";

export const MAIN_ROUTES: RouteKey[] = ["bayway", "skyline", "hmbw"];
export const WEIRD_ROUTES: RouteKey[] = ["royale", "fleaway", "mebw", "febw"];

/** Strava segment the plan calls "Mussel Rock" (not 3099879). */
export const MUSSEL_ROCK_SEGMENT_ID = 16921962;

export interface WrappedPerson {
  user_id: string;
  name: string;
  avatar_url: string | null;
}

export interface WrappedRideRef {
  strava_activity_id: number;
  name: string | null;
  ride_date: string;
  route: RouteKey;
  distance_meters: number;
}

export interface Intro {
  rides: number;
  distance_meters: number;
  elevation_meters: number;
  moving_seconds: number;
  ride_days: number;
  main_route: RouteKey;
  per_route: Partial<Record<RouteKey, number>>;
  /** SF2G distance / Earth's circumference (40,075 km). */
  earth_fraction: number;
  everests: number;
  energy_kwh: number | null;
  /** Hours of one ~700 W data-centre AI chip. */
  ai_chip_hours: number | null;
  first_year: boolean;
  /** Short deck only: the ride to lead with. */
  highlight_ride: (WrappedRideRef & { group_size: number }) | null;
}

export type ArchetypeKey =
  | "fresh_legs"
  | "connector"
  | "route_hero"
  | "route_royalty"
  | "hmb_lunatic"
  | "route_roulette"
  | "welcoming_committee"
  | "early_bird"
  | "comeback"
  | "purist"
  | "regular"
  | "lone_wolf"
  | "rider";

export interface LadderRow extends WrappedPerson {
  value: number;
  rank: number;
  me: boolean;
}

/** What an archetype leaderboard ranks by (migration 060, wrapped_ladder). */
export type LadderMetric =
  | "partners"
  | "speed"
  | "start_minute"
  | "hmbw_rides"
  | "routes"
  | "welcome_rides"
  | "rides_gained"
  | "weeks"
  | "solo_rides"
  | "first_year_rides"
  | "route_rides"
  /** solo slide: no SF2G partner and Strava saw nobody else (migration 061) */
  | "solo_both"
  /** tow slide: riders this rider made >= 0.2 m/s faster (migration 066) */
  | "tow_riders";

export interface ArchetypeLadder {
  /** The archetype it ranks, or the solo / tow slide's podium. */
  archetype: ArchetypeKey | "solo" | "tow";
  metric: LadderMetric;
  route: RouteKey | null;
  lower_better: boolean;
  /** Top 10 (top 3 before migration 061), plus the rider when lower. */
  rows: LadderRow[];
}

/**
 * Riding alone (migration 061). Two views, neither proof: no other SF2G
 * rider's ride paired with it, and Strava's athlete_count = 1 (nobody else on
 * Strava matched, SF2G or not). Strava counts are over `strava_known` rides.
 */
export interface Solo {
  rides: number;
  sf2g_solo: number;
  strava_solo: number;
  strava_known: number;
  both_solo: number;
  ladder: ArchetypeLadder | null;
}

/**
 * Tow truck (migration 066): riders who rode >= 0.2 m/s faster with this
 * rider than without (2+ shared rides; the puller chip's bar), and the
 * leaderboard of that count. Only for riders with a crew.
 */
export interface Tow {
  riders: number;
  ladder: ArchetypeLadder;
}

export interface Archetype {
  key: ArchetypeKey;
  route: RouteKey;
  secondary: ArchetypeKey | null;
  route_rank: number | null;
  route_riders: number | null;
  route_rides: number | null;
  /** One leaderboard per archetype shown: main first, then part-time. */
  ladders: ArchetypeLadder[];
}

export type BadgeKey = "top_10" | "majority" | "top_25";

export interface Badge {
  key: BadgeKey;
  basis: "rides" | "distance";
  rank: number | null;
  of: number | null;
}

export interface ShareOfRiding {
  my_distance: number;
  my_rides: number;
  community_avg_distance: number;
  community_median_distance: number;
  community_avg_rides: number;
  sf2g_share_rides: number;
  sf2g_share_distance: number;
  rank_rides: number;
  rank_distance: number;
  riders: number;
  percentile_rides: number;
  percentile_distance: number;
  /** Strongest first. Empty = no badge. */
  badges: Badge[];
}

export type YoyKey =
  | "rides"
  | "distance_meters"
  | "elevation_meters"
  | "moving_seconds"
  | "ride_days"
  | "avg_speed_mps"
  | "longest_week_streak"
  | "routes_ridden"
  | "longest_ride_meters"
  | "partners"
  | "shared_rides"
  | "biggest_group"
  | "avg_real_watts"
  | "earliest_start_minute"
  | "kudos";

export interface YoyRow {
  key: YoyKey;
  current: number | null;
  previous: number | null;
}

export interface Yoy {
  thin_previous: boolean;
  /** First SF2G ever was last year (migration 067; absent before). */
  first_full_year?: boolean;
  rows: YoyRow[];
}

export interface FitnessHalf {
  rides: number;
  speed_mps: number | null;
  watts: number | null;
  heartrate: number | null;
  watts_per_beat: number | null;
}

export interface FitnessMonth {
  month: string; // "YYYY-MM"
  rides: number;
  watts: number | null;
  heartrate?: number | null;
  speed_mps: number | null;
  watts_per_beat?: number | null;
  office_seconds: number | null;
}

export type ImprovementKey =
  | "mussel_rock"
  | "watts"
  | "heartrate"
  | "watts_per_beat"
  | "speed"
  | "time_to_office";

export interface Improvement {
  key: ImprovementKey;
  early: number;
  late: number;
  /** Relative change, positive = better (for times: shorter). */
  change: number;
  status: "better" | "steady";
}

export type FitnessHeadline =
  | { key: "mussel_rock"; seconds: number; change: number }
  | (Omit<Improvement, "key"> & {
      key: "watts_per_beat" | "watts" | "speed" | "time_to_office";
    })
  | { key: "best_month"; month: string | null };

export interface MusselRock {
  segment_id: number;
  best_seconds: number;
  best_date: string;
  best_strava_activity_id: number;
  efforts: number;
  is_pr: boolean;
  new_bests: number;
}

export interface Office {
  basis: "office" | "route";
  company: string | null;
  route: RouteKey;
  rides: number;
  early_seconds: number;
  late_seconds: number;
  fastest_seconds: number;
  fastest_strava_activity_id: number;
}

export interface Fitness {
  route: RouteKey;
  rides: number;
  watts_estimated: boolean;
  speed_basis: "shared" | "all";
  early: FitnessHalf;
  late: FitnessHalf;
  by_month: FitnessMonth[];
  office: Office | null;
  improvements: Improvement[];
  headline: FitnessHeadline;
  mussel_rock: MusselRock | null;
  fastest_commute_seconds: number | null;
  strava_pr_count: number | null;
  pr_timeline: {
    count: number;
    items: { date: string; kind: "speed" | "mussel_rock"; value: number }[];
  };
  vs_previous: {
    watts: number | null;
    heartrate: number | null;
    office_seconds: number | null;
    mussel_rock_best_seconds: number | null;
    months: FitnessMonth[] | null;
  } | null;
}

export interface EpicRideCard {
  strava_activity_id: number;
  name: string | null;
  ride_date: string;
  route: RouteKey;
  speed_mps: number;
  moving_time_seconds: number;
  distance_meters: number;
  companions: WrappedPerson[];
}

export interface Epic {
  ride: WrappedRideRef & {
    elevation_gain_meters: number;
    moving_time_seconds: number;
    group_size: number;
    companions: WrappedPerson[];
  };
  tier: "crazy" | "big" | "longest";
  median_distance_meters: number;
  weird_routes: { route: RouteKey; rides: number; riders: number }[];
  fastest: EpicRideCard | null;
  slowest: EpicRideCard | null;
  community_rank: number | null;
}

export interface CrewMember extends WrappedPerson {
  shared_rides: number;
  last_ride_date: string;
  delta_mps: number | null;
  chip: "puller" | "scenic" | null;
}

export interface GroupRef {
  group_ride_id: string;
  ride_date: string;
  route: RouteKey;
  rider_count: number;
  strava_activity_id?: number;
}

export interface Crew {
  /** Up to 5; the first is the best buddy. */
  top: CrewMember[];
  partner_count: number;
  shared_rides: number;
  biggest_group: GroupRef | null;
}

export interface PaceBuddy {
  partner: WrappedPerson;
  shared_rides: number;
  delta_mps: number;
}

export interface Effect {
  riders: number;
  avg_delta_mps: number;
}

export type MemorableReason =
  | "epic"
  | "longest"
  | "fastest_on_route"
  | "first_on_route"
  | "big_group"
  | "kudos"
  | "comments"
  | "photos";

export interface MemorableRide extends WrappedRideRef {
  elevation_meters?: number;
  moving_seconds?: number;
  kudos_count: number | null;
  comment_count: number | null;
  group_size: number;
  group_ride_id: string | null;
  photo_count: number | null;
  /** kudos + 3 x comments (migration 067) */
  score: number;
  reasons: MemorableReason[];
  /** Other SF2G riders on the ride (migration 067; absent before). */
  riders?: WrappedPerson[];
}

export interface Memorable {
  rides: MemorableRide[];
  kudos_total: number | null;
  comment_total: number | null;
}

export type PodiumCategory =
  | "most_rides"
  | "fastest"
  | "most_watts"
  | "earliest"
  | "longest_streak"
  | "most_partners"
  | "most_distance"
  | "most_rides_overall"
  | "mussel_rock"
  | "top_commuter";

export interface Podium {
  category: PodiumCategory;
  route: RouteKey | null;
  company: string | null;
  rank: number;
  value: number;
  riders: number;
  top: (WrappedPerson & { value: number; rank: number })[];
}

export interface Community {
  riders: number;
  new_riders: number;
  total_rides: number;
  total_distance_meters: number;
  mean_distance_meters: number | null;
  median_distance_meters: number | null;
  group_rides: number;
  biggest_group: GroupRef | null;
  fitness_trend: { median_change: number; riders: number } | null;
  /** Migration 067 (absent on older snapshots): everyone who rode, and more. */
  people?: WrappedPerson[];
  total_elevation_meters?: number;
  total_moving_seconds?: number;
  solo_rides?: number;
  kudos_total?: number;
  busiest_day?: { ride_date: string; riders: number } | null;
  /** ISO weekday: 1 = Monday */
  busiest_weekday?: { isodow: number; rides: number } | null;
  busiest_month?: { month: number; rides: number } | null;
}

export type Nudge =
  | { kind: "beat_last_year"; rides_needed: number; previous_rides: number }
  | { kind: "ride_with"; user: WrappedPerson; route: RouteKey; rides: number };

export interface Summary {
  name: string;
  archetype: ArchetypeKey;
  route: RouteKey;
  rides: number;
  distance_meters: number;
  best_buddy: CrewMember | null;
  podiums: {
    category: PodiumCategory;
    route: RouteKey | null;
    company: string | null;
    rank: number;
  }[];
  epic: {
    distance_meters: number;
    tier: Epic["tier"];
    ride_date: string;
    route: RouteKey;
  } | null;
  fitness_headline: FitnessHeadline | null;
  certified: Badge | null;
  nudge: Nudge | null;
  short: boolean;
}

export type WrappedFlag =
  | "short_deck"
  | "no_partners"
  | "no_power"
  | "estimated_watts"
  | "thin_previous"
  | "extreme_distance"
  | "extreme_speed"
  | "no_photos"
  | "name_missing"
  /** Mussel Rock hidden: segment efforts missing for > 10 % of Skyline rides */
  | "mussel_rock_partial";

export const WRAPPED_FLAGS: WrappedFlag[] = [
  "short_deck",
  "no_partners",
  "no_power",
  "estimated_watts",
  "thin_previous",
  "extreme_distance",
  "extreme_speed",
  "no_photos",
  "name_missing",
  "mussel_rock_partial",
];

export type SlideKey =
  | "intro"
  | "archetype"
  | "fitness"
  | "yoy"
  | "epic"
  | "crew"
  | "tow"
  | "memorable"
  | "podiums"
  | "community"
  | "summary"
  | "vote"
  | "lookback";

export interface WrappedData {
  version: 1;
  year: number;
  cutoff: string;
  rider: WrappedPerson;
  intro: Intro;
  archetype: Archetype;
  share_of_riding: ShareOfRiding;
  fitness: Fitness | null;
  yoy: Yoy | null;
  epic: Epic | null;
  crew: Crew | null;
  puller: PaceBuddy | null;
  scenic: PaceBuddy | null;
  effect: Effect | null;
  /** Absent on snapshots generated before migration 066. */
  tow?: Tow | null;
  memorable: Memorable | null;
  /** Absent on snapshots generated before migration 061. */
  solo?: Solo | null;
  podiums: Podium[];
  community: Community;
  /** slide key -> strava_activity_id whose photo sits behind it */
  backgrounds: Partial<Record<SlideKey, number>>;
  summary: Summary;
  flags: WrappedFlag[];
}

/**
 * Slides in deck order; a slide is shown when its data is present (§5.0).
 * `lookback`: the rider has other years to open (not stored in the snapshot).
 */
export function slidesFor(
  d: WrappedData,
  opts: { lookback?: boolean } = {},
): SlideKey[] {
  const short = d.summary.short;
  const out: SlideKey[] = ["intro", "archetype"];
  if (!short && d.fitness) out.push("fitness");
  if (!short && d.yoy) out.push("yoy");
  if (!short && d.epic) out.push("epic");
  if (d.crew) out.push("crew");
  if (d.crew && d.tow) out.push("tow");
  if (!short && d.memorable) out.push("memorable");
  if (!short && (d.podiums.length > 0 || d.solo?.ladder)) out.push("podiums");
  out.push("community", "summary", "vote");
  if (opts.lookback) out.push("lookback");
  return out;
}

/** Status row for the session rider (fetchMyWrappedStatus). */
export interface WrappedStatus {
  year: number;
  published_at: string;
  dismissed: boolean;
  /** SF2G rides, archetype and main route that year (migration 068; /wrapped). */
  rides?: number | null;
  archetype?: ArchetypeKey | null;
  route?: string | null;
}

/** One row of the admin audit table (fetchWrappedAudit). */
export interface WrappedAuditRow {
  user_id: string;
  name: string;
  rides: number | null;
  generated_at: string;
  stale: boolean;
  dismissed: boolean;
  /** Published to this rider alone (migration 067). */
  released?: boolean;
  error: string | null;
  slides_present: SlideKey[];
  archetype: ArchetypeKey | null;
  flags: WrappedFlag[];
}

export interface WrappedYear {
  year: number;
  cutoff: string;
  generation: number;
  published_at: string | null;
  hold: boolean;
  /** From wrapped_years_overview (migration 069): decks generated, failed
   *  builds, decks published to one rider alone, riders still to generate. */
  decks?: number;
  errors?: number;
  released?: number;
  stale?: number;
}

export type WrappedYearStatusKind =
  | "published"
  | "building"
  | "empty"
  | "held"
  | "waiting"
  | "ready";

/** One line per year on /wrapped-audit: where the year stands. */
export function wrappedYearStatus(
  y: WrappedYear,
  now: Date,
): { kind: WrappedYearStatusKind; label: string } {
  if (y.published_at) {
    return {
      kind: "published",
      label: `Published ${todayInLA(new Date(y.published_at))}`,
    };
  }
  const stale = y.stale ?? 0;
  if (stale > 0) {
    return {
      kind: "building",
      label: `Building: ${stale} ${stale === 1 ? "rider" : "riders"} left`,
    };
  }
  if ((y.decks ?? 0) === 0) return { kind: "empty", label: "No decks yet" };
  if (y.hold) return { kind: "held", label: "On hold: publish by hand" };
  if (todayInLA(now) < wrappedLaunchDate(y.year)) {
    return { kind: "waiting", label: "Publishes on 16 December" };
  }
  return { kind: "ready", label: "Publishes within 5 minutes" };
}

/**
 * The popup: only the newest year a rider has, only from 15 December of that
 * year to 15 January of the next (LA calendar), and only until dismissed.
 * Past years never pop up; they live on /wrapped.
 */
export function shouldAutoOpen(
  statuses: WrappedStatus[],
  now: Date,
): WrappedStatus | null {
  const today = todayInLA(now);
  const due = statuses
    .filter((s) => !s.dismissed)
    .filter((s) => today >= `${s.year}-12-15` && today <= `${s.year + 1}-01-15`)
    .sort((a, b) => b.year - a.year);
  return due[0] ?? null;
}

/** The first day a year's Wrapped may go out to everyone (LA calendar). */
export function wrappedLaunchDate(year: number): string {
  return `${year}-12-16`;
}

/** "More or less SF2G next year?" (migration 067, wrapped_vote_results). */
export type VoteChoice = "more" | "less";

export interface VoteSide {
  count: number;
  /** Up to 60, the rider first, then riders with a photo. */
  riders: WrappedPerson[];
}

export interface VoteResults {
  mine: VoteChoice | null;
  more: VoteSide;
  less: VoteSide;
}
