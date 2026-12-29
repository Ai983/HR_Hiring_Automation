-- ============================================================================
-- Daily Progress Report (DPR) — attendance integration.           2026-12-26
--
-- NOT YET APPLIED. Apply on the LIVE server only (see LIVE-SERVER.md), then
-- apply Hagerstone-Hub/supabase/sql/dpr_hub.sql, then run
--   NOTIFY pgrst, 'reload schema';
-- Rollback: supabase/dpr-rollback.sql
--
-- What this adds (everything is in the `hr` schema, nothing existing is
-- altered except one new trigger on hr.attendance):
--   hr.dpr_settings        one row per employee: DPR on/off, form type,
--                          project in-charge flag. No row = DPR disabled.
--   hr.dpr_incharge_sites  which attendance sites an in-charge may read.
--   hr.dpr_reports         one submitted DPR per employee per IST day.
--   hr.dpr_checkout()      server-only: saves the DPR and the check-out row
--                          in ONE transaction. Called by attendance-punch.
--   hr.dpr_my_status()     what the portal asks after login.
--   trigger attendance_dpr_guard on hr.attendance — the actual enforcement.
--
-- Why a trigger and not just the edge function:
-- the portal has a direct-insert fallback and RLS (attendance_self_write)
-- lets an employee insert their own attendance row, so anything checked only
-- in attendance-punch can be skipped with one REST call. The trigger refuses
-- a check-out row for a DPR-enabled employee unless that day's DPR exists,
-- and hr.dpr_reports has no INSERT policy at all — the only way to create a
-- report is hr.dpr_checkout(), which only the service role may call.
--
-- Why not lcs.dpr_entries: it is keyed to lcs.projects (LCS's own project
-- list, not hr.sites and not the attendance row), holds one free-text
-- summary, has no one-per-day rule, and is readable by every LCS user. Office
-- staff have no LCS project at all. It is left untouched.
--
-- HR corrections: Attendance Fix (hr.attendance_regularization, super_admin
-- only) writes an override row, never an hr.attendance row, so it is not
-- affected and needs no DPR. That is the documented correction path for a
-- DPR-enabled employee who could not check out. There is no other bypass for
-- a signed-in user.
-- Idempotent: safe to re-run.
-- ============================================================================

-- ── 1. Who may administer DPR ───────────────────────────────────────────────
-- Narrower than the Hub's general admin rule: the signed-in login id must be on
-- the list below, and belong to an active Hub admin. The list is what grants;
-- the employee record can only take away. Keep in step with esi.is_admin_user().
-- The only logins that may administer ESI and DPR. The table is in a private
-- schema with no privilege for anon, authenticated or service_role and is not
-- exposed by the API: only the server admin (postgres) can add or remove a row.
-- Created identically by the DPR and the ESI migration. No rollback drops it.
create schema if not exists module_security;
revoke all on schema module_security from public, anon, authenticated, service_role;
create table if not exists module_security.admins (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  note         text not null,
  added_at     timestamptz not null default now()
);
alter table module_security.admins enable row level security;
revoke all on table module_security.admins from public, anon, authenticated, service_role;

create or replace function hr.is_dpr_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from module_security.admins a
    join public.employees e on e.auth_user_id = a.auth_user_id
    where a.auth_user_id = auth.uid() and e.role = 'admin' and e.is_active = true
  );
$$;

-- ── 2. Tables ───────────────────────────────────────────────────────────────
create table if not exists hr.dpr_settings (
  employee_id   uuid primary key references public.employees(id) on delete cascade,
  dpr_enabled   boolean not null default false,
  dpr_type      text    not null default 'site',
  is_incharge   boolean not null default false,
  -- IST date DPR was last switched on. Reports never count a day before this
  -- as pending, so enabling DPR today does not paint last month red.
  enabled_since date,
  updated_at    timestamptz not null default now(),
  updated_by    uuid references public.employees(id) on delete set null,
  constraint dpr_settings_type_chk check (dpr_type in ('site', 'office')),
  constraint dpr_settings_enabled_since_chk check (not dpr_enabled or enabled_since is not null)
);

