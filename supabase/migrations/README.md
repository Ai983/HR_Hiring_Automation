# Applied migrations — hub project `tpfvnerrjhqwipyonngf`

These are the **actual DDL statements applied to production** on 2026-07-30, exported
from `supabase_migrations.schema_migrations`. They rebuild the attendance module's schema
from nothing.

Everything here is confined to the **`hr` schema**. `public.employees` and the other
modules' schemas (`cps`, `finance`, `lcs`, delegation, gie) are read-only from HireFlow —
they are shared with live apps.

## Order

| # | File | What it does |
|---|------|--------------|
| 1 | `20260730060404_hr_attendance_parity_with_hsipl_sheet.sql` | `sites`, `attendance_person`, `holidays`, `attendance_settings`, `attendance_remarks`; extends `attendance` (site_ref, person_ref, source, site_match, site_distance_m, photo_url, nullable employee_id + XOR check) and `employee_profile`; adds the SHL/UL leave codes; RLS + policies |
| 2 | `20260730061401_hr_attendance_day_and_month_rollups.sql` | `attendance_subject`, `attendance_day`, `attendance_month` views — replaces the sheet's BACKHAND / Monthly Attendance / Overtime Sheet tabs |
| 3 | `20260730061617_hr_leave_roster_support_and_source.sql` | leave for roster people: `person_ref`, `source`, nullable `employee_id`/`request_to`, XOR check |
| 4 | `20260730061848_hr_attendance_day_with_date_spine.sql` | rebuilds `attendance_day` over a date spine so absences, week-offs, holidays and leave days appear even with no punch |
| 5 | `20260730061955_hr_attendance_day_include_future_approved_leave.sql` | extends the spine to cover approved leave running past today, without marking future days absent |
| 6 | `20260730072038_hr_rollup_views_security_invoker.sql` | **security fix** — the three views were owner-rights and bypassed RLS entirely |
| 7 | `20260730084436_hr_leave_days_two_decimals_for_short_leave.sql` | **data fix** — day columns were `numeric(4,1)`, silently rounding 0.25-day short leaves to 0.3 |
| 8 | `20260730090000_hr_attendance_seed_reference_data.sql` | the 45 sites and 10 holidays (applied as plain SQL originally, captured here for reproducibility) |
| 9 | `20260814074535_attendance_coverage_gap_blackout.sql` | **data fix** — adds `coverage_gap_from/to` and rebuilds `attendance_day` to drop punch-less, leave-less days inside the import→go-live gap, which were being scored `absent` |
| 10 | `20260818093922_hr_leave_approval_ea_only.sql` | `is_leave_approver()` — only EA may write a leave decision; every HR/admin role keeps read access |
| 11 | `20260819062423_hr_rls_helper_calls_as_initplan.sql` | **performance fix** — policy helper calls were bare, so Postgres re-ran them per row and "My Attendance" hit the 8s `statement_timeout`. Wraps them in `(select …)`; 2390ms → 5ms. Access model unchanged |
| 12 | `20260819120000_hr_walkin_assessment_attempts.sql` | `assessment_attempts` — the walk-in test (§7 of `HAGERSTONE_DRIVE_AND_ASSESSMENT.md`). Applied 2026-08-19. **No `anon` policy and no `anon` grant** — candidates are anonymous and reach the table only through the service-role `assessment` edge function |
| 13 | `20260819160000_hr_assessment_v3_five_sections.sql` | `score_section_e`, and the `score_total` ceiling 20 → 25 for the 25-mark v3 paper. The old ceiling would have failed the submit **silently**, for exactly the strongest candidates |
| 14 | `20260821090000_hr_assessment_role_level2.sql` | the **second-level, position-specific** paper (§7.7 of `HAGERSTONE_DRIVE_AND_ASSESSMENT.md`). Adds `position_applied`, `paper_kind` (`'L1'`/`'ROLE'`) and `section_meta` to the same table, and widens the score ceiling 25 → 50 with headroom so the next paper needs no migration. Additive throughout — every existing level-1 row stays valid and nothing is rewritten. Access model unchanged: still no `anon` policy and no `anon` grant |
| 15 | `PENDING_hr_attendance_regularization.sql` | **attendance corrections** — `hr.attendance_regularization` override table + `hr.is_attendance_regularizer()` (HR = `hr.admin@`) + `hr.regularize_attendance()` RPC (self-exclusion `subject_id <> my_employee_id` + mandatory reason). Rebuilds `attendance_day` to honour overrides. Applied to the hub via SQL editor **2026-08-26**. `PENDING_` prefix kept for history — rename to a `<timestamp>_` if you re-file it |
| 16 | `20260827120000_hr_drop_email_authority_gates.sql` | **governance step 1** — drops the two email-keyed gates `hr.is_leave_approver()` (ea@) and `hr.is_attendance_regularizer()` (hr.admin@). Leave decisions and attendance regularization both re-point to the `hr.is_hr_admin()` role; regularization self-exclusion preserved. Adds `is_hr_admin` to `hr.my_context()` so the UI gates on a role, not an email. Apply after `15`. **Not yet applied to the hub** as of 2026-08-27 |
| 17 | `20260827130000_hr_three_role_access_model.sql` | **governance step 2** — the 3-role model. Adds `hr.employee_profile.access_level` (`employee`/`hr_admin`/`super_admin`), re-homes `hr.is_hr_admin()` onto it, adds `hr.is_super_admin()`, a guard trigger + `hr.set_access_level()` RPC (super-admin-only role assignment), and moves to **super-admin-only**: `attendance_settings` + `holidays` writes, attendance regularization (Attendance Fix), and raw `attendance` UPDATE/DELETE. hr_admin keeps attendance INSERT + read. Adds `is_super_admin` to `my_context()`. **Explicit seed — fill the 2 hr_admin emails + super_admin email(s); everyone else becomes `employee`.** Apply after `16`. **Not yet applied to the hub** as of 2026-08-27 |
| 18 | `20260831120000_hr_applicant_self_apply_form.sql` | **candidate self-application form** (`/apply.html`). Adds the structured profile the form collects to `hr.applicants` — `designation`, `department`, `location`, `industry`, `total_experience_years`, `skills` (jsonb), `notice_period` — plus bounds checks and a `lower(email)` index for the duplicate lookup the public endpoint runs on every submit. Drops `NOT NULL` on `job_id` (a self-applying candidate typed a designation, not a `hr.jobs` row) and widens the portal check with `'form'`. Additive; every existing row stays valid. Access model unchanged: **no `anon` policy and no `anon` grant** — the form writes through the service-role `apply` edge function, the same shape as `assessment`. Applied to the hub **2026-08-31** |
| 19 | `20260905120000_hr_policy_library.sql` | **HR policy library** — `hr.policies` (category / title / file metadata / version / effective_from / is_active) plus the **private `hr-policies` storage bucket** and its four `storage.objects` policies. Read is open to **every authenticated user** (a policy nobody can open is not published); write is `hr.is_hr_admin()`. Superseded policies are archived (`is_active = false`), never overwritten — "which version was in force in March" is asked in exactly the disputes these documents settle. `anon` is **revoked at grant level**, not just blocked by RLS. Applied to the hub **2026-09-05** |
| 20 | `20260905130000_hr_performance_management.sql` | **performance management (basic)** — `hr.performance_cycles` + `hr.performance_reviews` (goals, self/manager/final rating 1–5 as `numeric(2,1)`, status, unique on `(cycle_id, employee_id)`). Reviews are readable by **their own employee or `is_hr_admin()`**; writes are hr_admin. Deliberately minimal: no KRA weighting, no 360, no calibration, no increment workflow — Hagerstone's appraisal process has not been specified, and inventing five tables of it would mean HR working around a process we made up. Applied to the hub **2026-09-05** |
| 21 | `20260911120000_hr_add_vinfast_jhotwara_site.sql` | **Attendance site addition** — adds `Vinfast - Jhotwara` to `hr.sites` as an active manual site with no guessed coordinates, so the punch dropdown can use it immediately and HR can pin/verify the geofence later in Attendance Setup. |
| 22 | `20261226120000_hr_attendance_required_and_last_punch.sql` | **Daily Attendance board over the whole master list** — adds `hr.employee_profile.attendance_required` (default `true`; seeded `false` once for the 11 logins that do not punch: directors, shared office logins, second logins, test logins) and `hr.attendance_last_punch()` (one row per employee, `SECURITY INVOKER` so `hr.attendance` RLS applies, `anon` revoked). Additive and idempotent; the seed runs only on first apply so a re-run never undoes a choice made in the dashboard. Applied to the live server **2026-12-26**, before the front end that reads the column |
| 23 | `20261226130000_hr_employees_view_close_anon_read.sql` | **security fix** — `hr.employees` is the one view that is not `security_invoker`, so with the default grant `anon` could read every employee's name, email and phone without logging in. Revokes `anon` on `employees`, `attendance_subject`, `attendance_day`, `attendance_month`. Signed-in users and the service role are unaffected. Applied to the live server **2026-12-26**; re-run it if any of the four views is ever dropped and re-created |

