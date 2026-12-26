-- ============================================================================
-- hr_employees_view_close_anon_read
--
-- Applied to the live server (api.hagerstone.com) on 2026-12-26, with approval.
--
-- FINDING (verified on the live server, 2026-12-26, with the public anon key,
-- the one that ships inside every browser bundle, and NO login):
--
--   anon GET hr.employees           -> 114 rows: name, email, phone, employee
--                                      code, department, designation
--   anon GET hr.attendance_subject  -> 114 rows: name, code, department
--   anon GET hr.employee_profile    -> 0 rows (RLS works)
--
-- Why: hr.employees is the one view in this schema that is NOT security_invoker.
-- It is owned by postgres, so it reads public.employees with the owner's rights
-- and skips that table's RLS, and anon holds the default SELECT grant on it.
-- hr.attendance_subject is security_invoker but selects from hr.employees, so
-- it leaks the same people. Every hr TABLE is protected by RLS; this view is
-- the gap. It breaks the "anon gets nothing" rule in CLAUDE.md.
--
-- No PINs are exposed (none are set). Nothing can be written through the view
-- (it is a join, so it is not updatable).
--
-- THE FIX takes the grant away from anon on the four views. Signed-in users
-- are not affected: every page of HireFlow, the attendance portal included,
-- reads these only after the Hub login. Edge functions and n8n use the
-- service-role key, which is not touched.
--
-- NOT changed here, on purpose: a signed-in employee can still read the whole
-- directory through hr.employees. Making the view security_invoker would hand
-- the decision to public.employees' policies (Hub admins and "leaders" only),
-- which would blank the employee list for HR admins who are not Hub admins.
-- That needs its own decision.
-- ============================================================================

revoke all on hr.employees          from anon;
revoke all on hr.attendance_subject from anon;
revoke all on hr.attendance_day     from anon;
revoke all on hr.attendance_month   from anon;

notify pgrst, 'reload schema';

-- If one of these views is ever DROPPED and created again (not "create or
-- replace", which keeps grants), the schema's default privileges hand anon the
-- grant back. Re-run this file after any such rebuild.
--
-- VERIFY: expect a 401 "permission denied for view employees" (not rows) for
-- anon afterwards. Confirmed 2026-12-26 for all four views.
--   curl -s "$URL/rest/v1/employees?select=id&limit=1" \
--     -H "apikey: $ANON" -H "Authorization: Bearer $ANON" -H "Accept-Profile: hr"