-- An in-charge grant belongs to the login it was given to.
alter table hr.dpr_settings add column if not exists incharge_login uuid;

create or replace function hr.dpr_bind_incharge_login()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.is_incharge and (tg_op = 'INSERT' or not old.is_incharge) then
    new.incharge_login := (select auth_user_id from public.employees where id = new.employee_id);
  end if;
  return new;
end;
$$;
revoke all on function hr.dpr_bind_incharge_login() from public, anon, authenticated;
drop trigger if exists dpr_bind_incharge on hr.dpr_settings;
create trigger dpr_bind_incharge
  before insert or update on hr.dpr_settings
  for each row execute function hr.dpr_bind_incharge_login();

create table if not exists hr.dpr_incharge_sites (
  incharge_employee_id uuid not null references public.employees(id) on delete cascade,
  site_id     uuid not null references hr.sites(id) on delete cascade,
  assigned_at timestamptz not null default now(),
  assigned_by uuid references public.employees(id) on delete set null,
  primary key (incharge_employee_id, site_id)
);
create index if not exists dpr_incharge_sites_site_idx on hr.dpr_incharge_sites (site_id);

create table if not exists hr.dpr_reports (
  id                 uuid primary key default gen_random_uuid(),
  employee_id        uuid not null references public.employees(id) on delete cascade,
  report_date        date not null,                       -- Asia/Kolkata calendar day
  dpr_type           text not null,
  site_id            uuid references hr.sites(id),         -- the check-out's site_ref
  -- Deferred: dpr_checkout() inserts the report first and the attendance row
  -- second, so the guard trigger can see the report. Checked at commit.
  attendance_id      uuid unique references hr.attendance(id) on delete set null
                       deferrable initially deferred,
  on_roll_manpower   integer,
  off_roll_manpower  integer,
  todays_target      text,
  todays_achievement text,
  downfall           text,
  procurement        text,
  office_work        text,
  submitted_at       timestamptz not null default now(),
  constraint dpr_reports_one_per_day unique (employee_id, report_date),
  constraint dpr_reports_type_chk check (dpr_type in ('site', 'office')),
  constraint dpr_reports_site_fields_chk check (
    dpr_type <> 'site' or (
      site_id is not null
      and on_roll_manpower  is not null and on_roll_manpower  >= 0
      and off_roll_manpower is not null and off_roll_manpower >= 0
      and btrim(coalesce(todays_target, ''))      <> ''
      and btrim(coalesce(todays_achievement, '')) <> ''
      and btrim(coalesce(downfall, ''))           <> ''
      and office_work is null
    )
  ),
  constraint dpr_reports_office_fields_chk check (
    dpr_type <> 'office' or (
      btrim(coalesce(office_work, '')) <> ''
      and on_roll_manpower is null and off_roll_manpower is null
      and todays_target is null and todays_achievement is null
      and downfall is null and procurement is null
    )
  )
);
create index if not exists dpr_reports_date_idx      on hr.dpr_reports (report_date);
create index if not exists dpr_reports_site_date_idx on hr.dpr_reports (site_id, report_date);

-- ── 3. Access ───────────────────────────────────────────────────────────────
-- Read-only for signed-in users, and only through the policies below. There is
-- deliberately NO insert/update/delete policy on any of the three tables:
-- every write goes through a SECURITY DEFINER function that checks the caller.
alter table hr.dpr_settings       enable row level security;
alter table hr.dpr_incharge_sites enable row level security;
alter table hr.dpr_reports        enable row level security;

revoke all on hr.dpr_settings, hr.dpr_incharge_sites, hr.dpr_reports from public, anon, authenticated;
grant select on hr.dpr_settings, hr.dpr_incharge_sites, hr.dpr_reports to authenticated;
grant all    on hr.dpr_settings, hr.dpr_incharge_sites, hr.dpr_reports to service_role;

