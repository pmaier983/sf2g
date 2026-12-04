# SF2G Wrapped — implementation plan

A yearly, private, tap-through recap of a rider's SF2G year, shown in a modal.
Goal: connect riders and make them feel good about their riding.

This document is the complete brief. Follow it in order; each phase is one PR.
Read `CLAUDE.md` first: its rules (local DB only, tests first, at most 3
Supabase requests per server function, never return secrets, migrations
append-only and applied to prod only by Phillip) all apply here.

Where this plan says **OWNER DECISION**, the choice is not final. Build the
default given, keep it in one obvious place, and list it in the PR description.

---

## 1. Product decisions already made (do not re-ask)

| Topic | Decision |
|---|---|
| Who gets one | Every rider with at least 1 SF2G ride in the wrapped year |
| Which rides count | Only real SF2G rides (classified, route not `other`), unless a stat says otherwise |
| Years compared | Wrapped year `Y` against `Y-1` only. No all-time stats |
| Visibility | Only the rider can open their own wrapped. No public link |
| Other riders' names | Full display names of other riders are shown (buddies, podiums). No opt-out |
| Heart rate | Preference, not a hard rule: keep heart rate out of other riders' wrapped by default, but it may be used where it makes a slide better (owner said this is fine to relax) |
| Auto-open | Opens automatically once. Dismissal is stored on the server, per rider and year, never in localStorage |
| Launch window | Auto-open only during the 31 days after the owner publishes the year. After that, button only |
| Re-open | A "`Y` Wrapped" button on the rider's own profile, one per stored year |
| Yearly automation | Generated automatically on 1 December for that year. 2026 is generated manually when the feature ships. The owner audits, then publishes |
| Approved look | The owner approved the seven-slide mock on 2026-12-03 (`docs/wrapped/mock.html`) |
| Navigation | Mobile: swipe and tap. Desktop: Next/Back buttons and arrow keys |
| Sharing | Every slide has a share button that produces an image carrying a link to sf2ging.com and a visible sf2ging.com watermark |
| Photo backgrounds | Every slide's background is one of the rider's own Strava ride photos, matched to the slide's theme, with the text still fully legible |
| Audit | The owner (admin) can open any rider's wrapped, before and after launch |
| Year-over-year slide | Shows every stat in section 5.3, whether it went up or down, but only for riders with 5+ rides last year |
| Tow truck / coffee pace | Keep both (who you ride fastest and slowest with), shown as chips on the crew slide. Meant to be funny |
| Emails | Send none |
| Weather / headwind | Not shown anywhere |
| Podium watts | Raw watts allowed, real power meters only |
| Company ranking | Yes: "#1 Apple commuter" |
| Tone | Playful titles, plain numbers. Titles need owner approval (section 6) |
| Hardest audience | The most frequent riders. Polish for them first |

## 2. Facts about production (read-only queries, 2026-12-02)

Use these to size thresholds and to sanity-check results. Do not query
production from code, tests or scripts.

- 2026: 44 riders with SF2G rides, 868 SF2G rides. 32 riders have 5+, 5 have 50+, none has 100+.
- 2025: 39 riders, 688 SF2G rides.
- 2026 rides by route: skyline 634 (36 riders), bayway 191 (19), hmbw 35 (16), royale 4, fleaway 3, febw 1, mebw 0.
- 2026 commuters by destination: apple 22 riders, google 8, meta 4, stanford 4, tesla 4.
- 32 riders shared at least one ride in 2026; 14 have a partner with 3+ shared rides. Average 6.5 distinct partners, max 19. 113 group rides, biggest 10 riders.
- `rides` holds every synced ride, not only SF2G ones (`route_category IS NULL` means not an SF2G ride). About 8,000 rows per year.
- Segment efforts exist for 14 riders (Skyline only, opt-in). The community's famous hill is **Strava segment `16921962` "Mussel Rock Climb (safe, to BGS)"** (5,559 m). Display it as "Mussel Rock". Do not use segment `3099879` "Mussel Rock Climb" (5,982 m): it is a different, longer segment and its times are about two minutes slower than what riders call their Mussel Rock PR. Put the id in one named constant.
- `rides.has_power_meter` is `true` whenever `average_watts` is present, including Strava's estimated watts. It is **not** a real-power-meter flag. Phase 1 adds `device_watts` for that.

### 2.1 Who gets which slide (2026 production, 44 riders)
The deck must look complete for all of these, not only for the frequent riders.

| Group | Riders | Consequence |
|---|---|---|
| Exactly 1 SF2G ride | 7 | Short deck (section 5.0) |
| Fewer than 3 rides | 8 | Short deck |
| 3–5 rides | 6 | No fitness slide, no "fastest" podiums |
| 6+ rides on their main route (fitness slide) | 30 | 27 have watts, 23 have heart rate |
| Enough rides to one office for "time to the office" | 23 | Others use "time on {Route}" (5.5) |
| 5+ rides in the previous window (full year-over-year) | 27 | 8 have 1–4 (thin), 9 have none |
| Have Mussel Rock efforts | 14 | Everyone else has no Mussel Rock content |
| Have at least one partner | 37 | 21 have a buddy with 5+ shared rides (before the Phase 0 repair, which will raise this) |
| Have a 100+ mile ride | 3 | Everyone else gets the `big` or `longest` tier |
| Have energy data (`kilojoules`) | 42 | 2 riders skip the AI-chip stat |

One SF2G ride in 2026 is recorded as over 186 miles. Extreme values may be real, so do not filter them; the audit page flags them (Phase 3).

## 3. Definitions used everywhere

Implement these once (SQL CTEs or a helper view) and reuse them.

