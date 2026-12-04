-- 0012: Step 6 stock operations — expiry alert threshold on stores, purchase cost guard,
-- and server-side weighted-average cost trigger on stock_movements.
-- Rollback: docs/rollback/0012_stock_ops.down.sql (run BEFORE 0011_kds_stations.down.sql).

-- ---------- 1. Store expiry alert window (days) ----------
-- Existing RLS on stores remains intact: all store staff can read, only owner can update.
alter table stores
  add column expiry_alert_days int not null default 7
    constraint stores_expiry_alert_days_chk check (expiry_alert_days between 1 and 90);

-- ---------- 2. Non-negative unit_cost guard on stock_movements ----------
-- Sign constraints already exist in 0003_sync_guards.sql (stock_movements_qty_sign):
--   qty <> 0, purchase/sale_return > 0, sale/waste < 0, adjust/stocktake <> 0.
alter table stock_movements
  add constraint stock_movements_unit_cost_chk check (unit_cost is null or unit_cost >= 0);

-- ---------- 3. Weighted-average avg_cost update on purchase ----------
-- Runs as SECURITY DEFINER so both owner and cashier purchases update stock_items.avg_cost
-- atomically on the server without loosening stock_items RLS (owner-only).
create or replace function update_avg_cost_on_purchase() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_prev_qty numeric;
  v_old_avg numeric(12,4);
  v_new_avg numeric(12,4);
begin
  if new.type <> 'purchase' or new.unit_cost is null or new.qty <= 0 then
    return new;
  end if;

  select avg_cost
    into v_old_avg
  from stock_items
  where id = new.stock_item_id
    and store_id = new.store_id
  for update;

  if not found then
    return new;
  end if;

  -- stock_movements is append-only (no deleted_at column); exclude the row just inserted
  select coalesce(sum(qty), 0)
    into v_prev_qty
  from stock_movements
  where store_id = new.store_id
    and stock_item_id = new.stock_item_id
    and id <> new.id;

  if v_prev_qty <= 0 then
    v_new_avg := round(new.unit_cost, 4);
  else
    v_new_avg := round(((v_prev_qty * v_old_avg) + (new.qty * new.unit_cost)) / (v_prev_qty + new.qty), 4);
  end if;

  update stock_items
  set avg_cost = v_new_avg,
      updated_at = now()
  where id = new.stock_item_id
    and store_id = new.store_id;

  return new;
end $$;

revoke all on function update_avg_cost_on_purchase() from public, anon, authenticated;

create trigger trg_stock_movements_avg_cost
  after insert on stock_movements
  for each row
  when (new.type = 'purchase' and new.unit_cost is not null and new.qty > 0)
  execute function update_avg_cost_on_purchase();
