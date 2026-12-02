-- Rollback for supabase/migrations/0009_staff_username.sql. NOT a migration: run by hand in
-- the Supabase SQL editor only if 0009 must be undone, then remove 0009 from the migration history
-- (supabase migration repair --status reverted 0009). Run it FIRST, before 0008_order_commands.down.sql.
-- Roll the app back to a version that does not select username, first_name, or last_name from
-- profiles first, or pulls and logins will fail on missing columns.

begin;

drop trigger if exists profiles_lock_username on profiles;
drop function if exists lock_profile_username();
drop index if exists profiles_username_uq;
alter table profiles drop constraint if exists profiles_username_chk;
alter table profiles
  drop column if exists username,
  drop column if exists first_name,
  drop column if exists last_name;

commit;
