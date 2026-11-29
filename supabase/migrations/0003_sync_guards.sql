-- Step 1 hardening before the app is built:
--   1. synced_at: server-side pull cursor (client clocks and offline inserts cannot be trusted)
--   2. deleted_at: soft delete so removals reach other devices; hard delete is revoked
--   3. guards: order status is forward-only, pay/cancel/discount/void need owner or cashier
--   4. stock_movements: qty sign must match the movement type
--   5. function privileges: EXECUTE was still granted through PUBLIC

-- ---------- 1. synced_at ----------
create or replace function set_synced_at() returns trigger
language plpgsql set search_path = public as
$$ begin new.synced_at = now(); return new; end $$;

do $$
declare t text;
begin
  foreach t in array array[
    'stores','profiles','devices','categories','stock_items','menu_items','item_variants',
    'modifier_groups','modifiers','item_modifier_groups','promotions','recipes','modifier_effects',
    'suppliers','purchases','purchase_lines','stocktakes','stocktake_lines','stock_movements',
    'dining_tables','cash_shifts','orders','order_lines','order_line_modifiers','payments',
    'print_jobs','audit_log'
  ] loop
    execute format('alter table %I add column synced_at timestamptz not null default now()', t);
    execute format('create trigger trg_%1$s_synced before insert or update on %1$I
                    for each row execute function set_synced_at()', t);
    if t <> 'stores' then
      execute format('create index %I on %I (store_id, synced_at)', t || '_synced_idx', t);
    end if;
  end loop;
end $$;

-- profiles uses column-level grants (pin_hash stays hidden), so the new column needs its own grant
grant select (synced_at) on profiles to authenticated;

-- ---------- 2. Soft delete ----------
do $$
declare t text;
begin
  foreach t in array array[
    'devices','categories','stock_items','menu_items','item_variants',
    'modifier_groups','modifiers','item_modifier_groups','promotions','recipes','modifier_effects',
    'suppliers','purchases','purchase_lines','stocktakes','stocktake_lines',
    'dining_tables','cash_shifts','orders','order_lines','order_line_modifiers','print_jobs'
  ] loop
    execute format('alter table %I add column deleted_at timestamptz', t);
  end loop;
end $$;

-- Clients never hard delete: a missing row is invisible to the pull cursor.
-- TRUNCATE is not covered by RLS, so it is revoked as well.
revoke delete, truncate on all tables in schema public from authenticated;
alter default privileges in schema public revoke delete, truncate on tables from authenticated;

-- ---------- 3. Guards ----------
-- True for owner/cashier, and for server-side contexts without a JWT (migrations, SQL editor)
create or replace function is_manager() returns boolean
language sql stable set search_path = public as
$$ select auth.uid() is null or coalesce(current_user_role() in ('owner', 'cashier'), false) $$;

create or replace function orders_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    -- An upsert fires BEFORE INSERT even when it ends as an update; the UPDATE branch handles that case
    if exists (select 1 from orders where id = new.id) then return new; end if;
    if not is_manager() and (new.status <> 'open' or new.discount_total <> 0) then
      raise exception 'only owner/cashier can discount or close a bill' using errcode = '42501';
    end if;
    return new;
  end if;

  if old.status <> 'open' and new.status <> old.status then
    raise exception 'bill % is already %', old.bill_no, old.status;
  end if;
  if not is_manager() then
    if new.status <> old.status then
      raise exception 'only owner/cashier can pay or cancel a bill' using errcode = '42501';
    end if;
    if new.discount_total is distinct from old.discount_total then
      raise exception 'only owner/cashier can change a discount' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

create trigger trg_orders_guard before insert or update on orders
  for each row execute function orders_guard();

create or replace function order_lines_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if exists (select 1 from order_lines where id = new.id) then return new; end if;
    if new.status = 'voided' and not is_manager() then
      raise exception 'only owner/cashier can void a line' using errcode = '42501';
    end if;
    return new;
  end if;

  if old.status = 'voided' and new.status <> 'voided' then
    raise exception 'line % is already voided', old.id;
  end if;
  -- Stock is cut when a line leaves "new"; going back would allow a second cut or a free void
  if old.status <> 'new' and new.status = 'new' then
    raise exception 'line % was already sent to the kitchen', old.id;
  end if;
  -- Anyone may drop a line that was never sent; after that a void needs owner/cashier
  if new.status = 'voided' and old.status not in ('new', 'voided') and not is_manager() then
    raise exception 'only owner/cashier can void a sent line' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger trg_order_lines_guard before insert or update on order_lines
  for each row execute function order_lines_guard();

-- ---------- 4. stock_movements sign ----------
alter table stock_movements
  add constraint stock_movements_qty_sign check (
    qty <> 0
    and (type not in ('purchase', 'sale_return') or qty > 0)
    and (type not in ('sale', 'waste') or qty < 0)
  ),
  add constraint stock_movements_sale_ref check (
    type not in ('sale', 'sale_return') or (ref_table = 'order_lines' and ref_id is not null)
  );

-- ---------- 5. Function privileges ----------
alter function set_updated_at() set search_path = public;

revoke execute on all functions in schema public from public, anon;
alter default privileges in schema public revoke execute on functions from public, anon;
grant execute on function current_store_id(), current_user_role(), is_manager(),
                          bootstrap_store(text, text) to authenticated;