- **Wrapped year `Y`, cutoff `C`**: `C` is a date in year `Y`. The current window is `[Y-01-01, C]`. The previous window is `[(Y-1)-01-01, C minus 1 year]`. Comparing equal date ranges keeps a wrapped generated on 1 December fair. For the automated run `C` = 30 November. `rides.ride_date` is already an LA calendar date.
- **Eligible ride**: `route_category IS NOT NULL AND NOT coalesce(is_hidden,false) AND NOT coalesce(is_private,false)` (same as migration 037).
- **SF2G ride**: eligible and `route_category <> 'other'`.
- **Main routes**: `bayway`, `skyline`, `hmbw`. **Weird routes**: `royale`, `fleaway`, `mebw`, `febw`.
- **Rider's main route**: the route with the most SF2G rides in the current window; ties broken by the order `skyline, bayway, hmbw, royale, fleaway, mebw, febw`.
- **Ride speed**: `distance_meters / moving_time_seconds`. Ignore rides with `moving_time_seconds < 1200`.
- **Shared ride**: a row of `visible_ride_pairs` (migration 040) with `overlap >= 0.3` and `route_category <> 'other'`. Rider A and B are **partners** in a window if they have at least one shared ride in it.
- **Group size of a ride**: `group_rides.rider_count` of the group the ride belongs to (via `group_ride_members` on date + route + user), else 1.
- **Real watts**: `average_watts` where `device_watts IS TRUE`.
- **Week streak**: longest run of consecutive ISO weeks (LA calendar) with at least one SF2G ride inside the window.
- **Epic ride**: an SF2G ride with `distance_meters >= 160934` (100 miles).
- **Display name**: `coalesce(users.display_name, 'Anonymous')`. Other riders appear only as `{ user_id, name, avatar_url }`.
- **Rankable rider**: a user with `deauthorized_at IS NULL`. Riders who disconnected Strava are left out of every ranking, ladder and buddy list, and get no wrapped.
- **Rank**: competition ranking everywhere (ties share a rank, the next rank is skipped: 1, 1, 3, 4). **Top N%** of `k` riders means rank <= `max(3, ceil(k * N / 100))`.
- **Full-length ride on a route**: distance within 15% of the rider's median distance on that route in the window.

Units: store SI in the snapshot (meters, seconds, m/s). The UI converts with the existing `useUnit` hook and `leaderboard-utils` formatters.

## 4. Architecture

```
1 Dec cron (or admin button)
   └─ SQL: generate_wrapped(Y, C)  ── computes every rider, upserts ──►  table wrapped (user_id, year, data jsonb, dismissed_at)
browser
   ├─ fetchMyWrappedStatus()  → which years I have, dismissed or not        (1 Supabase request)
   ├─ fetchMyWrapped(year)    → my snapshot JSON                            (1 Supabase request)
   ├─ dismissWrapped(year)    → sets dismissed_at                           (1 Supabase request)
   ├─ fetchMyWrappedPhotos(year) → photo URLs for my background rides, from Strava (1 Supabase request + ≤10 Strava calls)
admin
   └─ fetchWrappedAudit(year), fetchWrappedForRider(year, userId), generateWrapped, publishWrapped
```

All numbers are computed in Postgres, once, and stored as one JSON document
per rider and year. Opening the modal is a single-row read. Nothing
data-proportional runs in a request handler.

### 4.1 Storage (migration in Phase 2)

```sql
CREATE TABLE wrapped (
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year         int  NOT NULL,
  cutoff       date NOT NULL,
  data         jsonb,                  -- NULL only when generation failed for this rider
  error        text,                   -- the failure message, shown in the audit
  generated_at timestamptz NOT NULL DEFAULT now(),
  generation   int  NOT NULL,          -- wrapped_years.generation it was computed for
  dismissed_at timestamptz,
  PRIMARY KEY (user_id, year)
);
CREATE TABLE wrapped_years (
  year         int PRIMARY KEY,
  cutoff       date NOT NULL,
  generation   int  NOT NULL DEFAULT 1, -- bump to recompute everyone
  published_at timestamptz,             -- NULL = riders cannot see it yet
  hold         boolean NOT NULL DEFAULT false  -- true = the cron generates but does not publish
);
ALTER TABLE wrapped ENABLE ROW LEVEL SECURITY;        -- no policies: service role only
ALTER TABLE wrapped_years ENABLE ROW LEVEL SECURITY;  -- no policies: service role only
```

- A rider's row is **stale** when it is missing or its `generation` is lower than the year's. `generate_wrapped` computes stale rows only. A rider whose computation fails gets `error` set and the current `generation` (keeping any earlier `data`), so one rider never blocks publishing; the audit lists them.
- Recomputing overwrites `data`, `cutoff`, `generated_at`, `generation` and **keeps** `dismissed_at`.
- To regenerate after a data fix or a formula change: bump `wrapped_years.generation` (admin action), then run generation again. Riders keep seeing their previous snapshot until theirs is recomputed.
- Riders see a year only when `published_at IS NOT NULL`. Admin audit ignores `published_at`.

### 4.2 Access control

Every `wrapped` server function reads the rider id from the signed session
(`getSessionData()` in `app/lib/session.ts`), never from input, and uses the
service client filtered by that id. No session → return `null` / empty. A
rider has no way to request another rider's wrapped. The only functions that
accept a rider id are the admin audit functions, which start with
`await assertAdmin()`. Test both explicitly.

## 5. The slides

### 5.0 The deck
The owner approved a seven-slide mock (see `docs/wrapped/mock.html`, fictional
names). The shipped deck is those seven plus three more the owner asked for.
The snapshot JSON has one key per data block; a slide is skipped when its
"show when" rule fails.

