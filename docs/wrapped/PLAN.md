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
| Launch window | Auto-open only during the 31 days after generation. After that, button only |
| Re-open | A "`Y` Wrapped" button on the rider's own profile, one per stored year |
| Yearly automation | Generated automatically on 1 December for that year. 2026 is generated manually when the feature ships |
| Navigation | Mobile: swipe and tap. Desktop: Next/Back buttons and arrow keys |
| Sharing | Every slide has a share button that produces an image carrying a link to sf2ging.com and a visible sf2ging.com watermark |
| Audit | The owner (admin) can open any rider's wrapped, before and after launch |
| Year-over-year slide | Shows every stat in section 5.3, whether it went up or down |
| Scenic-pace ("who do you ride slowly with") slide | Keep it. It is meant to be funny |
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
- Segment efforts exist for 14 riders (Skyline only, opt-in). The community's famous hill is Strava segment `3099879` "Mussel Rock Climb" (the owner says "Muscle Rock"; display "Mussel Rock").
- `rides.has_power_meter` is `true` whenever `average_watts` is present, including Strava's estimated watts. It is **not** a real-power-meter flag. Phase 1 adds `device_watts` for that.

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

Units: store SI in the snapshot (meters, seconds, m/s). The UI converts with the existing `useUnit` hook and `leaderboard-utils` formatters.

## 4. Architecture

```
1 Dec cron (or admin button)
   └─ SQL: generate_wrapped(Y, C)  ── computes every rider, upserts ──►  table wrapped (user_id, year, data jsonb, dismissed_at)
browser
   ├─ fetchMyWrappedStatus()  → which years I have, dismissed or not        (1 Supabase request)
   ├─ fetchMyWrapped(year)    → my snapshot JSON                            (1 Supabase request)
   ├─ dismissWrapped(year)    → sets dismissed_at                           (1 Supabase request)
   └─ fetchMyWrappedPhotos(year) → photo URLs for my top rides, from Strava (1 Supabase request + ≤3 Strava calls)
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
  data         jsonb NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  dismissed_at timestamptz,
  PRIMARY KEY (user_id, year)
);
ALTER TABLE wrapped ENABLE ROW LEVEL SECURITY;  -- no policies: service role only
```

Regenerating a year overwrites `data`, `cutoff`, `generated_at` and **keeps**
`dismissed_at`.

### 4.2 Access control

Every `wrapped` server function reads the rider id from the signed session
(`getSessionData()` in `app/lib/session.ts`), never from input, and uses the
service client filtered by that id. No session → return `null` / empty. There
is no way to request another rider's wrapped. Test this explicitly.

## 5. The slides

The snapshot JSON has one key per slide. A slide whose key is `null` is
skipped by the UI. Slide order is the order below.

```ts
interface WrappedData {
  version: 1;
  year: number; cutoff: string;            // "2026-11-30"
  rider: { user_id: string; name: string; avatar_url: string | null };
  intro: Intro; archetype: Archetype; yoy: Yoy | null; share_of_riding: ShareOfRiding;
  fitness: Fitness | null; prs: Prs | null; weird: Weird | null; crew: Crew | null;
  puller: PaceBuddy | null; scenic: PaceBuddy | null; effect: Effect | null;
  memorable: Memorable | null; podiums: Podium[] | null; community: Community;
  summary: Summary;
}
```

Define these types in `app/lib/wrapped.ts` and keep them identical to what the
SQL returns.

### 5.1 `intro` — always shown
SF2G rides, distance, elevation gain, moving time, ride days (distinct dates),
main route, count per route.

### 5.2 `archetype` — always shown
One of the archetypes in section 6.1: `{ key, route }`. First matching rule wins.

### 5.3 `yoy` — shown when the rider has at least 1 SF2G ride in the previous window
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

