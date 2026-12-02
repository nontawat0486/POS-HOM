-- Staff username and full name onboarding.
-- Keeps add_staff(text, text, user_role) intact for backward compatibility; new staff are
-- created via the create-staff Edge Function with internal email <username>@homprippri.local.

alter table profiles
  add column username text,
  add column first_name text,
  add column last_name text;

alter table profiles
  add constraint profiles_username_chk check (
    username is null or (
      username ~ '^[a-z0-9][a-z0-9._-]{2,31}$'
      and username !~ '\.\.'
      and username !~ '\.$'
    )
  );

create unique index profiles_username_uq
  on profiles (lower(username))
  where username is not null;

-- Keep pin_hash, pin_fail_count, and pin_locked_until hidden from clients
grant select (username, first_name, last_name) on profiles to authenticated;

-- Freeze username once set so it cannot drift from the internal auth email <username>@homprippri.local
create or replace function lock_profile_username() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.username is not null and new.username is distinct from old.username then
    raise exception 'username cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger profiles_lock_username
  before update on profiles
  for each row execute function lock_profile_username();
