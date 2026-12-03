-- ============================================================
-- Migration 051: shared rides ("rode together"), rebuilt incrementally
-- ============================================================
-- DEPLOY ORDER
--   1. Apply this migration (`supabase db push --linked`).
--   2. Deploy the Worker built from the same commit.
--   3. Run the backfill: docs/ops/shared-rides-backfill.md.
-- Between 1 and 2 the old Worker keeps working: its refresh_views job calls
-- refresh_ride_co_occurrences(), which now runs one bounded step of the new
-- pipeline instead of the old all-at-once refresh. Deploying the Worker
-- first would fail its refresh_views jobs (process_ride_pairs missing).
-- Rollback: docs/ops/shared-rides-rollback.sql.
--
-- WHY
-- Production, 2026-12-03 (read-only diagnosis, see the PR):
--  * Every refresh_views job since 2026-10-24 (594 of 594) failed with
--    "canceling statement due to statement timeout": refresh_ride_co_occurrences()
--    refreshed the whole MV and scored every new pair with
--    sf2g_polyline_overlap (~31 ms each) in one statement, against the
--    API's 8 s limit. The MV was last built by migration 040 itself, so
--    rides imported after it (most of Jun–Dec 2026) have no pairs, and
--    recompute_groups kept rebuilding groups from those stale pairs.
--  * sf2g_polyline_overlap compares 25 sampled points with 50 sampled points
--    of the other ride (> 1 km apart on a 46-mile ride) within 200 m, so the
--    score is mostly sampling noise: the same two riders on the same roads
--    scored 0.12–0.69. Measured against the other ride's whole track, those
--    rides share 92–100% of the route.
--  * Time windows that merely overlap paired an evening return with a
--    morning ride whose recording ran all day (130 SF2G rides > 6 h).
--
-- WHAT
--  * Rule: two rides were ridden together when they are on the same date,
--    route category and direction, started at most 30 minutes apart, and at
--    least half of the shorter ride lies within ~200 m of the other ride's
--    track (100 m grid cells, ±2 cells). Rides without a GPS track pair only
--    when they started at most 10 minutes apart. Each ride pairs with at most
--    one ride of each other rider: the closest start, chosen from both
--    sides, so a morning commute never pairs with an evening return.
--  * ride_pairs (table) replaces the ride_co_occurrences MV and the
--    ride_pair_overlap cache. Rides changing mark their date dirty
--    (statement triggers on rides); process_ride_pairs() rebuilds a few dirty
--    dates per call — pairs and their group rides — within a budget, so every
--    call stays far below the statement timeout and the queue re-runs it
--    until nothing is dirty.
--  * group_ride_members.ride_id records which ride each member rode, and the
--    group detail page reads exactly those rides (get_group_ride_rides).
--  * Member names follow renames (trigger on users).
-- The old MV, ride_pair_overlap and sf2g_polyline_overlap stay untouched for
-- rollback; a later migration drops them.

-- The dirty-date backfill at the end touches every SF2G date once.
SET statement_timeout = 0;

-- ------------------------------------------------------------
-- 1. Track geometry
-- ------------------------------------------------------------
-- Google encoded polyline → sorted distinct 100 m grid cells the track passes
-- through (densified every 25 m). Cell key = (cx << 32) + (cy + 2^31), with
-- cx/cy the cell indexes in a local equirectangular projection (good to a
-- few percent across the Bay Area). Reads bytes with get_byte: O(n), unlike
-- substr() on text, which made sf2g_decode_polyline quadratic (~14 ms per
-- summary polyline in production).
CREATE OR REPLACE FUNCTION sf2g_polyline_cells(encoded text)
RETURNS bigint[]
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE STRICT
SET search_path = public
AS $$
DECLARE
  buf bytea := convert_to(encoded, 'UTF8');
  len int := length(buf);
  pos int := 0;
  part int;
  b int;
  shift int;
  result bigint;
  ilat bigint := 0;
  ilng bigint := 0;
  x double precision;
  y double precision;
  px double precision;
  py double precision;
  is_first boolean := true;
  steps int;
  j int;
  k int := 0;
  cells bigint[] := '{}';
