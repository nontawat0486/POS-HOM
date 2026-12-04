-- Rollback for supabase/migrations/0012_stock_ops.sql. NOT a migration: run by hand in
-- the Supabase SQL editor only if 0012 must be undone, then remove 0012 from migration history
-- (supabase migration repair --status reverted 0012). Run it FIRST, before 0011_kds_stations.down.sql.

begin;

drop trigger if exists trg_stock_movements_avg_cost on stock_movements;
drop function if exists update_avg_cost_on_purchase();

alter table stock_movements
  drop constraint if exists stock_movements_unit_cost_chk;

alter table stores
  drop constraint if exists stores_expiry_alert_days_chk,
  drop column if exists expiry_alert_days;

commit;