### 5.4 `share_of_riding` — always shown
- `my_distance`: SF2G distance in the current window.
- `community_avg_distance`: mean SF2G distance over all riders with 1+ SF2G ride in the window. Also store the median.
- `sf2g_share`: SF2G distance / distance of **all** the rider's non-hidden rides in the window (every `rides` row, any category).
- UI: above or below the community average, and the share as a percent. Show the "Certified SF2Ger" badge when `sf2g_share >= 0.5`.

### 5.5 `fitness` — private; `null` unless the rules below are met
Efficiency of a ride = watts per heartbeat = `average_watts / average_heartrate`.
- Qualifying ride: SF2G ride on the main route, real watts, `average_heartrate` present, moving time 30+ minutes.
- Needs 5+ qualifying rides in each window. Value per window = median efficiency. Store both and the percent change, with `metric: "watts_per_beat"`.
- Fallback when that is not met: `metric: "speed_per_beat"` = `speed / average_heartrate` on the main route, 5+ rides in each window.
- **OWNER DECISION (default)**: show the slide only when the change is `>= -1%`. Otherwise `fitness = null`.
- By default this object stays in the rider's own snapshot. Not a hard rule (section 1).

### 5.6 `prs` — `null` when it would be empty
- `route_bests`: for each route with 3+ rides in the current window, the fastest ride speed this year and the best in the previous window (may be `null`). Flag `improved`.
- `mussel_rock`: only for riders with efforts on segment `3099879`. Best `elapsed_time_seconds` in the current window, best before the window, and `is_pr`.
- `strava_pr_count`: sum of `pr_count` over SF2G rides in the window (`null` if not stored).
- `biggest_improvement`: the `yoy` row with the largest positive percent change among `avg_speed_mps`, `avg_real_watts`, `rides`, `distance_meters`.

### 5.7 `weird` — `null` unless the rider did a weird route or an epic ride
- `routes`: weird routes ridden with counts.
- `epics`: epic rides `{ strava_activity_id, name, ride_date, distance_meters }`, longest first, max 3.
- `riders_who_did_this`: how many riders rode each weird route this year (rarity).

### 5.8 `crew` — `null` when the rider has no partner in the window
- `top`: up to 3 partners by shared-ride count; ties broken by most recent shared ride.
- `partner_count`, `new_partners` (partners with no shared ride before the window; list up to 5 names and the count).
- `biggest_group`: `{ group_ride_id, ride_date, route, rider_count }`; the UI links to `/group-rides/$groupRideId`.

### 5.9 `puller` and `scenic` — each `null` unless found
For rider U and each partner P with **2+** shared rides in the window:
1. For each shared ride with P, take U's ride speed on that ride.
2. Baseline = median speed of U's **other shared rides on the same route** (shared with anyone except P). If fewer than 3, use all of U's SF2G rides on that route not shared with P. If still fewer than 3, skip that ride.
3. `delta` = mean over the usable shared rides of (speed − baseline).

Comparing against other group rides, not solo rides, is deliberate: drafting
makes every group ride faster, so a solo baseline would make everyone a puller.

Rank partners with 3+ shared rides ahead of those with 2, so one fast day does not outrank a regular buddy.

- `puller` = partner with the largest `delta`, if `delta >= +0.2 m/s`.
- `scenic` = partner with the smallest `delta`, if `delta <= -0.2 m/s`. Must be a different person from `puller`.
- Store `{ partner, shared_rides, delta_mps }`.

### 5.10 `effect` — `null` unless positive
For each partner P with 2+ shared rides, compute P's `delta` with U using the
same method from P's side. `effect = { riders: count with delta > 0, avg_delta_mps: mean of all those deltas }`.
Show only when `riders >= 2` and `avg_delta_mps > 0`.

### 5.11 `memorable` — `null` when the rider has fewer than 3 SF2G rides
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
Photos are **not** stored; see Phase 6.

### 5.12 `podiums` — only categories where the rider is in the top 3
Ranked over the current window among all riders, dense rank, ties share a rank.
Each entry: `{ category, route | company | null, rank, top: [{ user_id, name, avatar_url, value }] (ranks 1–3) }`.

