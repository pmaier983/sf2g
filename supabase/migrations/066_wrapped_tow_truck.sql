-- ============================================================
-- Migration 066: Wrapped tow-truck leaderboard; solo slide for everyone
-- ============================================================
-- Owner feedback (2026-12-15):
--  * New `tow` block (its own slide after the crew): how many riders went
--    >= 0.2 m/s faster with this rider than without (w_delta, the same bar
--    as the puller chip), plus a leaderboard (wrapped_ladder 'tow' ->
--    metric 'tow_riders'). Only for riders with a crew. There is
--    deliberately no "slows people down" leaderboard.
--  * `solo` is built for every rider with rides (was only with 1+ solo
--    ride), and the slide shows in short decks too.
--
-- Note on fitness.mussel_rock (062's w_m, unchanged here): `prs` and
-- `efforts` count the whole calendar year from segment_bests; the cutoff
-- only applies to the best time's ride date.
--
-- wrapped_build is 062's body, wrapped_ladder and wrapped_audit are 061's,
-- each with only the changes above. wrapped_prepare is unchanged.
-- Deploy order: apply BEFORE deploying the Worker (it reads `tow`), then
-- "Regenerate everyone" on /wrapped-audit.

-- Leaderboard for one archetype (or 'solo', or 'tow'): riders ranked by the thing that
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
    SELECT partner_id, count(*) FROM w_delta
      WHERE v_metric = 'tow_riders' AND delta >= 0.2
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
  IF cur.partners > 0 THEN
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
             coalesce(r.kudos_count, 0) + 3 * coalesce(r.comment_count, 0) + 5 * (r.group_size - 1)
             + CASE WHEN r.dist = cur.longest THEN 10 ELSE 0 END
             + CASE WHEN r.speed IS NOT NULL AND r.speed = max(r.speed) OVER (PARTITION BY r.route) THEN 10 ELSE 0 END
             + CASE WHEN f.first_ride_id = r.id THEN 10 ELSE 0 END
             + CASE WHEN r.dist >= 160934 THEN 10 ELSE 0 END
             + CASE WHEN r.photo_count > 0 THEN 2 ELSE 0 END AS score,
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
      SELECT DISTINCT ON (ride_date) * FROM sc ORDER BY ride_date, score DESC, dist DESC
    ), top3 AS (
      SELECT * FROM one_per_day ORDER BY score DESC, ride_date DESC LIMIT 3
    )
    SELECT jsonb_build_object(
      'rides', jsonb_agg(jsonb_build_object('strava_activity_id', t.strava_activity_id, 'name', t.name,
                 'ride_date', t.ride_date, 'route', t.route, 'distance_meters', round(t.dist::numeric, 1),
                 'elevation_meters', round(t.elev::numeric, 1), 'moving_seconds', t.moving,
                 'kudos_count', t.kudos_count, 'comment_count', t.comment_count, 'group_size', t.group_size,
                 'group_ride_id', t.group_ride_id, 'photo_count', t.photo_count, 'score', t.score, 'reasons', to_jsonb(t.reasons))
               ORDER BY t.score DESC, t.ride_date DESC),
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
        CASE WHEN jsonb_typeof(w.data->'solo') = 'object' THEN 'solo' END,
        CASE WHEN NOT (w.data->'summary'->>'short')::boolean AND jsonb_typeof(w.data->'memorable') = 'object' THEN 'memorable' END,
        CASE WHEN NOT (w.data->'summary'->>'short')::boolean AND jsonb_array_length(w.data->'podiums') > 0 THEN 'podiums' END,
        'community', 'summary'], NULL)) END)
    ORDER BY (w.data->'intro'->>'rides')::int DESC NULLS LAST, u.display_name), '[]')
  FROM wrapped w
  JOIN wrapped_years y ON y.year = w.year
  JOIN users u ON u.id = w.user_id
  WHERE w.year = p_year;
$$;
REVOKE EXECUTE ON FUNCTION wrapped_audit(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION wrapped_audit(int) TO service_role;