BEGIN
  WHILE pos < len LOOP
    FOR part IN 1..2 LOOP
      shift := 0;
      result := 0;
      LOOP
        EXIT WHEN pos >= len;
        b := get_byte(buf, pos) - 63;
        pos := pos + 1;
        result := result | ((b & 31)::bigint << shift);
        shift := shift + 5;
        EXIT WHEN b < 32;
      END LOOP;
      IF (result & 1) = 1 THEN
        result := ~(result >> 1);
      ELSE
        result := result >> 1;
      END IF;
      IF part = 1 THEN ilat := ilat + result; ELSE ilng := ilng + result; END IF;
    END LOOP;

    -- metres: 1e-5° of longitude ≈ 0.8821 m at 37.6° N, of latitude ≈ 1.10574 m
    x := ilng * 0.8821::double precision;
    y := ilat * 1.10574::double precision;
    IF is_first THEN
      k := k + 1;
      cells[k] := (floor(x / 100)::bigint << 32) + (floor(y / 100)::bigint + 2147483648);
      is_first := false;
    ELSE
      steps := greatest(1, ceil(sqrt((x - px) ^ 2 + (y - py) ^ 2) / 25)::int);
      FOR j IN 1..steps LOOP
        k := k + 1;
        cells[k] := (floor((px + (x - px) * j / steps) / 100)::bigint << 32)
                    + (floor((py + (y - py) * j / steps) / 100)::bigint + 2147483648);
      END LOOP;
    END IF;
    px := x;
    py := y;
  END LOOP;

  RETURN ARRAY(SELECT DISTINCT c FROM unnest(cells) c ORDER BY c);
END;
$$;