`17` (`20260827130000_hr_three_role_access_model.sql`) is the current access model:
authority is `hr.employee_profile.access_level` (employee / hr_admin / super_admin), assigned
from the employee dashboard. It supersedes the role-based `hr.is_hr_admin()` from `10`/`16`.
`15` (`PENDING_hr_attendance_regularization.sql`) is the current definition of
`hr.attendance_day` and supersedes `9`; it runs **after** `9`, `10` and `11`. `9` itself
superseded `4` and `5`. Apply in order: `15` → `16` → `17`.

Then apply the access model, which is a separate concern and predates these:

```
../rls-location.sql            # the 4 attendance/location tables (applied earlier)
../rls-hardening-golive.sql    # the full hr access model — 27 statements, runnable
```

`10` re-creates most of what `rls-hardening-golive.sql` defines, so it must be applied
**after** that file, not before. Applying the hardening script again would undo it.

## Not in this repo

| Missing | Why / where it is |
|---|---|
| `.env` | Gitignored. Needs `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `OPENAI_API_KEY`, `MAYTAPI_*`. Copy `.env.example` and fill from the Supabase dashboard. `src/env.generated.js` regenerates itself from it on `npm run dev`. |
| The 18,492 migrated attendance rows | Live data, imported once from the HSIPL sheet. Not reproducible from this repo — the source export is gitignored because it contains employee PII and photo links. |
| Edge-function secrets | Set on the project (`OPEN_API`/`OPENAI_API_KEY`, `MAYTAPI_PRODUCT_ID`, `MAYTAPI_PHONE_ID`, `MAYTAPI_TOKEN`). |
| Storage buckets | `resumes`, `selfies` (public) and `offer-letters` (private, scoped to `hr.has_hireflow()`) were created through the dashboard/API. |

## Re-running

All fourteen are idempotent — `create table if not exists`, `create or replace view`,
`add column if not exists`, guarded `do $$` blocks for constraints, and
`on conflict do nothing` for the seed. Re-running is safe.

## After applying, sanity-check

```sql
select * from hr.attendance_settings;          -- 08:00-19:00, late 09:30, OT past 540m
select count(*) from hr.sites;                 -- 46 after Vinfast - Jhotwara
select count(*) from hr.holidays;              -- 10

