-- ============================================================
-- Migration 059: ANALYZE wrapped_prepare's temp tables
-- ============================================================
-- Autovacuum never analyzes temp tables, so the planner guessed a handful of
-- rows for w_r / w_p (thousands in production) and chose nested-loop plans.
-- On production the w_delta step alone ran past 100 s, so every
-- admin_generate_wrapped call hit PostgREST's 8 s statement timeout
-- ("Generate Wrapped" on /wrapped-audit failed). With the tables analyzed the
-- same step takes ~120 ms there.
--
-- Same function body as 058, with an ANALYZE after each temp table is built.
-- No data or signature change. Deploy order: any; no Worker change needed.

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
    w_rank, w_route_rank, w_q, w_fh, w_office, w_m, w_delta, w_arch_base,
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

  -- Mussel Rock efforts on eligible rides of rankable riders, all time up to the cutoff.
  CREATE TEMP TABLE w_m ON COMMIT DROP AS
  SELECT e.user_id, e.elapsed_time_seconds AS secs, e.start_date,
         (e.start_date AT TIME ZONE 'America/Los_Angeles')::date AS d,
         r.strava_activity_id, u.segment_board_opt_in AS opt_in,
         CASE WHEN (e.start_date AT TIME ZONE 'America/Los_Angeles')::date >= c_start THEN 'cur'
              WHEN (e.start_date AT TIME ZONE 'America/Los_Angeles')::date BETWEEN v_pstart AND v_pend THEN 'prev'
              ELSE 'earlier' END AS win
  FROM segment_efforts e
  JOIN rides r ON r.id = e.ride_id
  JOIN users u ON u.id = e.user_id AND u.deauthorized_at IS NULL
  WHERE e.segment_id = wrapped_mussel_rock_segment()
    AND NOT coalesce(r.is_hidden, false) AND NOT coalesce(r.is_private, false)
    AND (e.start_date AT TIME ZONE 'America/Los_Angeles')::date <= p_cutoff;
  ANALYZE w_m;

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
    SELECT 'most_watts', route, user_id, avg(real_watts), false, 3
      FROM w_r WHERE win = 'cur' AND route IN ('bayway', 'skyline', 'hmbw') AND real_watts IS NOT NULL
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
      FROM w_m WHERE win = 'cur' AND opt_in GROUP BY user_id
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
  )
  SELECT jsonb_build_object(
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
