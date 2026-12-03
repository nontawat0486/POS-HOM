-- Atomic staff profile creation in the same transaction as auth.users creation.
-- GoTrue's admin.createUser runs INSERT INTO auth.users followed by UPDATE auth.users
-- SET raw_app_meta_data = ... inside a single DB transaction, so this trigger fires
-- on INSERT or UPDATE OF raw_app_meta_data when staff_profile is newly attached.
-- Any validation or constraint error (e.g. duplicate username, missing store) rolls back
-- the whole transaction including auth.users, preventing orphan accounts.
-- Security: raw_app_meta_data is writable only by Auth admin / service_role, never clients.

create or replace function public.create_staff_profile_from_auth() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_meta jsonb;
  v_old_meta jsonb;
  v_store_raw text;
  v_store_id uuid;
  v_username text;
  v_first_name text;
  v_last_name text;
  v_display_name text;
  v_role text;
begin
  v_meta := new.raw_app_meta_data -> 'staff_profile';
  if v_meta is null or v_meta = 'null'::jsonb then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    v_old_meta := old.raw_app_meta_data -> 'staff_profile';
    if v_old_meta is not null and v_old_meta <> 'null'::jsonb then
      return new;
    end if;
  end if;

  if jsonb_typeof(v_meta) <> 'object' then
    raise exception 'staff_profile must be a JSON object' using errcode = '22023';
  end if;

  v_store_raw := trim(coalesce(v_meta ->> 'store_id', ''));
  if v_store_raw = '' then
    raise exception 'staff_profile requires store_id' using errcode = '22023';
  end if;
  v_store_id := v_store_raw::uuid;

  v_role := trim(coalesce(v_meta ->> 'role', ''));
  if v_role not in ('cashier', 'server') then
    raise exception 'staff_profile role must be cashier or server' using errcode = '22023';
  end if;

  v_username := coalesce(v_meta ->> 'username', '');
  if v_username = '' then
    raise exception 'staff_profile requires username' using errcode = '22023';
  end if;
  if lower(coalesce(new.email, '')) <> v_username || '@homprippri.local' then
    raise exception 'staff_profile email mismatch' using errcode = '22023';
  end if;

  v_first_name := trim(coalesce(v_meta ->> 'first_name', ''));
  if v_first_name = '' or char_length(v_first_name) > 80 then
    raise exception 'staff_profile requires valid first_name' using errcode = '22023';
  end if;

  v_last_name := trim(coalesce(v_meta ->> 'last_name', ''));
  if v_last_name = '' or char_length(v_last_name) > 80 then
    raise exception 'staff_profile requires valid last_name' using errcode = '22023';
  end if;

  v_display_name := coalesce(nullif(trim(coalesce(v_meta ->> 'display_name', '')), ''), v_first_name);
  if char_length(v_display_name) > 80 then
    raise exception 'staff_profile display_name too long' using errcode = '22023';
  end if;

  insert into public.profiles (
    user_id, store_id, username, first_name, last_name, display_name, role, active
  ) values (
    new.id, v_store_id, v_username, v_first_name, v_last_name, v_display_name, v_role::user_role, true
  );

  return new;
end $$;

revoke all on function public.create_staff_profile_from_auth() from public, anon, authenticated;

create or replace trigger trg_auth_users_create_staff_profile
  after insert or update of raw_app_meta_data on auth.users
  for each row execute function public.create_staff_profile_from_auth();

-- Readiness check called by create-staff Edge Function (service_role) before createUser
-- so a function deployed ahead of migration 0010 (or after a rollback) refuses early
-- without creating an orphan auth.users account.
create or replace function public.staff_profile_trigger_ready() returns boolean
language sql stable security definer set search_path = public, pg_catalog as $$
  select exists (
    select 1
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    join pg_proc p on p.oid = t.tgfoid
    join pg_namespace pn on pn.oid = p.pronamespace
    where n.nspname = 'auth'
      and c.relname = 'users'
      and t.tgname = 'trg_auth_users_create_staff_profile'
      and pn.nspname = 'public'
      and p.proname = 'create_staff_profile_from_auth'
      and not t.tgisinternal
      and t.tgenabled in ('O', 'A')
  )
$$;

revoke all on function public.staff_profile_trigger_ready() from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.staff_profile_trigger_ready() to service_role;
  end if;
end $$;
