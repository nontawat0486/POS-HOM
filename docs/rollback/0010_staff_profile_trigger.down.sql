-- Deploy & rollback order for migration 0010 (atomic staff profile trigger):
-- - Deploy: apply supabase/migrations/0010_staff_profile_trigger.sql FIRST, before deploying or
--   enabling the updated create-staff Edge Function.
-- - Rollback: stop traffic to the updated create-staff Edge Function (or roll the Edge Function
--   back to the previous version first) and wait for all in-flight create-staff requests to finish
--   BEFORE running this script.
--
-- Rollback for supabase/migrations/0010_staff_profile_trigger.sql. NOT a migration: run by hand
-- in the Supabase SQL editor only if 0010 must be undone, then remove 0010 from migration history
-- (supabase migration repair --status reverted 0010). Run it FIRST, before 0009_staff_username.down.sql.
-- Drops the trigger and helper functions in one transaction while preserving existing profiles rows.

begin;

drop trigger if exists trg_auth_users_create_staff_profile on auth.users;
drop function if exists public.staff_profile_trigger_ready();
drop function if exists public.create_staff_profile_from_auth();

commit;
