-- 0008: Step 4 order & payment commands (BILL_LIFECYCLE 5.5, Q1, Q4, Q6, Q8, Q9, Q12)
--   Extends run_command() from 0007_commands.sql with:
--   - pay_bill:     C/O only; locks open bill, recomputes total from active lines (ก8), verifies
--                   expected_total (Q8), inserts payment row(s) (Q9), closes bill as paid.
--   - cancel_bill:  C/O only; locks open unpaid bill, requires reason, voids active lines
--                   (returning stock for 'sent', logging waste in audit_log for 'preparing'+),
--                   marks bill cancelled, writes audit_log (Q1).
--   - void_line:    new -> any role without reason; sent+ -> C/O + non-empty reason (Q5/Q6);
--                   server inspects real line status: sent -> sale_return, preparing+ -> waste
--                   audit_log only, never a 'waste' stock movement (Q4, rule 5).
--   - set_discount: C/O only; locks open bill, requires reason when > 0 or changing, updates
--                   discount_total + recomputed total, writes audit_log (Q6, Q12).
-- Rollback: docs/rollback/0008_order_commands.down.sql (run BEFORE 0007_commands.down.sql).

-- ---------- 1. Allow Step 4 command types in commands table ----------
alter table commands drop constraint if exists commands_type_check;
alter table commands add constraint commands_type_check
  check (type in ('void_bill', 'pay_bill', 'cancel_bill', 'void_line', 'set_discount'));