| # | Slide | Data blocks | Show when |
|---|---|---|---|
| 1 | Your year | `intro` | always |
| 2 | Archetype | `archetype` (with `ladder`), `share_of_riding` (badge) | always |
| 3 | Did you get fitter? | `fitness` | `fitness` not null |
| 4 | This year vs last | `yoy` | `yoy` not null |
| 5 | Most epic ride | `epic` | `epic` not null |
| 6 | Your crew | `crew`, `puller`, `scenic`, `effect` | `crew` not null |
| 7 | Most memorable rides | `memorable` | `memorable` not null |
| 8 | Podiums | `podiums` | at least one podium |
| 9 | The community | `community` | always |
| 10 | Summary (share card) | `summary` | always |

**Short deck** (fewer than 3 SF2G rides): slides 1, 2, 6 (if they shared a
ride), 9 and 10 only. Slide 1 then leads with the ride itself ("You rode
Skyline with 4 others on 12 May") instead of totals, and the summary invites
them back. Every slide and the summary must render with every optional block
`null`; test the deck for a one-ride rider.

```ts
interface WrappedData {
  version: 1;
  year: number; cutoff: string;            // "2026-11-30"
  rider: { user_id: string; name: string; avatar_url: string | null };
  intro: Intro; archetype: Archetype; share_of_riding: ShareOfRiding;
  fitness: Fitness | null; yoy: Yoy | null; epic: Epic | null;
  crew: Crew | null; puller: PaceBuddy | null; scenic: PaceBuddy | null; effect: Effect | null;
  memorable: Memorable | null; podiums: Podium[]; community: Community;
  backgrounds: Record<string, number>;     // slide key -> strava_activity_id
  summary: Summary;
  flags: string[];                         // audit flags, see Phase 3
}
```

Define these types in `app/lib/wrapped.ts` and keep them identical to what the
SQL returns.

### 5.1 `intro` — always shown
Lead with the ride count, then express the totals as comparisons, with the raw number as the small print:
- `earth_fraction` = SF2G distance / 40,075 km ("10.7% of the way around the Earth").
- Everests = elevation / 8,849 m.
- `energy_kwh` = sum of `kilojoules` / 3600 over SF2G rides (only rides with watts). `ai_chip_hours` = `energy_kwh` / 0.7, described as "hours of one data-centre AI chip (about 700 W)". Keep the 700 W figure as a named constant with a source comment; omit the stat when the rider has no power data.

Stored fields:
SF2G rides, distance, elevation gain, moving time, ride days (distinct dates),
main route, count per route.

### 5.2 `archetype` — always shown
One of the archetypes in section 6.1: `{ key, route, secondary }`. First matching rule wins; `secondary` is the next matching key, shown as the "Part-time …" subline.

Also store `ladder`: the ranking by ride count on the rider's main route. If the rider is in the top 3, the top 3 as a podium. If they are in the top 10, the top 3 plus the two riders above and two below them. Otherwise omit it. The rider's own row is highlighted. The Certified SF2Ger seal from 5.4 sits at the bottom of this slide.

### 5.3 `yoy` (slide 4) — shown when the rider has at least 1 SF2G ride in the previous window
If there is no previous-window ride, set `yoy = null`; the archetype is then
"Fresh Legs" and the intro slide says it is their first year.

When the previous window has fewer than 5 SF2G rides, set `thin_previous: true`:
the UI then titles the slide "Your first full year" and shows the current
values with the previous ones as a small footnote, without percent changes
(a rider who joined late last year would otherwise see +2,600% on every row).

Each row is `{ key, current, previous }` (either may be `null` when it cannot
be computed). Show **every** row that has both values, with the difference and
percent change. Use an up or down arrow in a neutral colour; never red.

| key | Definition (per window) |
|---|---|
| `rides` | Count of SF2G rides |
| `distance_meters` | Sum of distance over SF2G rides |
| `elevation_meters` | Sum of elevation gain over SF2G rides |
| `moving_seconds` | Sum of moving time over SF2G rides |
| `ride_days` | Distinct ride dates |
| `avg_speed_mps` | On the rider's current main route only: sum distance / sum moving time. Needs 3+ rides on that route in each window |
| `longest_week_streak` | Week streak (section 3) |
| `routes_ridden` | Count of distinct SF2G routes |
| `longest_ride_meters` | Max distance of an SF2G ride |
| `partners` | Distinct partners |
| `shared_rides` | SF2G rides that are a shared ride with anyone |
| `biggest_group` | Max group size of a ride |
| `avg_real_watts` | Mean real watts on the main route. Needs 3+ such rides in each window |
| `earliest_start_minute` | Median start time (minutes after LA midnight) of SF2G rides |
| `kudos` | Sum of `kudos_count` over SF2G rides. `null` when the previous window has no stored counts |

### 5.4 `share_of_riding` — always computed; shown on the archetype slide
- `my_distance`, `my_rides`: SF2G distance and ride count in the current window.
- `community_avg_distance`: mean SF2G distance over all riders with 1+ SF2G ride in the window. Also store the median.
- `sf2g_share_rides`: SF2G rides / all the rider's non-hidden rides in the window (every `rides` row, any category). Also store `sf2g_share_distance`.
- `percentile_rides`, `percentile_distance`: the rider's position among all riders by SF2G ride count and by SF2G distance (1.0 = top).
- `badges[]`: the rider is a **Certified SF2Ger** when any of these holds; store every reason that applies and show the strongest first:
  - `top_10`: top 10% of riders by SF2G rides **or** by SF2G distance (at least rank 3 qualifies even in a small year);
  - `majority`: more than half of their rides are SF2G rides (`sf2g_share_rides > 0.5`), with 10+ SF2G rides;
  - `top_25`: top 25% by rides or distance — shown as the lesser title "SF2G Regular", not "Certified".
- UI: the seal with its strongest reason ("Top 10% by miles: #3 of 44 riders"), and one line with the share of their riding and how they compare with the community average. Riders with no badge see only that line, worded positively.

### 5.5 `fitness` — progress **within the wrapped year**; `null` only when there are fewer than 6 main-route rides
This slide is about this year, not last year. It must work for a rider with no previous-year rides.
- Qualifying rides: SF2G rides on the main route with moving time 30+ minutes, in date order.
- `early` vs `late`: split the qualifying rides into a first and second half by date. For each half store median speed, mean watts, mean heart rate and median watts per heartbeat (`average_watts / average_heartrate`), each `null` when under 3 rides have the data. Prefer real watts (`device_watts`); if the rider has none, use Strava's watts and set `watts_estimated: true` so the UI can say "estimated".
- `by_month[]`: per calendar month with 2+ qualifying rides: mean watts, mean heart rate, median speed, watts per heartbeat and median time to the office.
- Charts: the slide shows a line chart of **average power by month** and one of **time to the office by month** (each only when 3+ months have data; a rider without watts gets average speed instead of power), each with a dashed least-squares trend line and a caption giving the year's average and the first → last month values. Label power as "Average power on {Route}", never just "Power". Use Recharts (already a dependency) or inline SVG; the charts must render in the share image.
- `improvements[]`: every metric that got better early→late, each `{ key, early, late, change }`: Mussel Rock best time, mean watts, mean heart rate (lower is better), watts per heartbeat, median speed, and **time to the office** (median moving time over full-length main-route rides to the rider's most common `destination_company`, needing 6+ such rides; riders without that get the same chart titled "Time on {Route}" over all their full-length main-route rides). Metrics that stayed flat (under 1% change) are shown as "steady"; metrics that got worse are left off. The slide title counts them ("Yes. Four ways."). Also store `fastest_commute_seconds`.
- `headline`: Mussel Rock time gained when the rider has 3+ efforts and improved ("5:04 off Mussel Rock"); else the metric with the largest positive early→late percent change, in the order watts per beat, power, speed, time to the office. If nothing improved by 1%+, the headline is the rider's best month instead ("Your strongest month was June"). The slide is never framed as a decline.
- `mussel_rock`: only for riders with efforts on segment `16921962`: first effort of the year, best effort and its date, efforts count, `is_pr` (better than every effort before the window, or no earlier effort stored), and the number of new bests during the year.
- `strava_pr_count`: sum of `pr_count` over SF2G rides in the window (`null` until Phase 1's backfill has run).
- `pr_timeline`: dates in the year when the rider set a new personal best — fastest ride speed on the main route so far this year, and (if they have segment efforts) each new best Mussel Rock time. Store count and the list (max 10).
- `vs_previous`: only when the previous window has 5+ qualifying rides: last year's average power, average heart rate, time to the office and Mussel Rock best beside this year's, and last year's monthly values drawn as a faint second line on each chart. With fewer than 5 rides, omit it entirely (no empty comparison).
- Solo and group rides differ a lot in speed. Compute speed comparisons on shared rides only when both halves have 3+ shared rides, else on all rides; store which was used.

### 5.6 (removed)
The separate PR slide is gone: Mussel Rock and PR counts live in `fitness` (5.5), fastest and slowest rides in `epic` (5.7).

### 5.7 `epic` — the rider's most epic ride; `null` when the rider has fewer than 3 SF2G rides
- `ride`: the SF2G ride with the greatest distance in the window: `{ strava_activity_id, name, ride_date, route, distance_meters, elevation_gain_meters, moving_time_seconds, group_size }`.
- `tier`: `crazy` when 100+ miles (160,934 m), `big` when at least 1.5× the rider's median SF2G distance, else `longest`. The copy scales with the tier; `crazy` gets the loudest treatment ("125.8 miles. This does not count as a commute.").
- `weird_routes`: weird routes ridden with counts, and for each how many riders rode it this year. When non-empty the slide adds the "you did the weird ones" call-out.
- `fastest` and `slowest`: the rider's fastest and slowest SF2G ride by speed on a main route (full-length rides only; omit both when the rider has fewer than 5 such rides), each with `{ name, ride_date, speed, moving_time_seconds, companions[] }` where `companions` are the partners on that shared ride (max 5 names). The slowest ride is framed warmly (it is often someone's first SF2G).
- `community_rank`: the rank of this ride's distance among all SF2G rides this year, when it is in the top 10.

### 5.8 `crew` — `null` when the rider has no partner in the window
- `top`: up to 5 partners by shared-ride count; ties broken by most recent shared ride. The first is the "best buddy" and gets the slide's headline and photo. Each entry carries its `delta_mps` (5.9) when computable, and the entries that are the rider's `puller` / `scenic` are flagged so the list can show a "tow truck" or "coffee pace" chip beside the name.
- `partner_count`. (No "new partners" stat: it is unreliable for riders whose history starts recently. Owner dropped it.)
- `biggest_group`: `{ group_ride_id, ride_date, route, rider_count }`; the UI links to `/group-rides/$groupRideId`.

### 5.9 `puller` and `scenic` (shown on the crew slide) — each `null` unless found
For rider U and each partner P with **2+** shared rides in the window:
1. For each shared ride with P, take U's ride speed on that ride.
2. Baseline = median speed of U's **other shared rides on the same route** (shared with anyone except P). If fewer than 3, use all of U's SF2G rides on that route not shared with P. If still fewer than 3, skip that ride.
3. `delta` = mean over the usable shared rides of (speed − baseline).

Comparing against other group rides, not solo rides, is deliberate: drafting
makes every group ride faster, so a solo baseline would make everyone a puller.

Prefer regular buddies: choose among partners with 5+ shared rides when at least two exist, else 3+, else 2+, so one fast day does not outrank a regular buddy. The puller and scenic partner are shown on the crew slide (chips on the list, or a line below it when they are outside the top 5), not on separate slides.

- `puller` = partner with the largest `delta`, if `delta >= +0.2 m/s`.
- `scenic` = partner with the smallest `delta`, if `delta <= -0.2 m/s`. Must be a different person from `puller`.
- Store `{ partner, shared_rides, delta_mps }`.

### 5.10 `effect` (one line on the crew slide) — `null` unless positive
For each partner P with 2+ shared rides, compute P's `delta` with U using the
same method from P's side. `effect = { riders: count with delta > 0, avg_delta_mps: mean of all those deltas }`.
Show only when `riders >= 2` and `avg_delta_mps > 0`.

### 5.11 `memorable` (slide 7) — `null` when the rider has fewer than 3 SF2G rides
Score every SF2G ride in the window:

```
score = kudos_count + 3*comment_count + 5*(group_size - 1)
      + 10 if longest ride of the year      + 10 if fastest on its route this year
      + 10 if first ever ride on that route + 10 if epic
      + 2 if photo_count > 0
```
(Null counts are 0.) Take the top 3 with distinct dates. Store
`{ strava_activity_id, name, ride_date, route, distance_meters, kudos_count, comment_count, group_size, photo_count, reasons[] }`.
Also store `kudos_total` and `comment_total` for the year ("the community cheered you on N times").
Photos are **not** stored; see Phase 6. Until Phase 1's backfill has run, kudos and comment counts are null and the ranking rests on group size and records; the slide still works.

### 5.12 `podiums` (slide 8) — only categories where the rider is in the top 3; `[]` when none
Ranked over the current window among all riders, competition rank (1, 1, 3, 4).
Each entry: `{ category, route | company | null, rank, top: [{ user_id, name, avatar_url, value }] (ranks 1–3) }`.

| category | Scope | Value | Minimum to qualify |
|---|---|---|---|
| `most_rides` | per main route | SF2G rides on the route | 1 |
| `fastest` | per main route | median ride speed on the route | 5 rides on the route |
| `most_watts` | per main route | mean real watts on the route | 5 real-watt rides (empty until Phase 1's backfill fills `device_watts`) |
| `earliest` | per main route | median start minute (lower wins) | 5 rides on the route |
| `longest_streak` | overall | week streak | streak of 3+ |
| `most_partners` | overall | distinct partners | 3 partners |
| `most_distance` | overall | total SF2G distance | 1 |
| `most_rides_overall` | overall | total SF2G rides | 1 |
| `mussel_rock` | overall | best Mussel Rock time (lower wins) | has segment efforts |
| `top_commuter` | per destination company | SF2G rides to that company | company has 3+ riders |

A category needs at least 3 qualifying riders to exist at all (otherwise a
two-person route produces four podiums for the same two people). Show at most
2 podiums per route to one rider, best rank first.
Sort the rider's podiums by rank, then by the table order. The UI shows the
first 4 as full podium cards and the rest as a compact list.

### 5.13 `community` (slide 9) — always shown, identical for every rider
Riders with 1+ SF2G ride, new riders (first ever SF2G ride inside the window),
group rides and the biggest one, mean and median SF2G distance per rider, total
SF2G rides, and `fitness_trend`: the median of per-rider `watts_per_beat`
percent change over riders who qualify under 5.5 (store `riders` too; `null`
when fewer than 5 qualify).

### 5.14 `summary` — always shown, the main share card
Name, year, archetype, rides and distance, then the most interesting things
only: best buddy, every podium (best first, max 3), the epic ride, and the
fitness headline. After it, the UI shows a
small nudge line, picked in this order: rides needed to beat last year's total;
else a frequent rider they have not ridden with; else nothing.

### 5.15 `backgrounds` — which ride's photo sits behind each slide
`backgrounds: { [slideKey]: strava_activity_id }`, chosen in SQL from the
rider's SF2G rides in the window with `photo_count > 0`:

| Slide | Ride whose photo is used |
|---|---|
| intro, summary | highest `memorable` score |
| archetype | most recent ride on the main route |
| fitness | the ride of the Mussel Rock best, else the fastest ride on the main route |
| yoy | the longest week streak's last ride |
| epic | the epic ride itself |
| crew | the biggest shared ride with the best buddy |
| memorable | each memorable ride's own photo |
| podiums, community | the biggest group ride |

If the preferred ride has no photo, use the nearest match with one (same
buddy, then same route, then any). Do not use one ride for more than two
slides while unused photo rides remain. A slide with no photo at all falls
back to a route-coloured gradient. Cap the distinct rides at 10.

### 5.16 Visual language for achievements
- **Medals**: rank 1 gold, 2 silver, 3 bronze, as a filled disc with the rank number, everywhere a ranking is shown (podiums, the archetype ladder, the summary). Ranks 4+ are plain numbers. The rider's own row is highlighted.
- **Certified SF2Ger**: a gold seal icon with a tick, beside the title and its reason.
- **Company podiums**: show the company icon next to the title. Reuse the glyphs the site already draws on the map (`COMPANY_ICON_SVGS` in `app/components/InteractiveMap.tsx`); move them to a shared module instead of copying.
- **PRs**: a small gold "PR" badge beside any time that is a personal best (Mussel Rock, fastest ride). Draw our own badge; do not copy Strava's trophy artwork, which is their brand asset.
- Colours come from tokens (`--gold`, `--silver`, `--bronze`) and must pass contrast on the photo scrim.
- Layout reference: `docs/wrapped/mock.html` (open it in a browser). Follow its structure: eyebrow label, one large headline per slide, content anchored to the bottom over the photo, progress segments on top, `SF2G WRAPPED` and `sf2ging.com` at the foot. Its colours and fonts are a starting point; align them with the site's existing CSS tokens.

## 6. Copy (OWNER DECISION — placeholders until approved)

Put every user-facing string in `app/lib/wrapped-copy.ts`, keyed by slide and
archetype, so the owner can edit titles without touching components.

### 6.1 Archetypes — first match wins
`{Route}` is the rider's main route name.

| # | key | Title | Rule |
|---|---|---|---|
| 1 | `fresh_legs` | Fresh Legs | No SF2G ride before the window |
| 2 | `connector` | The Connector | Top 3 by distinct partners and 5+ partners |
| 3 | `route_hero` | {Route} Hero | Top quarter by median speed on the main route among riders with 5+ rides there; needs 4+ such riders |
| 4 | `route_royalty` | {Route} Royalty | Top 5 by ride count on the main route, 10+ rides |
| 5 | `hmb_lunatic` | Half Moon Lunatic | `hmbw` is the main route, or 25%+ of rides are `hmbw` (min 3) |
| 6 | `route_roulette` | Route Roulette | 4+ distinct routes |
| 7 | `welcoming_committee` | The Welcoming Committee | 3+ shared rides with first-year riders and top 3 by that count |
| 8 | `early_bird` | {Route} Early Bird | Median start earlier than the 25th percentile of riders on the main route; 5+ rides |
| 9 | `comeback` | The Comeback | Previous window has 5+ rides, and current rides are at least 1.5× and at least 5 more |
| 10 | `purist` | {Route} Purist | 90%+ of rides on the main route; 5+ rides |
| 11 | `regular` | The Regular | Rode in at least half of the weeks in the window |
| 12 | `lone_wolf` | The Lone Wolf | 5+ rides and fewer than 10% are shared rides |
| 13 | `rider` | {Route} Rider | Fallback |

The next matching key is stored as `secondary` and shown as the subline
("Skyline Royalty" / "Part-time Half Moon Lunatic"). Skip `rider` and a key
for the same trait as the primary.

### 6.2 Slide titles (drafts)
- puller chip: "tow truck"
- scenic chip: "coffee pace"
- epic eyebrow: "What the hell did you do?"
- fitness title: "Yes. {N} ways." or the headline metric
- epic (crazy tier): "This does not count as a commute"
- epic, weird-route call-out: "You did the weird ones. Why would you do this to yourself?"
- Mussel Rock PR: "You beat the Rock"
- share of riding: "Certified SF2Ger: {pct}% of your miles"
- company podium: "#{rank} {Company} commuter"

## 7. Build phases

One PR per phase. Tests first in every phase. `pnpm typecheck && pnpm test`
must pass before pushing; `pnpm test:db` and `pnpm e2e` need Docker (if it is
unavailable locally, say so in the PR and rely on CI).

### Phase 0 — repair shared-ride detection (blocks every buddy slide)
A separate session was started on 2026-12-03 to do this ("Audit and repair shared rides / group rides"). Check for its PR before starting; if it has merged, skip to Phase 1 and use its "rode together" rule wherever this plan says `overlap >= 0.3`.

Production check on 2026-12-03: candidate pairs in `ride_co_occurrences` per month were 101–177 from January to June 2026, 62 in July, then 2, 6, 2 in August–October and none in November, while riders kept riding together (two riders starting within 5 minutes of each other on Skyline on a dozen autumn mornings have no pair row). Separately, about a quarter of candidate pairs score under the 0.3 overlap threshold, including pairs that started the same minute on the same route and rode at the same speed (scores of 0.12–0.27), probably because they ride to different offices.
1. Reproduce on the fixture DB and find why pairs stopped appearing after mid-July 2026 (is `refresh_ride_co_occurrences` still being run by the `refresh_views` job? did a later migration change what it reads?). Write the failing test first.
2. Decide and test a better "rode together" rule for riders with different destinations: for example overlap measured over the shared first part of the route, or start within 10 minutes plus overlap of the first 20 km. Changing this changes network and group-ride goldens: explain each changed number in the PR.
3. A rider's return trip the same day must not pair with another rider's morning ride (time windows already prevent it; keep a test).
This phase also fixes the existing Network and Group Rides pages. Ship it on its own.

### Phase 1 — capture the missing Strava fields
The closed PR pmaier983/sf2g#44 (commit `dce81b5`) contains a working version; reuse it.
1. Migration `051_ride_social_fields.sql`: add nullable `kudos_count`, `comment_count`, `photo_count`, `athlete_count`, `pr_count`, `achievement_count` (integer) and `device_watts` (boolean) to `rides`. Header must state: apply before deploying the Worker.
2. `StravaActivitySummary` (`app/lib/strava.ts`): add `kudos_count`, `comment_count`, `total_photo_count`, `athlete_count`, `pr_count`, `achievement_count`, `device_watts`.
3. `activityToRideInsert` (`app/server/sync.ts`): map them (`photo_count` ← `total_photo_count`), `?? null`. Do not change `has_power_meter`.
4. Regenerate `app/lib/database.generated.ts` with `pnpm db:types`.
5. `scripts/gen-fixtures.ts`: give fixture rides values for the new fields (some null), then `pnpm fixtures`.
6. **Expected breakage**: characterization goldens and `app/test/ui-fixtures.json` contain whole ride rows and will gain the seven keys. Regenerate them and state in the PR that only keys were added, no numbers changed.
7. Backfill (ops note in the PR, done by Phillip after deploy): enqueue one `backfill` sync job per rider so 2025–2026 rides are re-fetched. Confirm first that a backfill upsert does not overwrite manual route overrides (`ride_overrides`); if it can, fix that in this PR with a test.

Acceptance: unit test for the mapper; all suites green; no extra Strava or Supabase calls per sync.

### Phase 2 — the numbers (SQL) and storage
1. Extend fixtures so at least: one rider has rides in both years, one is first-year, one has real watts + heart rate in both years, three riders share rides (one pair with 2+ shared rides at clearly different speeds), one rider has a weird route and an epic ride, and one has Mussel Rock efforts in both years, and one has 10+ main-route rides that get steadily faster through the year (for `fitness`).
2. Migration `053_wrapped.sql` (built):
   - tables `wrapped` and `wrapped_years` (4.1);
   - `compute_wrapped(p_user uuid, p_year int, p_cutoff date DEFAULT NULL) RETURNS jsonb` — one rider's `WrappedData`; the cutoff defaults to `wrapped_years.cutoff`, else 30 November;
   - `generate_wrapped(p_year int, p_limit int DEFAULT 10) RETURNS int` — reads cutoff and generation from `wrapped_years`, computes up to `p_limit` stale riders (4.1), upserts them keeping `dismissed_at`, returns how many stale riders remain;
   - both `SECURITY DEFINER`, `SET search_path = public`, execute revoked from `PUBLIC, anon, authenticated`, granted to `service_role`.
   - Rankings and community numbers are the same for every rider: compute them set-based once per call (CTEs or a helper function), not once per rider per category.
   - API roles have an 8 s statement timeout. `p_limit` exists so a call stays well under it; measure on the fixture DB and note the timing in the PR.
3. `app/lib/wrapped.ts`: the TypeScript types for `WrappedData`.
4. Tests in `app/server/__test__/db/wrapped.test.ts`, following `report.test.ts`: recompute each number independently in TypeScript from raw fixture rows and compare. Cover at least: window boundaries (a ride on the cutoff date counts, the day after does not; the previous window ends one year before the cutoff), hidden and private rides excluded, every `yoy` row, puller/scenic selection and their thresholds, podium ranks with a tie, minimum-ride thresholds, archetype precedence, `fitness` null when under 6 main-route rides, the short deck for a one-ride rider (every optional block null, summary still valid), a deauthorized rider absent from every list, the Mussel Rock constant pointing at `16921962`, and regeneration after a generation bump keeping `dismissed_at`.
5. Coverage check: a test that runs `compute_wrapped` for **every** fixture rider and asserts it returns valid `WrappedData` (no SQL error, no null in a non-nullable field). Generation for everyone must never fail because of one rider's odd data; inside `generate_wrapped`, catch a per-rider failure, record it (`reportError` scope `wrapped`), and continue.

### Phase 3 — server functions, dismissal, automation
1. `app/server/wrapped.ts` with `…Impl` functions and thin `createServerFn` wrappers:
   - `fetchMyWrappedStatus()` → `[{ year, published_at, dismissed }]` for published years;
   - `fetchMyWrapped({ year })` → `WrappedData | null`;
   - `dismissWrapped({ year })` → sets `dismissed_at = now()` if null;
   - `generateWrapped({ year, cutoff?, regenerate? })` → admin only, starts with `await assertAdmin()`; creates or updates the `wrapped_years` row (`regenerate` bumps `generation`), calls `generate_wrapped` once and returns the remaining count;
   - `publishWrapped({ year, published })` → admin only: sets or clears `published_at`;
   - `fetchWrappedAudit({ year })` → admin only: every rider's `{ user_id, name, rides, generated_at, stale, dismissed, slides_present[], archetype, flags[] }`;
   - `fetchWrappedForRider({ year, userId })` → admin only: that rider's `WrappedData`.
   Each makes one Supabase request.
2. `app/queries/wrapped.ts`: TanStack Query options, like the other files in `app/queries`.
3. Automation: add cron `"0 17 1 12 *"` to `wrangler.jsonc` and map it in `app/ssr.tsx` like the report crons. It creates the `wrapped_years` row (cutoff 30 November) and calls `generate_wrapped(year)` once. While it returns a remaining count above 0, the existing 5-minute tick continues the work; gate that check to December (LA) so the rest of the year pays nothing. Record failures with `reportError`.
4. DevTools: a "Generate Wrapped" control (year + cutoff) that calls `generateWrapped` repeatedly until 0 remain. This is how 2026 is launched.
   Generating does **not** make a wrapped visible to riders (`wrapped_years.published_at`, 4.1). Riders' functions return nothing for an unpublished year; the auto-open window is the 31 days after `published_at`. DevTools gets "Regenerate everyone" and "Publish" / "Unpublish" buttons. The 1 December cron publishes automatically once no stale riders remain, unless `wrapped_years.hold` is set.
   Audit page (admin only, e.g. `/wrapped-audit`): a table of all riders for a year from `fetchWrappedAudit` (archetype, which slides they get, dismissed or not) and a "View" action that opens the normal modal with `fetchWrappedForRider` data in a read-only audit mode (no dismissal, no analytics events, a banner naming whose wrapped it is). The table is sortable and filterable by flag so the owner can audit everyone quickly, with previous/next rider buttons inside the modal.
   Audit flags, computed in `compute_wrapped` into `flags[]`: `short_deck`, `no_partners`, `no_power`, `estimated_watts`, `thin_previous`, `extreme_distance` (a ride over 300 km), `extreme_speed` (a ride averaging over 40 km/h), `no_photos`, `name_missing`. Flags never change what the rider sees; they tell the owner where to look. To remove a bad ride, hide it with the existing ride-override tools and regenerate.
5. Tests: non-admin cannot call the audit functions; an unpublished year is invisible to riders but visible in audit; no session returns null/empty; a rider cannot read or dismiss another rider's wrapped; dismissal persists and survives regeneration; non-admin cannot generate; cron mapping test like `cron-route.test.ts`.

### Phase 4 — the modal
Files in `app/components/wrapped/`: `WrappedModal.tsx`, one component per slide, `wrapped.css`.
1. Use the native `<dialog>` pattern from `SyncPromptDialog.tsx`. Mount once in `app/routes/__root.tsx`.
2. Auto-open when: the rider is logged in, `fetchMyWrappedStatus` has a published year with `dismissed === false` and `published_at` within the last 31 days. Closing by any means calls `dismissWrapped`. It must never auto-open again after that, on any device.
3. Profile (`app/routes/profile/$userId.tsx`): on the rider's **own** profile only, show a "`Y` Wrapped" button per stored year that opens the modal. Re-opening does not change `dismissed_at`.
4. Navigation: progress segments at the top; tap right/left halves and horizontal swipe (pointer events, 40 px threshold) on touch; visible Next/Back buttons plus Left/Right arrow keys on desktop; Esc closes. Skip slides whose data is `null`.
5. Full-height on mobile, fixed 9:16 card centred on desktop. Vanilla CSS, both themes, `prefers-reduced-motion` respected. Units through `useUnit`.
6. Other riders' names link to their profiles; group rides link to the group ride page.
7. PostHog events: `wrapped_opened` (auto or button), `wrapped_slide_viewed` (slide key), `wrapped_completed`, `wrapped_dismissed`.
8. Tests: component tests with a full fixture `WrappedData`, with every optional slide `null`, and with the short deck; keyboard navigation; auto-open rules. One Playwright smoke test: log in as a fixture rider, modal opens, advance to the last slide, close, reload, it stays closed.

### Phase 5 — sharing
1. Each slide renders inside a fixed 1080×1920 "share frame" variant that includes the SF2G logo and `sf2ging.com` at the bottom, plus a faint diagonal `sf2ging.com` watermark across the card that stays legible if the image is cropped.
2. Share button on every slide: render the frame to PNG (lazy-load `html-to-image` on first use so it stays out of the main bundle), then
   - if `navigator.canShare({ files })`: `navigator.share({ files, text, url: "https://sf2ging.com" })`;
   - else download the PNG and copy the link, with a toast.
3. Other riders' names stay in shared images (**OWNER DECISION**, default yes).
4. PostHog event `wrapped_shared` with the slide key and the method.
5. Tests: unit-test the share-vs-download branch with mocked `navigator`; a Playwright check that the share button produces a non-empty PNG download on desktop.

### Phase 6 — photos and photo backgrounds
1. `fetchMyWrappedPhotos({ year })`: reads the rider's snapshot (1 Supabase request), then for each distinct ride in `backgrounds` and `memorable` (max 10) calls Strava `GET /activities/{id}/photos?size=1200&photo_sources=true` with the rider's token, in parallel. Returns `{ strava_activity_id, urls[] }`. Confirm the endpoint and parameters against Strava's current API documentation before coding. Stay under the Worker's 50-subrequest limit.
2. Never store photo URLs or images. Fetch once when the modal opens; cache in TanStack Query for the session. The first slide renders immediately on its gradient and the photo fades in.
3. Background treatment: the photo covers the slide (`object-fit: cover`), under a dark gradient scrim strong enough that all text meets WCAG AA contrast (4.5:1) on any photo; text is always light on the scrim in both themes. Add a slight blur on stat-heavy slides (yoy, podiums). Test legibility with a pure white and a pure black test image.
4. A lapsed Strava connection or any Strava error returns an empty list and every slide keeps its gradient. No error is surfaced.
5. Photos appear only in the owner's wrapped. The admin audit view uses the gradients, not the rider's photos.
6. Sharing: a canvas cannot export an image loaded from another origin without CORS. Check whether Strava's photo host sends CORS headers; if not, add `fetchWrappedPhotoBytes({ year, strava_activity_id })`, which re-derives the URL server-side for the session rider and streams the bytes (no storage, the id must be in that rider's `backgrounds`), and use it only when the rider taps share.
7. Tests: token/Strava failure paths, the max-10 cap, the fallback order, that the functions ignore any rider id in their input, and a contrast check on the scrim.

## 8. Guardrails (check before every PR)

- No write of any kind to the production project. Local Supabase only.
- No server function makes more than 3 Supabase requests; none loops over rides or riders.
- `wrapped` is readable only through the session-bound server functions.
- Audit functions start with `await assertAdmin()`.
- Hidden and private rides are excluded from every number, including the rider's own.
- New migrations are numbered from `051`, append-only, with deploy order in the header.
- Changing an existing golden number needs a sentence in the PR saying why.
- Do not add an email, a weather stat, or a public URL for a wrapped.

## 9. Launch checklist for 2026 (in order)

1. Phase 0 merged and its production backfill run by Phillip; pairs per month look continuous through the year.
2. Phase 1 merged, migration applied, Worker deployed, then a `backfill` sync job run for every rider so kudos, photos, PR counts and `device_watts` exist for 2025–2026.
3. Phases 2–6 merged and deployed (migration first).
4. DevTools → Generate Wrapped for 2026 with the chosen cutoff, until 0 remain.
5. Owner audits on `/wrapped-audit`: every rider with a flag, the five most frequent riders, and at least three short-deck riders. Fix data (hide bad rides) or formulas, "Regenerate everyone", repeat.
6. Owner presses Publish. The modal auto-opens for 31 days.

## 10. Open items for the owner

1. Approve or edit the archetype names and slide titles in section 6.
2. Shared images: keep other riders' full names (default), or first names only?
3. The AI-chip comparison uses 700 W per chip; confirm the figure and wording.
