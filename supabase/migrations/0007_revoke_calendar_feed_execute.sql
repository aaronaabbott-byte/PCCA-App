-- Revoke direct execution of the calendar-feed trigger function.
--
-- Run once, after 0006_access.sql. Does not change roster rows, policies,
-- or who can sign in.
--
-- users_create_calendar_feed() is a security-definer trigger function.
-- Postgres grants EXECUTE to PUBLIC by default, so the Data API would let
-- anon and authenticated call it directly. Supabase advisors flag that.
-- Triggers do not need those roles to hold EXECUTE; firing the trigger
-- still inserts the calendar feed row.

revoke execute on function public.users_create_calendar_feed() from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function public.users_create_calendar_feed() from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke execute on function public.users_create_calendar_feed() from authenticated';
  end if;
end;
$$;
