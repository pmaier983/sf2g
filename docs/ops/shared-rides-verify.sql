-- Shared rides: verification queries (read-only). Run in the Supabase SQL
-- editor or psql. Section A works before and after migration 051; section B
-- needs 051. See docs/ops/shared-rides-backfill.md for when to run which and
-- the expected numbers.

-- ============================================================
-- A. Any time
-- ============================================================

-- A1. Candidate pairs per month under the 051 rule (same date, route and
--     direction, starts ≤ 30 min apart, closest start from both sides),
--     computed live from rides. No geometry: an upper bound for B1's
--     rode_together count (≈ 99% of these pass the shared-route check).
WITH r AS (
  SELECT id, user_id, ride_date, route_category, start_date, commute_direction
  FROM rides
  WHERE route_category IS NOT NULL AND route_category <> 'other'
    AND NOT coalesce(is_hidden, false) AND NOT coalesce(is_private, false)
),
cand AS (
  SELECT a.id AS ra, b.id AS rb, a.user_id AS ua, b.user_id AS ub, a.ride_date,
         abs(extract(epoch FROM a.start_date - b.start_date))::int AS gap
  FROM r a JOIN r b ON b.ride_date = a.ride_date AND b.route_category = a.route_category
                   AND a.user_id < b.user_id
  WHERE abs(extract(epoch FROM a.start_date - b.start_date)) <= 1800
    AND (a.commute_direction IS NULL OR b.commute_direction IS NULL
         OR a.commute_direction = b.commute_direction)
),
m AS (
  SELECT * FROM (
    SELECT c.*,
           row_number() OVER (PARTITION BY ra, ub ORDER BY gap, rb) AS rn_a,
           row_number() OVER (PARTITION BY rb, ua ORDER BY gap, ra) AS rn_b
    FROM cand c
  ) x WHERE rn_a = 1 AND rn_b = 1
)
SELECT to_char(ride_date, 'YYYY-MM') AS month, count(*) AS candidates
FROM m WHERE ride_date >= '2025-01-01'
GROUP BY 1 ORDER BY 1;

-- A2. Queue health for the shared-rides job, per week. Before 051 every
--     refresh_views job failed (statement timeout); after it they should be
--     'done' (with re-queues while a backlog drains).
SELECT date_trunc('week', created_at)::date AS week, kind, status, count(*),
       max(left(last_error, 80)) AS sample_error
FROM sync_jobs
WHERE kind IN ('refresh_views', 'recompute_groups')
GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;

-- A3. Group rides per month (2025–2026).
SELECT to_char(ride_date, 'YYYY-MM') AS month, count(*) AS groups,
       sum(rider_count) AS rider_slots, max(computed_at) AS last_computed
FROM group_rides WHERE ride_date >= '2025-01-01'
GROUP BY 1 ORDER BY 1;

-- ============================================================
-- B. After migration 051
-- ============================================================

-- B1. Pairs per month: candidates stored, how many rode together, and how
--     many failed only the shared-route check. Compare candidates with A1.
SELECT to_char(ride_date, 'YYYY-MM') AS month,
       count(*) AS candidates,
       count(*) FILTER (WHERE rode_together) AS rode_together,
       count(*) FILTER (WHERE NOT rode_together) AS rejected,
       round(avg(shared_share)::numeric, 2) AS avg_share
FROM ride_pairs WHERE ride_date >= '2025-01-01'
GROUP BY 1 ORDER BY 1;

-- B2. Backlog: dates still to rebuild (0 when the backfill is done).
SELECT count(*) AS dirty_dates, min(ride_date), max(ride_date) FROM ride_pair_dirty_dates;

-- B3. Invariants — every row must be 0.
SELECT 'start gap over 30 min' AS check, count(*) FROM ride_pairs WHERE start_gap_seconds > 1800
UNION ALL
SELECT 'a ride paired twice with the same rider', count(*) FROM (
  SELECT ride1_id, rider2_id FROM ride_pairs GROUP BY 1, 2 HAVING count(*) > 1
  UNION ALL
  SELECT ride2_id, rider1_id FROM ride_pairs GROUP BY 1, 2 HAVING count(*) > 1
) x
UNION ALL
SELECT 'pair rides on different dates or riders', count(*)
FROM ride_pairs p JOIN rides r1 ON r1.id = p.ride1_id JOIN rides r2 ON r2.id = p.ride2_id
WHERE r1.ride_date <> p.ride_date OR r2.ride_date <> p.ride_date
   OR r1.user_id <> p.rider1_id OR r2.user_id <> p.rider2_id
