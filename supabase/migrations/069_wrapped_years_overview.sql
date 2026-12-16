-- ============================================================
-- Migration 069: one row per Wrapped year for the audit page
-- ============================================================
-- DEPLOY ORDER
--   Apply BEFORE deploying the Worker whose fetchWrappedYears calls
--   wrapped_years_overview (the old Worker reads wrapped_years directly
--   and keeps working). Rollback: DROP FUNCTION wrapped_years_overview().
--
-- WHAT
--  wrapped_years_overview(): every wrapped_years row, newest first, plus
--  per year: decks generated, decks whose last build failed, decks
--  published to one rider alone, and riders still stale (not generated
--  for the current generation). Read-only; service role only.
-- ============================================================

CREATE OR REPLACE FUNCTION wrapped_years_overview()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'year', y.year,
    'cutoff', y.cutoff,
    'generation', y.generation,
    'published_at', y.published_at,
    'hold', y.hold,
    'decks', coalesce(c.decks, 0),
    'errors', coalesce(c.errors, 0),
    'released', coalesce(c.released, 0),
    'stale', wrapped_stale_count(y.year)
  ) ORDER BY y.year DESC), '[]'::jsonb)
  FROM wrapped_years y
  LEFT JOIN (
    SELECT w.year,
           count(*) FILTER (WHERE w.data IS NOT NULL)::int AS decks,
           count(*) FILTER (WHERE w.error IS NOT NULL)::int AS errors,
           count(*) FILTER (WHERE w.released_at IS NOT NULL)::int AS released
    FROM wrapped w GROUP BY w.year
  ) c ON c.year = y.year;
$$;

REVOKE EXECUTE ON FUNCTION wrapped_years_overview() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION wrapped_years_overview() TO service_role;
