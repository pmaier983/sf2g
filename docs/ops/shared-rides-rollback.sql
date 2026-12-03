-- Roll back migration 051 (shared rides) to the 040/042/048 behaviour.
--
-- Order: 1. redeploy the previous Worker, 2. run this file as one transaction
-- (Supabase SQL editor or `psql -1 -f`), 3. run the two refresh statements at
-- the end. Note what you get back: the old pipeline whose refresh times out
-- through the API (the bug 051 fixed). The rows in ride_pairs and the new
-- functions are left in place, unused, so a re-apply is cheap.

SET statement_timeout = 0;

DROP TRIGGER IF EXISTS trg_rides_pair_dates_ins ON rides;
DROP TRIGGER IF EXISTS trg_rides_pair_dates_upd ON rides;
DROP TRIGGER IF EXISTS trg_rides_pair_dates_del ON rides;
DROP TRIGGER IF EXISTS trg_users_group_member_profile ON users;

-- 040 refresh: MV + overlap cache
CREATE OR REPLACE FUNCTION refresh_ride_co_occurrences()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  REFRESH MATERIALIZED VIEW ride_co_occurrences;

  DELETE FROM ride_pair_overlap o
  WHERE NOT EXISTS (
    SELECT 1 FROM ride_co_occurrences c
    WHERE c.ride1_id = o.ride1_id AND c.ride2_id = o.ride2_id
  );

  INSERT INTO ride_pair_overlap (ride1_id, ride2_id, overlap)
  SELECT c.ride1_id, c.ride2_id,
         CASE WHEN c.polyline1 IS NULL OR c.polyline2 IS NULL THEN 1
              ELSE sf2g_polyline_overlap(c.polyline1, c.polyline2) END
  FROM ride_co_occurrences c
  WHERE NOT EXISTS (
    SELECT 1 FROM ride_pair_overlap o
    WHERE o.ride1_id = c.ride1_id AND o.ride2_id = c.ride2_id
  );
END;
$$;
REVOKE EXECUTE ON FUNCTION refresh_ride_co_occurrences() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION refresh_ride_co_occurrences() TO service_role;

-- 040 view (051 added a column, so drop and recreate)
DROP VIEW IF EXISTS visible_ride_pairs;
CREATE VIEW visible_ride_pairs
WITH (security_invoker = true) AS
SELECT c.ride1_id, c.rider1_id, c.ride2_id, c.rider2_id, c.route_category, c.ride_date,
       coalesce(o.overlap, 1) AS overlap
FROM ride_co_occurrences c
JOIN rides r1 ON r1.id = c.ride1_id
JOIN rides r2 ON r2.id = c.ride2_id
LEFT JOIN ride_pair_overlap o ON o.ride1_id = c.ride1_id AND o.ride2_id = c.ride2_id
WHERE NOT coalesce(r1.is_hidden, false) AND NOT coalesce(r1.is_private, false)
  AND NOT coalesce(r2.is_hidden, false) AND NOT coalesce(r2.is_private, false);
REVOKE ALL ON visible_ride_pairs FROM anon, authenticated;
GRANT SELECT ON visible_ride_pairs TO service_role;

-- 040 network (SECURITY DEFINER per 042), with the overlap >= 0.3 filter
CREATE OR REPLACE FUNCTION get_rider_network()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
WITH counts AS (
  SELECT r.user_id, r.route_category, count(*) AS n
  FROM rides r
  WHERE r.route_category IS NOT NULL AND r.route_category <> 'other'
    AND NOT coalesce(r.is_hidden, false) AND NOT coalesce(r.is_private, false)
  GROUP BY r.user_id, r.route_category
),
riders AS (
  SELECT c.user_id, sum(c.n) AS total,
         (array_agg(c.route_category ORDER BY c.n DESC,
            array_position(ARRAY['bayway','skyline','hmbw','royale','fleaway','mebw','febw'], c.route_category)))[1] AS primary_route
  FROM counts c GROUP BY c.user_id
),
pair_routes AS (
  SELECT p.rider1_id, p.rider2_id, p.route_category, count(*) AS n
  FROM visible_ride_pairs p
  WHERE p.overlap >= 0.3
    AND p.rider1_id IN (SELECT user_id FROM riders)
    AND p.rider2_id IN (SELECT user_id FROM riders)
  GROUP BY p.rider1_id, p.rider2_id, p.route_category
),
edges AS (
  SELECT rider1_id, rider2_id, sum(n) AS weight, jsonb_object_agg(route_category, n) AS routes
  FROM pair_routes GROUP BY rider1_id, rider2_id
  HAVING sum(n) >= 3
)
SELECT jsonb_build_object(
  'riders', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', r.user_id,
      'name', coalesce(u.display_name, 'Anonymous'),
      'avatar', u.avatar_url,
      'totalRides', r.total,
      'primaryRoute', r.primary_route
    ) ORDER BY r.total DESC, u.display_name, r.user_id)
    FROM riders r JOIN users u ON u.id = r.user_id
  ), '[]'::jsonb),
  'edges', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'source', e.rider1_id, 'target', e.rider2_id, 'weight', e.weight, 'routes', e.routes
    ) ORDER BY e.weight DESC, e.rider1_id, e.rider2_id)
    FROM edges e
  ), '[]'::jsonb)
)
$$;
REVOKE EXECUTE ON FUNCTION get_rider_network() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_rider_network() TO anon, authenticated, service_role;

