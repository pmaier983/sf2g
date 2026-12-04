-- ============================================================
-- Migration 052: smaller default shared-rides step
-- ============================================================
-- Deploy order: none (independent of the Worker version).
--
-- The 051 backfill measured ~30 ms per scored pair in production (499 pairs
-- in 15.3 s), so the default step of process_ride_pairs (200 pairs, 60
-- dates) could approach the API's 8 s statement timeout when many dates
-- change at once (a new rider importing their history). refresh_ride_co_occurrences()
-- — called by interactive sync, /api/cron?task=maintenance and older Workers —
-- now runs an 80-pair / 30-date step (≈ 2.5 s), the same budget as the
-- Worker's refresh_views job (DRAIN_BUDGET.PAIRS_PER_STEP).

CREATE OR REPLACE FUNCTION refresh_ride_co_occurrences()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM process_ride_pairs(80, 30);
END;
$$;
REVOKE EXECUTE ON FUNCTION refresh_ride_co_occurrences() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION refresh_ride_co_occurrences() TO service_role;
