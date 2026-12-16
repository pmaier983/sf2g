-- ============================================================
-- Migration 067: Wrapped feedback round 3
-- ============================================================
-- Owner feedback (2026-12-15):
--  * Most watts podium: average watts of the route's rides, except rides
--    Strava marks as estimated (device_watts false). Was power-meter-confirmed
--    rides only, which ranked only riders whose rides had been re-fetched.
--  * Partner stats (crew, best buddy, tow truck, chips) only for riders with
--    a partner shared on 2+ rides.
--  * Tow-truck leaderboard: only the rider and people they rode with.
--  * Memorable rides ranked by kudos + 3 x comments (then group size,
--    distance), with who was on each ride.
--  * yoy.first_full_year: true only when the first SF2G ever was last year
--    (a returning rider with a thin last year is not in a "first full year").
--  * Community: everyone's avatar (photo wall), elevation, hours, solo rides,
--    kudos, busiest day / weekday / month.
--  * No solo slide: the solo leaderboard moves to the podiums slide (audit
--    slides_present follows), and a final "vote" slide.
--  * Per-rider publish: wrapped.released_at + admin_wrapped_release; the
--    rider sees a released deck before the year is published.
--  * wrapped_votes + wrapped_vote / wrapped_vote_results: "more or less SF2G
--    next year?".
--  * admin_wrapped_refresh_strava re-fetches only this year's rides (payload
--    `until`), so photo counts and group sizes fill in quickly.
--
-- wrapped_prepare is 062's body, wrapped_ladder / wrapped_build /
-- wrapped_audit are 066's, admin_wrapped_refresh_strava is 061's, the
-- status/for_rider/dismiss functions are 058's, each with only the changes
-- above.
-- Deploy order: apply BEFORE deploying the Worker. Then on /wrapped-audit:
-- "Refresh Strava data", wait for the queue to drain, "Regenerate everyone".

ALTER TABLE wrapped ADD COLUMN IF NOT EXISTS released_at timestamptz;  -- per-rider publish (below)

