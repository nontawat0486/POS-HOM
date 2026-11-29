-- Rollback for supabase/migrations/0005_client_lww.sql. NOT a migration: run by hand in the
-- Supabase SQL editor only if 0005 must be undone, then remove 0005 from the migration history
-- (supabase migration repair --status reverted 0005).
-- If 0006 is applied, run 0006_closed_bill_lock_void.down.sql first.
-- Before running: export sync_conflicts if the owner still needs the log; this drops it.
-- After running: tablets on an app version built for 0005 still send updated_by,
-- updated_device_id, base_updated_at and changed_cols, and call report_device_clock. Roll the app
-- back first, or those pushes will be refused.

begin;

-- 1. Triggers: back to server time on every update (as created in 0001)
drop trigger if exists trg_orders_a_lww on orders;
drop trigger if exists trg_order_lines_a_lww on order_lines;
create trigger trg_orders_updated before update on orders
  for each row execute function set_updated_at();
create trigger trg_order_lines_updated before update on order_lines
  for each row execute function set_updated_at();

-- 2. Functions added by 0005
drop function if exists lww_client_time();
drop function if exists status_rank(text, text);
drop function if exists report_device_clock(uuid, timestamptz);

-- 3. Conflict log and tablet clocks (sync_conflicts triggers and policies go with the table)
drop table if exists sync_conflicts;
drop function if exists sync_conflicts_review();
drop table if exists device_clocks;

-- 4. Columns added by 0005
alter table orders
  drop column if exists updated_by,
  drop column if exists updated_device_id,
  drop column if exists base_updated_at,
  drop column if exists changed_cols;
alter table order_lines
  drop column if exists updated_by,
  drop column if exists updated_device_id,
  drop column if exists base_updated_at,
  drop column if exists changed_cols;
alter table audit_log drop column if exists detail;

commit;
