-- ============================================================
-- Migration 057: social and achievement counts on rides
-- (first building block of the yearly "SF2G Wrapped")
-- ============================================================
-- Deploy order: apply after 052 (shared rides step budget) and BEFORE deploying the Worker
-- that writes these columns
-- (sync upserts fail on unknown columns). The old Worker ignores them.
--
-- All of these come on Strava's activity summary (GET /athlete/activities),
-- so storing them costs no extra API calls. Existing rows stay NULL until a
-- rider's history is fetched again (a `backfill` sync job per rider).
--
--   kudos_count, comment_count   as of the last sync of that ride
--   photo_count                  Strava's total_photo_count
--   athlete_count                athletes Strava grouped on the activity,
--                                the rider included
--   pr_count, achievement_count  Strava segment PRs / achievements on the ride
--   device_watts                 true = real power meter, false = Strava's
--                                estimate. has_power_meter is true for both.

ALTER TABLE rides
  ADD COLUMN IF NOT EXISTS kudos_count integer,
  ADD COLUMN IF NOT EXISTS comment_count integer,
  ADD COLUMN IF NOT EXISTS photo_count integer,
  ADD COLUMN IF NOT EXISTS athlete_count integer,
  ADD COLUMN IF NOT EXISTS pr_count integer,
  ADD COLUMN IF NOT EXISTS achievement_count integer,
  ADD COLUMN IF NOT EXISTS device_watts boolean;