-- Sites the signed-in person may read reports for as a project in-charge.
-- Empty unless they are active, flagged in-charge, and have sites assigned.
create or replace function hr.dpr_my_incharge_site_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select i.site_id
  from hr.dpr_incharge_sites i
  join hr.dpr_settings s   on s.employee_id = i.incharge_employee_id and s.is_incharge
  join public.employees e  on e.id = i.incharge_employee_id and e.is_active = true
  where e.auth_user_id = auth.uid() and s.incharge_login = e.auth_user_id;
$$;

drop policy if exists dpr_settings_read on hr.dpr_settings;
create policy dpr_settings_read on hr.dpr_settings for select to authenticated
  using (employee_id = (select hr.my_employee_id()) or (select hr.is_dpr_admin()));

drop policy if exists dpr_incharge_sites_read on hr.dpr_incharge_sites;
create policy dpr_incharge_sites_read on hr.dpr_incharge_sites for select to authenticated
  using (incharge_employee_id = (select hr.my_employee_id()) or (select hr.is_dpr_admin()));

-- An in-charge sees SITE reports at their assigned sites only — never office
-- reports, never another site. Matched on site_id, not on a name.
drop policy if exists dpr_reports_read on hr.dpr_reports;
create policy dpr_reports_read on hr.dpr_reports for select to authenticated
  using (
    employee_id = (select hr.my_employee_id())
    or (select hr.is_dpr_admin())
    or (dpr_type = 'site' and site_id in (select hr.dpr_my_incharge_site_ids()))
  );

-- ── 4. The guard ────────────────────────────────────────────────────────────
-- Refuses a check-out row for a DPR-enabled employee unless that IST day's
-- report already exists. Two writers are trusted and documented:
--   • a direct database session (no PostgREST JWT): migrations and the
--     server admin's own scripts;
--   • the service role writing a row whose source is NOT 'portal'
--     (server-side imports). The service role writing source='portal' is the
--     attendance-punch function, and that IS checked — so an old copy of the
--     function that skips hr.dpr_checkout() fails closed.
-- A signed-in user is always checked, whatever `source` they send.
create or replace function hr.enforce_dpr_on_checkout()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_enabled  boolean;
  v_jwt_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
  v_day      date;
begin
  if new.type <> 'check_out' or new.employee_id is null then
    return new;
  end if;

  select dpr_enabled into v_enabled from hr.dpr_settings where employee_id = new.employee_id;
  if not coalesce(v_enabled, false) then
    return new;
  end if;

  if v_jwt_role = '' then
    return new;
  end if;
  if v_jwt_role = 'service_role' and coalesce(new.source, '') <> 'portal' then
    return new;
  end if;

  v_day := (new.recorded_at at time zone 'Asia/Kolkata')::date;
  if exists (
    select 1 from hr.dpr_reports r
    where r.employee_id = new.employee_id and r.report_date = v_day
  ) then
    return new;
  end if;

  raise exception 'Your Daily Progress Report is required before check-out.'
    using errcode = 'P0001', detail = 'dpr_required';
end;
$$;

drop trigger if exists attendance_dpr_guard on hr.attendance;
create trigger attendance_dpr_guard
  before insert on hr.attendance
  for each row execute function hr.enforce_dpr_on_checkout();

-- ── 5. Portal: what do I have to do today? ──────────────────────────────────
-- Raises when the caller is not an active employee, so the portal can tell
-- "DPR is off for you" from "could not find out" and never guesses the first.
create or replace function hr.dpr_my_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_emp uuid := hr.my_employee_id();
  v_day date := (now() at time zone 'Asia/Kolkata')::date;
  s hr.dpr_settings%rowtype;
  r hr.dpr_reports%rowtype;
begin
  if v_emp is null then
    raise exception 'Not signed in as an active employee.' using errcode = '42501';
  end if;
  select * into s from hr.dpr_settings where employee_id = v_emp;
  select * into r from hr.dpr_reports  where employee_id = v_emp and report_date = v_day;
  return jsonb_build_object(
    'dpr_enabled',  coalesce(s.dpr_enabled, false),
    'dpr_type',     coalesce(s.dpr_type, 'site'),
    'report_date',  v_day,
    'submitted',    r.id is not null,
    'submitted_at', r.submitted_at
  );