UNION ALL
SELECT 'pair on a deleted ride (date not rebuilt yet)', count(*)
FROM ride_pairs p WHERE NOT EXISTS (SELECT 1 FROM rides r WHERE r.id = p.ride1_id)
                     OR NOT EXISTS (SELECT 1 FROM rides r WHERE r.id = p.ride2_id)
UNION ALL
SELECT 'group member without a ride', count(*) FROM group_ride_members WHERE ride_id IS NULL
UNION ALL
SELECT 'rode-together pair outside any group', count(*)
FROM visible_ride_pairs p
WHERE NOT EXISTS (
  SELECT 1 FROM group_ride_members m1 JOIN group_ride_members m2 ON m2.group_ride_id = m1.group_ride_id
  WHERE m1.ride_id = p.ride1_id AND m2.ride_id = p.ride2_id
)
UNION ALL
SELECT 'group rider_count ≠ members', count(*)
FROM group_rides g
WHERE g.rider_count <> (SELECT count(*) FROM group_ride_members m WHERE m.group_ride_id = g.id)
UNION ALL
SELECT 'member name out of date', count(*)
FROM group_ride_members m JOIN users u ON u.id = m.user_id
WHERE m.display_name IS DISTINCT FROM u.display_name;

-- B4. Spot check: two riders' shared days. Set the two user ids.
WITH params AS (
  SELECT '00000000-0000-0000-0000-000000000000'::uuid AS rider_a,
         '00000000-0000-0000-0000-000000000000'::uuid AS rider_b
),
days AS (
  SELECT a.ride_date, a.id AS ride_a, b.id AS ride_b,
         to_char(a.start_date AT TIME ZONE 'America/Los_Angeles', 'HH24:MI') AS start_a,
         to_char(b.start_date AT TIME ZONE 'America/Los_Angeles', 'HH24:MI') AS start_b
  FROM params, rides a JOIN rides b ON b.ride_date = a.ride_date AND b.route_category = a.route_category
  WHERE a.user_id = params.rider_a AND b.user_id = params.rider_b
    AND a.route_category IS NOT NULL AND a.route_category <> 'other'
    AND a.ride_date >= '2025-01-01'
)
SELECT d.ride_date, d.start_a, d.start_b,
       p.start_gap_seconds / 60 AS gap_min, round(p.shared_share::numeric, 2) AS share,
       p.rode_together,
       (SELECT g.id FROM group_ride_members m1
          JOIN group_ride_members m2 ON m2.group_ride_id = m1.group_ride_id
          JOIN group_rides g ON g.id = m1.group_ride_id
        WHERE m1.ride_id = d.ride_a AND m2.ride_id = d.ride_b) AS group_id
FROM days d
LEFT JOIN ride_pairs p ON (p.ride1_id, p.ride2_id) IN ((d.ride_a, d.ride_b), (d.ride_b, d.ride_a))
ORDER BY d.ride_date, d.start_a, d.start_b;
-- Expected: every morning-to-morning row with starts ≤ 30 min apart has a
-- pair (rode_together, share ≥ 0.5) and a group id; every morning-to-evening
-- row has no pair.

-- B5. Lowest-scoring rejected candidates, to eyeball the threshold.
SELECT p.ride_date, p.route_category, p.start_gap_seconds / 60 AS gap_min,
       round(p.shared_share::numeric, 2) AS share,
       round((r1.distance_meters / 1609.34)::numeric, 1) AS mi_1,
       round((r2.distance_meters / 1609.34)::numeric, 1) AS mi_2
FROM ride_pairs p JOIN rides r1 ON r1.id = p.ride1_id JOIN rides r2 ON r2.id = p.ride2_id
WHERE NOT p.rode_together AND p.ride_date >= '2025-01-01'
ORDER BY p.shared_share DESC NULLS LAST LIMIT 50;
