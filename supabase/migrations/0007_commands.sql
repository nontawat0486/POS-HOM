-- 0007: money work is one command (owner decision 29 Nov 2026, docs/BILL_LIFECYCLE.md section 5)
--   A tablet queues one command in its outbox (op 'command'). The sync engine sends it with the
--   session of the user who made it to run_command(p_cmd). The server does every step in one
--   transaction: if one step fails, nothing is stored and the tablet shows the reason.
--   A command id is used once: a resend of the same command returns the stored result, the same id
--   with another type, user or payload is refused (command_id_reused).
--   First command: void_bill (BILL_LIFECYCLE 5.2). pay_bill and the others follow in step 4.
-- Rollback: docs/rollback/0007_commands.down.sql (run first, before the 0006 rollback).

-- ---------- 1. Commands log ----------
create table commands (                    -- append-only, written by run_command() only
  id uuid primary key,                     -- UUIDv7 made on the tablet
  store_id uuid not null references stores(id),
  type text not null check (type in ('void_bill')),
  actor_id uuid not null references auth.users(id),
  device_id uuid references devices(id),
  payload jsonb not null,                  -- p_cmd as sent, compared on a resend
  result jsonb not null,                   -- returned again on a resend
  created_at timestamptz not null,         -- tablet time of the command, never in the future
  executed_at timestamptz not null default now()
);
create index commands_store_idx on commands (store_id, executed_at);

alter table commands enable row level security;
create policy commands_sel on commands for select to authenticated
  using (store_id = current_store_id() and current_user_role() in ('owner', 'cashier'));
-- No insert/update/delete policy or grant: only run_command() writes here
revoke all on commands from authenticated, anon;
grant select on commands to authenticated;