CREATE OR REPLACE FUNCTION wrapped_prepare(p_year int, p_cutoff date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET client_min_messages = warning
AS $$
DECLARE
  c_start date := make_date(p_year, 1, 1);
  v_pstart date := make_date(p_year - 1, 1, 1);
  v_pend date := (p_cutoff - interval '1 year')::date;
  v_weeks int;
BEGIN
  IF p_cutoff < c_start OR p_cutoff > make_date(p_year, 12, 31) THEN
    RAISE EXCEPTION 'wrapped cutoff % is not in year %', p_cutoff, p_year;
  END IF;

  DROP TABLE IF EXISTS w_r, w_all, w_p, w_main, w_first, w_streak, w_stat,
    w_rank, w_route_rank, w_q, w_fh, w_office, w_m, w_mr_ok, w_delta, w_arch_base,
    w_comm, w_meta;

  CREATE TEMP TABLE w_meta ON COMMIT DROP AS
  SELECT p_year AS year, p_cutoff AS cutoff, c_start, v_pstart AS pstart, v_pend AS pend;
  ANALYZE w_meta;

  -- Every eligible SF2G ride of a rankable rider in either window.
  CREATE TEMP TABLE w_r ON COMMIT DROP AS
  SELECT r.id, r.user_id, r.strava_activity_id, r.name, r.ride_date, r.start_date,
         CASE WHEN r.ride_date >= c_start THEN 'cur' ELSE 'prev' END AS win,
         r.route_category AS route,
         coalesce(r.distance_meters, 0)::float8 AS dist,
         coalesce(r.moving_time_seconds, 0) AS moving,
         coalesce(r.elevation_gain_meters, 0)::float8 AS elev,
         CASE WHEN r.moving_time_seconds >= 1200 AND r.distance_meters > 0
              THEN r.distance_meters::float8 / r.moving_time_seconds END AS speed,
         (extract(hour FROM r.start_date AT TIME ZONE 'America/Los_Angeles') * 60
          + extract(minute FROM r.start_date AT TIME ZONE 'America/Los_Angeles'))::int AS start_min,
         CASE WHEN r.device_watts THEN r.average_watts::float8 END AS real_watts,
         r.average_watts::float8 AS watts,
         r.device_watts,
         r.average_heartrate::float8 AS hr,
         r.kilojoules::float8 AS kj,
         r.kudos_count, r.comment_count, r.photo_count, r.pr_count,
         r.athlete_count,
         r.segment_efforts_fetched_at IS NOT NULL AS seg_fetched,
         r.destination_company AS company,
         coalesce(g.rider_count, 1) AS group_size,
         g.id AS group_ride_id
  FROM rides r
  JOIN users u ON u.id = r.user_id AND u.deauthorized_at IS NULL
  LEFT JOIN LATERAL (
    SELECT gr.id, gr.rider_count
    FROM group_ride_members gm JOIN group_rides gr ON gr.id = gm.group_ride_id
    WHERE gm.ride_id = r.id
    ORDER BY gr.rider_count DESC LIMIT 1
  ) g ON true
  WHERE r.route_category IS NOT NULL AND r.route_category <> 'other'
    AND NOT coalesce(r.is_hidden, false) AND NOT coalesce(r.is_private, false)
    AND (r.ride_date BETWEEN c_start AND p_cutoff OR r.ride_date BETWEEN v_pstart AND v_pend);
  CREATE INDEX ON w_r (user_id, win);
  CREATE INDEX ON w_r (id);
  ANALYZE w_r;

  -- All of a rider's visible rides in the current window, any category.
  CREATE TEMP TABLE w_all ON COMMIT DROP AS
  SELECT r.user_id, count(*) AS rides, sum(coalesce(r.distance_meters, 0))::float8 AS dist
  FROM rides r
  WHERE r.ride_date BETWEEN c_start AND p_cutoff
    AND NOT coalesce(r.is_hidden, false) AND NOT coalesce(r.is_private, false)
  GROUP BY r.user_id;
  ANALYZE w_all;

  -- Shared rides, one row per direction.
  CREATE TEMP TABLE w_p ON COMMIT DROP AS
  SELECT a.id AS ride_id, a.user_id, b.id AS partner_ride_id, b.user_id AS partner_id,
         a.ride_date, a.route, a.win
  FROM (
    SELECT ride1_id AS x, ride2_id AS y FROM visible_ride_pairs
      WHERE ride_date BETWEEN v_pstart AND p_cutoff
    UNION ALL
    SELECT ride2_id, ride1_id FROM visible_ride_pairs
      WHERE ride_date BETWEEN v_pstart AND p_cutoff
  ) vp
  JOIN w_r a ON a.id = vp.x
  JOIN w_r b ON b.id = vp.y
  WHERE a.user_id <> b.user_id;
  CREATE INDEX ON w_p (user_id, win);
  CREATE INDEX ON w_p (ride_id);
  ANALYZE w_p;

  -- Main route per rider (current window).
  CREATE TEMP TABLE w_main ON COMMIT DROP AS
  SELECT DISTINCT ON (user_id) user_id, route, n
  FROM (SELECT user_id, route, count(*) AS n FROM w_r WHERE win = 'cur' GROUP BY 1, 2) s
  ORDER BY user_id, n DESC, array_position(wrapped_route_order(), route);
  ANALYZE w_main;

  -- First ever SF2G ride per rider and per (rider, route), all time.
  CREATE TEMP TABLE w_first ON COMMIT DROP AS
  SELECT r.user_id, r.route_category AS route, min(r.ride_date) AS first_date,
         (array_agg(r.id ORDER BY r.ride_date, r.start_date))[1] AS first_ride_id
  FROM rides r
  WHERE r.route_category IS NOT NULL AND r.route_category <> 'other'
    AND NOT coalesce(r.is_hidden, false) AND NOT coalesce(r.is_private, false)
    AND r.ride_date <= p_cutoff
  GROUP BY GROUPING SETS ((r.user_id), (r.user_id, r.route_category));
  ANALYZE w_first;

  -- Longest run of consecutive ISO weeks with a ride, per rider and window.
  CREATE TEMP TABLE w_streak ON COMMIT DROP AS
  WITH wk AS (
    SELECT DISTINCT user_id, win,
           (date_trunc('week', ride_date)::date - date '2000-01-03') / 7 AS w
    FROM w_r
  ), isl AS (
    SELECT user_id, win, w, w - row_number() OVER (PARTITION BY user_id, win ORDER BY w) AS g
    FROM wk
  ), runs AS (
    SELECT user_id, win, count(*)::int AS len, max(w) AS last_w FROM isl GROUP BY user_id, win, g
  )
  SELECT DISTINCT ON (user_id, win) user_id, win, len, last_w,
         (SELECT count(*) FROM wk WHERE wk.user_id = runs.user_id AND wk.win = runs.win)::int AS weeks
  FROM runs ORDER BY user_id, win, len DESC, last_w DESC;
  ANALYZE w_streak;

  -- Per rider and window.
  CREATE TEMP TABLE w_stat ON COMMIT DROP AS
  SELECT r.user_id, r.win,
         count(*)::int AS rides,
         sum(r.dist) AS dist,
         sum(r.elev) AS elev,
         sum(r.moving)::bigint AS moving,
         count(DISTINCT r.ride_date)::int AS ride_days,
         count(DISTINCT r.route)::int AS routes,
         max(r.dist) AS longest,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY r.start_min) AS start_med,
         CASE WHEN count(r.kudos_count) > 0 THEN sum(r.kudos_count) END AS kudos,
         CASE WHEN count(r.comment_count) > 0 THEN sum(r.comment_count) END AS comments,
         CASE WHEN count(r.pr_count) > 0 THEN sum(r.pr_count) END AS prs,
         sum(r.kj) AS kj,
         max(r.group_size) AS biggest_group,
         count(*) FILTER (WHERE r.route = m.route)::int AS main_rides,
         CASE WHEN count(r.speed) FILTER (WHERE r.route = m.route) >= 3
              THEN sum(r.dist) FILTER (WHERE r.route = m.route AND r.speed IS NOT NULL)
                   / nullif(sum(r.moving) FILTER (WHERE r.route = m.route AND r.speed IS NOT NULL), 0) END AS main_speed,
         CASE WHEN count(r.real_watts) FILTER (WHERE r.route = m.route) >= 3
              THEN avg(r.real_watts) FILTER (WHERE r.route = m.route) END AS main_real_watts,
         count(r.real_watts)::int AS real_watt_rides,
         count(r.watts)::int AS watt_rides,
         count(*) FILTER (WHERE r.route = 'hmbw')::int AS hmbw_rides,
         count(*) FILTER (WHERE r.photo_count > 0)::int AS photo_rides,
         (SELECT count(DISTINCT p.partner_id) FROM w_p p WHERE p.user_id = r.user_id AND p.win = r.win)::int AS partners,
         (SELECT count(DISTINCT p.ride_id) FROM w_p p WHERE p.user_id = r.user_id AND p.win = r.win)::int AS shared_rides
  FROM w_r r
  LEFT JOIN w_main m ON m.user_id = r.user_id
  GROUP BY r.user_id, r.win;
  ANALYZE w_stat;

  -- Ride counts per route, for ladders and route podiums.
  CREATE TEMP TABLE w_route_rank ON COMMIT DROP AS
  SELECT user_id, route, n,
         rank() OVER (PARTITION BY route ORDER BY n DESC)::int AS rnk,
         count(*) OVER (PARTITION BY route)::int AS k
  FROM (SELECT user_id, route, count(*)::int AS n FROM w_r WHERE win = 'cur' GROUP BY 1, 2) s;
  ANALYZE w_route_rank;

  -- Mussel Rock: each rankable rider's best per year from segment_bests
  -- (migration 062; every effort is no longer stored), on rides that are
  -- neither hidden nor private, up to the cutoff. 'prev' is now the whole
  -- previous year. strava_pr: an effort that year was a Strava PR or KOM,
  -- so the year's best was one too (it is at least as fast).
  -- prs / efforts count the whole calendar year (segment_bests keeps one
  -- row per rider per year); the cutoff only applies to the best's date.
  CREATE TEMP TABLE w_m ON COMMIT DROP AS
  SELECT b.user_id, b.elapsed_time_seconds AS secs, r.start_date, b.ride_date AS d,
         r.strava_activity_id, NOT u.segment_board_hidden AS opt_in,
         b.strava_pr_count > 0 AS strava_pr, b.strava_pr_count AS prs,
         b.effort_count AS efforts,
         CASE WHEN b.year = p_year THEN 'cur'
              WHEN b.year = p_year - 1 THEN 'prev'
              ELSE 'earlier' END AS win
  FROM segment_bests b
  JOIN rides r ON r.id = b.ride_id
  JOIN users u ON u.id = b.user_id AND u.deauthorized_at IS NULL
  WHERE b.segment_id = wrapped_mussel_rock_segment()
    AND b.year <= p_year
    AND NOT coalesce(r.is_hidden, false) AND NOT coalesce(r.is_private, false)
    AND b.ride_date <= p_cutoff;
  ANALYZE w_m;

  -- Riders whose Mussel Rock numbers can be trusted: segment efforts fetched
  -- for at least 90 % of their Skyline rides this year (migration 061).
  CREATE TEMP TABLE w_mr_ok ON COMMIT DROP AS
  SELECT user_id FROM w_r WHERE win = 'cur' AND route = 'skyline'
  GROUP BY user_id HAVING avg(seg_fetched::int) >= 0.9;
  ANALYZE w_mr_ok;

  -- Fitness: qualifying rides (main route, 30+ minutes), both windows,
  -- using the rider's CURRENT main route for both.
  CREATE TEMP TABLE w_q ON COMMIT DROP AS
  WITH q AS (
    SELECT r.*, exists (SELECT 1 FROM w_p p WHERE p.ride_id = r.id) AS shared
    FROM w_r r JOIN w_main m ON m.user_id = r.user_id AND m.route = r.route
    WHERE r.moving >= 1800
  ), src AS (
    SELECT user_id, win, bool_or(device_watts IS TRUE AND watts IS NOT NULL) AS uses_real
    FROM q GROUP BY 1, 2
  )
  SELECT q.user_id, q.win, q.id, q.strava_activity_id, q.ride_date, q.start_date, q.speed, q.hr, q.shared,
         CASE WHEN s.uses_real THEN q.real_watts ELSE q.watts END AS w,
         NOT s.uses_real AS estimated,
         CASE WHEN s.uses_real THEN q.real_watts ELSE q.watts END / nullif(q.hr, 0) AS wpb,
         to_char(q.ride_date, 'YYYY-MM') AS month,
         ntile(2) OVER (PARTITION BY q.user_id, q.win ORDER BY q.ride_date, q.start_date) AS half,
         count(*) OVER (PARTITION BY q.user_id, q.win) AS n
  FROM q JOIN src s ON s.user_id = q.user_id AND s.win = q.win;
  ANALYZE w_q;

  -- Fitness halves (current window), one row per rider and half.
  CREATE TEMP TABLE w_fh ON COMMIT DROP AS
  SELECT user_id, half,
         count(*)::int AS n,
         count(*) FILTER (WHERE shared)::int AS n_shared,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY speed) AS speed_all,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY speed) FILTER (WHERE shared) AS speed_shared,
         CASE WHEN count(w) >= 3 THEN avg(w) END AS watts,
         CASE WHEN count(hr) >= 3 THEN avg(hr) END AS hr,
         CASE WHEN count(wpb) >= 3 THEN percentile_cont(0.5) WITHIN GROUP (ORDER BY wpb) END AS wpb,
         count(speed)::int AS n_speed
  FROM w_q WHERE win = 'cur' AND n >= 6
  GROUP BY user_id, half;
  ANALYZE w_fh;

  -- Time to the office: full-length main-route rides (within 15% of the
  -- rider's median distance on that route in that window), to the rider's
  -- most common company when 6+ such rides exist, else all of them.
  CREATE TEMP TABLE w_office ON COMMIT DROP AS
  WITH med AS (
    SELECT r.user_id, r.win, percentile_cont(0.5) WITHIN GROUP (ORDER BY r.dist) AS md
    FROM w_r r JOIN w_main m ON m.user_id = r.user_id AND m.route = r.route
    GROUP BY 1, 2
  ), full_len AS (
    SELECT r.* FROM w_r r
    JOIN w_main m ON m.user_id = r.user_id AND m.route = r.route
    JOIN med ON med.user_id = r.user_id AND med.win = r.win
    WHERE abs(r.dist - med.md) <= 0.15 * med.md AND r.moving > 0 AND r.speed IS NOT NULL
  ), co AS (
    SELECT DISTINCT ON (user_id) user_id, company, n FROM (
      SELECT user_id, company, count(*) AS n FROM full_len
      WHERE win = 'cur' AND company IS NOT NULL GROUP BY 1, 2
    ) s ORDER BY user_id, n DESC, company
  )
  SELECT f.user_id, f.win, f.id, f.strava_activity_id, f.ride_date, f.start_date, f.moving, f.speed, f.dist,
         CASE WHEN co.n >= 6 THEN co.company END AS company,
         ntile(2) OVER (PARTITION BY f.user_id, f.win ORDER BY f.ride_date, f.start_date) AS half,
         count(*) OVER (PARTITION BY f.user_id, f.win) AS n
  FROM full_len f LEFT JOIN co ON co.user_id = f.user_id
  WHERE co.n IS NULL OR co.n < 6 OR f.company = co.company;
  ANALYZE w_office;

  -- Puller / scenic deltas: for every rider U and partner P with 2+ shared
  -- rides (current window), U's speed on their shared rides against U's
  -- other shared rides on that route (not with P), else all U's rides on
  -- that route not shared with P (3+ needed).
  CREATE TEMP TABLE w_delta ON COMMIT DROP AS
  WITH pairs AS (
    SELECT user_id, partner_id, count(DISTINCT ride_id)::int AS n
    FROM w_p WHERE win = 'cur' GROUP BY 1, 2 HAVING count(DISTINCT ride_id) >= 2
  ), routes AS (
    SELECT DISTINCT p.user_id, p.partner_id, p.route
    FROM w_p p JOIN pairs USING (user_id, partner_id) WHERE p.win = 'cur'
  ), base AS (
    SELECT rt.user_id, rt.partner_id, rt.route,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY r.speed)
             FILTER (WHERE exists (SELECT 1 FROM w_p x WHERE x.ride_id = r.id)) AS b_shared,
           count(*) FILTER (WHERE exists (SELECT 1 FROM w_p x WHERE x.ride_id = r.id)) AS n_shared,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY r.speed) AS b_all,
           count(*) AS n_all
    FROM routes rt
    JOIN w_r r ON r.user_id = rt.user_id AND r.route = rt.route AND r.win = 'cur' AND r.speed IS NOT NULL
    WHERE NOT exists (SELECT 1 FROM w_p x WHERE x.ride_id = r.id AND x.partner_id = rt.partner_id)
    GROUP BY 1, 2, 3
  ), shared AS (
    SELECT DISTINCT p.user_id, p.partner_id, p.ride_id, p.route, r.speed
    FROM w_p p JOIN pairs USING (user_id, partner_id)
    JOIN w_r r ON r.id = p.ride_id
    WHERE p.win = 'cur' AND r.speed IS NOT NULL
  )
  SELECT s.user_id, s.partner_id, pairs.n AS shared_rides,
         avg(s.speed - CASE WHEN b.n_shared >= 3 THEN b.b_shared ELSE b.b_all END) AS delta,
         count(*)::int AS used
  FROM shared s
  JOIN pairs USING (user_id, partner_id)
  JOIN base b ON b.user_id = s.user_id AND b.partner_id = s.partner_id AND b.route = s.route
  WHERE b.n_shared >= 3 OR b.n_all >= 3
  GROUP BY s.user_id, s.partner_id, pairs.n;
  ANALYZE w_delta;

  -- Podium rankings: (category, scope) → value per rider, lower_better.
  CREATE TEMP TABLE w_rank ON COMMIT DROP AS
  WITH v AS (
    SELECT 'most_rides' AS category, route AS scope, user_id, n::float8 AS value, false AS lower_better, 1 AS ord
      FROM w_route_rank WHERE route IN ('bayway', 'skyline', 'hmbw')
    UNION ALL
    SELECT 'fastest', route, user_id, percentile_cont(0.5) WITHIN GROUP (ORDER BY speed), false, 2
      FROM w_r WHERE win = 'cur' AND route IN ('bayway', 'skyline', 'hmbw') AND speed IS NOT NULL
      GROUP BY route, user_id HAVING count(*) >= 5
    UNION ALL
    -- Average watts over the route's rides, except rides Strava marks as
    -- estimated (device_watts false). Unknown (NULL, not re-fetched) counts.
    SELECT 'most_watts', route, user_id, avg(watts), false, 3
      FROM w_r WHERE win = 'cur' AND route IN ('bayway', 'skyline', 'hmbw') AND watts IS NOT NULL
        AND device_watts IS DISTINCT FROM false
      GROUP BY route, user_id HAVING count(*) >= 5
    UNION ALL
    SELECT 'earliest', route, user_id, percentile_cont(0.5) WITHIN GROUP (ORDER BY start_min), true, 4
      FROM w_r WHERE win = 'cur' AND route IN ('bayway', 'skyline', 'hmbw')
      GROUP BY route, user_id HAVING count(*) >= 5
    UNION ALL
    SELECT 'longest_streak', NULL, user_id, len, false, 5 FROM w_streak WHERE win = 'cur' AND len >= 3
    UNION ALL
    SELECT 'most_partners', NULL, user_id, partners, false, 6 FROM w_stat WHERE win = 'cur' AND partners >= 3
    UNION ALL
    SELECT 'most_distance', NULL, user_id, dist, false, 7 FROM w_stat WHERE win = 'cur'
    UNION ALL
    SELECT 'most_rides_overall', NULL, user_id, rides, false, 8 FROM w_stat WHERE win = 'cur'
    UNION ALL
    SELECT 'mussel_rock', NULL, user_id, min(secs), true, 9
      FROM w_m WHERE win = 'cur' AND opt_in
        AND user_id IN (SELECT user_id FROM w_mr_ok)
      GROUP BY user_id
    UNION ALL
    SELECT 'top_commuter', company, user_id, count(*), false, 10
      FROM w_r WHERE win = 'cur' AND company IS NOT NULL
      GROUP BY company, user_id
  )
  SELECT v.*,
         CASE WHEN lower_better THEN rank() OVER (PARTITION BY category, scope ORDER BY value ASC)
              ELSE rank() OVER (PARTITION BY category, scope ORDER BY value DESC) END::int AS rnk,
         count(*) OVER (PARTITION BY category, scope)::int AS k
  FROM v;
  DELETE FROM w_rank WHERE k < 3;

  -- Archetype inputs that depend on everyone.
  SELECT count(*) INTO v_weeks FROM (
    SELECT DISTINCT date_trunc('week', d) FROM generate_series(c_start::timestamp, p_cutoff::timestamp, interval '1 day') d
  ) s;
  ANALYZE w_rank;

  CREATE TEMP TABLE w_arch_base ON COMMIT DROP AS
  WITH fresh AS (
    SELECT f.user_id FROM w_first f WHERE f.route IS NULL AND f.first_date >= c_start
  ), welcome AS (
    SELECT p.user_id, count(DISTINCT p.ride_id)::int AS n
    FROM w_p p JOIN fresh ON fresh.user_id = p.partner_id
    WHERE p.win = 'cur' GROUP BY p.user_id
  ), welcome_r AS (
    SELECT user_id, n, rank() OVER (ORDER BY n DESC)::int AS rnk FROM welcome WHERE n >= 3
  ), partners_r AS (
    SELECT user_id, partners, rank() OVER (ORDER BY partners DESC)::int AS rnk
    FROM w_stat WHERE win = 'cur' AND partners > 0
  ), speed_on AS (
    -- median speed per rider on each route, riders with 5+ timed rides there
    SELECT route, user_id, percentile_cont(0.5) WITHIN GROUP (ORDER BY speed) AS s
    FROM w_r WHERE win = 'cur' AND speed IS NOT NULL GROUP BY 1, 2 HAVING count(*) >= 5
  ), speed_r AS (
    SELECT route, user_id, rank() OVER (PARTITION BY route ORDER BY s DESC)::int AS rnk,
           count(*) OVER (PARTITION BY route)::int AS k
    FROM speed_on
  ), start_on AS (
    SELECT route, user_id, percentile_cont(0.5) WITHIN GROUP (ORDER BY start_min) AS s
    FROM w_r WHERE win = 'cur' GROUP BY 1, 2 HAVING count(*) >= 5
  ), start_p25 AS (
    SELECT route, percentile_cont(0.25) WITHIN GROUP (ORDER BY s) AS p25, count(*) AS k FROM start_on GROUP BY route
  )
  SELECT s.user_id, m.route AS main_route,
         (f.first_date >= c_start) AS fresh,
         (pr.rnk <= 3 AND s.partners >= 5) AS connector,
         (sr.k >= 4 AND sr.rnk <= ceil(sr.k * 0.25)) AS route_hero,
         (rr.rnk <= 5 AND rr.n >= 10) AS route_royalty,
         (m.route = 'hmbw' OR (s.hmbw_rides >= 3 AND s.hmbw_rides >= 0.25 * s.rides)) AS hmb_lunatic,
         (s.routes >= 4) AS route_roulette,
         (wr.rnk <= 3) AS welcoming_committee,
         (so.s < sp.p25 AND rr.n >= 5) AS early_bird,
         (ps.rides >= 5 AND s.rides >= 1.5 * ps.rides AND s.rides >= ps.rides + 5) AS comeback,
         (s.rides >= 5 AND s.main_rides >= 0.9 * s.rides) AS purist,
         (st.weeks >= 0.5 * v_weeks) AS regular,
         (s.rides >= 5 AND s.shared_rides < 0.1 * s.rides) AS lone_wolf,
         coalesce(wr.n, 0) AS welcome_rides
  FROM w_stat s
  JOIN w_main m ON m.user_id = s.user_id
  LEFT JOIN w_first f ON f.user_id = s.user_id AND f.route IS NULL
  LEFT JOIN partners_r pr ON pr.user_id = s.user_id
  LEFT JOIN speed_r sr ON sr.user_id = s.user_id AND sr.route = m.route
  LEFT JOIN w_route_rank rr ON rr.user_id = s.user_id AND rr.route = m.route
  LEFT JOIN welcome_r wr ON wr.user_id = s.user_id
  LEFT JOIN start_on so ON so.user_id = s.user_id AND so.route = m.route
  LEFT JOIN start_p25 sp ON sp.route = m.route
  LEFT JOIN w_stat ps ON ps.user_id = s.user_id AND ps.win = 'prev'
  LEFT JOIN w_streak st ON st.user_id = s.user_id AND st.win = 'cur'
  WHERE s.win = 'cur';
  ANALYZE w_arch_base;

  -- Community block, identical for every rider.
  CREATE TEMP TABLE w_comm ON COMMIT DROP AS
  WITH cur AS (SELECT * FROM w_stat WHERE win = 'cur'),
  trend AS (
    SELECT (l.wpb - e.wpb) / e.wpb AS ch
    FROM w_fh e JOIN w_fh l ON l.user_id = e.user_id AND l.half = 2
    WHERE e.half = 1 AND e.wpb > 0 AND l.wpb IS NOT NULL
  ), big AS (
    SELECT g.id, g.ride_date, g.route_category, g.rider_count
    FROM group_rides g
    WHERE g.ride_date BETWEEN c_start AND p_cutoff AND g.rider_count >= 2 AND g.route_category <> 'other'
    ORDER BY g.rider_count DESC, g.ride_date DESC LIMIT 1
  ), rr AS (
    SELECT r.*, exists (SELECT 1 FROM w_p p WHERE p.ride_id = r.id) AS shared
    FROM w_r r WHERE r.win = 'cur'
  ), busiest AS (
    SELECT ride_date, count(DISTINCT user_id) AS riders FROM rr
    GROUP BY ride_date ORDER BY riders DESC, ride_date DESC LIMIT 1
  ), dow AS (
    SELECT extract(isodow FROM ride_date)::int AS d, count(*) AS n FROM rr
    GROUP BY 1 ORDER BY n DESC, d LIMIT 1
  ), mon AS (
    SELECT extract(month FROM ride_date)::int AS m, count(*) AS n FROM rr
    GROUP BY 1 ORDER BY n DESC, m LIMIT 1
  ), people AS (
    SELECT us.id, coalesce(us.display_name, 'Anonymous') AS name, us.avatar_url, c.rides
    FROM cur c JOIN users us ON us.id = c.user_id
  )
  SELECT jsonb_build_object(
    -- Everyone who rode, for the community slide's photo wall.
    'people', (SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', id, 'name', name, 'avatar_url', avatar_url)
                 ORDER BY rides DESC, id), '[]') FROM people),
    'total_elevation_meters', (SELECT round(coalesce(sum(elev), 0)::numeric, 1) FROM rr),
    'total_moving_seconds', (SELECT coalesce(sum(moving), 0) FROM rr),
    'solo_rides', (SELECT count(*) FROM rr WHERE NOT shared),
    'kudos_total', (SELECT coalesce(sum(kudos_count), 0) FROM rr),
    'busiest_day', (SELECT jsonb_build_object('ride_date', ride_date, 'riders', riders) FROM busiest),
    'busiest_weekday', (SELECT jsonb_build_object('isodow', d, 'rides', n) FROM dow),
    'busiest_month', (SELECT jsonb_build_object('month', m, 'rides', n) FROM mon),
    'riders', (SELECT count(*) FROM cur),
    'new_riders', (SELECT count(*) FROM w_first f JOIN cur USING (user_id) WHERE f.route IS NULL AND f.first_date >= c_start),
    'total_rides', (SELECT coalesce(sum(rides), 0) FROM cur),
    'total_distance_meters', (SELECT round(coalesce(sum(dist), 0)::numeric, 1) FROM cur),
    'mean_distance_meters', (SELECT round(avg(dist)::numeric, 1) FROM cur),
    'median_distance_meters', (SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY dist))::numeric, 1) FROM cur),
    'group_rides', (SELECT count(*) FROM group_rides g WHERE g.ride_date BETWEEN c_start AND p_cutoff
                     AND g.rider_count >= 2 AND g.route_category <> 'other'),
    'biggest_group', (SELECT jsonb_build_object('group_ride_id', id, 'ride_date', ride_date,
                       'route', route_category, 'rider_count', rider_count) FROM big),
    'fitness_trend', (SELECT CASE WHEN count(*) >= 5 THEN jsonb_build_object(
                       'median_change', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY ch))::numeric, 4),
                       'riders', count(*)) END FROM trend)
  ) AS doc;
  ANALYZE w_comm;