| category | Scope | Value | Minimum to qualify |
|---|---|---|---|
| `most_rides` | per main route | SF2G rides on the route | 1 |
| `fastest` | per main route | median ride speed on the route | 5 rides on the route |
| `most_watts` | per main route | mean real watts on the route | 5 real-watt rides |
| `earliest` | per main route | median start minute (lower wins) | 5 rides on the route |
| `longest_streak` | overall | week streak | streak of 3+ |
| `most_partners` | overall | distinct partners | 3 partners |
| `most_new_partners` | overall | new partners | 2 |
| `top_commuter` | per destination company | SF2G rides to that company | company has 3+ riders |

A category with fewer than 3 qualifying riders still ranks whoever qualifies.
Sort the rider's podiums by rank, then by the table order. The UI shows the
first 4 as full podium cards and the rest as a compact list.

### 5.13 `community` — always shown, identical for every rider
Riders with 1+ SF2G ride, new riders (first ever SF2G ride inside the window),
group rides and the biggest one, mean and median SF2G distance per rider, total
SF2G rides, and `fitness_trend`: the median of per-rider `watts_per_beat`
percent change over riders who qualify under 5.5 (store `riders` too; `null`
when fewer than 5 qualify).

### 5.14 `summary` — always shown, the main share card
Name, year, archetype, rides, distance, elevation, top buddy, best podium (if
any), and the single best `yoy` improvement (if any). After it, the UI shows a
small nudge line, picked in this order: rides needed to beat last year's total;
else a frequent rider they have not ridden with; else nothing.

## 6. Copy (OWNER DECISION — placeholders until approved)

Put every user-facing string in `app/lib/wrapped-copy.ts`, keyed by slide and
archetype, so the owner can edit titles without touching components.

### 6.1 Archetypes — first match wins
`{Route}` is the rider's main route name.

| # | key | Title | Rule |
|---|---|---|---|
| 1 | `fresh_legs` | Fresh Legs | No SF2G ride before the window |
| 2 | `hmb_lunatic` | Half Moon Lunatic | 3+ `hmbw` rides |
| 3 | `route_roulette` | Route Roulette | 4+ distinct routes |
| 4 | `connector` | The Connector | Top 3 by distinct partners and 5+ partners |
| 5 | `welcoming_committee` | The Welcoming Committee | 3+ shared rides with first-year riders and top 3 by that count |
| 6 | `route_hero` | {Route} Hero | Top quarter by median speed on the main route among riders with 5+ rides there; needs 4+ such riders |
| 7 | `early_bird` | {Route} Early Bird | Median start earlier than the 25th percentile of riders on the main route; 5+ rides |
| 8 | `comeback` | The Comeback | Previous window has 1+ ride, and current rides are at least 1.5× and at least 5 more |
| 9 | `purist` | {Route} Purist | 90%+ of rides on the main route; 5+ rides |
| 10 | `regular` | The Regular | Rode in at least half of the weeks in the window |
| 11 | `lone_wolf` | The Lone Wolf | 5+ rides and fewer than 10% are shared rides |
| 12 | `rider` | {Route} Rider | Fallback |

### 6.2 Slide titles (drafts)
- puller: "Your tow truck"
- scenic: "Your coffee-pace partner"
- weird: "You did the weird ones. Why would you do this to yourself?"
- epic: "This does not count as a commute"
- Mussel Rock PR: "You beat the Rock"
- share of riding: "Certified SF2Ger: {pct}% of your miles"
- company podium: "#{rank} {Company} commuter"

## 7. Build phases

