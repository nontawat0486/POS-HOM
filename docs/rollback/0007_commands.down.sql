-- Rollback for supabase/migrations/0007_commands.sql. NOT a migration: run by hand in the Supabase
-- SQL editor only if 0007 must be undone, then remove 0007 from the migration history
-- (supabase migration repair --status reverted 0007). Run it FIRST, before 0006_closed_bill_lock_void.down.sql.
-- It refuses to run while a command has been stored: commands is the record that a void (or a
-- later payment) was made, and a tablet resending that command id needs it. Export it and decide
-- with the owner first.
-- After running: no bill can be voided (0006 allows a void only inside the command). Roll the app
-- back to a version that does not queue commands, or its commands stay in "ส่งไม่ผ่าน".

begin;

do $$
begin
  if exists (select 1 from commands) then
    raise exception 'commands exist: export and resolve them before this rollback';
  end if;
end $$;

drop function if exists run_command(jsonb);
drop function if exists cmd_void_bill(jsonb);
drop function if exists uuid_v7();
drop table if exists commands;   -- its policy goes with it

commit;