-- 040 group rides (rider components per date + route over all candidate pairs)
CREATE OR REPLACE FUNCTION recompute_group_rides()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  changed integer;
  groups integer;
BEGIN
  CREATE TEMP TABLE _edges ON COMMIT DROP AS
    SELECT ride_date, route_category, rider1_id AS a, rider2_id AS b, ride1_id AS ra, ride2_id AS rb
    FROM visible_ride_pairs;

  CREATE TEMP TABLE _label ON COMMIT DROP AS
    SELECT DISTINCT ride_date, route_category, x AS rider, x AS label
    FROM _edges, LATERAL (VALUES (a), (b)) v(x);

  LOOP
    UPDATE _label l SET label = m.label
    FROM (
      SELECT e.ride_date, e.route_category, e.a AS rider, min(lb.label::text)::uuid AS label
      FROM _edges e JOIN _label lb
        ON lb.ride_date = e.ride_date AND lb.route_category = e.route_category AND lb.rider = e.b
      GROUP BY 1, 2, 3
      UNION ALL
      SELECT e.ride_date, e.route_category, e.b, min(la.label::text)::uuid
      FROM _edges e JOIN _label la
        ON la.ride_date = e.ride_date AND la.route_category = e.route_category AND la.rider = e.a
      GROUP BY 1, 2, 3
    ) m
    WHERE l.ride_date = m.ride_date AND l.route_category = m.route_category
      AND l.rider = m.rider AND m.label::text < l.label::text;
    GET DIAGNOSTICS changed = ROW_COUNT;
    EXIT WHEN changed = 0;
  END LOOP;

  CREATE TEMP TABLE _groups ON COMMIT DROP AS
  SELECT
    left(encode(sha256(convert_to(
      g.ride_date::text || ':' || g.route_category || ':' ||
      string_agg(g.rider::text, ',' ORDER BY g.rider::text COLLATE "C"), 'UTF8')), 'hex'), 16) AS id,
    g.ride_date, g.route_category, g.label,
    array_agg(g.rider) AS riders
  FROM _label g
  GROUP BY g.ride_date, g.route_category, g.label
  HAVING count(*) >= 2;

  CREATE TEMP TABLE _group_rides ON COMMIT DROP AS
  SELECT DISTINCT gr.id, x.ride_id
  FROM _groups gr
  JOIN _edges e ON e.ride_date = gr.ride_date AND e.route_category = gr.route_category
  CROSS JOIN LATERAL (VALUES (e.a, e.ra), (e.b, e.rb)) x(rider, ride_id)
  WHERE x.rider = ANY (gr.riders);

  DELETE FROM group_rides WHERE true;

  INSERT INTO group_rides (id, ride_date, route_category, rider_count, avg_speed_mps, max_speed_mps,
                           avg_watts, max_watts, avg_heartrate, total_distance_meters,
                           total_elevation_meters, computed_at)
  SELECT gr.id, gr.ride_date, gr.route_category, cardinality(gr.riders),
         coalesce(avg(r.average_speed_mps), 0), coalesce(max(r.max_speed_mps), 0),
         avg(r.average_watts), max(r.max_watts), avg(r.average_heartrate),
         coalesce(sum(r.distance_meters), 0), coalesce(sum(r.elevation_gain_meters), 0),
         now()
  FROM _groups gr
  JOIN _group_rides x ON x.id = gr.id
  JOIN rides r ON r.id = x.ride_id
  GROUP BY gr.id, gr.ride_date, gr.route_category, gr.riders;

  INSERT INTO group_ride_members (group_ride_id, user_id, display_name, avatar_url)
  SELECT gr.id, m.rider, u.display_name, u.avatar_url
  FROM _groups gr
  CROSS JOIN LATERAL unnest(gr.riders) m(rider)
  JOIN users u ON u.id = m.rider;

  SELECT count(*) INTO groups FROM _groups;
  RETURN groups;
END;
$$;
REVOKE EXECUTE ON FUNCTION recompute_group_rides() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION recompute_group_rides() TO service_role;

-- 048 queue order
CREATE OR REPLACE FUNCTION claim_sync_jobs(n int)
RETURNS SETOF sync_jobs
LANGUAGE sql
SET search_path = public
AS $$
  WITH picked AS MATERIALIZED (
    SELECT id FROM sync_jobs
    WHERE (status = 'queued' AND run_after <= now())
       OR (status = 'running' AND locked_at < now() - interval '10 minutes')
    ORDER BY
      CASE kind WHEN 'webhook_activity' THEN 0 WHEN 'deauthorize' THEN 1
                WHEN 'incremental' THEN 2 WHEN 'backfill' THEN 3
                WHEN 'segment_efforts' THEN 4 WHEN 'segment_xoms' THEN 5 ELSE 6 END,
      run_after, id
    LIMIT greatest(n, 0)
    FOR UPDATE SKIP LOCKED
  )
  UPDATE sync_jobs j
  SET status = 'running', locked_at = now(), attempts = j.attempts + 1, updated_at = now()
  FROM picked
  WHERE j.id = picked.id
  RETURNING j.*
$$;

-- Then, outside the transaction (slow: no API timeout here):
--   SELECT refresh_ride_co_occurrences();
--   SELECT recompute_group_rides();