-- views must be security_invoker, or they leak the underlying tables
select c.relname,
       (select option_value from pg_options_to_table(c.reloptions)
        where option_name = 'security_invoker') as security_invoker
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'hr' and c.relkind = 'v';

-- and RLS must be on everywhere
select relname, relrowsecurity from pg_class
where relnamespace = 'hr'::regnamespace and relkind = 'r'
order by relrowsecurity, relname;
```

## DPR module — `20261229120000_hr_dpr_module.sql` (**not yet applied** as of 2026-12-29)

Daily Progress Report tied to attendance check-out. Adds `hr.dpr_settings`, `hr.dpr_incharge_sites`,
`hr.dpr_reports`, the service-role-only `hr.dpr_checkout()` (saves the report and the check-out row in
one transaction), `hr.dpr_my_status()`, and the `attendance_dpr_guard` trigger on `hr.attendance`
that refuses a check-out for a DPR-enabled employee with no report that day. Nothing existing is
altered apart from that one new trigger. `anon` is revoked at grant level; signed-in users get
SELECT only, through RLS; no table has a write policy.

Apply on the **live** server (see `LIVE-SERVER.md`), in this order:

1. `supabase/migrations/20261229120000_hr_dpr_module.sql` (this repo)
2. `Hagerstone-Hub/supabase/sql/dpr_hub.sql` (the `public.dpr_*` functions the Hub pages call)
3. `NOTIFY pgrst, 'reload schema';`
4. add the authorised login ids to `module_security.admins`; it starts empty, so until then nobody
   can administer DPR (or ESI)
5. copy `supabase/functions/attendance-punch/index.ts` to the server and restart functions
6. only then deploy the two frontends

Rollback: `supabase/dpr-rollback.sql` (read its header first). It refuses to delete data unless told
to. The portal and `attendance-punch` of this release treat a missing DPR function as "DPR not
installed", so check-out keeps working whether code or SQL is rolled back first.