-- Every cell within ±2 cells (≈ 200 m) of a track: computed once per ride.
CREATE OR REPLACE FUNCTION sf2g_cells_near(cells bigint[])
RETURNS bigint[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
SET search_path = public
AS $$
  SELECT ARRAY(
    SELECT DISTINCT c + (dx::bigint << 32) + dy
    FROM unnest(cells) c, generate_series(-2, 2) dx, generate_series(-2, 2) dy
  )
$$;

-- Share (0..1) of `probe` cells that are in `near` (hashed lookup).
CREATE OR REPLACE FUNCTION sf2g_cells_share(probe bigint[], near bigint[])
RETURNS real
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  SELECT (count(*) FILTER (WHERE p IN (SELECT unnest(near))))::real / nullif(count(*), 0)
  FROM unnest(probe) p
$$;

-- Shared-route share of two rides: the share of the shorter track (fewer
-- cells) that lies within ~200 m of the longer one. NULL when either track is
-- missing or empty. Used by process_ride_pairs (with per-ride caching) and
-- by ad-hoc verification queries.
CREATE OR REPLACE FUNCTION sf2g_track_share(cells1 bigint[], near1 bigint[], cells2 bigint[], near2 bigint[])
RETURNS real
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  SELECT CASE
    WHEN coalesce(cardinality(cells1), 0) = 0 OR coalesce(cardinality(cells2), 0) = 0 THEN NULL
    WHEN cardinality(cells1) <= cardinality(cells2) THEN sf2g_cells_share(cells1, near2)
    ELSE sf2g_cells_share(cells2, near1)
  END
$$;

CREATE OR REPLACE FUNCTION sf2g_shared_route_share(polyline1 text, polyline2 text)
RETURNS real
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  WITH t AS (
    SELECT sf2g_polyline_cells(nullif(polyline1, '')) AS c1, sf2g_polyline_cells(nullif(polyline2, '')) AS c2
  )
  SELECT sf2g_track_share(c1, sf2g_cells_near(c1), c2, sf2g_cells_near(c2)) FROM t
$$;

-- ------------------------------------------------------------
-- 2. Pairs and the dirty-date queue
-- ------------------------------------------------------------
-- One row per matched ride pair (rider1_id < rider2_id; ride1 is rider1's).
-- Candidates that fail the geometry check are kept with rode_together = false
-- so the rule can be audited and re-tuned; readers use visible_ride_pairs.
-- No foreign keys to rides: a ride delete marks its date dirty and the next
-- step rebuilds it (an FK would make that delete wait on, and deadlock
-- with, a running step).
CREATE TABLE ride_pairs (
  ride1_id uuid NOT NULL,
  ride2_id uuid NOT NULL,
  rider1_id uuid NOT NULL,
  rider2_id uuid NOT NULL,
  ride_date date NOT NULL,
  route_category text NOT NULL,
  start_gap_seconds int NOT NULL,
  shared_share real,
  rode_together boolean NOT NULL,
  tracks_md5 text NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ride1_id, ride2_id),
  CHECK (rider1_id < rider2_id)
);
CREATE INDEX idx_ride_pairs_date ON ride_pairs (ride_date);
CREATE INDEX idx_ride_pairs_riders ON ride_pairs (rider1_id, rider2_id);
CREATE INDEX idx_ride_pairs_rider2 ON ride_pairs (rider2_id);
CREATE INDEX idx_ride_pairs_ride2 ON ride_pairs (ride2_id);

CREATE TABLE ride_pair_dirty_dates (
  ride_date date PRIMARY KEY,
  marked_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE ride_pairs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ride_pair_dirty_dates ENABLE ROW LEVEL SECURITY;
-- No policies: service role only (Supabase grants new tables to the API
-- roles by default).
REVOKE ALL ON ride_pairs, ride_pair_dirty_dates FROM anon, authenticated;
GRANT ALL ON ride_pairs, ride_pair_dirty_dates TO service_role;

-- Group members: which ride each member rode (NULL on rows written by the
-- 040 function before this migration's backfill).
ALTER TABLE group_ride_members ADD COLUMN IF NOT EXISTS ride_id uuid;
CREATE INDEX IF NOT EXISTS idx_group_ride_members_ride ON group_ride_members (ride_id);
CREATE INDEX IF NOT EXISTS idx_group_ride_members_user ON group_ride_members (user_id);

-- ------------------------------------------------------------
-- 3. Mark dates dirty when rides change
-- ------------------------------------------------------------
-- Statement-level with transition tables: a bulk reclassify marks each date
-- once. ON CONFLICT DO UPDATE (not DO NOTHING): if a running step holds the
-- date's row, this waits for it and re-marks the date afterwards, so a change
-- that step could not see is never lost.
CREATE OR REPLACE FUNCTION sf2g_mark_ride_pair_dates()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO ride_pair_dirty_dates (ride_date)
    SELECT DISTINCT n.ride_date FROM new_rows n
    WHERE n.route_category IS NOT NULL AND n.route_category <> 'other'
    ORDER BY 1
    ON CONFLICT (ride_date) DO UPDATE SET marked_at = now();
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO ride_pair_dirty_dates (ride_date)
    SELECT DISTINCT o.ride_date FROM old_rows o
    WHERE o.route_category IS NOT NULL AND o.route_category <> 'other'
    ORDER BY 1
    ON CONFLICT (ride_date) DO UPDATE SET marked_at = now();
  ELSE
    INSERT INTO ride_pair_dirty_dates (ride_date)
    SELECT DISTINCT v.d
    FROM old_rows o
    JOIN new_rows n ON n.id = o.id
    CROSS JOIN LATERAL (VALUES (o.ride_date), (n.ride_date)) v(d)
    WHERE (o.ride_date, o.start_date, o.route_category, o.summary_polyline, o.is_hidden,
           o.is_private, o.user_id, o.commute_direction)
          IS DISTINCT FROM
          (n.ride_date, n.start_date, n.route_category, n.summary_polyline, n.is_hidden,
           n.is_private, n.user_id, n.commute_direction)
      AND (coalesce(o.route_category, 'other') <> 'other' OR coalesce(n.route_category, 'other') <> 'other')
    ORDER BY 1
    ON CONFLICT (ride_date) DO UPDATE SET marked_at = now();
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION sf2g_mark_ride_pair_dates() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_rides_pair_dates_ins AFTER INSERT ON rides
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION sf2g_mark_ride_pair_dates();
CREATE TRIGGER trg_rides_pair_dates_upd AFTER UPDATE ON rides
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION sf2g_mark_ride_pair_dates();
CREATE TRIGGER trg_rides_pair_dates_del AFTER DELETE ON rides
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION sf2g_mark_ride_pair_dates();

-- ------------------------------------------------------------
-- 4. Candidates: who could have ridden together on these dates
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION sf2g_ride_pair_candidates(p_dates date[])
RETURNS TABLE (
  ride1_id uuid, ride2_id uuid, rider1_id uuid, rider2_id uuid,
  ride_date date, route_category text, start_gap_seconds int,
  polyline1 text, polyline2 text
)
LANGUAGE sql STABLE
SET search_path = public
AS $$
  WITH r AS (
    SELECT id, user_id, ride_date, route_category, start_date, commute_direction, summary_polyline
    FROM rides
    WHERE ride_date = ANY (p_dates)
      AND route_category IS NOT NULL AND route_category <> 'other'
      AND NOT coalesce(is_hidden, false) AND NOT coalesce(is_private, false)
  ),
  cand AS (
    SELECT a.id AS ra, b.id AS rb, a.user_id AS ua, b.user_id AS ub,
           a.ride_date, a.route_category,
           abs(extract(epoch FROM a.start_date - b.start_date))::int AS gap,
           a.summary_polyline AS pa, b.summary_polyline AS pb
    FROM r a
    JOIN r b ON b.ride_date = a.ride_date AND b.route_category = a.route_category
            AND a.user_id < b.user_id
    WHERE abs(extract(epoch FROM a.start_date - b.start_date)) <= 1800
      -- same direction (either unknown is allowed)
      AND (a.commute_direction IS NULL OR b.commute_direction IS NULL
           OR a.commute_direction = b.commute_direction)
  ),
  -- Each ride pairs with at most one ride of each other rider: the pair must
  -- be the closest start from both sides.
  ranked AS (
    SELECT c.*,
           row_number() OVER (PARTITION BY c.ra, c.ub ORDER BY c.gap, c.rb) AS rn_a,
           row_number() OVER (PARTITION BY c.rb, c.ua ORDER BY c.gap, c.ra) AS rn_b
    FROM cand c
  )
  SELECT ra, rb, ua, ub, ride_date, route_category, gap, pa, pb
  FROM ranked
  WHERE rn_a = 1 AND rn_b = 1
$$;
REVOKE EXECUTE ON FUNCTION sf2g_ride_pair_candidates(date[]) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 5. Visible pairs (only pairs that rode together)
-- ------------------------------------------------------------
-- Same leading columns as 040 (overlap is now the shared-route share; 1 when
-- a ride has no track), plus start_gap_seconds.
CREATE OR REPLACE VIEW visible_ride_pairs
WITH (security_invoker = true) AS
SELECT p.ride1_id, p.rider1_id, p.ride2_id, p.rider2_id, p.route_category, p.ride_date,
       coalesce(p.shared_share, 1)::real AS overlap,
       p.start_gap_seconds
FROM ride_pairs p
JOIN rides r1 ON r1.id = p.ride1_id
JOIN rides r2 ON r2.id = p.ride2_id
WHERE p.rode_together
  AND NOT coalesce(r1.is_hidden, false) AND NOT coalesce(r1.is_private, false)
  AND NOT coalesce(r2.is_hidden, false) AND NOT coalesce(r2.is_private, false);
REVOKE ALL ON visible_ride_pairs FROM anon, authenticated;
GRANT SELECT ON visible_ride_pairs TO service_role;

-- ------------------------------------------------------------
-- 6. Group rides for a set of dates
-- ------------------------------------------------------------
-- A group is a connected set of rides (rode-together pairs as edges) with at
-- least two riders; each member's ride is their earliest ride in it. Id =
-- SHA-256("date:route:sorted rider ids") truncated to 16 hex chars, as in
-- 040 and the TS groupRideId, so existing /group-rides links keep working.
-- When the same riders form two groups that day (morning and evening), the
-- later one gets "#2" appended before hashing.
CREATE OR REPLACE FUNCTION sf2g_recompute_group_rides_for(p_dates date[])
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n integer;
BEGIN
  DELETE FROM group_rides WHERE ride_date = ANY (p_dates);

  DROP TABLE IF EXISTS pg_temp._sf2g_members;
  CREATE TEMP TABLE _sf2g_members ON COMMIT DROP AS
  WITH RECURSIVE e AS (
    SELECT p.ride1_id AS a, p.ride2_id AS b FROM visible_ride_pairs p WHERE p.ride_date = ANY (p_dates)
  ),
  und AS (SELECT a, b FROM e UNION ALL SELECT b, a FROM e),
  reach (src, dst) AS (
    SELECT a, a FROM und
    UNION
    SELECT r.src, u.b FROM reach r JOIN und u ON u.a = r.dst
  ),
  comp AS (SELECT src AS ride_id, min(dst::text) AS label FROM reach GROUP BY src),
  member_rides AS (
    SELECT DISTINCT ON (c.label, r.user_id) c.label, r.id AS ride_id, r.user_id,
           r.ride_date, r.route_category, r.start_date
    FROM comp c JOIN rides r ON r.id = c.ride_id
    ORDER BY c.label, r.user_id, r.start_date, r.id
  ),
  grp AS (
    SELECT label, ride_date, route_category, min(start_date) AS first_start,
           string_agg(user_id::text, ',' ORDER BY user_id::text COLLATE "C") AS rider_key
    FROM member_rides
    GROUP BY label, ride_date, route_category
    HAVING count(*) >= 2
  ),
  ided AS (
    SELECT g.*, row_number() OVER (PARTITION BY ride_date, route_category, rider_key
                                   ORDER BY first_start, label) AS nth
    FROM grp g
  )
  SELECT left(encode(sha256(convert_to(
           i.ride_date::text || ':' || i.route_category || ':' || i.rider_key
           || CASE WHEN i.nth > 1 THEN '#' || i.nth ELSE '' END, 'UTF8')), 'hex'), 16) AS group_id,
         m.ride_id, m.user_id, m.ride_date, m.route_category
  FROM ided i JOIN member_rides m ON m.label = i.label;

  INSERT INTO group_rides (id, ride_date, route_category, rider_count, avg_speed_mps, max_speed_mps,
                           avg_watts, max_watts, avg_heartrate, total_distance_meters,
                           total_elevation_meters, computed_at)
  SELECT m.group_id, m.ride_date, m.route_category, count(*),
         coalesce(avg(r.average_speed_mps), 0), coalesce(max(r.max_speed_mps), 0),
         avg(r.average_watts), max(r.max_watts), avg(r.average_heartrate),
         coalesce(sum(r.distance_meters), 0), coalesce(sum(r.elevation_gain_meters), 0),
         now()
  FROM _sf2g_members m JOIN rides r ON r.id = m.ride_id
  GROUP BY m.group_id, m.ride_date, m.route_category;

  INSERT INTO group_ride_members (group_ride_id, user_id, display_name, avatar_url, ride_id)
  SELECT m.group_id, m.user_id, u.display_name, u.avatar_url, m.ride_id
  FROM _sf2g_members m JOIN users u ON u.id = m.user_id;

  SELECT count(DISTINCT group_id) INTO n FROM _sf2g_members;
  RETURN n;
END;
$$;
REVOKE EXECUTE ON FUNCTION sf2g_recompute_group_rides_for(date[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION sf2g_recompute_group_rides_for(date[]) TO service_role;

-- Full rebuild of every group ride (manual / DevTools, and the old Worker's
-- recompute_groups job). Returns the number of group rides. Dates still
-- waiting for process_ride_pairs are left alone: their pairs aren't built
-- yet, and rebuilding them now would delete their groups until then.
CREATE OR REPLACE FUNCTION recompute_group_rides()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n integer;
BEGIN
  PERFORM sf2g_recompute_group_rides_for(ARRAY(
    SELECT d FROM (
      SELECT ride_date AS d FROM ride_pairs
      UNION
      SELECT ride_date FROM group_rides
    ) x
    WHERE NOT EXISTS (SELECT 1 FROM ride_pair_dirty_dates q WHERE q.ride_date = x.d)
  ));
  SELECT count(*) INTO n FROM group_rides;
  RETURN n;
END;
$$;
REVOKE EXECUTE ON FUNCTION recompute_group_rides() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION recompute_group_rides() TO service_role;

-- ------------------------------------------------------------
-- 7. The bounded step
-- ------------------------------------------------------------
-- Rebuilds pairs and group rides for the newest dirty dates, at most
-- p_max_dates dates and — except for a single date — about p_max_pairs
-- candidate pairs. Shares are reused when both tracks are unchanged.
-- Returns {dates, pairs_scored, remaining_dates}; callers repeat until
-- remaining_dates = 0. Dates locked by a concurrent step are skipped.
CREATE OR REPLACE FUNCTION process_ride_pairs(p_max_pairs int DEFAULT 200, p_max_dates int DEFAULT 60)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d record;
  v_dates date[] := '{}';
  v_budget int := 0;
  v_n int;
  v_scored int := 0;
  v_remaining int;
BEGIN
  FOR d IN
    SELECT q.ride_date FROM ride_pair_dirty_dates q
    ORDER BY q.ride_date DESC
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT count(*) INTO v_n FROM sf2g_ride_pair_candidates(ARRAY[d.ride_date]);
    EXIT WHEN cardinality(v_dates) > 0
          AND (v_budget + v_n > p_max_pairs OR cardinality(v_dates) >= p_max_dates);
    v_dates := v_dates || d.ride_date;
    v_budget := v_budget + v_n;
  END LOOP;

  IF cardinality(v_dates) > 0 THEN
    DROP TABLE IF EXISTS pg_temp._sf2g_pairs;
    CREATE TEMP TABLE _sf2g_pairs ON COMMIT DROP AS
    WITH cand AS MATERIALIZED (
      SELECT c.*, md5(coalesce(c.polyline1, '') || '|' || coalesce(c.polyline2, '')) AS tracks_md5
      FROM sf2g_ride_pair_candidates(v_dates) c
    ),
    reuse AS MATERIALIZED (
      SELECT c.ride1_id, c.ride2_id, p.shared_share
      FROM cand c
      JOIN ride_pairs p ON p.ride1_id = c.ride1_id AND p.ride2_id = c.ride2_id
                       AND p.tracks_md5 = c.tracks_md5
    ),
    need AS MATERIALIZED (
      SELECT c.* FROM cand c
      WHERE NOT EXISTS (SELECT 1 FROM reuse u WHERE u.ride1_id = c.ride1_id AND u.ride2_id = c.ride2_id)
    ),
    ride_cells AS MATERIALIZED (
      SELECT x.id, sf2g_polyline_cells(x.p) AS cells
      FROM (
        SELECT ride1_id AS id, polyline1 AS p FROM need
        UNION
        SELECT ride2_id, polyline2 FROM need
      ) x
      WHERE coalesce(x.p, '') <> ''
    ),
    tracks AS MATERIALIZED (
      SELECT rc.id, rc.cells, sf2g_cells_near(rc.cells) AS near FROM ride_cells rc
    ),
    scored AS (
      SELECT n.ride1_id, n.ride2_id,
             sf2g_track_share(t1.cells, t1.near, t2.cells, t2.near) AS shared_share
      FROM need n
      LEFT JOIN tracks t1 ON t1.id = n.ride1_id
      LEFT JOIN tracks t2 ON t2.id = n.ride2_id
    )
    SELECT c.ride1_id, c.ride2_id, c.rider1_id, c.rider2_id, c.ride_date, c.route_category,
           c.start_gap_seconds, coalesce(u.shared_share, sc.shared_share) AS shared_share,
           c.tracks_md5, (u.ride1_id IS NULL) AS scored_now
    FROM cand c
    LEFT JOIN reuse u ON u.ride1_id = c.ride1_id AND u.ride2_id = c.ride2_id
    LEFT JOIN scored sc ON sc.ride1_id = c.ride1_id AND sc.ride2_id = c.ride2_id;

    SELECT count(*) FILTER (WHERE scored_now) INTO v_scored FROM _sf2g_pairs;

    DELETE FROM ride_pairs WHERE ride_date = ANY (v_dates);
    INSERT INTO ride_pairs (ride1_id, ride2_id, rider1_id, rider2_id, ride_date, route_category,
                            start_gap_seconds, shared_share, rode_together, tracks_md5)
    SELECT ride1_id, ride2_id, rider1_id, rider2_id, ride_date, route_category,
           start_gap_seconds, shared_share,
           CASE WHEN shared_share IS NULL THEN start_gap_seconds <= 600
                ELSE shared_share >= 0.5 END,
           tracks_md5
    FROM _sf2g_pairs;

    PERFORM sf2g_recompute_group_rides_for(v_dates);
    DELETE FROM ride_pair_dirty_dates WHERE ride_date = ANY (v_dates);
  END IF;

  SELECT count(*) INTO v_remaining FROM ride_pair_dirty_dates;
  RETURN jsonb_build_object(
    'dates', cardinality(v_dates),
    'pairs_scored', v_scored,
    'remaining_dates', v_remaining
  );
END;
$$;
REVOKE EXECUTE ON FUNCTION process_ride_pairs(int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION process_ride_pairs(int, int) TO service_role;

-- The old entry point (old Worker, interactive sync, /api/cron maintenance)
-- now runs one bounded step.
CREATE OR REPLACE FUNCTION refresh_ride_co_occurrences()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM process_ride_pairs();
END;
$$;
REVOKE EXECUTE ON FUNCTION refresh_ride_co_occurrences() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION refresh_ride_co_occurrences() TO service_role;

-- ------------------------------------------------------------
-- 8. Readers
-- ------------------------------------------------------------
-- Rider network: as 040/042, minus the old overlap >= 0.3 filter
-- (visible_ride_pairs holds only pairs that rode together). Runs as owner:
-- anon cannot read the pair tables.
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
  WHERE p.rider1_id IN (SELECT user_id FROM riders)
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

-- The rides of one group ride, for its detail page: the members' rides, in
-- start order. For an id with no stored group (an old link), the given
-- riders' rides on that date and route — the pre-051 behaviour; the caller
-- passes an empty rider list unless the id matches their hash.
CREATE OR REPLACE FUNCTION get_group_ride_rides(p_id text, p_date date, p_route text, p_rider_ids uuid[])
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public
AS $$
  WITH members AS (
    SELECT r.* FROM group_ride_members m JOIN rides r ON r.id = m.ride_id
    WHERE m.group_ride_id = p_id
  ),
  fallback AS (
    SELECT r.* FROM rides r
    WHERE NOT EXISTS (SELECT 1 FROM members)
      AND r.user_id = ANY (coalesce(p_rider_ids, '{}'))
      AND r.ride_date = p_date AND r.route_category = p_route
  ),
  picked AS (SELECT * FROM members UNION ALL SELECT * FROM fallback)
  SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.start_date, p.id), '[]'::jsonb) FROM picked p
$$;
REVOKE EXECUTE ON FUNCTION get_group_ride_rides(text, date, text, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_group_ride_rides(text, date, text, uuid[]) TO anon, authenticated, service_role;

-- Member names and avatars follow the rider's profile.
CREATE OR REPLACE FUNCTION sf2g_sync_group_member_profile()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE group_ride_members
  SET display_name = NEW.display_name, avatar_url = NEW.avatar_url
  WHERE user_id = NEW.id;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION sf2g_sync_group_member_profile() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_users_group_member_profile
  AFTER UPDATE ON users
  FOR EACH ROW
  WHEN (OLD.display_name IS DISTINCT FROM NEW.display_name OR OLD.avatar_url IS DISTINCT FROM NEW.avatar_url)
  EXECUTE FUNCTION sf2g_sync_group_member_profile();

REVOKE EXECUTE ON FUNCTION sf2g_polyline_cells(text), sf2g_cells_near(bigint[]),
  sf2g_cells_share(bigint[], bigint[]), sf2g_track_share(bigint[], bigint[], bigint[], bigint[]),
  sf2g_shared_route_share(text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION sf2g_polyline_cells(text), sf2g_cells_near(bigint[]),
  sf2g_cells_share(bigint[], bigint[]), sf2g_track_share(bigint[], bigint[], bigint[], bigint[]),
  sf2g_shared_route_share(text, text)
  TO service_role;

-- ------------------------------------------------------------
-- 9. Queue: shared-ride steps before segment work
-- ------------------------------------------------------------
-- Same as 048 with refresh_views / recompute_groups (4) ahead of the
-- segment jobs, which can number in the hundreds and starved them.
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
                WHEN 'refresh_views' THEN 4 WHEN 'recompute_groups' THEN 4
                WHEN 'segment_efforts' THEN 5 WHEN 'segment_xoms' THEN 6 ELSE 7 END,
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

-- ------------------------------------------------------------
-- 10. Backfill: every SF2G date is dirty; the queue (or the runbook's SQL
--     loop) rebuilds them in bounded steps after deploy.
-- ------------------------------------------------------------
INSERT INTO ride_pair_dirty_dates (ride_date)
SELECT DISTINCT ride_date FROM rides
WHERE route_category IS NOT NULL AND route_category <> 'other'
UNION
SELECT ride_date FROM group_rides
ON CONFLICT (ride_date) DO NOTHING;

SELECT enqueue_sync_job('refresh_views');

-- New RPCs and the group_ride_members.ride_id column are called through
-- PostgREST.
NOTIFY pgrst, 'reload schema';
