-- 0006: closed bills are locked; a paid bill is undone only by a void (owner decisions 29 Nov 2026,
-- rules in docs/BILL_LIFECYCLE.md, which this file follows cell by cell)
--   1. A bill that is not open (paid / cancelled / voided) cannot be changed in any column, and
--      neither can its order_lines, order_line_modifiers or payments (rule ก1, ก6: no exception
--      for the kitchen). A late or concurrent edit from a tablet that still saw the bill open is
--      refused (not skipped), so it shows in "ส่งไม่ผ่าน" on that tablet.
--      Message prefix "bill_locked:" (errcode 55000, not 42501). Resending the stored row
--      unchanged is accepted and does nothing.
--   2. On an open bill (Q1-Q3):
--      - orders and order_lines are never deleted (deleted_at), "bill_no_delete:" / "line_no_delete:"
--      - a bill that has taken a payment cannot be cancelled, "cancel_has_payment:"
--      - a line that left "new" only moves its status forward (with sent_at), "line_locked:";
--        its options cannot change either. Change it by voiding it and adding a new line.
--   3. The only change to a paid bill is a void, made by the void_bill command (0007) in one
--      transaction: status paid -> voided, one refund per payment, the copy in voided_bills and
--      audit_log. Rows sent by a tablet cannot do any of these steps (in_command() below).
--   4. A payment row is taken only on an open bill (Reviewer r3-1). The bill row is read FOR SHARE
--      by every check here, so a concurrent close waits for it (Reviewer r3-4).
--   5. Stock is not returned on a void (the food was made, CLAUDE.md rule 5).
-- Rollback: docs/rollback/0006_closed_bill_lock_void.down.sql (after the 0007 rollback, before 0005).

-- ---------- 1. Status and payments ----------
-- New enum values cannot be used in this transaction, so 'voided' is only compared as text
-- inside plpgsql bodies below (they are checked when they run, not when they are created).
alter type order_status add value if not exists 'voided';

alter table payments
  add column kind text not null default 'payment',
  add column refund_of uuid references payments(id);
alter table payments drop constraint payments_amount_check;
alter table payments
  add constraint payments_kind_check check (kind in ('payment', 'refund')),
  add constraint payments_amount_sign check (
    (kind = 'payment' and amount > 0 and refund_of is null)
    or (kind = 'refund' and amount < 0 and refund_of is not null)),
  -- A payment is refunded at most once
  add constraint payments_refund_once unique (refund_of);

-- Voided is after paid/cancelled, so a void is still a forward move for lww_client_time()
create or replace function status_rank(t text, s text) returns int
language sql immutable as $$
  select case
    when t = 'orders' then case s when 'open' then 0 when 'voided' then 2 else 1 end
    else case s when 'new' then 0 when 'sent' then 1 when 'preparing' then 2
                when 'ready' then 3 when 'served' then 4 else 5 end   -- voided is final
  end
$$;

-- True only inside the named command run by run_command() (0007). run_command() is security
-- definer, so its statements run as the function owner; a tablet always runs as authenticated
-- or anon and cannot make this true, even by setting pos.command itself.
create or replace function in_command(p_type text) returns boolean
language sql stable as $$
  select coalesce(current_setting('pos.command', true), '') = p_type
     and current_user not in ('authenticated', 'anon')
$$;

-- ---------- 2. Lock on closed bills ----------
-- Data columns that differ between two versions of a row (edit metadata left out)
create or replace function row_data_diff(o jsonb, n jsonb) returns text[]
language sql immutable as $$
  select coalesce(array_agg(k order by k), '{}')
  from jsonb_object_keys(n) as k
  where k <> all (array['updated_at', 'updated_by', 'updated_device_id', 'base_updated_at',
                        'changed_cols', 'synced_at', 'created_at'])
    and (o -> k) is distinct from (n -> k)
$$;

