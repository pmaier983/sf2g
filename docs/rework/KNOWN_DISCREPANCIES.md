# Known discrepancies

Places where the same number is computed differently depending on which code path runs. Each one is pinned by an executable test so a fix is provable. Found while building the phase 02 fixtures (2026-10-22).

"Truth" below is the generator's own count (`supabase/seed/EXPECTED.json`), computed in JS from the fixture rows, independently of the SQL views and server functions.

| ID | What the user sees | Root cause | Test | Fix in |
|---|---|---|---|---|
| **D1** ✅ fixed in 03a | The **Exclude Weekends** chip is on by default, but the default Riders view counts weekend rides. | `leaderboardQueryOptions` never passes `excludeWeekends`. Without a date range, `fetchLeaderboard` reads `leaderboard_view`, which has no weekend filter. | `app/server/__test__/db/consistency.test.ts` → D1 | 03a (one SQL function takes `exclude_weekends`) + 05a (URL state passed through) |
| **D2** ✅ fixed in 03a | With a date range set, turning weekends **on** still hides weekend rides. | Same: the flag isn't sent, and `get_leaderboard_by_date_range` defaults `p_exclude_weekends` to `TRUE`. | D2 | 03a + 05a |
| **D3** ✅ fixed in 03a | Hidden rides still count on the default Riders view (and on any date range), but not once a route/company filter is added. | `leaderboard_view` and `get_leaderboard_by_date_range` don't filter `is_hidden`; the JS path (`fetchFilteredLeaderboard`), the Rides view and the profile ride list do. | D3 | 03a |
| **D4** ✅ fixed in 03a | A rider's leaderboard SF2G count differs from their own ride list. | Consequence of D3 for riders with hidden rides. | D4 | 03a / 03c |
| **D6** ✅ fixed in phase 02 | Rides view infinite scroll could show a ride twice or skip one; JS aggregations that page through `rides` / views 1,000 rows at a time could double-count or miss rows at page boundaries. | Paginated queries (`.range()`) were ordered only by a non-unique column (`ride_date`, `month`, `user_id`, a sort column). Postgres doesn't guarantee a stable order among ties, so pages could overlap. Found as flaky goldens. | Stable goldens across 8 consecutive runs | Unique tiebreakers added in `rides.ts`, `leaderboard.ts`, `alltime.ts`, `group-rides.ts`; the loops themselves go away in 03 |
| **D7** ✅ fixed in phase 02 / 03a | Group-ride avatars appeared in a different order on each load; on the group-ride detail page a rider's color could change between loads (colors are assigned by position). | Embedded `group_ride_members` select and the detail's rides query had no `ORDER BY`. | `consistency.test.ts` → "lists each group's riders in a stable order"; detail goldens | Sorted by name in `fetchGroupRides`; detail ordered by start time |
| **D5** ✅ fixed in 03c | Profile page: header said *573 SF2G rides / 21,642 mi*, the "SF2G Stats" card right below said *833 / 22,475 mi* (prod, Dan Padgett). | `ProfileRideStats` counted **"Other"** (unclassified commutes) as SF2G rides; the header and every leaderboard exclude "Other". Same label, two definitions. | `app/components/__test__/profile-stats.test.tsx` | Card uses the header's definition; the pie still shows Other as its own slice |
| **D8** ✅ fixed in 03b | With "Exclude Weekends" (default) or "Only Reverse" on, the Rides view returned short pages and a total that ignored those filters; infinite scroll could stop early. | Weekend/reverse filters ran in JS after paging; `totalCount` came from the unfiltered query. | `consistency.test.ts` → D8 (walks every page) | `get_rides` filters before paging |
| **D9** ✅ fixed in 03c | Profiles of riders with more than 1,000 classified rides silently lost the rest from every statistic. | The profile requested `limit: 10000`, but PostgREST caps responses at `max_rows = 1000`. | `consistency.test.ts` → "is not capped at PostgREST's 1000-row limit" | `get_profile_rides` returns one jsonb value |
| **D10** ✅ fixed in the classifier PR | A flat SF→Peninsula commute that missed every route gateway was shown as **Bayway**, whatever road it took. So was a ride with a Caltrain leg (ride to 4th & King, train to Mountain View, loop there). | The route classifier's elevation fallback: its Bayway rule (end east of −122.35) holds for almost every Peninsula destination, and its Skyline (> 2,500 m) and HMBW (> 2,000 m) thresholds sit far above real commutes (~700 m and ~1,500 m). The commute filter only looked at endpoints, so train legs passed. | `app/lib/__test__/route-classifier.test.ts` → "rides with a train leg are not SF2G", "should classify a flat commute that misses every gateway as other" | A > 15 km jump between polyline points is a train/car leg → not SF2G; no gateway match → Other; elevation fallback removed |
| **D11** ✅ fixed in 051 | Group rides and the rider network stopped showing rides after mid-2026 (pairs per month fell from ~160 to 0–6); riders who started the same minute were often not linked; a group's detail page showed a member's evening return as an extra rider. | (1) `refresh_ride_co_occurrences()` refreshed every pair in one statement and hit the 8 s API statement timeout on every run from 2026-10-24, while `recompute_groups` kept rebuilding groups from the stale MV. (2) `sf2g_polyline_overlap` compared 25 sampled points with 50 sampled points of the other ride, so the 0.3 threshold rejected same-group rides at random. (3) Pairs were any overlapping time windows, so an all-day recording paired with evening rides; the detail page loaded every ride of the members that day. | `app/server/__test__/db/shared-rides.test.ts`, `app/server/__test__/shared-rides-pipeline.test.ts` | 051 (`ride_pairs`, bounded `process_ride_pairs`, start ≤ 30 min + shared-route share ≥ 0.5, members store their ride) |

## Paths that agree with truth today

Pinned as normal (passing) tests in `consistency.test.ts`:

- `fetchFilteredLeaderboard` with `excludeWeekends: true` / `false` → matches visible weekday / visible totals.
- Rides view `totalCount` → equals the sum of visible SF2G rides.
- Profile ride list → excludes hidden rides.

## How to use this

- When a fix lands, its `it.fails` starts passing, Vitest reports "expected to fail but passed", and you remove `.fails` in the same PR.
- New discrepancies go here with an ID, plus an `it.fails` test that encodes the *correct* behavior.
