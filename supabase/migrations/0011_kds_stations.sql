-- 0011: Step 5 KDS stations, store printer/KDS config, and print_jobs extensions.
-- Rollback: docs/rollback/0011_kds_stations.down.sql (run BEFORE 0010_staff_profile_trigger.down.sql).

-- ---------- 1. Category -> KDS station mapping ----------
alter table categories
  add column station text not null default 'kitchen'
    constraint categories_station_check check (station in ('kitchen', 'bar', 'none'));

-- ---------- 2. Store KDS & printer configuration ----------
-- Existing RLS on stores remains intact: all store staff can read, only owner can update.
alter table stores
  add column kds_config jsonb not null
    default '{"kitchen":{"mode":"both","printer_host":"","printer_port":9100},"bar":{"mode":"both","printer_host":"","printer_port":9100},"receipt":{"enabled":true,"printer_host":"","printer_port":9100}}'::jsonb
    constraint stores_kds_config_object_chk check (jsonb_typeof(kds_config) = 'object');

-- ---------- 3. Extend print_jobs for bar tickets, test prints, station routing & errors ----------
alter table print_jobs drop constraint if exists print_jobs_kind_check;
alter table print_jobs drop constraint if exists print_jobs_status_check;
alter table print_jobs
  add constraint print_jobs_kind_check
    check (kind in ('receipt', 'kitchen_ticket', 'bar_ticket', 'test')),
  add constraint print_jobs_status_check
    check (status in ('pending', 'printing', 'printed', 'failed')),
  add column station text
    constraint print_jobs_station_check check (station is null or station in ('kitchen', 'bar', 'receipt')),
  add column error text,
  add column printed_at timestamptz;

create index print_jobs_pending_idx
  on print_jobs (store_id, created_at)
  where status = 'pending' and deleted_at is null;

-- ---------- 4. Guard print_jobs privileges (test print owner-only, status/printed_at/error service_role-only) ----------
create or replace function print_jobs_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  -- service_role / migrations / server jobs bypass client restrictions
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- An upsert fires BEFORE INSERT even when it ends as an update; the UPDATE branch handles that case
    if exists (select 1 from print_jobs where id = new.id) then
      return new;
    end if;
    if new.kind = 'test' and current_user_role() is distinct from 'owner' then
      raise exception 'only owner can enqueue test print jobs' using errcode = '42501';
    end if;
    if new.status <> 'pending' or new.printed_at is not null or new.error is not null then
      raise exception 'new print job must start as pending' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.kind = 'test' and new.kind is distinct from old.kind and current_user_role() is distinct from 'owner' then
    raise exception 'only owner can enqueue test print jobs' using errcode = '42501';
  end if;
  if new.status is distinct from old.status
     or new.printed_at is distinct from old.printed_at
     or new.error is distinct from old.error then
    raise exception 'only print service can update print job status' using errcode = '42501';
  end if;
  return new;
end $$;

revoke all on function print_jobs_guard() from public, anon, authenticated;

create trigger trg_print_jobs_guard before insert or update on print_jobs
  for each row execute function print_jobs_guard();