end;
$$;

-- ── 6. Check-out, with the DPR when one is due ──────────────────────────────
-- Trims a required DPR text field and refuses blank or oversized values.
create or replace function hr.dpr_required_text(p_value text, p_label text)
returns text
language plpgsql
immutable
as $$
declare v text := btrim(coalesce(p_value, ''));
begin
  if v = '' then
    raise exception '% is required.', p_label using errcode = 'P0001', detail = 'dpr_invalid';
  end if;
  if length(v) > 4000 then
    raise exception '% is too long (4000 characters at most).', p_label using errcode = 'P0001', detail = 'dpr_invalid';
  end if;
  return v;
end;
$$;

-- A manpower count: a whole number from 0 to 100000, sent as a JSON number.
create or replace function hr.dpr_count(p_value jsonb, p_label text)
returns integer
language plpgsql
immutable
as $$
declare n numeric;
begin
  if p_value is null or jsonb_typeof(p_value) <> 'number' then
    raise exception '% must be a whole number.', p_label using errcode = 'P0001', detail = 'dpr_invalid';
  end if;
  n := (p_value #>> '{}')::numeric;
  if n <> trunc(n) or n < 0 or n > 100000 then
    raise exception '% must be a whole number, 0 or more.', p_label using errcode = 'P0001', detail = 'dpr_invalid';
  end if;
  return n::integer;
end;
$$;

-- p_attendance: the columns attendance-punch has already worked out
--   (site_ref, site_name, site_match, site_distance_m, site_id,
--    location_verified, latitude, longitude, accuracy, address, selfie_url,
--    admin_notes).
-- p_dpr: { type:'site', on_roll_manpower, off_roll_manpower, todays_target,
--          todays_achievement, downfall, procurement? }
--     or { type:'office', office_work }   — or null when none is due.
-- Time, date, employee settings and "is a DPR due" are all decided here, never
-- taken from the caller. Every failure raises, so nothing is half-saved.
create or replace function hr.dpr_checkout(
  p_employee_id uuid,
  p_attendance  jsonb,
  p_dpr         jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jwt_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
  v_emp      public.employees%rowtype;
  s          hr.dpr_settings%rowtype;
  v_now      timestamptz := now();
  v_day      date := (v_now at time zone 'Asia/Kolkata')::date;
  v_day_from timestamptz := (v_day::timestamp at time zone 'Asia/Kolkata');
  v_last     text;
  v_required boolean;
  v_have     boolean;
  v_site_ref uuid := nullif(p_attendance ->> 'site_ref', '')::uuid;
  v_att_id   uuid := gen_random_uuid();
  v_dpr_id   uuid;
  v_type     text;
begin
  if v_jwt_role <> 'service_role' then
    raise exception 'dpr_checkout can only be called by the attendance server.' using errcode = '42501';
  end if;

  select * into v_emp from public.employees where id = p_employee_id;
  if not found or not v_emp.is_active then
    raise exception 'Employee is inactive.' using errcode = 'P0001', detail = 'employee_inactive';
  end if;

  -- One punch at a time per person: a double tap or a retry waits here and
  -- then sees the first one's row.
  perform pg_advisory_xact_lock(hashtextextended(p_employee_id::text, 4711));

  select a.type into v_last
  from hr.attendance a
  where a.employee_id = p_employee_id and a.recorded_at >= v_day_from
  order by a.recorded_at desc
  limit 1;
  if v_last is null then
    raise exception 'Please check in before checking out.' using errcode = 'P0001', detail = 'no_check_in';
  end if;
  if v_last = 'check_out' then
    raise exception 'You have already checked out.' using errcode = 'P0001', detail = 'duplicate';
  end if;

  select * into s from hr.dpr_settings where employee_id = p_employee_id;
  v_required := coalesce(s.dpr_enabled, false);
  v_have := exists (
    select 1 from hr.dpr_reports r where r.employee_id = p_employee_id and r.report_date = v_day
  );

  if v_required and not v_have then
    if p_dpr is null or jsonb_typeof(p_dpr) <> 'object' then
      raise exception 'Your Daily Progress Report is required before check-out.'
        using errcode = 'P0001', detail = 'dpr_required';
    end if;
    if v_site_ref is null or not exists (select 1 from hr.sites where id = v_site_ref and active) then
      raise exception 'Choose the site or office you are at before checking out.'
        using errcode = 'P0001', detail = 'site_invalid';
    end if;

    v_type := p_dpr ->> 'type';
    if v_type is distinct from s.dpr_type then
      raise exception 'Your DPR form was changed by the administrator. Open DPR again and fill the new form.'
        using errcode = 'P0001', detail = 'dpr_type_mismatch';
    end if;

    if v_type = 'site' then
      insert into hr.dpr_reports (
        employee_id, report_date, dpr_type, site_id, attendance_id,
        on_roll_manpower, off_roll_manpower,
        todays_target, todays_achievement, downfall, procurement, submitted_at
      ) values (
        p_employee_id, v_day, 'site', v_site_ref, v_att_id,
        hr.dpr_count(p_dpr -> 'on_roll_manpower',  'On-roll manpower'),
        hr.dpr_count(p_dpr -> 'off_roll_manpower', 'Off-roll manpower'),
        hr.dpr_required_text(p_dpr ->> 'todays_target',      'Today''s Target'),
        hr.dpr_required_text(p_dpr ->> 'todays_achievement', 'Today''s Achievement'),
        hr.dpr_required_text(p_dpr ->> 'downfall',           'Downfall / Shortfall'),
        nullif(left(btrim(coalesce(p_dpr ->> 'procurement', '')), 4000), ''),
        v_now
      ) returning id into v_dpr_id;
    else
      insert into hr.dpr_reports (
        employee_id, report_date, dpr_type, site_id, attendance_id, office_work, submitted_at
      ) values (
        p_employee_id, v_day, 'office', v_site_ref, v_att_id,
        hr.dpr_required_text(p_dpr ->> 'office_work', 'Work completed today'),
        v_now
      ) returning id into v_dpr_id;
    end if;
  end if;

  insert into hr.attendance (
    id, employee_id, type, recorded_at,
    latitude, longitude, accuracy, address, selfie_url, status,
    site_ref, site_name, site_match, site_distance_m, site_id,
    location_verified, source, admin_notes
  ) values (
    v_att_id, p_employee_id, 'check_out', v_now,
    (p_attendance ->> 'latitude')::numeric,
    (p_attendance ->> 'longitude')::numeric,
    (p_attendance ->> 'accuracy')::double precision,
    p_attendance ->> 'address',
    p_attendance ->> 'selfie_url',
    'present',
    v_site_ref,
    p_attendance ->> 'site_name',
    p_attendance ->> 'site_match',
    (p_attendance ->> 'site_distance_m')::numeric,
    p_attendance ->> 'site_id',
    (p_attendance ->> 'location_verified')::boolean,
    'portal',
    nullif(p_attendance ->> 'admin_notes', '')
  );

  return jsonb_build_object(
    'attendance_id', v_att_id,
    'dpr_id',        v_dpr_id,
    'dpr_required',  v_required,
    'recorded_at',   v_now
  );
end;
$$;

-- ── 7. Who may call what ────────────────────────────────────────────────────
revoke all on function hr.is_dpr_admin()               from public, anon;
revoke all on function hr.dpr_my_incharge_site_ids()   from public, anon;
revoke all on function hr.dpr_my_status()              from public, anon;
revoke all on function hr.dpr_required_text(text, text) from public, anon;
revoke all on function hr.dpr_count(jsonb, text)        from public, anon;
revoke all on function hr.dpr_checkout(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function hr.is_dpr_admin()             to authenticated, service_role;
grant execute on function hr.dpr_my_incharge_site_ids() to authenticated, service_role;
grant execute on function hr.dpr_my_status()            to authenticated;
grant execute on function hr.dpr_checkout(uuid, jsonb, jsonb) to service_role;
