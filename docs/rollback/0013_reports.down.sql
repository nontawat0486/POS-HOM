-- Rollback for supabase/migrations/0013_reports.sql. NOT a migration: run by hand in
-- the Supabase SQL editor only if 0013 must be undone, then remove 0013 from migration history
-- (supabase migration repair --status reverted 0013). Run it FIRST, before 0012_stock_ops.down.sql.

begin;

drop function if exists report_staff_audit(date, date);
drop function if exists report_stock_valuation(date, date);
drop function if exists report_menu_profit(date, date);
drop function if exists report_shift_summary(date, date);
drop function if exists report_promptpay_ledger(date, date);
drop function if exists report_sales_summary(date, date);

commit;