END;
$$;

-- Leaderboard for one archetype (or 'solo', or 'tow': your riding partners only): riders ranked by the thing that
-- earns it. Top 10 plus the rider when lower. NULL with fewer than 2 riders.
CREATE OR REPLACE FUNCTION wrapped_ladder(p_user uuid, p_key text, p_route text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_metric text := CASE p_key
    WHEN 'connector' THEN 'partners'
    WHEN 'route_hero' THEN 'speed'
    WHEN 'early_bird' THEN 'start_minute'
    WHEN 'hmb_lunatic' THEN 'hmbw_rides'
    WHEN 'route_roulette' THEN 'routes'
    WHEN 'welcoming_committee' THEN 'welcome_rides'
    WHEN 'comeback' THEN 'rides_gained'
    WHEN 'regular' THEN 'weeks'
    WHEN 'lone_wolf' THEN 'solo_rides'
    WHEN 'fresh_legs' THEN 'first_year_rides'
    WHEN 'solo' THEN 'solo_both'
    WHEN 'tow' THEN 'tow_riders'
    ELSE 'route_rides' END;  -- route_royalty, purist, rider
  v_lower boolean := p_key = 'early_bird';
  v_rows jsonb;
BEGIN
  WITH v AS (
    SELECT user_id, partners::float8 AS value FROM w_stat
      WHERE v_metric = 'partners' AND win = 'cur' AND partners > 0
    UNION ALL
    SELECT user_id, percentile_cont(0.5) WITHIN GROUP (ORDER BY speed) FROM w_r
      WHERE v_metric = 'speed' AND win = 'cur' AND route = p_route AND speed IS NOT NULL
      GROUP BY user_id HAVING count(*) >= 5
    UNION ALL
    SELECT user_id, percentile_cont(0.5) WITHIN GROUP (ORDER BY start_min) FROM w_r
      WHERE v_metric = 'start_minute' AND win = 'cur' AND route = p_route
      GROUP BY user_id HAVING count(*) >= 5
    UNION ALL
    SELECT user_id, hmbw_rides FROM w_stat
      WHERE v_metric = 'hmbw_rides' AND win = 'cur' AND hmbw_rides > 0
    UNION ALL
    SELECT user_id, routes FROM w_stat WHERE v_metric = 'routes' AND win = 'cur'
    UNION ALL
    SELECT user_id, welcome_rides FROM w_arch_base
      WHERE v_metric = 'welcome_rides' AND welcome_rides > 0
    UNION ALL
    SELECT c.user_id, c.rides - p.rides FROM w_stat c
      JOIN w_stat p ON p.user_id = c.user_id AND p.win = 'prev'
      WHERE v_metric = 'rides_gained' AND c.win = 'cur' AND c.rides > p.rides
    UNION ALL
    SELECT user_id, weeks FROM w_streak WHERE v_metric = 'weeks' AND win = 'cur'
    UNION ALL
    SELECT user_id, rides - shared_rides FROM w_stat
      WHERE v_metric = 'solo_rides' AND win = 'cur' AND rides > shared_rides
    UNION ALL
    -- Solo by both measures: no SF2G partner and Strava saw nobody else
    -- (athlete_count 1, or unknown until the ride is re-fetched).
    SELECT r.user_id, count(*) FROM w_r r
      WHERE v_metric = 'solo_both' AND r.win = 'cur' AND coalesce(r.athlete_count, 1) = 1
        AND NOT exists (SELECT 1 FROM w_p p WHERE p.ride_id = r.id)
      GROUP BY r.user_id
    UNION ALL
    -- Tow truck: riders who rode >= 0.2 m/s faster with this rider than
    -- without (w_delta: 2+ shared rides; same bar as the puller chip).
    -- Only the rider and people they rode with: a personal leaderboard.
    SELECT partner_id, count(*) FROM w_delta
      WHERE v_metric = 'tow_riders' AND delta >= 0.2
        AND (partner_id = p_user OR partner_id IN (
              SELECT x.partner_id FROM w_p x WHERE x.user_id = p_user AND x.win = 'cur'))
      GROUP BY partner_id
    UNION ALL
    SELECT s.user_id, s.rides FROM w_stat s
      JOIN w_first f ON f.user_id = s.user_id AND f.route IS NULL
      WHERE v_metric = 'first_year_rides' AND s.win = 'cur'
        AND f.first_date >= (SELECT c_start FROM w_meta)
    UNION ALL
    SELECT user_id, n FROM w_route_rank WHERE v_metric = 'route_rides' AND route = p_route
  ), ranked AS (
    SELECT v.*,
           (CASE WHEN v_lower THEN rank() OVER (ORDER BY value ASC)
                 ELSE rank() OVER (ORDER BY value DESC) END)::int AS rnk,
           row_number() OVER (ORDER BY CASE WHEN v_lower THEN value ELSE -value END,
                              (user_id = p_user) DESC, user_id) AS pos
    FROM v
  )
  SELECT CASE WHEN (SELECT count(*) FROM ranked) >= 2 THEN
           jsonb_agg(jsonb_build_object('user_id', r.user_id, 'name', coalesce(us.display_name, 'Anonymous'),
             'avatar_url', us.avatar_url, 'value', round(r.value::numeric, 3), 'rank', r.rnk,
             'me', r.user_id = p_user) ORDER BY r.pos) END
    INTO v_rows
  FROM ranked r JOIN users us ON us.id = r.user_id
  WHERE r.pos <= 10 OR r.user_id = p_user;

  IF v_rows IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('archetype', p_key, 'metric', v_metric, 'route', p_route,
                            'lower_better', v_lower, 'rows', v_rows);
END;
$$;
REVOKE EXECUTE ON FUNCTION wrapped_ladder(uuid, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION wrapped_build(p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  meta record;
  u record;
  cur record;
  prv record;
  arch record;
  v_main text;
  v_short boolean;
  v_keys text[] := '{}';
  v_key text;
  v_secondary text;
  v_ladder jsonb;
  v_ladders jsonb := '[]'::jsonb;
  v_l jsonb;
  v_my_rank int;
  v_intro jsonb;
  v_share jsonb;
  v_badges jsonb := '[]';
  v_k int;
  v_rank_r int;
  v_rank_d int;
  v_top10 int;
  v_top25 int;
  v_yoy jsonb;
  v_fitness jsonb;
  v_epic jsonb;
  v_crew jsonb;
  v_puller jsonb;
  v_scenic jsonb;
  v_effect jsonb;
  v_memorable jsonb;
  v_podiums jsonb;
  v_summary jsonb;
  v_backgrounds jsonb := '{}';
  v_flags text[] := '{}';
  v_best_buddy uuid;
  v_epic_ride uuid;
  v_epic_dist float8;
  v_median_dist float8;
  v_tier text;
  v_fh1 record;
  v_fh2 record;
  v_use_shared boolean;
  v_improve jsonb := '[]';
  v_headline jsonb;
  v_mussel jsonb;
  v_mr_ok boolean;
  v_solo jsonb;
  v_tow jsonb;
  v_tow_ladder jsonb;
  v_solo_r record;
  v_mr record;
  v_office jsonb;
  v_office_e float8;
  v_office_l float8;
  v_office_n int;
  v_office_company text;
  v_months jsonb;
  v_prev_q int;
  v_vs jsonb;
  v_estimated boolean;
  v_pr_timeline jsonb;
  v_fastest jsonb;
  v_slowest jsonb;
  v_full_n int;
  v_nudge jsonb;
  v_uses int;
  v_bg_slides text[] := ARRAY['intro','archetype','fitness','yoy','epic','crew','memorable','podiums','community','summary'];
  v_pref uuid;
  v_choice uuid;
  v_used jsonb := '{}';
  v_slide text;
  v_photo_ids uuid[];
  v_puller_id uuid;
  v_scenic_id uuid;
  v_tier_min int;
  v_group_member jsonb;
  v_wpb_e float8;
  v_wpb_l float8;
  m_first record;
  m_best record;
  v_mussel_prev_best int;
  v_mussel_earlier_best int;
  v_new_bests int;
  v_best_month text;
BEGIN
  SELECT * INTO meta FROM w_meta;
  SELECT id, coalesce(display_name, 'Anonymous') AS name, avatar_url, display_name
    INTO u FROM users WHERE id = p_user AND deauthorized_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO cur FROM w_stat WHERE user_id = p_user AND win = 'cur';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO prv FROM w_stat WHERE user_id = p_user AND win = 'prev';
  SELECT * INTO arch FROM w_arch_base WHERE user_id = p_user;
  v_main := arch.main_route;
  v_short := cur.rides < 3;

  -- ---------------- archetype ----------------
  IF arch.fresh THEN v_keys := v_keys || 'fresh_legs'::text; END IF;
  IF arch.connector THEN v_keys := v_keys || 'connector'::text; END IF;
  IF arch.route_hero THEN v_keys := v_keys || 'route_hero'::text; END IF;
  IF arch.route_royalty THEN v_keys := v_keys || 'route_royalty'::text; END IF;
  IF arch.hmb_lunatic THEN v_keys := v_keys || 'hmb_lunatic'::text; END IF;
  IF arch.route_roulette THEN v_keys := v_keys || 'route_roulette'::text; END IF;
  IF arch.welcoming_committee THEN v_keys := v_keys || 'welcoming_committee'::text; END IF;
  IF arch.early_bird THEN v_keys := v_keys || 'early_bird'::text; END IF;
  IF arch.comeback THEN v_keys := v_keys || 'comeback'::text; END IF;
  IF arch.purist THEN v_keys := v_keys || 'purist'::text; END IF;
  IF arch.regular THEN v_keys := v_keys || 'regular'::text; END IF;
  IF arch.lone_wolf THEN v_keys := v_keys || 'lone_wolf'::text; END IF;
  v_key := coalesce(v_keys[1], 'rider');
  v_secondary := NULL;
  FOR i IN 2 .. coalesce(array_length(v_keys, 1), 0) LOOP
    -- "Half Moon Bayway Royalty / Part-time Half Moon Lunatic" says one thing twice.
    CONTINUE WHEN v_keys[i] = 'hmb_lunatic' AND v_main = 'hmbw';
    CONTINUE WHEN v_keys[i] = 'purist' AND v_key = 'route_royalty';
    v_secondary := v_keys[i];
    EXIT;
  END LOOP;

  SELECT rnk INTO v_my_rank FROM w_route_rank WHERE user_id = p_user AND route = v_main;
  -- One leaderboard per archetype shown (main, then part-time), ranked by
  -- what earned it (migration 060).
  v_l := wrapped_ladder(p_user, v_key, v_main);
  IF v_l IS NOT NULL THEN v_ladders := v_ladders || jsonb_build_array(v_l); END IF;
  IF v_secondary IS NOT NULL THEN
    v_l := wrapped_ladder(p_user, v_secondary, v_main);
    IF v_l IS NOT NULL THEN v_ladders := v_ladders || jsonb_build_array(v_l); END IF;
  END IF;

  -- ---------------- share_of_riding ----------------
  SELECT count(*) INTO v_k FROM w_stat WHERE win = 'cur';
  SELECT 1 + count(*) INTO v_rank_r FROM w_stat WHERE win = 'cur' AND rides > cur.rides;
  SELECT 1 + count(*) INTO v_rank_d FROM w_stat WHERE win = 'cur' AND dist > cur.dist;
  v_top10 := greatest(3, ceil(v_k * 0.10)::int);
  v_top25 := greatest(3, ceil(v_k * 0.25)::int);
  IF v_rank_d <= v_top10 OR v_rank_r <= v_top10 THEN
    v_badges := v_badges || jsonb_build_array(jsonb_build_object('key', 'top_10',
      'basis', CASE WHEN v_rank_d <= v_rank_r THEN 'distance' ELSE 'rides' END,
      'rank', least(v_rank_d, v_rank_r), 'of', v_k));
  END IF;
  IF cur.rides >= 10 AND cur.rides::float8 / greatest((SELECT rides FROM w_all WHERE user_id = p_user), 1) > 0.5 THEN
    v_badges := v_badges || jsonb_build_array(jsonb_build_object('key', 'majority', 'basis', 'rides',
      'rank', NULL, 'of', NULL));
  END IF;
  IF v_rank_d <= v_top25 OR v_rank_r <= v_top25 THEN
    v_badges := v_badges || jsonb_build_array(jsonb_build_object('key', 'top_25',
      'basis', CASE WHEN v_rank_d <= v_rank_r THEN 'distance' ELSE 'rides' END,
      'rank', least(v_rank_d, v_rank_r), 'of', v_k));
  END IF;
  SELECT jsonb_build_object(
    'my_distance', round(cur.dist::numeric, 1),
    'my_rides', cur.rides,
    'community_avg_distance', round(avg(s.dist)::numeric, 1),
    'community_median_distance', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY s.dist))::numeric, 1),
    'community_avg_rides', round(avg(s.rides)::numeric, 1),
    'sf2g_share_rides', round((cur.rides::float8 / greatest(a.rides, cur.rides, 1))::numeric, 4),
    'sf2g_share_distance', round((cur.dist / greatest(a.dist, cur.dist, 1))::numeric, 4),
    'rank_rides', v_rank_r,
    'rank_distance', v_rank_d,
    'riders', v_k,
    'percentile_rides', round((1 - (v_rank_r - 1)::numeric / v_k), 4),
    'percentile_distance', round((1 - (v_rank_d - 1)::numeric / v_k), 4),
    'badges', v_badges)
    INTO v_share
  FROM w_stat s LEFT JOIN w_all a ON a.user_id = p_user
  WHERE s.win = 'cur'
  GROUP BY a.rides, a.dist;

  -- ---------------- intro ----------------
  SELECT jsonb_build_object(
    'rides', cur.rides,
    'distance_meters', round(cur.dist::numeric, 1),
    'elevation_meters', round(cur.elev::numeric, 1),
    'moving_seconds', cur.moving,
    'ride_days', cur.ride_days,
    'main_route', v_main,
    'per_route', (SELECT jsonb_object_agg(route, n) FROM w_route_rank WHERE user_id = p_user),
    'earth_fraction', round((cur.dist / 40075000.0)::numeric, 5),
    'everests', round((cur.elev / 8849.0)::numeric, 3),
    'energy_kwh', CASE WHEN cur.kj > 0 THEN round((cur.kj / 3600.0)::numeric, 2) END,
    -- One data-centre AI accelerator draws about 700 W (NVIDIA H100 SXM TDP).
    'ai_chip_hours', CASE WHEN cur.kj > 0 THEN round((cur.kj / 3600.0 / 0.7)::numeric, 1) END,
    'first_year', coalesce(arch.fresh, false),
    'highlight_ride', CASE WHEN v_short THEN (
      SELECT jsonb_build_object('strava_activity_id', r.strava_activity_id, 'name', r.name,
               'ride_date', r.ride_date, 'route', r.route, 'distance_meters', round(r.dist::numeric, 1),
               'group_size', r.group_size)
      FROM w_r r WHERE r.user_id = p_user AND r.win = 'cur'
      ORDER BY r.group_size DESC, r.ride_date DESC LIMIT 1) END)
    INTO v_intro;

  -- ---------------- yoy ----------------
  IF prv.user_id IS NOT NULL THEN
    v_yoy := jsonb_build_object(
      'thin_previous', prv.rides < 5,
      'first_full_year', exists (SELECT 1 FROM w_first f WHERE f.user_id = p_user AND f.route IS NULL
                                   AND f.first_date >= meta.pstart),
      'rows', jsonb_build_array(
        jsonb_build_object('key', 'rides', 'current', cur.rides, 'previous', prv.rides),
        jsonb_build_object('key', 'distance_meters', 'current', round(cur.dist::numeric, 1), 'previous', round(prv.dist::numeric, 1)),
        jsonb_build_object('key', 'elevation_meters', 'current', round(cur.elev::numeric, 1), 'previous', round(prv.elev::numeric, 1)),
        jsonb_build_object('key', 'moving_seconds', 'current', cur.moving, 'previous', prv.moving),
        jsonb_build_object('key', 'ride_days', 'current', cur.ride_days, 'previous', prv.ride_days),
        jsonb_build_object('key', 'avg_speed_mps', 'current', round(cur.main_speed::numeric, 3), 'previous', round(prv.main_speed::numeric, 3)),
        jsonb_build_object('key', 'longest_week_streak',
          'current', (SELECT len FROM w_streak WHERE user_id = p_user AND win = 'cur'),
          'previous', (SELECT len FROM w_streak WHERE user_id = p_user AND win = 'prev')),
        jsonb_build_object('key', 'routes_ridden', 'current', cur.routes, 'previous', prv.routes),
        jsonb_build_object('key', 'longest_ride_meters', 'current', round(cur.longest::numeric, 1), 'previous', round(prv.longest::numeric, 1)),
        jsonb_build_object('key', 'partners', 'current', cur.partners, 'previous', prv.partners),
        jsonb_build_object('key', 'shared_rides', 'current', cur.shared_rides, 'previous', prv.shared_rides),
        jsonb_build_object('key', 'biggest_group', 'current', cur.biggest_group, 'previous', prv.biggest_group),
        jsonb_build_object('key', 'avg_real_watts', 'current', round(cur.main_real_watts::numeric, 1), 'previous', round(prv.main_real_watts::numeric, 1)),
        jsonb_build_object('key', 'earliest_start_minute', 'current', round(cur.start_med::numeric), 'previous', round(prv.start_med::numeric)),
        jsonb_build_object('key', 'kudos', 'current', CASE WHEN prv.kudos IS NOT NULL THEN cur.kudos END, 'previous', prv.kudos)
      ));
  END IF;

  -- ---------------- fitness ----------------
  SELECT * INTO v_fh1 FROM w_fh WHERE user_id = p_user AND half = 1;
  SELECT * INTO v_fh2 FROM w_fh WHERE user_id = p_user AND half = 2;
  IF v_fh1.user_id IS NOT NULL AND v_fh2.user_id IS NOT NULL THEN
    v_use_shared := v_fh1.n_shared >= 3 AND v_fh2.n_shared >= 3;
    SELECT bool_or(estimated) AND bool_or(w IS NOT NULL) INTO v_estimated FROM w_q WHERE user_id = p_user AND win = 'cur';

    -- Time to the office / on the route.
    SELECT count(*), max(company) INTO v_office_n, v_office_company FROM w_office WHERE user_id = p_user AND win = 'cur';
    IF v_office_n >= 6 THEN
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY moving) FILTER (WHERE half = 1),
             percentile_cont(0.5) WITHIN GROUP (ORDER BY moving) FILTER (WHERE half = 2)
        INTO v_office_e, v_office_l
      FROM w_office WHERE user_id = p_user AND win = 'cur';
      v_office := jsonb_build_object('basis', CASE WHEN v_office_company IS NOT NULL THEN 'office' ELSE 'route' END,
        'company', v_office_company, 'route', v_main, 'rides', v_office_n,
        'early_seconds', round(v_office_e::numeric), 'late_seconds', round(v_office_l::numeric),
        'fastest_seconds', (SELECT min(moving) FROM w_office WHERE user_id = p_user AND win = 'cur'),
        'fastest_strava_activity_id', (SELECT strava_activity_id FROM w_office WHERE user_id = p_user AND win = 'cur' ORDER BY moving, ride_date LIMIT 1));
    END IF;

    -- Months.
    SELECT jsonb_agg(m ORDER BY m->>'month') INTO v_months FROM (
      SELECT jsonb_build_object('month', q.month, 'rides', count(*),
               'watts', round(avg(q.w)::numeric, 1),
               'heartrate', round(avg(q.hr)::numeric, 1),
               'speed_mps', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY q.speed))::numeric, 3),
               'watts_per_beat', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY q.wpb))::numeric, 4),
               'office_seconds', (SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY o.moving))::numeric)
                                  FROM w_office o WHERE o.user_id = p_user AND o.win = 'cur'
                                    AND to_char(o.ride_date, 'YYYY-MM') = q.month AND v_office_n >= 6)) AS m
      FROM w_q q WHERE q.user_id = p_user AND q.win = 'cur'
      GROUP BY q.month HAVING count(*) >= 2
    ) s;

    -- Mussel Rock.
    -- Only with segment efforts for >= 90 % of this year's Skyline rides
    -- (w_mr_ok); otherwise first/best come from a handful of rides.
    v_mr_ok := exists (SELECT 1 FROM w_mr_ok WHERE user_id = p_user);
    SELECT * INTO m_first FROM w_m WHERE user_id = p_user AND win = 'cur' ORDER BY start_date LIMIT 1;
    IF FOUND AND v_mr_ok THEN
      SELECT * INTO m_best FROM w_m WHERE user_id = p_user AND win = 'cur' ORDER BY secs, start_date LIMIT 1;
      SELECT min(secs) INTO v_mussel_earlier_best FROM w_m WHERE user_id = p_user AND win IN ('prev', 'earlier');
      SELECT min(secs) INTO v_mussel_prev_best FROM w_m WHERE user_id = p_user AND win = 'prev';
      -- PRs as Strava marked them on upload (pr_rank 1 or a KOM), which counts
      -- the rider's whole Strava history, not just the efforts stored here.
      -- segment_bests keeps the best per year only (062), so there is no
      -- first effort: first_seconds / first_date are gone.
      SELECT coalesce(sum(prs), 0) INTO v_new_bests FROM w_m WHERE user_id = p_user AND win = 'cur';
      v_mussel := jsonb_build_object(
        'segment_id', wrapped_mussel_rock_segment(),
        'best_seconds', m_best.secs, 'best_date', m_best.d,
        'best_strava_activity_id', m_best.strava_activity_id,
        'efforts', (SELECT coalesce(sum(efforts), 0) FROM w_m WHERE user_id = p_user AND win = 'cur'),
        'is_pr', v_new_bests > 0,
        'new_bests', v_new_bests);
    END IF;

    -- Improvements early → late (positive change = better).
    -- (No Mussel Rock entry: it needs the first effort, which 062 no longer keeps.)
    v_improve := '[]';
    IF v_fh1.watts IS NOT NULL AND v_fh2.watts IS NOT NULL THEN
      v_improve := v_improve || jsonb_build_array(jsonb_build_object('key', 'watts',
        'early', round(v_fh1.watts::numeric, 1), 'late', round(v_fh2.watts::numeric, 1),
        'change', round(((v_fh2.watts - v_fh1.watts) / v_fh1.watts)::numeric, 4)));
    END IF;
    IF v_fh1.hr IS NOT NULL AND v_fh2.hr IS NOT NULL THEN
      v_improve := v_improve || jsonb_build_array(jsonb_build_object('key', 'heartrate',
        'early', round(v_fh1.hr::numeric, 1), 'late', round(v_fh2.hr::numeric, 1),
        'change', round(((v_fh1.hr - v_fh2.hr) / v_fh1.hr)::numeric, 4)));
    END IF;
    IF v_fh1.wpb IS NOT NULL AND v_fh2.wpb IS NOT NULL AND v_fh1.wpb > 0 THEN
      v_improve := v_improve || jsonb_build_array(jsonb_build_object('key', 'watts_per_beat',
        'early', round(v_fh1.wpb::numeric, 4), 'late', round(v_fh2.wpb::numeric, 4),
        'change', round(((v_fh2.wpb - v_fh1.wpb) / v_fh1.wpb)::numeric, 4)));
    END IF;
    IF (CASE WHEN v_use_shared THEN v_fh1.speed_shared ELSE v_fh1.speed_all END) > 0 THEN
      v_improve := v_improve || jsonb_build_array(jsonb_build_object('key', 'speed',
        'early', round((CASE WHEN v_use_shared THEN v_fh1.speed_shared ELSE v_fh1.speed_all END)::numeric, 3),
        'late', round((CASE WHEN v_use_shared THEN v_fh2.speed_shared ELSE v_fh2.speed_all END)::numeric, 3),
        'change', round(((CASE WHEN v_use_shared THEN v_fh2.speed_shared ELSE v_fh2.speed_all END)
                         / (CASE WHEN v_use_shared THEN v_fh1.speed_shared ELSE v_fh1.speed_all END) - 1)::numeric, 4)));
    END IF;
    IF v_office_e > 0 AND v_office_l IS NOT NULL THEN
      v_improve := v_improve || jsonb_build_array(jsonb_build_object('key', 'time_to_office',
        'early', round(v_office_e::numeric), 'late', round(v_office_l::numeric),
        'change', round(((v_office_e - v_office_l) / v_office_e)::numeric, 4)));
    END IF;
    -- Keep better (+1% or more) and steady (within 1%); drop worse.
    SELECT coalesce(jsonb_agg(x || jsonb_build_object('status',
             CASE WHEN (x->>'change')::numeric >= 0.01 THEN 'better' ELSE 'steady' END)), '[]')
      INTO v_improve
    FROM jsonb_array_elements(v_improve) x WHERE (x->>'change')::numeric > -0.01;

    -- Headline (no Mussel Rock headline: it needs the first effort).
    SELECT x INTO v_headline FROM jsonb_array_elements(v_improve) x
    WHERE x->>'key' IN ('watts_per_beat', 'watts', 'speed', 'time_to_office') AND x->>'status' = 'better'
    ORDER BY (x->>'change')::numeric DESC,
             array_position(ARRAY['watts_per_beat', 'watts', 'speed', 'time_to_office'], x->>'key')
    LIMIT 1;
    IF v_headline IS NULL THEN
      SELECT q.month INTO v_best_month FROM w_q q WHERE q.user_id = p_user AND q.win = 'cur'
      GROUP BY q.month HAVING count(*) >= 2
      ORDER BY avg(q.w) DESC NULLS LAST, percentile_cont(0.5) WITHIN GROUP (ORDER BY q.speed) DESC NULLS LAST, q.month
      LIMIT 1;
      v_headline := jsonb_build_object('key', 'best_month', 'month', v_best_month);
    END IF;

    -- New personal bests during the year.
    WITH tl0 AS (
      SELECT r.ride_date AS d, 'speed' AS kind, round(r.speed::numeric, 3) AS value,
             r.speed > max(r.speed) OVER (ORDER BY r.ride_date, r.start_date ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS best
      FROM w_r r WHERE r.user_id = p_user AND r.win = 'cur' AND r.route = v_main AND r.speed IS NOT NULL
      UNION ALL
      SELECT m.d, 'mussel_rock', m.secs, m.strava_pr
      FROM w_m m WHERE m.user_id = p_user AND m.win = 'cur' AND v_mussel IS NOT NULL
    ), tl AS (SELECT * FROM tl0 WHERE best)
    SELECT jsonb_build_object('count', (SELECT count(*) FROM tl),
             'items', coalesce((SELECT jsonb_agg(i ORDER BY d) FROM (
                SELECT jsonb_build_object('date', d, 'kind', kind, 'value', value) AS i, d
                FROM tl ORDER BY d DESC LIMIT 10) z), '[]'))
      INTO v_pr_timeline;

    -- vs previous year (5+ qualifying rides last year).
    SELECT count(*) INTO v_prev_q FROM w_q WHERE user_id = p_user AND win = 'prev';
    IF v_prev_q >= 5 THEN
      v_vs := jsonb_build_object(
        'watts', (SELECT round(avg(w)::numeric, 1) FROM w_q WHERE user_id = p_user AND win = 'prev' HAVING count(w) >= 3),
        'heartrate', (SELECT round(avg(hr)::numeric, 1) FROM w_q WHERE user_id = p_user AND win = 'prev' HAVING count(hr) >= 3),
        'office_seconds', (SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY moving))::numeric)
                           FROM w_office WHERE user_id = p_user AND win = 'prev' HAVING count(*) >= 3),
        'mussel_rock_best_seconds', v_mussel_prev_best,
        'months', (SELECT jsonb_agg(m ORDER BY m->>'month') FROM (
                     SELECT jsonb_build_object('month', q.month, 'rides', count(*),
                       'watts', round(avg(q.w)::numeric, 1),
                       'speed_mps', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY q.speed))::numeric, 3),
                       'office_seconds', (SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY o.moving))::numeric)
                                          FROM w_office o WHERE o.user_id = p_user AND o.win = 'prev'
                                            AND to_char(o.ride_date, 'YYYY-MM') = q.month)) AS m
                     FROM w_q q WHERE q.user_id = p_user AND q.win = 'prev'
                     GROUP BY q.month HAVING count(*) >= 2) s));
    END IF;

    v_fitness := jsonb_build_object(
      'route', v_main,
      'rides', v_fh1.n + v_fh2.n,
      'watts_estimated', coalesce(v_estimated, false),
      'speed_basis', CASE WHEN v_use_shared THEN 'shared' ELSE 'all' END,
      'early', jsonb_build_object('rides', v_fh1.n,
        'speed_mps', round((CASE WHEN v_fh1.n_speed >= 3 THEN CASE WHEN v_use_shared THEN v_fh1.speed_shared ELSE v_fh1.speed_all END END)::numeric, 3),
        'watts', round(v_fh1.watts::numeric, 1), 'heartrate', round(v_fh1.hr::numeric, 1),
        'watts_per_beat', round(v_fh1.wpb::numeric, 4)),
      'late', jsonb_build_object('rides', v_fh2.n,
        'speed_mps', round((CASE WHEN v_fh2.n_speed >= 3 THEN CASE WHEN v_use_shared THEN v_fh2.speed_shared ELSE v_fh2.speed_all END END)::numeric, 3),
        'watts', round(v_fh2.watts::numeric, 1), 'heartrate', round(v_fh2.hr::numeric, 1),
        'watts_per_beat', round(v_fh2.wpb::numeric, 4)),
      'by_month', coalesce(v_months, '[]'),
      'office', v_office,
      'improvements', v_improve,
      'headline', v_headline,
      'mussel_rock', v_mussel,
      'fastest_commute_seconds', v_office->'fastest_seconds',
      'strava_pr_count', cur.prs,
      'pr_timeline', v_pr_timeline,
      'vs_previous', v_vs);
  END IF;

  -- ---------------- epic ----------------
  IF NOT v_short THEN
    SELECT r.id, r.dist INTO v_epic_ride, v_epic_dist
      FROM w_r r WHERE r.user_id = p_user AND r.win = 'cur' ORDER BY r.dist DESC, r.ride_date LIMIT 1;
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY dist) INTO v_median_dist
      FROM w_r WHERE user_id = p_user AND win = 'cur';
    v_tier := CASE WHEN v_epic_dist >= 160934 THEN 'crazy'
                   WHEN v_epic_dist >= 1.5 * v_median_dist THEN 'big' ELSE 'longest' END;

    -- Fastest and slowest full-length rides on the main route (5+ needed).
    WITH med AS (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY dist) AS md
                 FROM w_r WHERE user_id = p_user AND win = 'cur' AND route = v_main),
    fl AS (SELECT r.* FROM w_r r, med WHERE r.user_id = p_user AND r.win = 'cur' AND r.route = v_main
             AND r.speed IS NOT NULL AND abs(r.dist - med.md) <= 0.15 * med.md)
    SELECT count(*) INTO v_full_n FROM fl;
    IF v_full_n >= 5 THEN
      WITH med AS (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY dist) AS md
                   FROM w_r WHERE user_id = p_user AND win = 'cur' AND route = v_main),
      fl AS (SELECT r.* FROM w_r r, med WHERE r.user_id = p_user AND r.win = 'cur' AND r.route = v_main
               AND r.speed IS NOT NULL AND abs(r.dist - med.md) <= 0.15 * med.md),
      pick AS (
        (SELECT 'fastest' AS which, * FROM fl ORDER BY speed DESC, ride_date LIMIT 1)
        UNION ALL
        (SELECT 'slowest', * FROM fl ORDER BY speed ASC, ride_date LIMIT 1)
      )
      SELECT (array_agg(j) FILTER (WHERE which = 'fastest'))[1], (array_agg(j) FILTER (WHERE which = 'slowest'))[1]
        INTO v_fastest, v_slowest
      FROM (
        SELECT pick.which, jsonb_build_object('strava_activity_id', pick.strava_activity_id, 'name', pick.name,
                 'ride_date', pick.ride_date, 'route', pick.route, 'speed_mps', round(pick.speed::numeric, 3),
                 'moving_time_seconds', pick.moving, 'distance_meters', round(pick.dist::numeric, 1),
                 'companions', coalesce((SELECT jsonb_agg(jsonb_build_object('user_id', us.id,
                     'name', coalesce(us.display_name, 'Anonymous'), 'avatar_url', us.avatar_url) ORDER BY us.display_name)
                   FROM (SELECT DISTINCT partner_id FROM w_p WHERE ride_id = pick.id LIMIT 5) pp
                   JOIN users us ON us.id = pp.partner_id), '[]')) AS j
        FROM pick
      ) s;
    END IF;

    SELECT jsonb_build_object(
      'ride', jsonb_build_object('strava_activity_id', r.strava_activity_id, 'name', r.name, 'ride_date', r.ride_date,
                'route', r.route, 'distance_meters', round(r.dist::numeric, 1),
                'elevation_gain_meters', round(r.elev::numeric, 1), 'moving_time_seconds', r.moving,
                'group_size', r.group_size,
                'companions', coalesce((SELECT jsonb_agg(jsonb_build_object('user_id', us.id,
                     'name', coalesce(us.display_name, 'Anonymous'), 'avatar_url', us.avatar_url) ORDER BY us.display_name)
                   FROM (SELECT DISTINCT partner_id FROM w_p WHERE ride_id = r.id LIMIT 5) pp
                   JOIN users us ON us.id = pp.partner_id), '[]')),
      'tier', v_tier,
      'median_distance_meters', round(v_median_dist::numeric, 1),
      'weird_routes', coalesce((
        SELECT jsonb_agg(jsonb_build_object('route', rr.route, 'rides', rr.n, 'riders', rr.k)
                         ORDER BY array_position(wrapped_route_order(), rr.route))
        FROM w_route_rank rr WHERE rr.user_id = p_user AND rr.route IN ('royale', 'fleaway', 'mebw', 'febw')), '[]'),
      'fastest', v_fastest,
      'slowest', v_slowest,
      'community_rank', (SELECT CASE WHEN 1 + count(*) <= 10 THEN 1 + count(*) END
                         FROM w_r x WHERE x.win = 'cur' AND x.dist > r.dist))
      INTO v_epic
    FROM w_r r WHERE r.id = v_epic_ride;
  END IF;

  -- ---------------- crew, puller, scenic, effect ----------------
  -- Partner stats only with a partner shared on 2+ rides (one shared ride
  -- makes a poor "best buddy").
  IF exists (SELECT 1 FROM w_p p WHERE p.user_id = p_user AND p.win = 'cur'
             GROUP BY p.partner_id HAVING count(DISTINCT p.ride_id) >= 2) THEN
    -- puller / scenic: prefer regular buddies.
    SELECT CASE WHEN count(*) FILTER (WHERE shared_rides >= 5) >= 2 THEN 5
                WHEN count(*) FILTER (WHERE shared_rides >= 3) >= 2 THEN 3 ELSE 2 END
      INTO v_tier_min FROM w_delta WHERE user_id = p_user;
    SELECT partner_id INTO v_puller_id FROM w_delta
      WHERE user_id = p_user AND shared_rides >= v_tier_min AND delta >= 0.2
      ORDER BY delta DESC, shared_rides DESC, partner_id LIMIT 1;
    SELECT partner_id INTO v_scenic_id FROM w_delta
      WHERE user_id = p_user AND shared_rides >= v_tier_min AND delta <= -0.2
        AND partner_id IS DISTINCT FROM v_puller_id
      ORDER BY delta ASC, shared_rides DESC, partner_id LIMIT 1;
    SELECT jsonb_build_object('partner', jsonb_build_object('user_id', us.id, 'name', coalesce(us.display_name, 'Anonymous'),
             'avatar_url', us.avatar_url), 'shared_rides', d.shared_rides, 'delta_mps', round(d.delta::numeric, 3))
      INTO v_puller FROM w_delta d JOIN users us ON us.id = d.partner_id
      WHERE d.user_id = p_user AND d.partner_id = v_puller_id;
    SELECT jsonb_build_object('partner', jsonb_build_object('user_id', us.id, 'name', coalesce(us.display_name, 'Anonymous'),
             'avatar_url', us.avatar_url), 'shared_rides', d.shared_rides, 'delta_mps', round(d.delta::numeric, 3))
      INTO v_scenic FROM w_delta d JOIN users us ON us.id = d.partner_id
      WHERE d.user_id = p_user AND d.partner_id = v_scenic_id;

    SELECT CASE WHEN count(*) FILTER (WHERE delta > 0) >= 2 AND avg(delta) > 0 THEN
             jsonb_build_object('riders', count(*) FILTER (WHERE delta > 0), 'avg_delta_mps', round(avg(delta)::numeric, 3)) END
      INTO v_effect FROM w_delta WHERE partner_id = p_user;

    WITH t AS (
      SELECT p.partner_id, count(DISTINCT p.ride_id)::int AS n, max(p.ride_date) AS last
      FROM w_p p WHERE p.user_id = p_user AND p.win = 'cur' GROUP BY p.partner_id
      HAVING count(DISTINCT p.ride_id) >= 2
      ORDER BY n DESC, last DESC, p.partner_id LIMIT 5
    )
    SELECT jsonb_build_object(
      'top', jsonb_agg(jsonb_build_object('user_id', us.id, 'name', coalesce(us.display_name, 'Anonymous'),
               'avatar_url', us.avatar_url, 'shared_rides', t.n, 'last_ride_date', t.last,
               'delta_mps', (SELECT round(d.delta::numeric, 3) FROM w_delta d WHERE d.user_id = p_user AND d.partner_id = t.partner_id),
               'chip', CASE WHEN t.partner_id = v_puller_id THEN 'puller'
                            WHEN t.partner_id = v_scenic_id THEN 'scenic' END)
             ORDER BY t.n DESC, t.last DESC, t.partner_id),
      'partner_count', cur.partners,
      'shared_rides', cur.shared_rides,
      'biggest_group', (SELECT jsonb_build_object('group_ride_id', r.group_ride_id, 'ride_date', r.ride_date,
                          'route', r.route, 'rider_count', r.group_size, 'strava_activity_id', r.strava_activity_id)
                        FROM w_r r WHERE r.user_id = p_user AND r.win = 'cur' AND r.group_size >= 2 AND r.group_ride_id IS NOT NULL
                        ORDER BY r.group_size DESC, r.ride_date DESC LIMIT 1))
      INTO v_crew
    FROM t JOIN users us ON us.id = t.partner_id;
    v_best_buddy := (v_crew->'top'->0->>'user_id')::uuid;
  END IF;

  -- ---------------- memorable ----------------
  IF NOT v_short THEN
    WITH sc AS (
      SELECT r.*,
             -- What the community made of it: kudos, and comments (worth 3).
             coalesce(r.kudos_count, 0) + 3 * coalesce(r.comment_count, 0) AS score,
             array_remove(ARRAY[
               CASE WHEN r.dist >= 160934 THEN 'epic' END,
               CASE WHEN r.dist = cur.longest THEN 'longest' END,
               CASE WHEN r.speed IS NOT NULL AND r.speed = max(r.speed) OVER (PARTITION BY r.route) THEN 'fastest_on_route' END,
               CASE WHEN f.first_ride_id = r.id THEN 'first_on_route' END,
               CASE WHEN r.group_size >= 3 THEN 'big_group' END,
               CASE WHEN coalesce(r.kudos_count, 0) >= 10 THEN 'kudos' END,
               CASE WHEN coalesce(r.comment_count, 0) >= 2 THEN 'comments' END,
               CASE WHEN r.photo_count > 0 THEN 'photos' END], NULL) AS reasons
      FROM w_r r LEFT JOIN w_first f ON f.user_id = r.user_id AND f.route = r.route
      WHERE r.user_id = p_user AND r.win = 'cur'
    ), one_per_day AS (
      SELECT DISTINCT ON (ride_date) * FROM sc ORDER BY ride_date, score DESC, group_size DESC, dist DESC
    ), top3 AS (
      SELECT * FROM one_per_day ORDER BY score DESC, group_size DESC, dist DESC, ride_date DESC LIMIT 3
    )
    SELECT jsonb_build_object(
      'rides', jsonb_agg(jsonb_build_object('strava_activity_id', t.strava_activity_id, 'name', t.name,
                 'ride_date', t.ride_date, 'route', t.route, 'distance_meters', round(t.dist::numeric, 1),
                 'elevation_meters', round(t.elev::numeric, 1), 'moving_seconds', t.moving,
                 'kudos_count', t.kudos_count, 'comment_count', t.comment_count, 'group_size', t.group_size,
                 'group_ride_id', t.group_ride_id, 'photo_count', t.photo_count, 'score', t.score, 'reasons', to_jsonb(t.reasons),
                 'riders', (SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', us.id,
                              'name', coalesce(us.display_name, 'Anonymous'), 'avatar_url', us.avatar_url)
                              ORDER BY us.display_name), '[]')
                            FROM (SELECT DISTINCT p.partner_id FROM w_p p WHERE p.ride_id = t.id LIMIT 12) pp
                            JOIN users us ON us.id = pp.partner_id))
               ORDER BY t.score DESC, t.group_size DESC, t.dist DESC, t.ride_date DESC),
      'kudos_total', cur.kudos,
      'comment_total', cur.comments)
      INTO v_memorable FROM top3 t;
  END IF;

  -- ---------------- podiums ----------------
  WITH mine AS (
    SELECT wr.*, row_number() OVER (PARTITION BY coalesce(CASE WHEN wr.category IN ('most_rides','fastest','most_watts','earliest') THEN wr.scope END, wr.category)
                                    ORDER BY wr.rnk, wr.ord) AS per_route
    FROM w_rank wr WHERE wr.user_id = p_user AND wr.rnk <= 3
  ), kept AS (
    SELECT * FROM mine
    WHERE NOT (category IN ('most_rides','fastest','most_watts','earliest') AND per_route > 2)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'category', k.category,
           'route', CASE WHEN k.category IN ('most_rides','fastest','most_watts','earliest') THEN k.scope END,
           'company', CASE WHEN k.category = 'top_commuter' THEN k.scope END,
           'rank', k.rnk, 'value', round(k.value::numeric, 3), 'riders', k.k,
           'top', (SELECT jsonb_agg(jsonb_build_object('user_id', o.user_id, 'name', coalesce(us.display_name, 'Anonymous'),
                     'avatar_url', us.avatar_url, 'value', round(o.value::numeric, 3), 'rank', o.rnk)
                     ORDER BY o.rnk, us.display_name)
                   FROM w_rank o JOIN users us ON us.id = o.user_id
                   WHERE o.category = k.category AND o.scope IS NOT DISTINCT FROM k.scope AND o.rnk <= 3))
         ORDER BY k.rnk, k.ord, k.scope), '[]')
    INTO v_podiums FROM kept k;

  -- ---------------- summary ----------------
  IF prv.rides IS NOT NULL AND prv.rides >= cur.rides THEN
    v_nudge := jsonb_build_object('kind', 'beat_last_year', 'rides_needed', prv.rides - cur.rides + 1, 'previous_rides', prv.rides);
  ELSE
    SELECT jsonb_build_object('kind', 'ride_with', 'user', jsonb_build_object('user_id', us.id,
             'name', coalesce(us.display_name, 'Anonymous'), 'avatar_url', us.avatar_url), 'route', rr.route, 'rides', rr.n)
      INTO v_nudge
    FROM w_route_rank rr JOIN users us ON us.id = rr.user_id
    WHERE rr.route = v_main AND rr.user_id <> p_user
      AND NOT exists (SELECT 1 FROM w_p p WHERE p.user_id = p_user AND p.partner_id = rr.user_id AND p.win = 'cur')
    ORDER BY rr.n DESC, us.display_name LIMIT 1;
  END IF;

  v_summary := jsonb_build_object(
    'name', u.name,
    'archetype', v_key,
    'route', v_main,
    'rides', cur.rides,
    'distance_meters', round(cur.dist::numeric, 1),
    'best_buddy', CASE WHEN v_crew IS NOT NULL THEN v_crew->'top'->0 END,
    'podiums', coalesce((SELECT jsonb_agg(jsonb_build_object('category', p->'category', 'route', p->'route',
                  'company', p->'company', 'rank', p->'rank')) FROM (
                  SELECT p FROM jsonb_array_elements(v_podiums) p LIMIT 3) s), '[]'),
    'epic', CASE WHEN v_epic IS NOT NULL THEN jsonb_build_object('distance_meters', v_epic->'ride'->'distance_meters',
              'tier', v_epic->'tier', 'ride_date', v_epic->'ride'->'ride_date', 'route', v_epic->'ride'->'route') END,
    'fitness_headline', v_fitness->'headline',
    'certified', (SELECT b FROM jsonb_array_elements(v_badges) b LIMIT 1),
    'nudge', v_nudge,
    'short', v_short);

  -- ---------------- tow truck ----------------
  -- How many riders went >= 0.2 m/s faster with this rider (w_delta, the
  -- puller chip's bar), and the leaderboard. Only for riders with a crew.
  IF v_crew IS NOT NULL THEN
    v_tow_ladder := wrapped_ladder(p_user, 'tow', NULL);
    IF v_tow_ladder IS NOT NULL THEN
      v_tow := jsonb_build_object(
        'riders', (SELECT count(*) FROM w_delta WHERE partner_id = p_user AND delta >= 0.2),
        'ladder', v_tow_ladder);
    END IF;
  END IF;

  -- ---------------- solo ----------------
  -- Two views of riding alone: no other SF2G rider's ride paired with it
  -- (w_p), and Strava's athlete_count = 1 (nobody else on Strava matched,
  -- SF2G or not). Neither proves it; both together is the best evidence.
  SELECT count(*) AS rides,
         count(*) FILTER (WHERE NOT sh) AS sf2g,
         count(*) FILTER (WHERE athlete_count = 1) AS strava,
         count(*) FILTER (WHERE athlete_count IS NOT NULL) AS strava_known,
         count(*) FILTER (WHERE NOT sh AND athlete_count = 1) AS both_solo,
         count(*) FILTER (WHERE NOT sh AND coalesce(athlete_count, 1) = 1) AS podium_value
    INTO v_solo_r
  FROM (SELECT r.athlete_count, exists (SELECT 1 FROM w_p p WHERE p.ride_id = r.id) AS sh
        FROM w_r r WHERE r.user_id = p_user AND r.win = 'cur') x;
  IF v_solo_r.rides > 0 THEN  -- everyone, even with 0 solo rides
    v_solo := jsonb_build_object('rides', v_solo_r.rides, 'sf2g_solo', v_solo_r.sf2g,
      'strava_solo', v_solo_r.strava, 'strava_known', v_solo_r.strava_known,
      'both_solo', v_solo_r.both_solo, 'ladder', wrapped_ladder(p_user, 'solo', NULL));
  END IF;

  -- ---------------- backgrounds ----------------
  -- Rides with photos, in preference order per slide; one ride serves at
  -- most two slides while unused photo rides remain; at most 10 rides.
  SELECT array_agg(id ORDER BY ride_date DESC) INTO v_photo_ids
    FROM w_r WHERE user_id = p_user AND win = 'cur' AND photo_count > 0;
  IF v_photo_ids IS NOT NULL THEN
    FOREACH v_slide IN ARRAY v_bg_slides LOOP
      v_pref := CASE v_slide
        WHEN 'intro' THEN (SELECT r.id FROM w_r r WHERE r.strava_activity_id = (v_memorable->'rides'->0->>'strava_activity_id')::bigint AND r.user_id = p_user)
        WHEN 'summary' THEN (SELECT r.id FROM w_r r WHERE r.strava_activity_id = (v_memorable->'rides'->0->>'strava_activity_id')::bigint AND r.user_id = p_user)
        WHEN 'memorable' THEN (SELECT r.id FROM w_r r WHERE r.strava_activity_id = (v_memorable->'rides'->0->>'strava_activity_id')::bigint AND r.user_id = p_user)
        WHEN 'archetype' THEN (SELECT r.id FROM w_r r WHERE r.user_id = p_user AND r.win = 'cur' AND r.route = v_main ORDER BY r.ride_date DESC LIMIT 1)
        WHEN 'fitness' THEN coalesce(
          (SELECT r.id FROM w_r r WHERE r.user_id = p_user AND r.strava_activity_id = (v_mussel->>'best_strava_activity_id')::bigint),
          (SELECT r.id FROM w_r r WHERE r.user_id = p_user AND r.win = 'cur' AND r.route = v_main AND r.speed IS NOT NULL ORDER BY r.speed DESC LIMIT 1))
        WHEN 'yoy' THEN (SELECT r.id FROM w_r r JOIN w_streak s ON s.user_id = r.user_id AND s.win = 'cur'
                          WHERE r.user_id = p_user AND r.win = 'cur'
                            AND (date_trunc('week', r.ride_date)::date - date '2000-01-03') / 7 = s.last_w
                          ORDER BY r.ride_date DESC LIMIT 1)
        WHEN 'epic' THEN v_epic_ride
        WHEN 'crew' THEN (SELECT r.id FROM w_r r JOIN w_p p ON p.ride_id = r.id AND p.partner_id = v_best_buddy
                           WHERE r.user_id = p_user AND r.win = 'cur' ORDER BY r.group_size DESC, r.ride_date DESC LIMIT 1)
        ELSE (SELECT r.id FROM w_r r WHERE r.user_id = p_user AND r.win = 'cur' ORDER BY r.group_size DESC, r.ride_date DESC LIMIT 1)
      END;
      -- Nearest ride with a photo: the preferred one, else same buddy, same route, any.
      SELECT c.id INTO v_choice FROM w_r c
      WHERE c.id = ANY (v_photo_ids)
        AND (coalesce((v_used->>c.id::text)::int, 0) < 2
             OR NOT exists (SELECT 1 FROM unnest(v_photo_ids) z WHERE NOT v_used ? z::text))
        AND (v_used ? c.id::text OR (SELECT count(*) FROM jsonb_object_keys(v_used)) < 10)
      ORDER BY (c.id = v_pref) DESC NULLS LAST,
               (v_slide = 'crew' AND exists (SELECT 1 FROM w_p p WHERE p.ride_id = c.id AND p.partner_id = v_best_buddy)) DESC,
               (c.route = (SELECT route FROM w_r WHERE id = v_pref)) DESC NULLS LAST,
               coalesce((v_used->>c.id::text)::int, 0) ASC,
               c.photo_count DESC, c.ride_date DESC
      LIMIT 1;
      IF v_choice IS NOT NULL THEN
        v_backgrounds := v_backgrounds || jsonb_build_object(v_slide,
          (SELECT strava_activity_id FROM w_r WHERE id = v_choice));
        v_used := v_used || jsonb_build_object(v_choice::text, coalesce((v_used->>v_choice::text)::int, 0) + 1);
      END IF;
    END LOOP;
  END IF;

  -- ---------------- flags (audit only) ----------------
  IF v_short THEN v_flags := v_flags || 'short_deck'::text; END IF;
  IF cur.partners = 0 THEN v_flags := v_flags || 'no_partners'::text; END IF;
  IF cur.watt_rides = 0 THEN v_flags := v_flags || 'no_power'::text; END IF;
  IF coalesce((v_fitness->>'watts_estimated')::boolean, false) THEN v_flags := v_flags || 'estimated_watts'::text; END IF;
  IF coalesce((v_yoy->>'thin_previous')::boolean, false) THEN v_flags := v_flags || 'thin_previous'::text; END IF;
  IF cur.longest > 300000 THEN v_flags := v_flags || 'extreme_distance'::text; END IF;
  IF exists (SELECT 1 FROM w_r WHERE user_id = p_user AND win = 'cur' AND speed > 40 / 3.6) THEN
    v_flags := v_flags || 'extreme_speed'::text;
  END IF;
  IF cur.photo_rides = 0 THEN v_flags := v_flags || 'no_photos'::text; END IF;
  IF NOT v_mr_ok AND exists (SELECT 1 FROM w_m WHERE user_id = p_user AND win = 'cur') THEN
    v_flags := v_flags || 'mussel_rock_partial'::text;
  END IF;
  IF u.display_name IS NULL OR u.display_name = 'Anonymous' THEN v_flags := v_flags || 'name_missing'::text; END IF;

  RETURN jsonb_build_object(
    'version', 1,
    'year', meta.year,
    'cutoff', meta.cutoff,
    'rider', jsonb_build_object('user_id', u.id, 'name', u.name, 'avatar_url', u.avatar_url),
    'intro', v_intro,
    'archetype', jsonb_build_object('key', v_key, 'route', v_main, 'secondary', v_secondary,
                   'route_rank', v_my_rank, 'route_riders', (SELECT k FROM w_route_rank WHERE user_id = p_user AND route = v_main),
                   'route_rides', (SELECT n FROM w_route_rank WHERE user_id = p_user AND route = v_main),
                   'ladders', v_ladders),
    'share_of_riding', v_share,
    'fitness', v_fitness,
    'yoy', v_yoy,
    'epic', v_epic,
    'crew', v_crew,
    'puller', v_puller,
    'scenic', v_scenic,
    'effect', CASE WHEN v_crew IS NOT NULL THEN v_effect END,
    'tow', v_tow,
    'memorable', v_memorable,
    'solo', v_solo,
    'podiums', v_podiums,
    'community', (SELECT doc FROM w_comm),
    'backgrounds', v_backgrounds,
    'summary', v_summary,
    'flags', to_jsonb(v_flags));
