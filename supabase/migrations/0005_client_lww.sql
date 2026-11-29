-- 0005: orders / order_lines conflicts between tablets (owner decision 29 Nov 2026: option A + log)
--   1. The newest edit by tablet time wins, not the one that reaches the server last.
--      A late, older edit is skipped, except that bill/line status still moves forward
--      (a payment or a kitchen send made offline is never lost).
--      A newer edit made without seeing the server version keeps the server's discount_total and
--      status unless it changed them itself, and never moves a status back (owner, option A).
--   2. Every overwritten edit is recorded in sync_conflicts for the owner to review. Nothing is
--      skipped silently.
--   3. Tablet clocks: each sync reports the tablet time; the offset to server time is kept in
--      device_clocks and copied into each conflict, so the review screen can warn about a bad clock.
--   4. audit_log.detail: structured detail for "use the replaced value" and "discard a refused change".

-- ---------- 1. Edit metadata sent by the tablet ----------
-- updated_at       tablet time of the edit (no longer overwritten with server time)
-- updated_by       forced to auth.uid() by the server
-- updated_device_id  tablet that made the edit
-- base_updated_at  updated_at of the version the tablet saw before this edit
-- changed_cols     columns this edit changed compared with that version
alter table orders
  add column updated_by uuid,
  add column updated_device_id uuid,
  add column base_updated_at timestamptz,
  add column changed_cols text[] not null default '{}';
alter table order_lines
  add column updated_by uuid,
  add column updated_device_id uuid,
  add column base_updated_at timestamptz,
  add column changed_cols text[] not null default '{}';

alter table audit_log add column detail jsonb;

-- ---------- 2. Tablet clocks ----------
create table device_clocks (
  device_id uuid primary key references devices(id),
  store_id uuid not null references stores(id),
  skew_ms bigint not null,               -- tablet time minus server time at the last sync
  checked_at timestamptz not null default now()
);
alter table device_clocks enable row level security;
-- No policy: only the functions below read or write it
revoke all on device_clocks from authenticated, anon;

create or replace function report_device_clock(p_device_id uuid, p_client_now timestamptz)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare s uuid := current_store_id();
begin
  if s is null or not exists (select 1 from devices where id = p_device_id and store_id = s) then
    raise exception 'unknown device' using errcode = '42501';
  end if;
  insert into device_clocks (device_id, store_id, skew_ms, checked_at)
  values (p_device_id, s, round(extract(epoch from (p_client_now - now())) * 1000), now())
  on conflict (device_id) do update set skew_ms = excluded.skew_ms, checked_at = excluded.checked_at;
  return now();
end $$;

-- ---------- 3. Conflict log ----------
create table sync_conflicts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  table_name text not null check (table_name in ('orders', 'order_lines')),
  row_id uuid not null,
  order_id uuid not null,                -- the bill (for a line: its order)
  column_name text not null,
  winner_value jsonb,                    -- the value in use
  loser_value jsonb,                     -- the value that was replaced
  winner_updated_at timestamptz,
  loser_updated_at timestamptz,
  winner_by uuid,
  loser_by uuid,
  winner_device_id uuid,
  loser_device_id uuid,
  winner_clock_skew_ms bigint,           -- null when that tablet never reported its clock
  loser_clock_skew_ms bigint,
  detected_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'reviewed', 'reverted')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  synced_at timestamptz not null default now(),
  -- The same overwrite reported twice (a resent row, or two tablets) is one event
  unique (table_name, row_id, column_name, winner_updated_at, loser_updated_at)
);
create index sync_conflicts_synced_idx on sync_conflicts (store_id, synced_at);
create index sync_conflicts_open_idx on sync_conflicts (store_id, status);
create trigger trg_sync_conflicts_synced before insert or update on sync_conflicts
  for each row execute function set_synced_at();
create trigger trg_sync_conflicts_updated before update on sync_conflicts
  for each row execute function set_updated_at();

alter table sync_conflicts enable row level security;
-- Owner only: read, and mark as reviewed. Rows are written by the trigger below, never deleted.
create policy sync_conflicts_sel on sync_conflicts for select to authenticated
  using (store_id = current_store_id() and current_user_role() = 'owner');
create policy sync_conflicts_upd on sync_conflicts for update to authenticated
  using (store_id = current_store_id() and current_user_role() = 'owner')
  with check (store_id = current_store_id() and current_user_role() = 'owner');
revoke all on sync_conflicts from authenticated, anon;
grant select on sync_conflicts to authenticated;
-- reviewed_by may be sent (the tablet shows it before the next pull) but is overwritten below
grant update (status, reviewed_at, reviewed_by) on sync_conflicts to authenticated;

-- The reviewer is whoever sends the change; "open" again (undo) clears the review
create or replace function sync_conflicts_review() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status = 'open' then
    new.reviewed_by := null;
    new.reviewed_at := null;
  else
    new.reviewed_by := coalesce(auth.uid(), new.reviewed_by);
    -- Tablet time of the review (it may be made offline), never in the future
    new.reviewed_at := least(coalesce(new.reviewed_at, now()), now());
  end if;
  return new;
end $$;
create trigger trg_sync_conflicts_review before update on sync_conflicts
  for each row execute function sync_conflicts_review();

-- ---------- 4. Last write wins by tablet time ----------
-- Status order: an edit that arrives late may still move the status forward
create or replace function status_rank(t text, s text) returns int
language sql immutable as $$
  select case
    when t = 'orders' then case s when 'open' then 0 else 1 end
    else case s when 'new' then 0 when 'sent' then 1 when 'preparing' then 2
                when 'ready' then 3 when 'served' then 4 else 5 end   -- voided is final
  end
$$;

