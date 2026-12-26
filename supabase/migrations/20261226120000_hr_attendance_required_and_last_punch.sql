-- ============================================================================
-- hr_attendance_required_and_last_punch
--
-- WHY
-- The daily attendance board (Sidebar -> Employee Management -> Daily
-- Attendance) now lists EVERY active person on the master list and says who
-- punched and who did not. The master list is public.employees (the Hub's
-- Employee Management), which hr.employees is already a view of, so the list
-- itself needs no table and no sync.
--
-- Two things were missing to make that board honest:
--
--   1. Some logins on the master list never mark attendance: the directors,
--      shared office logins (accounts@, hr.admin@, admin@, ai@), the work login
--      of a person who punches on their personal one (ea@, carrers@), and the
--      test logins.
--      Listing them under "Not punched" every single day would bury the people
--      HR actually has to chase. hr.employee_profile.attendance_required says
--      which logins are expected to punch. Default TRUE: a new joiner is
--      expected to punch until HR says otherwise (Employees -> HR Settings ->
--      "Marks attendance").
--
--   2. For someone who has not punched, the useful fact is WHEN THEY LAST DID
--      ("yesterday" = forgot; "3 weeks ago" = find out why; "never" = never
--      started). hr.attendance has ~20k rows and PostgREST caps a read at 1000,
--      so the browser cannot work that out. hr.attendance_last_punch() returns
--      one row per employee from the existing (employee_id, recorded_at desc)
--      index.
--
-- SAFETY
--   * Additive only. No existing column, view, policy or row is changed, apart
--     from the seeded attendance_required = false values below.
--   * The function is SECURITY INVOKER: hr.attendance's own RLS decides what a
--     caller sees, so an HR admin gets everyone and anybody else gets only
--     their own row. anon is revoked.
--   * Confined to the hr schema. public.employees is read, never written.
--   * Idempotent. The seed runs only the first time (when the column is being
--     created), so a re-run never undoes a choice HR made in the dashboard.
--
-- APPLY before deploying the front end that reads the column.
-- ============================================================================

-- ── 1. Who is expected to mark attendance ───────────────────────────────────
do $$
declare
  v_first_run boolean;
  v_emails text[] := array[
    'world@hagerstone.com',            -- director
    'projects@hagerstone.com',         -- director
    'ea@hagerstone.com',               -- EA work login; punches on the personal login
    'carrers@hagerstone.com',          -- HR work login; punches on the personal login
    'admin@hagerstone.com',            -- shared admin login
    'ai@hagerstone.com',               -- shared admin login
    'hr.admin@hagerstone.com',         -- shared HR login
    'accounts@hagerstone.com',         -- shared accounts login
    'attendance.test@hagerstone.com',  -- test login
    'chat.test1@hagerstone.com',       -- test login (Hagerstone Chat), not a person
    'chat.test2@hagerstone.com'        -- test login (Hagerstone Chat), not a person
  ];
  v_missing text;
begin
  select not exists (
    select 1 from information_schema.columns
    where table_schema = 'hr' and table_name = 'employee_profile' and column_name = 'attendance_required'
  ) into v_first_run;

  alter table hr.employee_profile
    add column if not exists attendance_required boolean not null default true;

  if v_first_run then
    -- One-time data seed, NOT an email gate: from here on the flag is set per
    -- person in the dashboard. Some of these logins have no profile row yet,
    -- hence the upsert (access_level defaults to 'employee', which the
    -- employee_profile_access_guard trigger allows).
    --
    -- Not limited to active rows on purpose: the chat test logins are switched
    -- on and off for testing, and must not show up as "Not punched" on the
    -- days they happen to be on. The flag means nothing for a removed person.
    insert into hr.employee_profile as ep (employee_id, attendance_required)
    select e.id, false
    from public.employees e
    where lower(e.email) = any (v_emails)
    on conflict (employee_id) do update
      set attendance_required = false, updated_at = now();

    select string_agg(x, ', ') into v_missing
    from unnest(v_emails) x
    where not exists (select 1 from public.employees e where lower(e.email) = x);
    if v_missing is not null then
      raise notice 'attendance_required seed: no employee for %', v_missing;
    end if;
  end if;
end $$;

comment on column hr.employee_profile.attendance_required is
  'Is this login expected to mark attendance? FALSE for directors, shared office logins and second logins: they stay on the master list but the daily board never shows them as "Not punched". Set in Employees -> HR Settings.';

-- ── 2. Each employee''s most recent punch ────────────────────────────────────
create or replace function hr.attendance_last_punch()
returns table (employee_id uuid, last_at timestamptz, source text)
language sql
stable
security invoker
set search_path to 'hr', 'public'
as $$
  select distinct on (a.employee_id)
         a.employee_id, a.recorded_at, coalesce(a.source, 'portal')
  from hr.attendance a
  where a.employee_id is not null
  order by a.employee_id, a.recorded_at desc
$$;

comment on function hr.attendance_last_punch() is
  'One row per employee: their most recent punch and where it came from (portal | import = the old Google Form | admin | kiosk). SECURITY INVOKER, so hr.attendance RLS applies: HR admins see everyone, anyone else only themselves.';

revoke all on function hr.attendance_last_punch() from public, anon;
grant execute on function hr.attendance_last_punch() to authenticated, service_role;

notify pgrst, 'reload schema';

-- VERIFY
--   select attendance_required, count(*) from hr.employee_profile group by 1;     -- false = 11, the seeded logins
--   select count(*) from hr.attendance_last_punch();                              -- as postgres: one per employee who ever punched