END;
$$;

CREATE OR REPLACE FUNCTION wrapped_audit(p_year int)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'user_id', w.user_id,
    'name', coalesce(u.display_name, 'Anonymous'),
    'rides', (w.data->'intro'->>'rides')::int,
    'generated_at', w.generated_at,
    'stale', w.generation < y.generation,
    'dismissed', w.dismissed_at IS NOT NULL,
    'released', w.released_at IS NOT NULL,
    'error', w.error,
    'archetype', w.data->'archetype'->>'key',
    'flags', coalesce(w.data->'flags', '[]'),
    'slides_present', CASE WHEN w.data IS NULL THEN '[]'::jsonb ELSE
      to_jsonb(array_remove(ARRAY[
        'intro', 'archetype',
        CASE WHEN NOT (w.data->'summary'->>'short')::boolean AND jsonb_typeof(w.data->'fitness') = 'object' THEN 'fitness' END,
        CASE WHEN NOT (w.data->'summary'->>'short')::boolean AND jsonb_typeof(w.data->'yoy') = 'object' THEN 'yoy' END,
        CASE WHEN NOT (w.data->'summary'->>'short')::boolean AND jsonb_typeof(w.data->'epic') = 'object' THEN 'epic' END,
        CASE WHEN jsonb_typeof(w.data->'crew') = 'object' THEN 'crew' END,
        CASE WHEN jsonb_typeof(w.data->'crew') = 'object' AND jsonb_typeof(w.data->'tow') = 'object' THEN 'tow' END,
        CASE WHEN NOT (w.data->'summary'->>'short')::boolean AND jsonb_typeof(w.data->'memorable') = 'object' THEN 'memorable' END,
        CASE WHEN NOT (w.data->'summary'->>'short')::boolean AND (jsonb_array_length(w.data->'podiums') > 0
                  OR jsonb_typeof(w.data->'solo'->'ladder') = 'object') THEN 'podiums' END,
        'community', 'summary', 'vote'], NULL)) END)
    ORDER BY (w.data->'intro'->>'rides')::int DESC NULLS LAST, u.display_name), '[]')
  FROM wrapped w
  JOIN wrapped_years y ON y.year = w.year
  JOIN users u ON u.id = w.user_id
  WHERE w.year = p_year;
