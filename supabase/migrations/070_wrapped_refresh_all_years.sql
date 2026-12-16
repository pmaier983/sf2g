-- ============================================================
-- Migration 070: one "Refresh Strava data" click covers every later year
-- ============================================================
-- DEPLOY ORDER
--   Independent of the Worker (same signature and return shape as 067's
--   admin_wrapped_refresh_strava). Apply, then deploy for the new audit
--   page wording. Rollback: re-run 067's definition.
--
-- WHAT
--  admin_wrapped_refresh_strava(p_year) already re-fetched every rider's
--  rides from 1 January p_year to now (the backfill drain pages newest
--  first and stops at `until`). It now also queues the missing segment
--  efforts (Mussel Rock times) for every Skyline ride from p_year on, not
--  just p_year's, so refreshing the oldest year fills every year at once.
--  Newest rides are queued first, and the drain runs segment_efforts after
--  webhook, incremental and backfill jobs, so riders' normal syncing goes
--  first.
-- ============================================================

CREATE OR REPLACE FUNCTION admin_wrapped_refresh_strava(p_year int)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_backfill int := 0;
  v_segments int := 0;
  r record;
BEGIN
  FOR r IN SELECT id FROM users WHERE deauthorized_at IS NULL AND NOT coalesce(needs_reauth, false) LOOP
    -- Re-fetch from p_year on (the drain stops paging at `until`).
    IF enqueue_sync_job('backfill', r.id,
         jsonb_build_object('until', extract(epoch FROM make_date(p_year, 1, 1)::timestamptz)::bigint)) THEN
      v_backfill := v_backfill + 1;
    END IF;
  END LOOP;
  FOR r IN
    SELECT rd.id, rd.user_id FROM rides rd JOIN users u ON u.id = rd.user_id
    WHERE rd.route_category = 'skyline' AND rd.segment_efforts_fetched_at IS NULL
      AND rd.ride_date >= make_date(p_year, 1, 1)
      AND u.deauthorized_at IS NULL AND NOT coalesce(u.needs_reauth, false)
    ORDER BY rd.start_date DESC
  LOOP
    IF enqueue_sync_job('segment_efforts', r.user_id, jsonb_build_object('ride_id', r.id)) THEN
      v_segments := v_segments + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('backfill', v_backfill, 'segment_efforts', v_segments);
END;
$$;

REVOKE EXECUTE ON FUNCTION admin_wrapped_refresh_strava(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION admin_wrapped_refresh_strava(int) TO service_role;