create or replace function orders_lock() returns trigger
language plpgsql set search_path = public as $$
declare d text[];
begin
  if tg_op = 'INSERT' then
    -- An upsert fires BEFORE INSERT even when it ends as an update; the UPDATE branch handles that
    if exists (select 1 from orders where id = new.id) then return new; end if;
    -- Every role: a bill starts open; paying, cancelling and voiding come after (ก9, Reviewer r4-2)
    if new.status::text = 'voided' then
      raise exception 'void_needs_paid: a new bill cannot start voided' using errcode = '55000';
    end if;
    if new.status::text <> 'open' then
      raise exception 'bill_must_start_open: a new bill starts open, not %', new.status using errcode = '55000';
    end if;
    if new.deleted_at is not null then
      raise exception 'bill_no_delete: a bill is never deleted, cancel it instead' using errcode = '55000';
    end if;
    return new;
  end if;

  if old.status::text = 'open' then
    if new.status::text = 'voided' then
      raise exception 'void_needs_paid: bill % is open, only a paid bill can be voided', old.bill_no
        using errcode = '55000';
    end if;
    -- Q2: the bill number must stay in the reports
    if new.deleted_at is distinct from old.deleted_at then
      raise exception 'bill_no_delete: bill % is never deleted, cancel it instead', old.bill_no
        using errcode = '55000';
    end if;
    -- Q1: money was taken, so only a void can undo it (after the bill is paid)
    if new.status::text = 'cancelled' and exists (
         select 1 from payments p where p.order_id = old.id and p.kind = 'payment') then
      raise exception 'cancel_has_payment: bill % has taken a payment and cannot be cancelled', old.bill_no
        using errcode = '55000';
    end if;
    return new;
  end if;

  d := row_data_diff(to_jsonb(old), to_jsonb(new));
  -- The stored row sent again (a resend after a lost reply): nothing to do
  if d = '{}' then return null; end if;

  -- Step 7 of the void_bill command; the command has checked the role and the reason
  if old.status::text = 'paid' and new.status::text = 'voided' and d = array['status']
     and in_command('void_bill') then
    return new;
  end if;

  raise exception 'bill_locked: bill % is % and cannot be changed (%)',
    old.bill_no, old.status, array_to_string(d, ', ') using errcode = '55000';
end $$;

create or replace function order_lines_lock() returns trigger
language plpgsql set search_path = public as $$
declare
  st text; bno text;          -- the bill the line is (or will be) on
  st_old text; bno_old text;  -- the bill it was on, when an update moves it
  d text[];
begin
  -- FOR SHARE: a concurrent close of the bill waits for this row, or this waits for it
  select o.status::text, o.bill_no into st, bno from orders o where o.id = new.order_id for share;

  if tg_op = 'INSERT' then
    if exists (select 1 from order_lines where id = new.id) then return new; end if;
    if coalesce(st, 'open') <> 'open' then
      raise exception 'bill_locked: bill % is % and cannot be changed (new line)', bno, st
        using errcode = '55000';
    end if;
    if new.deleted_at is not null then
      raise exception 'line_no_delete: a line is never deleted, void it instead' using errcode = '55000';
    end if;
    return new;
  end if;

  if new.order_id is distinct from old.order_id then
    select o.status::text, o.bill_no into st_old, bno_old from orders o where o.id = old.order_id for share;
  else
    st_old := st; bno_old := bno;
  end if;
  d := row_data_diff(to_jsonb(old), to_jsonb(new));

  if coalesce(st, 'open') = 'open' and coalesce(st_old, 'open') = 'open' then
    if d = '{}' then return new; end if;
    -- Q2
    if new.deleted_at is distinct from old.deleted_at then
      raise exception 'line_no_delete: a line is never deleted, void it instead' using errcode = '55000';
    end if;
    -- Q3: once sent, the kitchen works from it and its stock is cut, so only the status moves on.
    -- The same or a lower status from another tablet (e.g. a second "send") is refused too, so
    -- its stock cut, queued after it in the same batch, is held back with it.
    if old.status::text <> 'new' and not (
         d <@ array['status', 'sent_at']
         and status_rank('order_lines', new.status::text) > status_rank('order_lines', old.status::text)) then
      raise exception 'line_locked: line on bill % is % and only its status can move forward (%)',
        bno, old.status, array_to_string(d, ', ') using errcode = '55000';
    end if;
    return new;
  end if;

  if d = '{}' then return null; end if;
  if coalesce(st_old, 'open') <> 'open' then st := st_old; bno := bno_old; end if;
  raise exception 'bill_locked: bill % is % and cannot be changed (line: %)',
    bno, st, array_to_string(d, ', ') using errcode = '55000';