create or replace function lww_client_time() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  o jsonb;
  n jsonb;
  stale boolean;
  concurrent boolean;
  advance boolean;
  keep jsonb := '{}';
  winner jsonb;           -- the row as it will be stored (or stays, when skipped)
  loser jsonb;
  lost text[];
  c text;
  bill uuid;
begin
  -- Trust the tablet's edit time, but never more than 2 minutes ahead of the server
  new.updated_at := least(coalesce(new.updated_at, now()), now() + interval '2 minutes');
  if auth.uid() is not null then new.updated_by := auth.uid(); end if;
  if tg_op = 'INSERT' then return new; end if;

  -- A row never moves to another store. Checked first: a skipped write (return null below)
  -- never reaches the RLS WITH CHECK, and the log row must not land in another store.
  if new.store_id is distinct from old.store_id then
    raise exception 'store_id cannot change' using errcode = '42501';
  end if;

  o := to_jsonb(old);
  n := to_jsonb(new);
  -- An older edit arrived after a newer one
  stale := new.updated_at < old.updated_at;
  -- A newer edit made without seeing the version on the server (another tablet changed it since)
  concurrent := not stale
    and new.base_updated_at is not null
    and old.updated_at > new.base_updated_at
    and old.updated_device_id is distinct from new.updated_device_id;
  if not stale and not concurrent then return new; end if;

  advance := status_rank(tg_table_name, n ->> 'status') > status_rank(tg_table_name, o ->> 'status');
  bill := coalesce((n ->> 'order_id')::uuid, (n ->> 'id')::uuid);

  if stale then
    -- The newer row stays; a late forward status move (payment, kitchen send) is still applied.
    -- The guard triggers that run next check who may make that move.
    if advance then
      new := jsonb_populate_record(old, jsonb_build_object(
        'status', n -> 'status', 'closed_at', n -> 'closed_at', 'sent_at', n -> 'sent_at'));
      winner := to_jsonb(new);
    else
      winner := o;
    end if;
    loser := n;
  else
    -- The newer edit wins, except for guarded columns it did not change (owner decision
    -- 29 Nov 2026, option A): those keep the server value, so a server renaming a bill does not
    -- undo a cashier's discount, and a status never moves back (e.g. kitchen "ready" -> "sent").
    if tg_table_name = 'orders' and not ('discount_total' = any(new.changed_cols)) then
      keep := keep || jsonb_build_object('discount_total', o -> 'discount_total');
    end if;
    if not ('status' = any(new.changed_cols))
       or status_rank(tg_table_name, n ->> 'status') < status_rank(tg_table_name, o ->> 'status') then
      -- closed_at / sent_at belong to the status; a key the table does not have is ignored
      keep := keep || jsonb_build_object(
        'status', o -> 'status', 'closed_at', o -> 'closed_at', 'sent_at', o -> 'sent_at');
    end if;
    if keep <> '{}' then new := jsonb_populate_record(new, keep); end if;
    winner := to_jsonb(new);
    loser := o;
  end if;

  -- What the losing side changed and is not in the stored row is what gets lost
  select coalesce(array_agg(x), '{}') into lost
  from jsonb_array_elements_text(coalesce(loser -> 'changed_cols', '[]')) as x
  where x <> all (array['updated_at', 'updated_by', 'updated_device_id', 'base_updated_at',
                        'changed_cols', 'synced_at', 'created_at',
                        -- set together with status; the status itself is what is logged
                        'closed_at', 'sent_at'])
    and (winner -> x) is distinct from (loser -> x)
    -- An older status left behind by a newer one is not a competing choice
    and not (x = 'status' and status_rank(tg_table_name, loser ->> 'status')
                              < status_rank(tg_table_name, winner ->> 'status'));

  foreach c in array lost loop
    insert into sync_conflicts (
      store_id, table_name, row_id, order_id, column_name, winner_value, loser_value,
      winner_updated_at, loser_updated_at, winner_by, loser_by, winner_device_id, loser_device_id,
      winner_clock_skew_ms, loser_clock_skew_ms)
    values (
      old.store_id, tg_table_name, old.id, bill, c, winner -> c, loser -> c,
      (winner ->> 'updated_at')::timestamptz, (loser ->> 'updated_at')::timestamptz,
      (winner ->> 'updated_by')::uuid, (loser ->> 'updated_by')::uuid,
      (winner ->> 'updated_device_id')::uuid, (loser ->> 'updated_device_id')::uuid,
      (select skew_ms from device_clocks where device_id = (winner ->> 'updated_device_id')::uuid),
      (select skew_ms from device_clocks where device_id = (loser ->> 'updated_device_id')::uuid))
    on conflict (table_name, row_id, column_name, winner_updated_at, loser_updated_at) do nothing;
  end loop;

  if stale and not advance then
    -- Skip: the newer row stays and the push still counts as sent. The tablet that sent it
    -- gets the server row on its next pull (pull.ts does not move past rows it held back).
    return null;
  end if;
  return new;
end $$;

-- Replace the server-time triggers from 0001 on these two tables only.
-- BEFORE triggers fire in name order: "a_lww" runs before *_guard and *_synced,
-- so a skipped write never reaches the guards.
drop trigger trg_orders_updated on orders;
drop trigger trg_order_lines_updated on order_lines;
create trigger trg_orders_a_lww before insert or update on orders
  for each row execute function lww_client_time();
create trigger trg_order_lines_a_lww before insert or update on order_lines
  for each row execute function lww_client_time();

-- ---------- 5. Function privileges ----------
revoke execute on function report_device_clock(uuid, timestamptz), lww_client_time(),
  sync_conflicts_review(), status_rank(text, text) from public, anon;
grant execute on function report_device_clock(uuid, timestamptz) to authenticated;
