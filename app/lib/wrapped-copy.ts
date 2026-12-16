/**
 * Every user-facing SF2G Wrapped string (docs/wrapped/PLAN.md §6).
 * OWNER DECISION: these are drafts — edit freely, components only read them.
 */
import type {
  ArchetypeKey,
  BadgeKey,
  ImprovementKey,
  LadderMetric,
  PodiumCategory,
  RouteKey,
  SlideKey,
  YoyKey,
} from "./wrapped";

export const ROUTE_NAMES: Record<RouteKey, string> = {
  bayway: "Bayway",
  skyline: "Skyline",
  hmbw: "Half Moon Bayway",
  royale: "Royale",
  fleaway: "Fleaway",
  mebw: "MEBW",
  febw: "FEBW",
};

export function routeName(route: string | null | undefined): string {
  return (route && ROUTE_NAMES[route as RouteKey]) || "SF2G";
}

/** Archetype titles; `{Route}` is the rider's main route. */
export const ARCHETYPE_TITLES: Record<ArchetypeKey, string> = {
  fresh_legs: "Fresh Legs",
  connector: "The Connector",
  route_hero: "{Route} Hero",
  route_royalty: "{Route} Royalty",
  hmb_lunatic: "Half Moon Lunatic",
  route_roulette: "Route Roulette",
  welcoming_committee: "The Welcoming Committee",
  early_bird: "{Route} Early Bird",
  comeback: "The Comeback",
  purist: "{Route} Purist",
  regular: "The Regular",
  lone_wolf: "The Lone Wolf",
  rider: "{Route} Rider",
};

export const ARCHETYPE_BLURBS: Record<ArchetypeKey, string> = {
  fresh_legs: "Your first year of SF2G. Welcome to the bunch.",
  connector: "One of SF2G's most connected riders.",
  route_hero: "One of the fastest on {Route} this year.",
  route_royalty: "Few people rode {Route} more than you.",
  hmb_lunatic: "You keep choosing the long way round the coast.",
  route_roulette: "Why pick one route when you can ride them all?",
  welcoming_committee:
    "You rode with more first-year SF2Gers than almost anyone.",
  early_bird: "You were on the road before most of {Route} woke up.",
  comeback: "Way more SF2Gs than last year. Welcome back.",
  purist: "{Route}, and only {Route}.",
  regular: "Week after week, you showed up.",
  lone_wolf: "Mostly solo, entirely committed.",
  rider: "You rode {Route}. That's the whole point.",
};

export function archetypeTitle(
  key: ArchetypeKey,
  route: string | null,
): string {
  return ARCHETYPE_TITLES[key].replaceAll("{Route}", routeName(route));
}

/**
 * Blurbs that claim first place, used only when the rider is #1 on the
 * archetype's leaderboard. Everyone else gets ARCHETYPE_BLURBS, which never
 * claims to beat everybody.
 */
export const ARCHETYPE_BLURBS_TOP: Partial<Record<ArchetypeKey, string>> = {
  connector: "Nobody rode with more different people than you.",
  route_hero: "The fastest on {Route} this year.",
  route_royalty: "Nobody rode {Route} more than you.",
  welcoming_committee: "You rode with more first-year SF2Gers than anyone.",
  early_bird: "First on the road on {Route}, every time.",
  route_roulette: "More routes than anyone. Why pick one?",
  hmb_lunatic: "More Half Moon Bayways than anyone. Lunatic.",
  regular: "More weeks on the bike than anyone.",
  comeback: "The biggest comeback in SF2G.",
};

/** `rank`: the rider's place on the archetype's leaderboard, if known. */
export function archetypeBlurb(
  key: ArchetypeKey,
  route: string | null,
  rank?: number | null,
): string {
  const text =
    (rank === 1 ? ARCHETYPE_BLURBS_TOP[key] : undefined) ??
    ARCHETYPE_BLURBS[key];
  return text.replaceAll("{Route}", routeName(route));
}

export const SLIDE_EYEBROWS: Record<SlideKey, string> = {
  intro: "Your year",
  archetype: "You are",
  fitness: "Did you get fitter?",
  yoy: "This year vs last",
  epic: "What the hell did you do?",
  crew: "Your crew",
  tow: "Tow truck",
  memorable: "Most memorable rides",
  podiums: "Podiums",
  community: "The community",
  summary: "SF2G Wrapped",
  vote: "Next year",
  lookback: "Look back",
};

