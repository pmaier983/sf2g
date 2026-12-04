# Shared rides: production rollout and backfill (migration 051)

Rebuilds "rode together" pairs (`ride_pairs`) and group rides for **all**
dates, 2025–2026 included, under the rule from migration 051. Production is
only ever changed by Phillip. Every query here is in
[`shared-rides-verify.sql`](./shared-rides-verify.sql).

## What changes

| Before (021/040)                                                                                                                                                                                        | After (051)                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ride_co_occurrences` MV + `ride_pair_overlap`, refreshed all at once. Every refresh since 2026-10-24 hit the 8 s statement timeout; the MV still ends 2026-10-13.                                      | `ride_pairs` table, rebuilt per dirty date in bounded steps (`process_ride_pairs`; the queue and `refresh_ride_co_occurrences()` use 80 candidate pairs or 30 dates per call, ≈ 2.5 s in production — migration 052). Triggers on `rides` mark dates dirty.                                                                             |
| Pair = same date + route, time windows overlap. Network edge needs the sampled overlap ≥ 0.3, which is mostly noise (0.12–0.69 for the same two riders on the same roads). Groups used every candidate. | Pair = same date, route and direction, starts ≤ 30 min apart, closest start from both sides, ≥ 50% of the shorter ride within ~200 m of the other's track (no track: starts ≤ 10 min apart). The network and groups both use exactly these pairs. |
| Group detail listed every ride of the members that day (evening returns too).                                                                                                                           | Groups store each member's ride; the detail page shows those rides. The same riders' morning and evening groups get different ids.                                                                                                                |
| `recompute_groups` ran after every tick, even after a failed refresh.                                                                                                                                   | The refresh step rebuilds its dates' groups itself; nothing is queued after it.                                                                                                                                                                   |

## Steps

1. **Before** (keep the output): run A1, A2 and A3 from `shared-rides-verify.sql`.
   On 2026-12-03, A1 gave 738 candidates for 2025 and 1,150 for 2026 (5,406 all-time);
   A2 showed 594 failed `refresh_views` jobs; `group_rides` had 1,432 rows
   (267 since 2025-01-01) and nothing after 2026-10-13.

2. **Apply the migration**: `supabase db push --linked`.
   It creates the tables, functions and triggers, marks every SF2G date dirty
   (3,148 dates on 2026-12-03) and queues one `refresh_views` job. It does not
   compute pairs itself (a few seconds to apply).

3. **Deploy the Worker** from the same commit (`pnpm deploy`). The order
   matters: a new Worker against the old schema fails its refresh jobs
   (`process_ride_pairs` missing). An old Worker against the new schema is
   fine: its refresh calls `refresh_ride_co_occurrences()`, which now runs
   one bounded step.

4. **Backfill.** Either let the queue drain it (one step per 5-minute cron
   tick: roughly 60–80 steps, so 5–7 hours), or finish it in a few minutes
   from a terminal with the database URL (Settings → Database → connection
   string) — each call is its own short transaction:

   ```bash
   until [ "$(psql "$DATABASE_URL" -Atc \
     "select (process_ride_pairs(500, 200)->>'remaining_dates')" )" = "0" ]; do :; done
   ```

   From the SQL editor instead, run `select process_ride_pairs(500, 200);`
   until `remaining_dates` is 0. Group rides on a date are replaced when that
   date is processed; dates not yet processed keep their old groups, and the
   rider network fills in as dates are processed (newest dates first).

5. **After**: run B1–B4 (and A2/A3 again).
   - B2: `dirty_dates` = 0.
   - B1: `candidates` per month equal to A1 (± rides synced in between);
     `rode_together` ≈ 99% of them (Sep–Nov 2026 sample: 202 of 204). 2025 ≈ 738
     candidates, 2026 ≈ 1,150.
   - B3: every row 0.
   - B4 with Phillip's id (`5194a0d6-ae79-422d-8270-3555b09a7c68`) and a
     regular partner: morning starts ≤ 30 min apart all have a pair and a
     group id (for the reported partner: 2026-04-07, 07-21, 09-22, 10-06,
     10-13, 10-27 and 11-10 among them), evening rows none.
   - A2: new `refresh_views` jobs are `done`.

6. **Regenerate types** locally once the migration is in: `pnpm db:types`
   (the PR hand-edits `app/lib/database.generated.ts`; regenerate to confirm
   no drift).

## Rollback

1. Redeploy the previous Worker.
2. Run [`shared-rides-rollback.sql`](./shared-rides-rollback.sql) in one
   transaction, then its two refresh statements (no API timeout in the SQL
   editor). This restores the 040/042/048 functions and view and drops the
   051 triggers. `ride_pairs` and the new functions stay, unused.

Rollback brings back the old behaviour, including its refresh that times out
through the API.

## Afterwards

- A follow-up migration can drop `ride_co_occurrences`, `ride_pair_overlap`
  and `sf2g_polyline_overlap` once 051 has been stable for a while.
- Tune the rule with B5 (lowest-scoring rejected candidates). Changing the
  threshold means a new migration that marks every date dirty and reruns step 4.
