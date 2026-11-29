-- Rollback for supabase/migrations/0006_closed_bill_lock_void.sql. NOT a migration: run by hand in
-- the Supabase SQL editor only if 0006 must be undone, then remove 0006 from the migration history
-- (supabase migration repair --status reverted 0006).
-- Order: 0007_commands.down.sql first, then this file, then 0005_client_lww.down.sql.
-- It refuses to run while 0007 is still in place, or while a voided bill or a refund exists: those
-- rows have no meaning without 0006 (a negative payment would break the old amount > 0 check).
-- Export voided_bills and the refunds and decide with the owner what to do with them first.
-- After running: roll the app back to a version without voided_bills first, or its pulls fail.
-- The enum value order_status 'voided' stays (Postgres cannot drop an enum value). The check
-- orders_no_voided added at the end keeps any row from using it (Reviewer r3-5).

begin;

do $$
begin
  if to_regclass('public.commands') is not null then
    raise exception 'run docs/rollback/0007_commands.down.sql first';
  end if;
  if exists (select 1 from orders where status::text = 'voided')
     or exists (select 1 from payments where kind = 'refund') then
    raise exception 'voided bills or refunds exist: export and resolve them before this rollback';
  end if;
end $$;

-- 1. Lock and payment triggers
drop trigger if exists trg_orders_0_lock on orders;
drop trigger if exists trg_order_lines_0_lock on order_lines;
drop trigger if exists trg_order_line_modifiers_0_lock on order_line_modifiers;
drop trigger if exists trg_payments_check on payments;
drop function if exists orders_lock();
drop function if exists order_lines_lock();
drop function if exists order_line_modifiers_lock();
drop function if exists payments_check();
drop function if exists row_data_diff(jsonb, jsonb);

-- 2. Void copies (policies and triggers go with the table)
drop table if exists voided_bills;
drop function if exists voided_bills_fill();
drop function if exists in_command(text);

-- 3. Guard and status order as before 0006
create or replace function orders_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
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

create or replace function status_rank(t text, s text) returns int
language sql immutable as $$
  select case
    when t = 'orders' then case s when 'open' then 0 else 1 end
    else case s when 'new' then 0 when 'sent' then 1 when 'preparing' then 2
                when 'ready' then 3 when 'served' then 4 else 5 end   -- voided is final
  end
$$;

-- 4. Payments columns and checks as in 0001
alter table payments
  drop constraint if exists payments_refund_once,
  drop constraint if exists payments_amount_sign,
  drop constraint if exists payments_kind_check,
  drop column if exists refund_of,
  drop column if exists kind;
alter table payments add constraint payments_amount_check check (amount > 0);

-- 5. The enum value 'voided' stays but no bill may use it
alter table orders drop constraint if exists orders_no_voided;
alter table orders add constraint orders_no_voided check (status::text <> 'voided');

commit;
