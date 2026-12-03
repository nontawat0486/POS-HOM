-- Rollback for supabase/migrations/0011_kds_stations.sql. NOT a migration: run by hand in
-- the Supabase SQL editor only if 0011 must be undone, then remove 0011 from migration history
-- (supabase migration repair --status reverted 0011). Run it FIRST, before 0010_staff_profile_trigger.down.sql.
-- Refuses to run while any Step 5 print_jobs row (bar_ticket, test, or printing status) exists: export/clean them first.

begin;

do $$
begin
  if exists (
    select 1 from print_jobs where kind in ('bar_ticket', 'test') or status = 'printing'
  ) then
    raise exception 'step 5 print_jobs exist: export and clean them before this rollback';
  end if;
end $$;

drop trigger if exists trg_print_jobs_guard on print_jobs;
drop function if exists print_jobs_guard();

drop index if exists print_jobs_pending_idx;
alter table print_jobs drop constraint if exists print_jobs_kind_check;
alter table print_jobs drop constraint if exists print_jobs_status_check;
alter table print_jobs
  add constraint print_jobs_kind_check check (kind in ('receipt', 'kitchen_ticket')),
  add constraint print_jobs_status_check check (status in ('pending', 'printed', 'failed'));
alter table print_jobs
  drop constraint if exists print_jobs_station_check,
  drop column if exists station,
  drop column if exists error,
  drop column if exists printed_at;

alter table stores
  drop constraint if exists stores_kds_config_object_chk,
  drop column if exists kds_config;

alter table categories
  drop constraint if exists categories_station_check,
  drop column if exists station;

commit;