end $$;

create or replace function order_line_modifiers_lock() returns trigger
language plpgsql set search_path = public as $$
declare
  st text; bno text; ls text;
  st_old text; bno_old text; ls_old text;
  d text[];
begin
  select o.status::text, o.bill_no, l.status::text into st, bno, ls
  from order_lines l join orders o on o.id = l.order_id where l.id = new.order_line_id
  for share of o;

  if tg_op = 'INSERT' then
    if exists (select 1 from order_line_modifiers where id = new.id) then return new; end if;
    if coalesce(st, 'open') <> 'open' then
      raise exception 'bill_locked: bill % is % and cannot be changed (new option)', bno, st
        using errcode = '55000';
    end if;
    if coalesce(ls, 'new') <> 'new' then
      raise exception 'line_locked: line on bill % is % and its options cannot change (new option)', bno, ls
        using errcode = '55000';
    end if;
    return new;
  end if;

  if new.order_line_id is distinct from old.order_line_id then
    select o.status::text, o.bill_no, l.status::text into st_old, bno_old, ls_old
    from order_lines l join orders o on o.id = l.order_id where l.id = old.order_line_id
    for share of o;
  else
    st_old := st; bno_old := bno; ls_old := ls;
  end if;
  d := row_data_diff(to_jsonb(old), to_jsonb(new));
  if d = '{}' then return null; end if;

  if coalesce(st, 'open') = 'open' and coalesce(st_old, 'open') = 'open' then
    if coalesce(ls, 'new') <> 'new' or coalesce(ls_old, 'new') <> 'new' then
      raise exception 'line_locked: line on bill % is % and its options cannot change (option: %)',
        bno, case when coalesce(ls, 'new') <> 'new' then ls else ls_old end, array_to_string(d, ', ')
        using errcode = '55000';
    end if;
    return new;
  end if;

  if coalesce(st_old, 'open') <> 'open' then st := st_old; bno := bno_old; end if;
  raise exception 'bill_locked: bill % is % and cannot be changed (option: %)',
    bno, st, array_to_string(d, ', ') using errcode = '55000';
end $$;

-- BEFORE triggers fire in name order: "0_lock" runs before "a_lww" (0005), the guards and
-- synced_at, so a locked bill is refused before a late edit could be skipped or merged
create trigger trg_orders_0_lock before insert or update on orders
  for each row execute function orders_lock();
create trigger trg_order_lines_0_lock before insert or update on order_lines
  for each row execute function order_lines_lock();
create trigger trg_order_line_modifiers_0_lock before insert or update on order_line_modifiers
  for each row execute function order_line_modifiers_lock();

-- The 0003 guard refused every status change of a closed bill; it now lets paid -> voided through
-- (orders_lock above lets it through only inside the void_bill command)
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

  if old.status <> 'open' and new.status <> old.status
     and not (old.status::text = 'paid' and new.status::text = 'voided') then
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

-- ---------- 3. Payments and refunds ----------
create or replace function payments_check() returns trigger
language plpgsql set search_path = public as $$
declare
  st text; bno text;
  p payments%rowtype;
begin
  -- A resend of a row already stored (insert ... on conflict do nothing)
  if exists (select 1 from payments where id = new.id) then return new; end if;
  select o.status::text, o.bill_no into st, bno from orders o where o.id = new.order_id for share;

  if new.kind = 'payment' then
    -- A missing bill is left to the foreign key
    if st is not null and st <> 'open' then
      raise exception 'bill_locked: bill % is % and cannot take a payment', bno, st using errcode = '55000';
    end if;
    return new;
  end if;

  -- Refund: step 8 of the void_bill command only, the full amount of one payment of the bill
  if not in_command('void_bill') then
    raise exception 'refund_needs_void: a refund is made only by the void_bill command' using errcode = '55000';
  end if;
  if st is distinct from 'voided' then
    raise exception 'refund_needs_void: bill % must be voided before a refund', bno using errcode = '55000';
  end if;
  select * into p from payments where id = new.refund_of;
  if not found or p.kind <> 'payment' or p.order_id <> new.order_id or p.store_id <> new.store_id then
    raise exception 'refund_of must be a payment of the same bill' using errcode = '55000';
  end if;
  if new.amount <> -p.amount then
    raise exception 'a refund returns the whole payment (% baht)', p.amount using errcode = '55000';
  end if;
  new.confirmed_by := coalesce(auth.uid(), new.confirmed_by);
  return new;