$$;
REVOKE EXECUTE ON FUNCTION wrapped_audit(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION wrapped_audit(int) TO service_role;

CREATE OR REPLACE FUNCTION admin_wrapped_refresh_strava(p_year int)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_backfill int := 0;
  v_segments int := 0;
  r record;
BEGIN
  FOR r IN SELECT id FROM users WHERE deauthorized_at IS NULL AND NOT coalesce(needs_reauth, false) LOOP
    -- Re-fetch this year only (the drain stops paging at `until`).
    IF enqueue_sync_job('backfill', r.id,
         jsonb_build_object('until', extract(epoch FROM make_date(p_year, 1, 1)::timestamptz)::bigint)) THEN
      v_backfill := v_backfill + 1;
    END IF;
  END LOOP;
  FOR r IN
    SELECT rd.id, rd.user_id FROM rides rd JOIN users u ON u.id = rd.user_id
    WHERE rd.route_category = 'skyline' AND rd.segment_efforts_fetched_at IS NULL
      AND rd.ride_date BETWEEN make_date(p_year, 1, 1) AND make_date(p_year, 12, 31)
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

-- ------------------------------------------------------------
-- Publish one rider's Wrapped before the year is published
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION wrapped_status(p_user uuid)
RETURNS TABLE (year int, published_at timestamptz, dismissed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT w.year, coalesce(y.published_at, w.released_at), w.dismissed_at IS NOT NULL
  FROM wrapped w JOIN wrapped_years y ON y.year = w.year
  WHERE w.user_id = p_user AND coalesce(y.published_at, w.released_at) IS NOT NULL AND w.data IS NOT NULL
  ORDER BY w.year DESC;
$$;

CREATE OR REPLACE FUNCTION wrapped_for_rider(p_user uuid, p_year int, p_include_unpublished boolean DEFAULT false)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT w.data FROM wrapped w JOIN wrapped_years y ON y.year = w.year
  WHERE w.user_id = p_user AND w.year = p_year
    AND (p_include_unpublished OR y.published_at IS NOT NULL OR w.released_at IS NOT NULL);
$$;

CREATE OR REPLACE FUNCTION dismiss_wrapped(p_user uuid, p_year int)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH t AS (
    UPDATE wrapped w SET dismissed_at = coalesce(w.dismissed_at, now())
    FROM wrapped_years y
    WHERE y.year = w.year AND (y.published_at IS NOT NULL OR w.released_at IS NOT NULL)
      AND w.user_id = p_user AND w.year = p_year
    RETURNING 1
  ) SELECT exists (SELECT 1 FROM t);
$$;

-- Admin: show (or hide again) one rider's generated Wrapped. Returns whether
-- the rider has a generated snapshot for the year.
CREATE OR REPLACE FUNCTION admin_wrapped_release(p_user uuid, p_year int, p_released boolean)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH t AS (
    UPDATE wrapped SET released_at = CASE WHEN p_released THEN coalesce(released_at, now()) END,
                       dismissed_at = CASE WHEN p_released THEN dismissed_at END
    WHERE user_id = p_user AND year = p_year AND data IS NOT NULL
    RETURNING 1
  ) SELECT exists (SELECT 1 FROM t);
$$;

-- ------------------------------------------------------------
-- "More or less next year?" vote on the last slide
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wrapped_votes (
  year     int  NOT NULL,
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  choice   text NOT NULL CHECK (choice IN ('more', 'less')),
  voted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (year, user_id)
);
ALTER TABLE wrapped_votes ENABLE ROW LEVEL SECURITY;  -- no policies: service role only
REVOKE ALL ON wrapped_votes FROM anon, authenticated;
GRANT ALL ON wrapped_votes TO service_role;

-- Totals and voters per side (up to 60 each, avatars first), plus the
-- rider's own choice. Deauthorized riders are left out.
CREATE OR REPLACE FUNCTION wrapped_vote_results(p_user uuid, p_year int)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH v AS (
    SELECT v.choice, v.voted_at, us.id, coalesce(us.display_name, 'Anonymous') AS name, us.avatar_url
    FROM wrapped_votes v JOIN users us ON us.id = v.user_id AND us.deauthorized_at IS NULL
    WHERE v.year = p_year
  ), side AS (
    SELECT c.choice,
           (SELECT count(*) FROM v WHERE v.choice = c.choice) AS n,
           (SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', x.id, 'name', x.name, 'avatar_url', x.avatar_url)
                     ORDER BY x.id = p_user DESC, x.avatar_url IS NULL, x.voted_at), '[]')
              FROM (SELECT * FROM v WHERE v.choice = c.choice
                    ORDER BY v.id = p_user DESC, v.avatar_url IS NULL, v.voted_at LIMIT 60) x) AS riders
    FROM (VALUES ('more'), ('less')) c(choice)
  )
  SELECT jsonb_build_object(
    'mine', (SELECT choice FROM wrapped_votes WHERE year = p_year AND user_id = p_user),
    'more', (SELECT jsonb_build_object('count', n, 'riders', riders) FROM side WHERE choice = 'more'),
    'less', (SELECT jsonb_build_object('count', n, 'riders', riders) FROM side WHERE choice = 'less'));