One PR per phase. Tests first in every phase. `pnpm typecheck && pnpm test`
must pass before pushing; `pnpm test:db` and `pnpm e2e` need Docker (if it is
unavailable locally, say so in the PR and rely on CI).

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
1. Extend fixtures so at least: one rider has rides in both years, one is first-year, one has real watts + heart rate in both years, three riders share rides (one pair with 2+ shared rides at clearly different speeds), one rider has a weird route and an epic ride, and one has Mussel Rock efforts in both years.
2. Migration `052_wrapped.sql`:
   - table `wrapped` (4.1);
   - `compute_wrapped(p_user uuid, p_year int, p_cutoff date) RETURNS jsonb` — one rider's `WrappedData`;
   - `generate_wrapped(p_year int, p_cutoff date, p_limit int DEFAULT 10) RETURNS int` — computes up to `p_limit` riders who have no row for `(year, cutoff)` yet, upserts them keeping `dismissed_at`, returns how many riders remain;
   - both `SECURITY DEFINER`, `SET search_path = public`, execute revoked from `PUBLIC, anon, authenticated`, granted to `service_role`.
   - Rankings and community numbers are the same for every rider: compute them set-based once per call (CTEs or a helper function), not once per rider per category.
   - API roles have an 8 s statement timeout. `p_limit` exists so a call stays well under it; measure on the fixture DB and note the timing in the PR.
3. `app/lib/wrapped.ts`: the TypeScript types for `WrappedData`.
4. Tests in `app/server/__test__/db/wrapped.test.ts`, following `report.test.ts`: recompute each number independently in TypeScript from raw fixture rows and compare. Cover at least: window boundaries (a ride on the cutoff date counts, the day after does not; the previous window ends one year before the cutoff), hidden and private rides excluded, every `yoy` row, puller/scenic selection and their thresholds, podium ranks with a tie, minimum-ride thresholds, archetype precedence, `fitness` null when under 5 rides, and that heart-rate values appear only under `fitness`.

### Phase 3 — server functions, dismissal, automation
1. `app/server/wrapped.ts` with `…Impl` functions and thin `createServerFn` wrappers:
   - `fetchMyWrappedStatus()` → `[{ year, generated_at, dismissed }]`;
   - `fetchMyWrapped({ year })` → `WrappedData | null`;
   - `dismissWrapped({ year })` → sets `dismissed_at = now()` if null;
   - `generateWrapped({ year, cutoff })` → admin only, starts with `await assertAdmin()`, calls `generate_wrapped` once and returns the remaining count;
   - `fetchWrappedAudit({ year })` → admin only: every rider's `{ user_id, name, generated_at, dismissed, slides_present[], archetype }`;
   - `fetchWrappedForRider({ year, userId })` → admin only: that rider's `WrappedData`.
   Each makes one Supabase request.
2. `app/queries/wrapped.ts`: TanStack Query options, like the other files in `app/queries`.
3. Automation: add cron `"0 17 1 12 *"` to `wrangler.jsonc` and map it in `app/ssr.tsx` like the report crons. It calls `generate_wrapped(year, Nov 30)` once. While it returns a remaining count above 0, the existing 5-minute tick continues the work; gate that check to December (LA) so the rest of the year pays nothing. Record failures with `reportError`.
4. DevTools: a "Generate Wrapped" control (year + cutoff) that calls `generateWrapped` repeatedly until 0 remain. This is how 2026 is launched.
   Generating does **not** make a wrapped visible to riders: add `published_at timestamptz` to a one-row-per-year table `wrapped_years (year, cutoff, published_at)`. Riders' functions return nothing for an unpublished year; the auto-open window is the 31 days after `published_at`. DevTools gets a "Publish" button. The 1 December cron generates and publishes in one step unless `wrapped_years.hold` is set.
   Audit page (admin only, e.g. `/wrapped-audit`): a table of all riders for a year from `fetchWrappedAudit` (archetype, which slides they get, dismissed or not) and a "View" action that opens the normal modal with `fetchWrappedForRider` data in a read-only audit mode (no dismissal, no analytics events, a banner naming whose wrapped it is).
5. Tests: non-admin cannot call the audit functions; an unpublished year is invisible to riders but visible in audit; no session returns null/empty; a rider cannot read or dismiss another rider's wrapped; dismissal persists and survives regeneration; non-admin cannot generate; cron mapping test like `cron-route.test.ts`.

