-- Step 2: PIN (set / verify with lockout) and staff onboarding.
-- Every staff member has their own auth user; the PIN unlocks that user's session on a shared tablet.
-- pin_hash, pin_fail_count and pin_locked_until are not in the column grant, so clients cannot read them.

create extension if not exists pgcrypto with schema extensions;

alter table profiles
  add column pin_fail_count int not null default 0,
  add column pin_locked_until timestamptz;

create or replace function has_my_pin() returns boolean
language sql stable security definer set search_path = public as
$$ select coalesce((select pin_hash is not null from profiles where user_id = auth.uid() and active), false) $$;

-- Changing an existing PIN needs the current one, so an unlocked tablet is not enough to take over an account
create or replace function set_my_pin(p_new text, p_old text default null) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare v_hash text;
begin
  if p_new is null or p_new !~ '^[0-9]{4,6}$' then
    raise exception 'PIN must be 4-6 digits' using errcode = '22023';
  end if;
  select pin_hash into v_hash from profiles where user_id = auth.uid() and active;
  if not found then
    raise exception 'profile not found' using errcode = '42501';
  end if;
  if v_hash is not null and (p_old is null or crypt(p_old, v_hash) <> v_hash) then
    raise exception 'current PIN is wrong' using errcode = '28P01';
  end if;
  update profiles
     set pin_hash = crypt(p_new, gen_salt('bf', 8)), pin_fail_count = 0, pin_locked_until = null
   where user_id = auth.uid();
end $$;

-- Returns 'ok' | 'wrong' | 'locked' | 'unset' | 'no_profile'.
-- A status is returned instead of raising so the failed-attempt counter is committed.
create or replace function verify_my_pin(p_pin text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare p profiles%rowtype;
begin
  select * into p from profiles where user_id = auth.uid() and active for update;
  if not found then return 'no_profile'; end if;
  if p.pin_hash is null then return 'unset'; end if;
  if p.pin_locked_until is not null and p.pin_locked_until > now() then return 'locked'; end if;

  if p_pin is not null and crypt(p_pin, p.pin_hash) = p.pin_hash then
    update profiles set pin_fail_count = 0, pin_locked_until = null where user_id = p.user_id;
    return 'ok';
  end if;

  update profiles
     set pin_fail_count = pin_fail_count + 1,
         pin_locked_until = case when pin_fail_count + 1 >= 5 then now() + interval '5 minutes' end
   where user_id = p.user_id;
  return 'wrong';
end $$;

create or replace function reset_staff_pin(p_user_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if current_user_role() is distinct from 'owner' then
    raise exception 'only the owner can reset a PIN' using errcode = '42501';
  end if;
  update profiles set pin_hash = null, pin_fail_count = 0, pin_locked_until = null
   where user_id = p_user_id and store_id = current_store_id();
  if not found then raise exception 'staff not found'; end if;
end $$;

-- The owner attaches an existing auth user (created in the dashboard) to the store by email
create or replace function add_staff(p_email text, p_display_name text, p_role user_role) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
  if current_user_role() is distinct from 'owner' then
    raise exception 'only the owner can add staff' using errcode = '42501';
  end if;
  if p_role not in ('cashier', 'server') then
    raise exception 'role must be cashier or server' using errcode = '22023';
  end if;
  if coalesce(trim(p_display_name), '') = '' then
    raise exception 'display name is required' using errcode = '22023';
  end if;
  select id into v_user from auth.users where lower(email) = lower(trim(p_email));
  if v_user is null then
    raise exception 'no user with this email' using errcode = 'P0002';
  end if;
  if exists (select 1 from profiles where user_id = v_user) then
    raise exception 'this user already belongs to a store' using errcode = '23505';
  end if;
  insert into profiles (user_id, store_id, display_name, role)
    values (v_user, current_store_id(), trim(p_display_name), p_role);
  return v_user;
end $$;

revoke execute on function has_my_pin(), set_my_pin(text, text), verify_my_pin(text),
                           reset_staff_pin(uuid), add_staff(text, text, user_role) from public, anon;
grant execute on function has_my_pin(), set_my_pin(text, text), verify_my_pin(text),
                          reset_staff_pin(uuid), add_staff(text, text, user_role) to authenticated;
