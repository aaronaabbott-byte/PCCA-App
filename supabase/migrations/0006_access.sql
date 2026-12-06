-- Launch access rules.
--
-- Run this once, after 0001 through 0005, on a database that already has them.
-- It does not depend on polls or storage.
--
-- What changes:
--   1. A confirmed login can be attached to its roster row exactly once.
--   2. A signed-in person cannot edit role, email, family, division, or
--      anyone's calendar link. The school does that with the service role.
--   3. Parents can read the staff directory and their own row. They cannot
--      read other parents, and calendar links live in a table only the owner
--      (or the service role) can read.
--   4. Urgent notices and posting rights are enforced here, not only in the
--      app, so a direct API call cannot bypass them.

-- ---------------------------------------------------------------------------
-- Calendar links move off the user row.
-- A parent who can read a staff directory row must not also receive that
-- person's subscription token. The token is the credential in the feed URL.
-- ---------------------------------------------------------------------------

create table calendar_feeds (
  user_id uuid primary key references users (id) on delete cascade,
  token   uuid not null unique default gen_random_uuid()
);

insert into calendar_feeds (user_id, token)
select id, calendar_token from users;

alter table users drop column calendar_token;

create or replace function users_create_calendar_feed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into calendar_feeds (user_id) values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

create trigger users_create_calendar_feed
  after insert on users
  for each row execute function users_create_calendar_feed();

alter table calendar_feeds enable row level security;

-- Own link only. Administrators do not get a policy here: the feed endpoint
-- looks a token up with the service role, which is the one caller that must
-- be able to resolve any of them.
create policy calendar_feeds_self on calendar_feeds
  for select
  using (user_id = (select current_app_user_id()));

-- ---------------------------------------------------------------------------
-- First sign-in.
-- No argument is accepted on purpose. The email comes from auth.users for
-- the current session, and only after that address has been confirmed.
-- A row that already has a login is never overwritten.
-- ---------------------------------------------------------------------------

create or replace function link_my_account()
returns public.users
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_row public.users;
begin
  if v_uid is null then
    return null;
  end if;

  -- Already linked. Mark the invitation accepted the first time they arrive.
  select * into v_row from public.users where auth_user_id = v_uid;
  if found then
    if v_row.invite_status is distinct from 'accepted' or v_row.accepted_at is null then
      update public.users
         set invite_status = 'accepted',
             accepted_at = coalesce(accepted_at, now())
       where id = v_row.id
      returning * into v_row;
    end if;
    return v_row;
  end if;

  select lower(btrim(email)) into v_email
    from auth.users
   where id = v_uid
     and email_confirmed_at is not null;

  if v_email is null or v_email = '' then
    return null;
  end if;

  update public.users
     set auth_user_id = v_uid,
         accepted_at = coalesce(accepted_at, now()),
         invite_status = 'accepted'
   where lower(btrim(email)) = v_email
     and auth_user_id is null
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function link_my_account() from public;
grant execute on function link_my_account() to authenticated;

create index if not exists users_email_lower_idx on users (lower(email));

-- ---------------------------------------------------------------------------
-- Who can read which user.
-- The old policy let every signed-in person read every row, including other
-- parents' emails and every calendar token.
-- ---------------------------------------------------------------------------

drop policy if exists users_read on users;

create policy users_read_self on users
  for select
  using (auth_user_id = (select auth.uid()));

-- users_admin_all (0001) still lets administrators read every row.

drop policy if exists users_self_update on users;

create policy users_self_update on users
  for update
  using (auth_user_id = (select auth.uid()))
  with check (auth_user_id = (select auth.uid()));

-- Staff names, titles, and emails for the directory. No tokens, no parents.
create view staff_directory
with (security_barrier = true, security_invoker = false) as
select
  id,
  first_name,
  last_name,
  email,
  title,
  department,
  staff_division,
  role
from users
where role in ('teacher', 'division_lead', 'admin');

-- Names on posts the reader is allowed to see. Email is not included, so a
-- grade-channel author can be shown without opening the parent directory.
create view visible_profiles
with (security_barrier = true, security_invoker = false) as
select u.id, u.first_name, u.last_name, u.title
from users u
where u.id = current_app_user_id()
   or u.role in ('teacher', 'division_lead', 'admin')
   or exists (
        select 1
          from posts p
          join memberships m
            on m.channel_id = p.channel_id
           and m.user_id = current_app_user_id()
         where p.author_id = u.id
           and p.published_at is not null
      );

grant select on staff_directory, visible_profiles, calendar_feeds to authenticated;

-- ---------------------------------------------------------------------------
-- Column privileges.
-- Supabase grants the signed-in role every column. Take back the ones a
-- family must not be able to write. The service role, which the import and
-- the invitation sender use, is not touched.
-- Triggers below still reject the change if a later grant widens this.
-- ---------------------------------------------------------------------------

revoke insert, update, delete on users from authenticated;
grant update (last_seen_at) on users to authenticated;

revoke insert, update, delete on families, family_members, students from authenticated;

revoke insert, update, delete on memberships from authenticated;
grant update (notify, muted_until) on memberships to authenticated;

revoke insert, update, delete on calendar_feeds from authenticated;

-- The anon key is public. It should not be able to write these tables either.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke insert, update, delete on users, families, family_members, students, memberships, calendar_feeds from anon';
    execute 'revoke all on function link_my_account() from anon';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Triggers: the same rules, so they survive a broad grant.
-- security definer functions and the service role run as a different user
-- and are allowed through. That is how linking, import, and token reset work.
-- ---------------------------------------------------------------------------

create or replace function guard_user_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.id is distinct from old.id
       or new.auth_user_id is distinct from old.auth_user_id
       or new.email is distinct from old.email
       or new.first_name is distinct from old.first_name
       or new.last_name is distinct from old.last_name
       or new.role is distinct from old.role
       or new.title is distinct from old.title
       or new.department is distinct from old.department
       or new.staff_division is distinct from old.staff_division
       or new.invite_status is distinct from old.invite_status
       or new.invited_at is distinct from old.invited_at
       or new.accepted_at is distinct from old.accepted_at
       or new.created_at is distinct from old.created_at
    then
      raise exception 'This account field is maintained by the school.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger users_guard_fields
  before update on users
  for each row execute function guard_user_fields();

create or replace function guard_membership_posting()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon')
     and (
       new.can_post is distinct from old.can_post
       or new.user_id is distinct from old.user_id
       or new.channel_id is distinct from old.channel_id
     )
  then
    raise exception 'Posting rights are assigned by the school.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger memberships_guard_posting
  before update on memberships
  for each row execute function guard_membership_posting();

-- Urgent notices. Grade parents may post ordinary messages where they have
-- posting rights. They cannot set the priority that bypasses mute settings.
create or replace function guard_post_priority()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.priority = 'emergency'
     and current_user in ('authenticated', 'anon')
     and not is_admin()
  then
    raise exception 'Only administrators can send urgent notices.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger posts_guard_priority
  before insert or update of priority on posts
  for each row execute function guard_post_priority();

-- Family records are written by the roster import (service role), not by a
-- signed-in parent. There is no insert or update policy for them; the
-- revokes above are what keep a future policy from being enough on its own.
