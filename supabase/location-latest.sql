-- ============================================================
-- Location: "latest point per person", answered by the database.
--
-- Why: the Team Map and the Timeline's people list used to download every
-- location row and pick the newest per person in the browser. The API returns
-- at most 1000 rows per request, so once the table is busy (Hub-wide location,
-- Dec 2026) those screens would silently show only the most recent stretch.
-- This function returns one row per person, so the cap is never reached.
--
-- Runs with the caller's own rights: the existing row-level rules on
-- hr.location_tracking still decide what each person may see (own rows, or all
-- rows for an HR admin).
--
-- Apply on the live server as postgres:
--   psql "$PGURL" -v ON_ERROR_STOP=1 -q -1 -f location-latest.sql
--   then:  NOTIFY pgrst, 'reload schema';
-- ============================================================

CREATE OR REPLACE FUNCTION hr.location_latest(p_days int DEFAULT 7, p_with_position boolean DEFAULT true)
RETURNS SETOF hr.location_tracking
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT DISTINCT ON (t.employee_id) t.*
    FROM hr.location_tracking t
   WHERE t.captured_at >= now() - make_interval(days => LEAST(GREATEST(COALESCE(p_days, 7), 1), 366))
     AND (NOT COALESCE(p_with_position, true) OR t.latitude IS NOT NULL)
   ORDER BY t.employee_id, t.captured_at DESC
$$;

REVOKE ALL ON FUNCTION hr.location_latest(int, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION hr.location_latest(int, boolean) TO authenticated, service_role;
