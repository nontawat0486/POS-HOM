-- Rollback for supabase/migrations/0008_order_commands.sql. NOT a migration: run by hand in the
-- Supabase SQL editor only if 0008 must be undone, then remove 0008 from the migration history
-- (supabase migration repair --status reverted 0008). Run it FIRST, before 0007_commands.down.sql.
-- It refuses to run while any Step 4 command row (pay_bill, cancel_bill, void_line, set_discount)
-- exists in `commands`: export and resolve them with the owner first.

begin;

do $$
begin
  if exists (
    select 1 from commands where type in ('pay_bill', 'cancel_bill', 'void_line', 'set_discount')
  ) then
    raise exception 'step 4 commands exist: export and resolve them before this rollback';
  end if;
end $$;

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
  else
    raise exception 'unknown_command: %', v_type using errcode = '22023';
  end if;

  insert into commands (id, store_id, type, actor_id, device_id, payload, result, created_at)
  values (v_id, current_store_id(), v_type, auth.uid(),
          (select d.id from devices d where d.id = (p_cmd ->> 'device_id')::uuid and d.store_id = current_store_id()),
          p_cmd, res, least(coalesce((p_cmd ->> 'created_at')::timestamptz, now()), now()));
  return res;
end $$;

revoke execute on function run_command(jsonb) from public, anon, authenticated;
grant execute on function run_command(jsonb) to authenticated;

drop function if exists cmd_pay_bill(jsonb);
drop function if exists cmd_cancel_bill(jsonb);
drop function if exists cmd_void_line(jsonb);
drop function if exists cmd_set_discount(jsonb);

alter table commands drop constraint if exists commands_type_check;
alter table commands add constraint commands_type_check check (type in ('void_bill'));

commit;