$$;

-- Cast or change the rider's vote; only riders with a Wrapped that year.
CREATE OR REPLACE FUNCTION wrapped_vote(p_user uuid, p_year int, p_choice text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_choice NOT IN ('more', 'less') THEN RAISE EXCEPTION 'choice must be more or less'; END IF;
  IF NOT exists (SELECT 1 FROM wrapped WHERE user_id = p_user AND year = p_year AND data IS NOT NULL) THEN
    RAISE EXCEPTION 'no Wrapped for this rider and year';
  END IF;
  INSERT INTO wrapped_votes (year, user_id, choice) VALUES (p_year, p_user, p_choice)
  ON CONFLICT (year, user_id) DO UPDATE SET choice = EXCLUDED.choice, voted_at = now();
  RETURN wrapped_vote_results(p_user, p_year);
END;
$$;

REVOKE EXECUTE ON FUNCTION wrapped_status(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION wrapped_for_rider(uuid, int, boolean) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION dismiss_wrapped(uuid, int) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION admin_wrapped_release(uuid, int, boolean) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION wrapped_vote_results(uuid, int) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION wrapped_vote(uuid, int, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION wrapped_status(uuid), wrapped_for_rider(uuid, int, boolean), dismiss_wrapped(uuid, int),
  admin_wrapped_release(uuid, int, boolean), wrapped_vote_results(uuid, int), wrapped_vote(uuid, int, text)
  TO service_role;