end $$;

create trigger trg_payments_check before insert on payments
  for each row execute function payments_check();

-- ---------- 4. voided_bills ----------
create table voided_bills (                -- append-only, written by the void_bill command only
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id),
  order_id uuid not null references orders(id),
  bill_no text not null,
  reason text not null check (btrim(reason) <> ''),
  voided_by uuid references auth.users(id),
  voided_at timestamptz not null default now(),
  device_id uuid references devices(id),
  paid_total numeric(10,2) not null default 0,     -- sum of the payments taken
  refund_total numeric(10,2) not null default 0,   -- sum of the refunds (negative)
  -- {order, lines, modifiers, payments, reason, voided_by, voided_at}, built by the server
  snapshot jsonb not null default '{}',
  created_at timestamptz not null default now(),
  synced_at timestamptz not null default now(),
  constraint voided_bills_once unique (order_id)
);
create index voided_bills_synced_idx on voided_bills (store_id, synced_at);
create trigger trg_voided_bills_synced before insert or update on voided_bills
  for each row execute function set_synced_at();

-- Step 9 of the void_bill command: the copy is built from the server's own rows
create or replace function voided_bills_fill() returns trigger
language plpgsql set search_path = public as $$
declare o orders%rowtype;
begin
  if not in_command('void_bill') then
    raise exception 'void_copy_needs_command: the copy is made only by the void_bill command' using errcode = '55000';
  end if;
  select * into o from orders where id = new.order_id;
  if not found or o.store_id <> new.store_id or o.status::text <> 'voided' then
    raise exception 'void_copy_needs_voided_bill: the bill must be voided first' using errcode = '55000';
  end if;
  if exists (
    select 1 from payments p
    where p.order_id = o.id and p.kind = 'payment'
      and not exists (select 1 from payments r where r.refund_of = p.id)) then
    raise exception 'void_refund_missing: every payment of bill % must be refunded first', o.bill_no
      using errcode = '55000';
  end if;

  new.bill_no := o.bill_no;
  new.voided_by := coalesce(auth.uid(), new.voided_by);
  -- Tablet time of the void (it may be made offline), never in the future
  new.voided_at := least(coalesce(new.voided_at, now()), now());
  select coalesce(sum(amount) filter (where kind = 'payment'), 0),
         coalesce(sum(amount) filter (where kind = 'refund'), 0)
    into new.paid_total, new.refund_total
  from payments where order_id = o.id;
  new.snapshot := jsonb_build_object(
    'order', to_jsonb(o),
    'lines', coalesce((select jsonb_agg(to_jsonb(l) order by l.created_at, l.id)
                       from order_lines l where l.order_id = o.id), '[]'),
    'modifiers', coalesce((select jsonb_agg(to_jsonb(m) order by m.created_at, m.id)
                           from order_line_modifiers m join order_lines l on l.id = m.order_line_id
                           where l.order_id = o.id), '[]'),
    'payments', coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at, p.id)
                          from payments p where p.order_id = o.id), '[]'),
    'reason', new.reason,
    'voided_by', new.voided_by,
    'voided_at', new.voided_at);
  return new;
end $$;
create trigger trg_voided_bills_fill before insert on voided_bills
  for each row execute function voided_bills_fill();

alter table voided_bills enable row level security;
create policy voided_bills_sel on voided_bills for select to authenticated
  using (store_id = current_store_id() and current_user_role() in ('owner', 'cashier'));
-- No insert policy: tablets read the copy only
revoke all on voided_bills from authenticated, anon;
grant select on voided_bills to authenticated;

-- ---------- 5. Function privileges ----------
revoke execute on function row_data_diff(jsonb, jsonb), orders_lock(), order_lines_lock(),
  order_line_modifiers_lock(), payments_check(), voided_bills_fill(), in_command(text) from public, anon;
-- The lock triggers run as the signed-in user and call these pure helpers
grant execute on function row_data_diff(jsonb, jsonb), status_rank(text, text), in_command(text) to authenticated;
