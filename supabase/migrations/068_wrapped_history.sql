-- ============================================================
-- Migration 068: Wrapped for past years, and launch on 16 December
-- ============================================================
-- DEPLOY ORDER
--   1. Apply after 067.
--   2. Apply BEFORE deploying the Worker that calls wrapped_tick with
--      p_today and wrapped_backfill_tick (the old Worker calls
--      wrapped_tick without p_today, which still works: it defaults to
--      today in Los Angeles).
-- Rollback: drop wrapped_backfill_tick, restore wrapped_tick and
-- wrapped_status from 058/067, and delete the past wrapped_years rows.
--
-- WHAT
--  * One wrapped_years row (cutoff 31 December, not held) for every past
--    year with an eligible SF2G ride. On a fresh database the rides are
--    loaded after migrations, so this inserts nothing there.
--  * wrapped_tick(…, p_today): a year publishes only from 16 December of
--    that year (LA). Tests pass p_today; the Worker passes today in LA.
--  * wrapped_backfill_tick(p_today, p_limit): every 5-minute cron tick,
--    one batch for the newest past year with stale riders, then publishes
--    every past year that is complete, not held and past 16 December.
--    A regenerated past year (admin) is caught up the same way.
--  * wrapped_status also returns rides, archetype and main route, for /wrapped.
-- ============================================================

INSERT INTO wrapped_years (year, cutoff, hold)
SELECT DISTINCT extract(year FROM r.ride_date)::int, make_date(extract(year FROM r.ride_date)::int, 12, 31), false
FROM rides r JOIN users u ON u.id = r.user_id
WHERE r.ride_date < make_date(extract(year FROM (now() AT TIME ZONE 'America/Los_Angeles'))::int, 1, 1)
  AND r.ride_date >= '2000-01-01'
  AND r.route_category IS NOT NULL AND r.route_category <> 'other'
  AND NOT coalesce(r.is_hidden, false) AND NOT coalesce(r.is_private, false)
  AND u.deauthorized_at IS NULL
ON CONFLICT (year) DO NOTHING;

-- ------------------------------------------------------------
-- wrapped_tick: as in 058, but never publishes before 16 December.
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS wrapped_tick(int, boolean, int);
CREATE OR REPLACE FUNCTION wrapped_tick(p_year int, p_create boolean DEFAULT false, p_limit int DEFAULT 10,
                                        p_today date DEFAULT NULL)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_left int;
  v_today date := coalesce(p_today, (now() AT TIME ZONE 'America/Los_Angeles')::date);
  y record;
BEGIN
  IF p_create THEN
    INSERT INTO wrapped_years (year, cutoff) VALUES (p_year, make_date(p_year, 11, 30))
    ON CONFLICT (year) DO NOTHING;
  END IF;
  SELECT * INTO y FROM wrapped_years WHERE year = p_year;
  IF NOT FOUND THEN RETURN 0; END IF;
  v_left := wrapped_stale_count(p_year);
  IF v_left > 0 THEN
    v_left := generate_wrapped(p_year, p_limit);
  END IF;
  IF v_left = 0 AND NOT y.hold AND y.published_at IS NULL
     AND v_today >= make_date(p_year, 12, 16) THEN
    UPDATE wrapped_years SET published_at = now() WHERE year = p_year;
  END IF;
  RETURN v_left;
END;
$$;

-- ------------------------------------------------------------
-- wrapped_backfill_tick: past years, one batch per call.
-- Returns the stale riders left in the year it worked on (0 = idle).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION wrapped_backfill_tick(p_today date DEFAULT NULL, p_limit int DEFAULT 10)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_today date := coalesce(p_today, (now() AT TIME ZONE 'America/Los_Angeles')::date);
  v_this int := extract(year FROM v_today)::int;
  v_year int;
  v_left int := 0;
BEGIN
  SELECT y.year INTO v_year FROM wrapped_years y
  WHERE y.year < v_this AND wrapped_stale_count(y.year) > 0
  ORDER BY y.year DESC
  LIMIT 1;
  IF v_year IS NOT NULL THEN
    v_left := generate_wrapped(v_year, p_limit);
  END IF;
  UPDATE wrapped_years y SET published_at = now()
  WHERE y.year < v_this AND NOT y.hold AND y.published_at IS NULL
    AND v_today >= make_date(y.year, 12, 16)
    AND exists (SELECT 1 FROM wrapped w WHERE w.year = y.year AND w.data IS NOT NULL)
    AND wrapped_stale_count(y.year) = 0;
  RETURN v_left;
END;
$$;

-- ------------------------------------------------------------
-- wrapped_status: + rides, archetype and main route for the /wrapped page.
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS wrapped_status(uuid);
CREATE OR REPLACE FUNCTION wrapped_status(p_user uuid)
RETURNS TABLE (year int, published_at timestamptz, dismissed boolean, rides int, archetype text, route text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT w.year, coalesce(y.published_at, w.released_at), w.dismissed_at IS NOT NULL,
         (w.data->'intro'->>'rides')::int, w.data->'archetype'->>'key', w.data->'archetype'->>'route'
  FROM wrapped w JOIN wrapped_years y ON y.year = w.year
  WHERE w.user_id = p_user AND coalesce(y.published_at, w.released_at) IS NOT NULL AND w.data IS NOT NULL
  ORDER BY w.year DESC;
$$;

REVOKE EXECUTE ON FUNCTION wrapped_tick(int, boolean, int, date) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION wrapped_backfill_tick(date, int) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION wrapped_status(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION wrapped_tick(int, boolean, int, date), wrapped_backfill_tick(date, int),
  wrapped_status(uuid) TO service_role;