/** Archetype leaderboard titles; `{Route}` is the rider's main route. */
export const LADDER_TITLES: Record<LadderMetric, string> = {
  partners: "Most riding partners",
  speed: "Fastest on {Route}",
  start_minute: "Earliest on {Route}",
  hmbw_rides: "Most Half Moon Bayways",
  routes: "Most routes ridden",
  welcome_rides: "Most rides with first-years",
  rides_gained: "Biggest comeback",
  weeks: "Most weeks ridden",
  solo_rides: "Most solo SF2Gs",
  first_year_rides: "Most SF2Gs in a first year",
  route_rides: "Most rides on {Route}",
  solo_both: "Most solo SF2Gs",
  tow_riders: "Tow trucks: riders pulled faster",
};

export function ladderTitle(
  metric: LadderMetric,
  route: string | null,
): string {
  return LADDER_TITLES[metric].replaceAll("{Route}", routeName(route));
}

export const BADGE_TITLES: Record<BadgeKey, string> = {
  top_10: "Certified SF2Ger",
  majority: "Certified SF2Ger",
  top_25: "SF2G Regular",
};

export const PODIUM_TITLES: Record<PodiumCategory, string> = {
  most_rides: "Most rides on {Route}",
  fastest: "Fastest on {Route}",
  most_watts: "Most watts on {Route}",
  earliest: "Earliest on {Route}",
  longest_streak: "Longest week streak",
  most_partners: "Most riding partners",
  most_distance: "Most SF2G miles",
  most_rides_overall: "Most SF2Gs",
  mussel_rock: "Fastest up Mussel Rock",
  top_commuter: "#{rank} {Company} commuter",
};

/** One emoji per podium category, for the podiums slide. */
export const PODIUM_EMOJI: Record<PodiumCategory, string> = {
  most_rides: "🔁",
  fastest: "⚡",
  most_watts: "🔋",
  earliest: "🌅",
  longest_streak: "📅",
  most_partners: "🤝",
  most_distance: "🛣️",
  most_rides_overall: "🚴",
  mussel_rock: "🪨",
  top_commuter: "🏢",
};

export const YOY_LABELS: Record<YoyKey, string> = {
  rides: "SF2Gs",
  distance_meters: "Distance",
  elevation_meters: "Climbing",
  moving_seconds: "Time riding",
  ride_days: "Ride days",
  avg_speed_mps: "Avg speed on {Route}",
  longest_week_streak: "Longest week streak",
  routes_ridden: "Routes ridden",
  longest_ride_meters: "Longest ride",
  partners: "Riding partners",
  shared_rides: "Rides with others",
  biggest_group: "Biggest group",
  avg_real_watts: "Avg power on {Route}",
  earliest_start_minute: "Typical start",
  kudos: "Kudos",
};

export const IMPROVEMENT_LABELS: Record<ImprovementKey, string> = {
  mussel_rock: "Mussel Rock",
  watts: "Average power",
  heartrate: "Heart rate",
  watts_per_beat: "Watts per heartbeat",
  speed: "Speed",
  time_to_office: "Time to the office",
};

export const COPY = {
  pullerChip: "tow truck",
  scenicChip: "chill buddy",
  epicCrazy: "This does not count as a commute.",
  epicBig: "Way past your usual commute.",
  epicLongest: "Your longest SF2G of the year.",
  weirdRoutes: "You did the weird ones. Why would you do this to yourself?",
  musselPr: "You beat the Rock",
  towCaveat:
    "Riders who averaged 0.2 m/s (about 0.5 mph) faster on rides with you than on their usual rides on that route, over 2+ shared SF2Gs.",
  towCaveatMine: "Ranked among you and the riders you SF2G'd with this year.",
  soloCaveat:
    "Nobody can know for sure: SF2G only sees riders on SF2G, and Strava only sees people who recorded the ride.",
  fitnessYes: (n: number) =>
    `Yes. ${n === 1 ? "One way" : `${numberWord(n)} ways`}.`,
  firstFullYear: "Your first full year",
  /** A returning rider with a thin last year (yoy.first_full_year false). */
  quietLastYear: (rides: number, year: number) =>
    `Only ${rides} SF2G${rides === 1 ? "" : "s"} in ${year}. Look at you now.`,
  voteQuestion: "Do you want to SF2G…",
  voteMore: "More",
  voteLess: "Less",
  soloStat: "of your SF2Gs solo",
  shortSummary: "Come ride more in the new year. The bunch leaves at dawn.",
  shareText: (year: number) => `My SF2G Wrapped ${year}`,
  voteReadOnly: "Read-only here: each rider votes from their own Wrapped.",
};

function numberWord(n: number): string {
  const w = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven"];
  return w[n] ?? String(n);
}

export const MEMORABLE_REASONS: Record<string, string> = {
  epic: "100+ miles",
  longest: "longest of the year",
  fastest_on_route: "fastest on the route",
  first_on_route: "first time on this route",
  big_group: "big group",
  kudos: "lots of kudos",
  comments: "people had things to say",
  photos: "photos",
};
