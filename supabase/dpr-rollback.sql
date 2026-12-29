-- ============================================================================
-- DPR module — ROLLBACK.                                          2026-12-29
--
-- Undoes 20261229120000_hr_dpr_module.sql and Hagerstone-Hub's
-- supabase/sql/dpr_hub.sql. Run on the LIVE server only (LIVE-SERVER.md).
--
-- FIRST CHOICE, keeps everything and is instantly reversible:
--        update hr.dpr_settings set dpr_enabled = false;
--   Check-outs then behave exactly as before for everyone.
--
-- REMOVING THE MODULE (below). Three outcomes, all-or-nothing:
--   1. Remove enforcement and functions, KEEP the reports and settings:
--        psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 \
--          -c "set dpr.keep_data = 'yes'" -f dpr-rollback.sql
--   2. Remove everything, DELETING reports and settings (back them up first):
--        psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 \
--          -c "set dpr.confirm_delete = 'yes'" -f dpr-rollback.sql
--   3. With neither setting, and any DPR data present: it refuses and changes
--      nothing.
--
-- The HR portal and attendance-punch of this release keep check-out working
-- after the SQL is removed: they treat a missing DPR function as "DPR not
-- installed". So code can be rolled back before or after this script. If an
-- OLDER attendance-punch is restored, that is also safe.
-- ============================================================================

do $$
declare
  v_keep boolean := coalesce(current_setting('dpr.keep_data', true), '') = 'yes';
  v_rows bigint := 0;
begin
  if to_regclass('hr.dpr_reports') is not null then
    lock table hr.dpr_reports, hr.dpr_settings, hr.dpr_incharge_sites in access exclusive mode;
    select (select count(*) from hr.dpr_reports)
         + (select count(*) from hr.dpr_settings)
         + (select count(*) from hr.dpr_incharge_sites) into v_rows;
  end if;
  if not v_keep and v_rows > 0 and coalesce(current_setting('dpr.confirm_delete', true), '') <> 'yes' then
    raise exception 'Nothing was removed. % DPR row(s) exist. Set dpr.keep_data = ''yes'' to keep them, or back them up and set dpr.confirm_delete = ''yes''.', v_rows;
  end if;

  -- 1. Enforcement and functions (no data lost).
  drop trigger if exists attendance_dpr_guard on hr.attendance;
  drop function if exists hr.enforce_dpr_on_checkout();

  drop function if exists public.dpr_report_list(date, date, uuid, uuid, text, text);
  drop function if exists public.dpr_admin_save(jsonb);
  drop function if exists public.dpr_admin_list();
  drop function if exists public.dpr_my_access();

  drop function if exists hr.dpr_checkout(uuid, jsonb, jsonb);
  drop function if exists hr.dpr_my_status();
  drop function if exists hr.dpr_count(jsonb, text);
  drop function if exists hr.dpr_required_text(text, text);

  if v_keep then
    raise notice 'DPR removed; the tables and their data were kept.';
    return;
  end if;

  -- 2. Tables. THIS DELETES DPR DATA.
  drop table if exists hr.dpr_reports;
  drop table if exists hr.dpr_incharge_sites;
  drop table if exists hr.dpr_settings;
  drop function if exists hr.dpr_bind_incharge_login();
  drop function if exists hr.dpr_my_incharge_site_ids();
  drop function if exists hr.is_dpr_admin();
end $$;

notify pgrst, 'reload schema';