-- ---------- 2. pay_bill (BILL_LIFECYCLE 5.5, ก8, Q8, Q9) ----------
create or replace function cmd_pay_bill(p_cmd jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  s uuid := current_store_id();
  me uuid := auth.uid();
  v_order_id uuid := (p_cmd ->> 'order_id')::uuid;
  v_at timestamptz := least(coalesce((p_cmd ->> 'created_at')::timestamptz, now()), now());
  v_dev uuid := (p_cmd ->> 'device_id')::uuid;
  v_payments jsonb := coalesce(p_cmd -> 'payments', '[]'::jsonb);
  v_expected_satang bigint;
  v_subtotal_satang bigint;
  v_discount_satang bigint;
  v_total_satang bigint;
  v_active_count int;
  v_existing_paid bigint;
  v_pay_sum_satang bigint := 0;
  v_pay_ids uuid[] := '{}';
  v_pay_id uuid;
  v_method text;
  v_amt_satang bigint;
  v_tendered numeric(10,2);
  v_pp_ref text;
  e jsonb;
  o orders%rowtype;
begin
  if not is_manager() then
    raise exception 'only owner/cashier can pay a bill' using errcode = '42501';
  end if;
  if v_order_id is null or (p_cmd ->> 'expected_total') is null then
    raise exception 'bad_command: order_id and expected_total are required' using errcode = '22023';
  end if;
  if jsonb_typeof(v_payments) <> 'array' then
    raise exception 'bad_command: payments must be an array' using errcode = '22023';
  end if;
  if v_dev is not null and not exists (select 1 from devices where id = v_dev and store_id = s) then
    raise exception 'unknown device' using errcode = '42501';
  end if;

  v_expected_satang := round((p_cmd ->> 'expected_total')::numeric * 100)::bigint;

  select * into o from orders where id = v_order_id and store_id = s for update;
  if not found then
    raise exception 'bill_not_found: bill % is not in this store', v_order_id using errcode = '55000';
  end if;
  if o.status::text = 'paid' then
    raise exception 'bill_already_paid: bill % is already paid', o.bill_no using errcode = '55000';
  end if;
  if o.status::text <> 'open' then
    raise exception 'bill_locked: bill % is % and cannot take a payment', o.bill_no, o.status using errcode = '55000';
  end if;

  select coalesce(sum(round(amount * 100)::bigint), 0) into v_existing_paid
  from payments where order_id = o.id;
  if v_existing_paid <> 0 then
    raise exception 'bill_already_paid: bill % already has payments', o.bill_no using errcode = '55000';
  end if;

  -- order_lines.unit_price already includes variant + modifier deltas (0001_schema.sql)
  select count(*), coalesce(sum(round(unit_price * 100)::bigint * qty), 0)
    into v_active_count, v_subtotal_satang
  from order_lines
  where order_id = o.id and status::text <> 'voided' and deleted_at is null;

  if v_active_count = 0 then
    raise exception 'pay_empty_bill: bill % has no active items', o.bill_no using errcode = '55000';
  end if;
  if exists (
    select 1 from order_lines
    where order_id = o.id and status::text = 'new' and deleted_at is null
  ) then
    raise exception 'unsent_lines: bill % still has unsent items', o.bill_no using errcode = '55000';
  end if;

  v_discount_satang := round(o.discount_total * 100)::bigint;
  v_total_satang := greatest(0, v_subtotal_satang - v_discount_satang);

  if v_total_satang <> v_expected_satang then
    raise exception 'total_mismatch: bill % total is % but expected %',
      o.bill_no, round(v_total_satang::numeric / 100, 2), round(v_expected_satang::numeric / 100, 2)
      using errcode = '55000';
  end if;

  if v_total_satang > 0 and jsonb_array_length(v_payments) = 0 then
    raise exception 'payment_required: payment amount is required' using errcode = '55000';
  end if;

  for e in select * from jsonb_array_elements(v_payments) loop
    v_pay_id := (e ->> 'id')::uuid;
    v_method := e ->> 'method';
    if v_pay_id is null or v_method not in ('cash', 'promptpay') or (e ->> 'amount') is null then
      raise exception 'bad_command: invalid payment entry' using errcode = '22023';
    end if;
    v_amt_satang := round((e ->> 'amount')::numeric * 100)::bigint;
    if v_amt_satang <= 0 then
      raise exception 'bad_command: payment amount must be positive' using errcode = '22023';
    end if;
    v_tendered := case when (e ->> 'tendered') is not null then (e ->> 'tendered')::numeric(10,2) else null end;
    if v_method = 'cash' and v_tendered is not null and round(v_tendered * 100)::bigint < v_amt_satang then
      raise exception 'payment_insufficient: cash tendered is less than payment amount' using errcode = '55000';
    end if;
    v_pay_sum_satang := v_pay_sum_satang + v_amt_satang;
  end loop;

  if v_pay_sum_satang <> v_total_satang then
    raise exception 'payment_sum_mismatch: payments sum % does not match total %',
      round(v_pay_sum_satang::numeric / 100, 2), round(v_total_satang::numeric / 100, 2)
      using errcode = '55000';
  end if;

  perform set_config('pos.command', 'pay_bill', true);

  -- Insert payments BEFORE closing the order so payments_check() sees status = 'open'
  for e in select * from jsonb_array_elements(v_payments) loop
    v_pay_id := (e ->> 'id')::uuid;
    v_method := e ->> 'method';
    v_amt_satang := round((e ->> 'amount')::numeric * 100)::bigint;
    v_tendered := case when (e ->> 'tendered') is not null then (e ->> 'tendered')::numeric(10,2) else null end;
    v_pp_ref := nullif(btrim(coalesce(e ->> 'promptpay_ref', '')), '');
    insert into payments (id, store_id, order_id, method, amount, tendered, promptpay_ref, kind, confirmed_by, created_at)
    values (v_pay_id, s, o.id, v_method::pay_method, round(v_amt_satang::numeric / 100, 2), v_tendered, v_pp_ref, 'payment', me, v_at);
    v_pay_ids := v_pay_ids || v_pay_id;
  end loop;

  update orders set
    status = 'paid',
    total = round(v_total_satang::numeric / 100, 2),
    closed_at = coalesce(o.closed_at, v_at),
    updated_at = greatest(v_at, o.updated_at),
    base_updated_at = o.updated_at,
    updated_device_id = v_dev,
    changed_cols = '{status,total,closed_at}'
  where id = o.id;

  perform set_config('pos.command', '', true);
  return jsonb_build_object(
    'order_id', o.id,
    'status', 'paid',
    'total', round(v_total_satang::numeric / 100, 2),
    'payment_ids', to_jsonb(v_pay_ids));
end $$;

-- ---------- 3. cancel_bill (BILL_LIFECYCLE Q1) ----------
create or replace function cmd_cancel_bill(p_cmd jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  s uuid := current_store_id();
  me uuid := auth.uid();
  v_order_id uuid := (p_cmd ->> 'order_id')::uuid;
  v_reason text := btrim(coalesce(p_cmd ->> 'reason', ''));
  v_at timestamptz := least(coalesce((p_cmd ->> 'created_at')::timestamptz, now()), now());
  v_dev uuid := (p_cmd ->> 'device_id')::uuid;
  o orders%rowtype;
  l order_lines%rowtype;
  m stock_movements%rowtype;
  v_audit uuid := uuid_v7();
  v_mov uuid;
  v_voided_lines uuid[] := '{}';
  v_return_ids uuid[] := '{}';
  v_bill_amount numeric(10,2);
  v_line_amount numeric(10,2);
begin
  if not is_manager() then
    raise exception 'only owner/cashier can cancel a bill' using errcode = '42501';
  end if;
  if v_order_id is null then
    raise exception 'bad_command: order_id is required' using errcode = '22023';
  end if;
  if v_reason = '' then
    raise exception 'cancel_needs_reason: cancelling a bill needs a reason' using errcode = '55000';
  end if;
  if v_dev is not null and not exists (select 1 from devices where id = v_dev and store_id = s) then
    raise exception 'unknown device' using errcode = '42501';
  end if;

  select * into o from orders where id = v_order_id and store_id = s for update;
  if not found then
    raise exception 'bill_not_found: bill % is not in this store', v_order_id using errcode = '55000';
  end if;
  if o.status::text <> 'open' then
    raise exception 'bill_locked: bill % is % and cannot be cancelled', o.bill_no, o.status using errcode = '55000';
  end if;
  if exists (select 1 from payments p where p.order_id = o.id and p.kind = 'payment') then
    raise exception 'cancel_has_payment: bill % has taken a payment and cannot be cancelled', o.bill_no
      using errcode = '55000';
  end if;

  perform set_config('pos.command', 'cancel_bill', true);

  select round(greatest(0, coalesce(sum(round(unit_price * 100)::bigint * qty), 0) - round(o.discount_total * 100)::bigint)::numeric / 100, 2)
    into v_bill_amount
  from order_lines
  where order_id = o.id and status::text <> 'voided' and deleted_at is null;

  -- Void every non-voided line using the same stock rule as void_line (Q1, Q4)
  for l in
    select * from order_lines
    where order_id = o.id and status::text <> 'voided' and deleted_at is null
    order by created_at, id
    for update
  loop
    v_line_amount := round((round(l.unit_price * 100)::bigint * l.qty)::numeric / 100, 2);
    if l.status::text = 'sent' then
      for m in
        select * from stock_movements
        where store_id = s and ref_table = 'order_lines' and ref_id = l.id and type = 'sale'
        order by created_at, id
      loop
        v_mov := coalesce(
          (select (e ->> 'return_id')::uuid
           from jsonb_array_elements(coalesce(p_cmd -> 'return_movements', '[]'::jsonb)) e
           where e ->> 'sale_id' = m.id::text limit 1),
          uuid_v7());
        insert into stock_movements (id, store_id, stock_item_id, type, qty, unit_cost, expires_on, ref_table, ref_id, reason, created_by, created_at)
        values (v_mov, s, m.stock_item_id, 'sale_return', -m.qty, m.unit_cost, m.expires_on, 'order_lines', l.id, v_reason, me, v_at);
        v_return_ids := v_return_ids || v_mov;
      end loop;
    elsif l.status::text in ('preparing', 'ready', 'served') then
      insert into audit_log (id, store_id, action, ref_table, ref_id, amount, reason, actor_id, created_at, detail)
      values (uuid_v7(), s, 'void_line', 'order_lines', l.id, v_line_amount, v_reason, me, v_at,
              jsonb_build_object('command_id', p_cmd ->> 'id', 'order_id', o.id, 'from_status', l.status::text,
                                 'waste', true, 'stock_returned', false, 'cancelled_bill', true));
    end if;

    update order_lines set
      status = 'voided',
      updated_at = greatest(v_at, l.updated_at),
      base_updated_at = l.updated_at,
      updated_device_id = v_dev,
      changed_cols = '{status}'
    where id = l.id;
    v_voided_lines := v_voided_lines || l.id;
  end loop;

  update orders set
    status = 'cancelled',
    closed_at = coalesce(o.closed_at, v_at),
    updated_at = greatest(v_at, o.updated_at),
    base_updated_at = o.updated_at,
    updated_device_id = v_dev,
    changed_cols = '{status,closed_at}'
  where id = o.id;

  insert into audit_log (id, store_id, action, ref_table, ref_id, amount, reason, actor_id, created_at, detail)
  values (v_audit, s, 'cancel_bill', 'orders', o.id, v_bill_amount, v_reason, me, v_at,
          jsonb_build_object('command_id', p_cmd ->> 'id', 'voided_line_ids', to_jsonb(v_voided_lines)));

  perform set_config('pos.command', '', true);
  return jsonb_build_object(
    'order_id', o.id,
    'status', 'cancelled',
    'audit_id', v_audit,
    'voided_line_ids', to_jsonb(v_voided_lines),
    'return_movement_ids', to_jsonb(v_return_ids));
end $$;

-- ---------- 4. void_line (BILL_LIFECYCLE Q4, Q5, Q6, Q12) ----------
create or replace function cmd_void_line(p_cmd jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  s uuid := current_store_id();
  me uuid := auth.uid();
  v_order_id uuid := (p_cmd ->> 'order_id')::uuid;
  v_line_id uuid := (p_cmd ->> 'order_line_id')::uuid;
  v_reason text := btrim(coalesce(p_cmd ->> 'reason', ''));
  v_at timestamptz := least(coalesce((p_cmd ->> 'created_at')::timestamptz, now()), now());
  v_dev uuid := (p_cmd ->> 'device_id')::uuid;
  o orders%rowtype;
  l order_lines%rowtype;
  m stock_movements%rowtype;
  v_from text;
  v_audit uuid;
  v_mov uuid;
  v_mov_ids uuid[] := '{}';
  v_line_amount numeric(10,2);
  v_waste boolean := false;
  v_returned boolean := false;
begin
  if v_order_id is null or v_line_id is null then
    raise exception 'bad_command: order_id and order_line_id are required' using errcode = '22023';
  end if;
  if v_dev is not null and not exists (select 1 from devices where id = v_dev and store_id = s) then
    raise exception 'unknown device' using errcode = '42501';
  end if;

  select * into o from orders where id = v_order_id and store_id = s for update;
  if not found then
    raise exception 'bill_not_found: bill % is not in this store', v_order_id using errcode = '55000';
  end if;
  if o.status::text <> 'open' then
    raise exception 'bill_locked: bill % is % and cannot be changed (void line)', o.bill_no, o.status
      using errcode = '55000';
  end if;

  select * into l from order_lines where id = v_line_id and order_id = o.id and store_id = s for update;
  if not found or l.deleted_at is not null then
    raise exception 'line_not_found: line % is not on bill %', v_line_id, o.bill_no using errcode = '55000';
  end if;

  v_from := l.status::text;
  if v_from = 'voided' then
    raise exception 'line_locked: line on bill % is voided and cannot be voided again', o.bill_no
      using errcode = '55000';
  end if;

  if v_from <> 'new' then
    if not is_manager() then
      raise exception 'only owner/cashier can void a sent line' using errcode = '42501';
    end if;
    if v_reason = '' then
      raise exception 'void_needs_reason: voiding a sent line needs a reason' using errcode = '55000';
    end if;
  end if;

  perform set_config('pos.command', 'void_line', true);

  update order_lines set
    status = 'voided',
    updated_at = greatest(v_at, l.updated_at),
    base_updated_at = l.updated_at,
    updated_device_id = v_dev,
    changed_cols = '{status}'
  where id = l.id;

  -- Q5: unsent 'new' line needs no reason, audit_log, or stock movement
  if v_from <> 'new' then
    v_line_amount := round((round(l.unit_price * 100)::bigint * l.qty)::numeric / 100, 2);
    if v_from = 'sent' then
      -- Q4: before cooking -> return stock via sale_return (reversing original sale rows)
      v_returned := true;
      for m in
        select * from stock_movements
        where store_id = s and ref_table = 'order_lines' and ref_id = l.id and type = 'sale'
        order by created_at, id
      loop
        v_mov := coalesce(
          (select (e ->> 'return_id')::uuid
           from jsonb_array_elements(coalesce(p_cmd -> 'return_movements', '[]'::jsonb)) e
           where e ->> 'sale_id' = m.id::text limit 1),
          uuid_v7());
        insert into stock_movements (id, store_id, stock_item_id, type, qty, unit_cost, expires_on, ref_table, ref_id, reason, created_by, created_at)
        values (v_mov, s, m.stock_item_id, 'sale_return', -m.qty, m.unit_cost, m.expires_on, 'order_lines', l.id, v_reason, me, v_at);
        v_mov_ids := v_mov_ids || v_mov;
      end loop;
    else
      -- Q4 / rule 5: preparing, ready, served -> no stock return, log waste in audit_log (never a 'waste' movement)
      v_waste := true;
    end if;

    v_audit := uuid_v7();
    insert into audit_log (id, store_id, action, ref_table, ref_id, amount, reason, actor_id, created_at, detail)
    values (v_audit, s, 'void_line', 'order_lines', l.id, v_line_amount, v_reason, me, v_at,
            jsonb_build_object('command_id', p_cmd ->> 'id', 'order_id', o.id, 'from_status', v_from,
                               'waste', v_waste, 'stock_returned', v_returned));
  end if;

  perform set_config('pos.command', '', true);
  return jsonb_build_object(
    'order_id', o.id,
    'order_line_id', l.id,
    'from_status', v_from,
    'status', 'voided',
    'stock_returned', v_returned,
    'waste', v_waste,
    'audit_id', v_audit,
    'movement_ids', to_jsonb(v_mov_ids));
end $$;

-- ---------- 5. set_discount (BILL_LIFECYCLE Q6, Q12) ----------
create or replace function cmd_set_discount(p_cmd jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  s uuid := current_store_id();
  me uuid := auth.uid();
  v_order_id uuid := (p_cmd ->> 'order_id')::uuid;
  v_reason text := btrim(coalesce(p_cmd ->> 'reason', ''));
  v_at timestamptz := least(coalesce((p_cmd ->> 'created_at')::timestamptz, now()), now());
  v_dev uuid := (p_cmd ->> 'device_id')::uuid;
  v_discount_satang bigint;
  v_old_discount_satang bigint;
  v_subtotal_satang bigint;
  v_new_total_satang bigint;
  v_audit uuid := uuid_v7();
  o orders%rowtype;
begin
  if not is_manager() then
    raise exception 'only owner/cashier can change a discount' using errcode = '42501';
  end if;
  if v_order_id is null or (p_cmd ->> 'discount_total') is null then
    raise exception 'bad_command: order_id and discount_total are required' using errcode = '22023';
  end if;
  if v_dev is not null and not exists (select 1 from devices where id = v_dev and store_id = s) then
    raise exception 'unknown device' using errcode = '42501';
  end if;

  v_discount_satang := round((p_cmd ->> 'discount_total')::numeric * 100)::bigint;
  if v_discount_satang < 0 then
    raise exception 'bad_discount: discount cannot be negative' using errcode = '55000';
  end if;

  select * into o from orders where id = v_order_id and store_id = s for update;
  if not found then
    raise exception 'bill_not_found: bill % is not in this store', v_order_id using errcode = '55000';
  end if;
  if o.status::text <> 'open' then
    raise exception 'bill_locked: bill % is % and cannot be changed (discount)', o.bill_no, o.status
      using errcode = '55000';
  end if;

  v_old_discount_satang := round(o.discount_total * 100)::bigint;
  if v_reason = '' and (v_discount_satang > 0 or v_discount_satang <> v_old_discount_satang) then
    raise exception 'discount_needs_reason: a discount needs a reason' using errcode = '55000';
  end if;

  -- order_lines.unit_price already includes variant + modifier deltas (0001_schema.sql)
  select coalesce(sum(round(unit_price * 100)::bigint * qty), 0)
    into v_subtotal_satang
  from order_lines
  where order_id = o.id and status::text <> 'voided' and deleted_at is null;

  if v_discount_satang > v_subtotal_satang then
    raise exception 'discount_exceeds_total: discount % exceeds bill subtotal %',
      round(v_discount_satang::numeric / 100, 2), round(v_subtotal_satang::numeric / 100, 2)
      using errcode = '55000';
  end if;

  v_new_total_satang := greatest(0, v_subtotal_satang - v_discount_satang);

  perform set_config('pos.command', 'set_discount', true);

  update orders set
    discount_total = round(v_discount_satang::numeric / 100, 2),
    total = round(v_new_total_satang::numeric / 100, 2),
    updated_at = greatest(v_at, o.updated_at),
    base_updated_at = o.updated_at,
    updated_device_id = v_dev,
    changed_cols = '{discount_total,total}'
  where id = o.id;

  insert into audit_log (id, store_id, action, ref_table, ref_id, amount, reason, actor_id, created_at, detail)
  values (v_audit, s, 'discount', 'orders', o.id, round(v_discount_satang::numeric / 100, 2), nullif(v_reason, ''), me, v_at,
          jsonb_build_object('command_id', p_cmd ->> 'id',
                             'from_discount', round(v_old_discount_satang::numeric / 100, 2),
                             'to_discount', round(v_discount_satang::numeric / 100, 2),
                             'total', round(v_new_total_satang::numeric / 100, 2)));

  perform set_config('pos.command', '', true);
  return jsonb_build_object(
    'order_id', o.id,
    'discount_total', round(v_discount_satang::numeric / 100, 2),
    'total', round(v_new_total_satang::numeric / 100, 2),
    'audit_id', v_audit);
end $$;

-- ---------- 6. Extend run_command dispatcher ----------
create or replace function run_command(p_cmd jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_type text;
  prev commands%rowtype;
  res jsonb;
begin
  if p_cmd is null or jsonb_typeof(p_cmd) <> 'object' then
    raise exception 'bad_command: a command is a JSON object' using errcode = '22023';
  end if;
  v_id := (p_cmd ->> 'id')::uuid;
  v_type := p_cmd ->> 'type';
  if v_id is null or v_type is null then
    raise exception 'bad_command: id and type are required' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
  select * into prev from commands where id = v_id;
  if found then
    if prev.type = v_type and prev.actor_id = auth.uid() and prev.payload = p_cmd then
      return prev.result;
    end if;
    raise exception 'command_id_reused: command % was already used for another command', v_id
      using errcode = '55000';
  end if;

  if auth.uid() is null or (p_cmd ->> 'actor_id') is distinct from auth.uid()::text then
    raise exception 'a command runs as the user who made it' using errcode = '42501';
  end if;
  if current_store_id() is null or (p_cmd ->> 'store_id') is distinct from current_store_id()::text then
    raise exception 'a command runs in the store of its user' using errcode = '42501';
  end if;

  if v_type = 'void_bill' then
    res := cmd_void_bill(p_cmd);
  elsif v_type = 'pay_bill' then
    res := cmd_pay_bill(p_cmd);
  elsif v_type = 'cancel_bill' then
    res := cmd_cancel_bill(p_cmd);
  elsif v_type = 'void_line' then
    res := cmd_void_line(p_cmd);
  elsif v_type = 'set_discount' then
    res := cmd_set_discount(p_cmd);
  else
    raise exception 'unknown_command: %', v_type using errcode = '22023';
  end if;

  insert into commands (id, store_id, type, actor_id, device_id, payload, result, created_at)
  values (v_id, current_store_id(), v_type, auth.uid(),
          (select d.id from devices d where d.id = (p_cmd ->> 'device_id')::uuid and d.store_id = current_store_id()),
          p_cmd, res, least(coalesce((p_cmd ->> 'created_at')::timestamptz, now()), now()));
  return res;
end $$;

-- ---------- 7. Function privileges ----------
revoke execute on function cmd_pay_bill(jsonb), cmd_cancel_bill(jsonb), cmd_void_line(jsonb),
  cmd_set_discount(jsonb), run_command(jsonb) from public, anon, authenticated;
grant execute on function run_command(jsonb) to authenticated;