### Phase 4 — the modal
Files in `app/components/wrapped/`: `WrappedModal.tsx`, one component per slide, `wrapped.css`.
1. Use the native `<dialog>` pattern from `SyncPromptDialog.tsx`. Mount once in `app/routes/__root.tsx`.
2. Auto-open when: the rider is logged in, `fetchMyWrappedStatus` has a year with `dismissed === false` and `generated_at` within the last 31 days. Closing by any means calls `dismissWrapped`. It must never auto-open again after that, on any device.
3. Profile (`app/routes/profile/$userId.tsx`): on the rider's **own** profile only, show a "`Y` Wrapped" button per stored year that opens the modal. Re-opening does not change `dismissed_at`.
4. Navigation: progress segments at the top; tap right/left halves and horizontal swipe (pointer events, 40 px threshold) on touch; visible Next/Back buttons plus Left/Right arrow keys on desktop; Esc closes. Skip slides whose data is `null`.
5. Full-height on mobile, fixed 9:16 card centred on desktop. Vanilla CSS, both themes, `prefers-reduced-motion` respected. Units through `useUnit`.
6. Other riders' names link to their profiles; group rides link to the group ride page.
7. PostHog events: `wrapped_opened` (auto or button), `wrapped_slide_viewed` (slide key), `wrapped_completed`, `wrapped_dismissed`.
8. Tests: component tests with a full fixture `WrappedData` and with every optional slide `null`; keyboard navigation; auto-open rules. One Playwright smoke test: log in as a fixture rider, modal opens, advance to the last slide, close, reload, it stays closed.

### Phase 5 — sharing
1. Each slide renders inside a fixed 1080×1920 "share frame" variant that includes the SF2G logo and `sf2ging.com` at the bottom, plus a faint diagonal `sf2ging.com` watermark across the card that stays legible if the image is cropped.
2. Share button on every slide: render the frame to PNG (lazy-load `html-to-image` on first use so it stays out of the main bundle), then
   - if `navigator.canShare({ files })`: `navigator.share({ files, text, url: "https://sf2ging.com" })`;
   - else download the PNG and copy the link, with a toast.
3. Other riders' names stay in shared images (**OWNER DECISION**, default yes).
4. PostHog event `wrapped_shared` with the slide key and the method.
5. Tests: unit-test the share-vs-download branch with mocked `navigator`; a Playwright check that the share button produces a non-empty PNG download on desktop.

### Phase 6 — photos
1. `fetchMyWrappedPhotos({ year })`: reads the rider's snapshot (1 Supabase request), then for each `memorable` ride with `photo_count > 0` (max 3) calls Strava `GET /activities/{id}/photos?size=1200&photo_sources=true` with the rider's token. Returns `{ strava_activity_id, urls[] }`. Confirm the endpoint and parameters against Strava's current API documentation before coding.
2. Never store photo URLs or images. Fetch when the memorable slide is first shown; cache in TanStack Query for the session.
3. A lapsed Strava connection or any Strava error returns an empty list and the slide shows without photos. No error is surfaced.
4. Photos appear only in the owner's wrapped. In the shared image, include the photo only if it can be drawn without tainting the canvas (CORS); otherwise share the slide without it.
5. Tests: token/Strava failure paths, the max-3 cap, and that the function ignores any rider id in its input.

## 8. Guardrails (check before every PR)

- No write of any kind to the production project. Local Supabase only.
- No server function makes more than 3 Supabase requests; none loops over rides or riders.
- `wrapped` is readable only through the session-bound server functions.
- Audit functions start with `await assertAdmin()`.
- Hidden and private rides are excluded from every number, including the rider's own.
- New migrations are numbered from `051`, append-only, with deploy order in the header.
- Changing an existing golden number needs a sentence in the PR saying why.
- Do not add an email, a weather stat, or a public URL for a wrapped.

## 9. Open items for the owner

1. Approve or edit the archetype names and slide titles in section 6.
2. Fitness slide: hide it when the rider got less fit (default), or always show it?
3. Shared images: keep other riders' full names (default), or first names only?