-- ---------- 2. Server-made ids ----------
-- UUIDv7 (time first, like the tablets' ids) for the few rows a command makes itself:
-- audit_log, voided_bills, and a refund of a payment the tablet did not see (Q11)
create or replace function uuid_v7() returns uuid
language plpgsql volatile set search_path = public as $$
declare
  ms bigint := floor(extract(epoch from clock_timestamp()) * 1000);
  b bytea := uuid_send(gen_random_uuid());
begin
  b := overlay(b placing substring(int8send(ms) from 3) from 1 for 6);
  b := set_byte(b, 6, (get_byte(b, 6) & 15) | 112);   -- version 7
  b := set_byte(b, 8, (get_byte(b, 8) & 63) | 128);   -- variant 10
  return encode(b, 'hex')::uuid;
end $$;

-- ---------- 3. void_bill (BILL_LIFECYCLE 5.2) ----------
-- Called by run_command() only, after it checked the command id, the user and the store.
-- Runs as the owner of run_command(), so in_command('void_bill') is true for the steps below.
create or replace function cmd_void_bill(p_cmd jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  s uuid := current_store_id();
  me uuid := auth.uid();
  v_order_id uuid := (p_cmd ->> 'order_id')::uuid;
  v_reason text := btrim(coalesce(p_cmd ->> 'reason', ''));
  v_pp text := coalesce(p_cmd ->> 'promptpay_refund_method', 'promptpay');
  v_at timestamptz := least(coalesce((p_cmd ->> 'created_at')::timestamptz, now()), now());
  v_dev uuid := (p_cmd ->> 'device_id')::uuid;
  o orders%rowtype;
  p payments%rowtype;
  v_audit uuid := uuid_v7();
  v_copy uuid := uuid_v7();
  v_refund uuid;
  v_refunds uuid[] := '{}';
  v_paid numeric(10,2);
begin
  -- 2. owner / cashier of this store (run_command checked the store and the user)
  if not is_manager() then
    raise exception 'only owner/cashier can void a bill' using errcode = '42501';
  end if;
  -- 3. a reason that is not only spaces
  if v_reason = '' then
    raise exception 'void_needs_reason: a void needs a reason' using errcode = '55000';
  end if;
  if v_pp not in ('promptpay', 'cash') then
    raise exception 'bad_command: promptpay_refund_method must be promptpay or cash' using errcode = '22023';
  end if;
  if v_dev is not null and not exists (select 1 from devices where id = v_dev and store_id = s) then
    raise exception 'unknown device' using errcode = '42501';
  end if;

  -- 4. the bill, locked until the end of the command
  select * into o from orders where id = v_order_id and store_id = s for update;
  if not found then
    raise exception 'bill_not_found: bill % is not in this store', v_order_id using errcode = '55000';
  end if;

  -- 5. Q7: another tablet voided it first. Nothing to do and no second refund; this reason is kept.
  if o.status::text = 'voided' then
    insert into audit_log (id, store_id, action, ref_table, ref_id, reason, actor_id, created_at, detail)
    values (v_audit, s, 'void_bill_duplicate', 'orders', o.id, v_reason, me, v_at,
            jsonb_build_object('command_id', p_cmd ->> 'id'));
    return jsonb_build_object(
      'order_id', o.id, 'status', 'voided', 'duplicate', true, 'audit_id', v_audit,
      'voided_bill_id', (select v.id from voided_bills v where v.order_id = o.id),
      'voided_by', (select v.voided_by from voided_bills v where v.order_id = o.id),
      'refund_ids', '[]'::jsonb);
  end if;
  if o.status::text <> 'paid' then
    raise exception 'void_needs_paid: bill % is %, only a paid bill can be voided', o.bill_no, o.status
      using errcode = '55000';
  end if;

  perform set_config('pos.command', 'void_bill', true);

  -- 6. audit_log: reason, who, the net amount taken
  select coalesce(sum(amount), 0) into v_paid from payments where order_id = o.id;
  insert into audit_log (id, store_id, action, ref_table, ref_id, amount, reason, actor_id, created_at, detail)
  values (v_audit, s, 'void_bill', 'orders', o.id, v_paid, v_reason, me, v_at,
          jsonb_build_object('command_id', p_cmd ->> 'id', 'voided_bill_id', v_copy));

  -- 7. status only; the other columns keep the server's values (Reviewer r3-3).
  --    updated_at never goes back, so lww_client_time() applies it as a normal edit.
  update orders set
    status = 'voided',
    updated_at = greatest(v_at, o.updated_at),
    base_updated_at = o.updated_at,
    updated_device_id = v_dev,
    changed_cols = '{status}'
  where id = o.id;

  -- 8. one refund for every payment on the server, seen by the tablet or not (Reviewer r3-2).
  --    A payment the tablet saw keeps the refund id it made; for one it did not see the server
  --    makes the id (Q11). PromptPay is refunded as asked (ก5), cash always as cash.
  for p in
    select * from payments x
    where x.order_id = o.id and x.kind = 'payment'
      and not exists (select 1 from payments r where r.refund_of = x.id)
    order by x.created_at, x.id
    for update
  loop
    v_refund := coalesce(
      (select (e ->> 'refund_id')::uuid
       from jsonb_array_elements(coalesce(p_cmd -> 'refunds', '[]')) e
       where e ->> 'payment_id' = p.id::text limit 1),
      uuid_v7());
    insert into payments (id, store_id, order_id, method, amount, kind, refund_of, confirmed_by, created_at)
    values (v_refund, s, o.id,
            case when p.method = 'promptpay' then v_pp::pay_method else p.method end,
            -p.amount, 'refund', p.id, me, v_at);
    v_refunds := v_refunds || v_refund;
  end loop;

  -- 9. the copy of the whole bill (voided_bills_fill builds it from the server's rows)
  insert into voided_bills (id, store_id, order_id, bill_no, reason, voided_by, voided_at, device_id)
  values (v_copy, s, o.id, o.bill_no, v_reason, me, v_at, v_dev);

  -- 10. stock_movements are not touched (ก4)
  perform set_config('pos.command', '', true);
  return jsonb_build_object(
    'order_id', o.id, 'status', 'voided', 'duplicate', false, 'audit_id', v_audit,
    'refund_ids', to_jsonb(v_refunds), 'voided_bill_id', v_copy);
end $$;

-- ---------- 4. run_command (BILL_LIFECYCLE 5.1) ----------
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

  -- One run per command id at a time: a resend that arrives while the first is still running
  -- waits here, then finds its row below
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
  else
    raise exception 'unknown_command: %', v_type using errcode = '22023';
  end if;

  insert into commands (id, store_id, type, actor_id, device_id, payload, result, created_at)
  values (v_id, current_store_id(), v_type, auth.uid(),
          (select d.id from devices d where d.id = (p_cmd ->> 'device_id')::uuid and d.store_id = current_store_id()),
          p_cmd, res, least(coalesce((p_cmd ->> 'created_at')::timestamptz, now()), now()));
  return res;
end $$;

-- ---------- 5. Function privileges ----------
revoke execute on function run_command(jsonb), cmd_void_bill(jsonb), uuid_v7() from public, anon, authenticated;
grant execute on function run_command(jsonb) to authenticated;
