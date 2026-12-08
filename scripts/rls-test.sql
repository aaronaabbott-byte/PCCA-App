-- Verifies that row-level security actually isolates divisions.
--
-- Runs the real migrations against a local Postgres with a minimal stub of
-- the Supabase auth schema, then queries as three different families and
-- asserts each sees exactly the posts they should.
--
--   psql -f scripts/rls-test.sql

\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;

-- ---------------------------------------------------------------------------
-- Stub the parts of Supabase the migrations depend on.
-- ---------------------------------------------------------------------------

create schema if not exists auth;

create table auth.users (
  id uuid primary key,
  email text,
  email_confirmed_at timestamptz
);

-- auth.uid() reads the request-local setting the real Supabase sets from
-- the JWT. Tests set it with set_config().
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

-- The app role the policies run as. Roles are cluster-wide, so re-running
-- this script against a fresh database must not fail on an existing role.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated;
  end if;
end;
$$;

\ir ../supabase/migrations/0001_init.sql
\ir ../supabase/migrations/0002_seed_channels.sql
\ir ../supabase/migrations/0004_events.sql

-- Supabase grants the signed-in role every column on tables in public.
-- 0006 then takes the dangerous ones back. The grant has to come first or
-- the test would not be exercising that revoke.
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;

\ir ../supabase/migrations/0006_access.sql
\ir ../supabase/migrations/0007_revoke_calendar_feed_execute.sql

-- ---------------------------------------------------------------------------
-- Fixtures: three families, one per division, plus an admin author.
-- ---------------------------------------------------------------------------

\set QUIET off
\echo ''
\echo '=== Setting up fixtures ==='
\set QUIET on

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@test'),
  ('00000000-0000-0000-0000-0000000000b1', 'grammar.parent@test'),
  ('00000000-0000-0000-0000-0000000000c1', 'logic.parent@test'),
  ('00000000-0000-0000-0000-0000000000d1', 'both.parent@test');

insert into users (id, auth_user_id, email, first_name, last_name, role) values
  ('11111111-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a1', 'admin@test', 'Ada', 'Admin', 'admin'),
  ('11111111-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b1', 'grammar.parent@test', 'Gail', 'Grammar', 'parent'),
  ('11111111-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c1', 'logic.parent@test', 'Leo', 'Logic', 'parent'),
  ('11111111-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', 'both.parent@test', 'Bea', 'Both', 'parent');

-- Grammar-only family
insert into families (id, name) values ('22222222-0000-0000-0000-0000000000b1', 'Grammar Family');
insert into family_members values ('22222222-0000-0000-0000-0000000000b1', '11111111-0000-0000-0000-0000000000b1');
insert into students (family_id, first_name, last_name, grade, division)
  values ('22222222-0000-0000-0000-0000000000b1', 'Gus', 'Grammar', '2', 'grammar');

-- Logic-only family
insert into families (id, name) values ('22222222-0000-0000-0000-0000000000c1', 'Logic Family');
insert into family_members values ('22222222-0000-0000-0000-0000000000c1', '11111111-0000-0000-0000-0000000000c1');
insert into students (family_id, first_name, last_name, grade, division)
  values ('22222222-0000-0000-0000-0000000000c1', 'Lena', 'Logic', '7', 'logic');

-- A family with a child in Grammar AND one in Rhetoric, which is the case
-- the personalized feed exists for.
insert into families (id, name) values ('22222222-0000-0000-0000-0000000000d1', 'Both Family');
insert into family_members values ('22222222-0000-0000-0000-0000000000d1', '11111111-0000-0000-0000-0000000000d1');
insert into students (family_id, first_name, last_name, grade, division) values
  ('22222222-0000-0000-0000-0000000000d1', 'Bram', 'Both', '3', 'grammar'),
  ('22222222-0000-0000-0000-0000000000d1', 'Bella', 'Both', '11', 'rhetoric');

-- One published post per feed.
insert into posts (channel_id, author_id, title, body, published_at)
select c.id, '11111111-0000-0000-0000-0000000000a1', c.name || ' post', 'body', now()
from channels c
where c.slug in ('all-campus', 'grammar', 'logic', 'rhetoric', 'fine-arts', 'staff');

-- An unpublished draft. Nobody should ever see it.
insert into posts (channel_id, author_id, title, body, published_at)
select c.id, '11111111-0000-0000-0000-0000000000a1', 'DRAFT grammar', 'body', null
from channels c where c.slug = 'grammar';

-- One event per feed, so the calendar can be checked the same way.
insert into events (channel_id, created_by, title, starts_at)
select c.id, '11111111-0000-0000-0000-0000000000a1', c.name || ' event',
       now() + interval '7 days'
from channels c
where c.slug in ('all-campus', 'grammar', 'logic', 'rhetoric', 'fine-arts', 'staff');

-- ---------------------------------------------------------------------------
-- Assertions
-- ---------------------------------------------------------------------------

create or replace function assert_titles(
  p_auth uuid,
  p_label text,
  p_expected text[]
) returns void
language plpgsql
as $$
declare
  got text[];
begin
  perform set_config('request.jwt.claim.sub', p_auth::text, true);
  set local role authenticated;

  select coalesce(array_agg(title order by title), '{}') into got from posts;

  set local role postgres;

  if got = p_expected then
    raise notice 'PASS  %  sees: %', rpad(p_label, 22), array_to_string(got, ', ');
  else
    raise exception E'FAIL  %\n  expected: %\n  actual:   %',
      p_label, array_to_string(p_expected, ', '), array_to_string(got, ', ');
  end if;
end;
$$;

\set QUIET off
set client_min_messages = notice;
\echo ''
\echo '=== Post visibility by family ==='

do $$
begin
  perform assert_titles(
    '00000000-0000-0000-0000-0000000000b1',
    'Grammar-only family',
    array['All-Campus post', 'Grammar post']
  );

  perform assert_titles(
    '00000000-0000-0000-0000-0000000000c1',
    'Logic-only family',
    array['All-Campus post', 'Logic post']
  );

  perform assert_titles(
    '00000000-0000-0000-0000-0000000000d1',
    'Grammar + Rhetoric family',
    array['All-Campus post', 'Grammar post', 'Rhetoric post']
  );

  perform assert_titles(
    '00000000-0000-0000-0000-0000000000a1',
    'Administrator',
    array['All-Campus post', 'DRAFT grammar', 'Fine Arts post', 'Grammar post',
          'Logic post', 'Rhetoric post', 'Staff post']
  );
end;
$$;

\echo ''
\echo '=== Other guarantees ==='

do $$
declare
  n int;
  ok boolean;
begin
  -- A parent must not be able to post to a restricted feed.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  begin
    insert into posts (channel_id, author_id, title, published_at)
    select id, '11111111-0000-0000-0000-0000000000b1', 'Parent hijack', now()
    from channels where slug = 'grammar';
    ok := false;
  exception when insufficient_privilege or check_violation then
    ok := true;
  end;
  set local role postgres;
  if ok then
    raise notice 'PASS  %  blocked from posting to a restricted feed', rpad('Parent', 22);
  else
    raise exception 'FAIL  a parent was able to post to the Grammar feed';
  end if;

  -- A parent must not see another family's students.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  select count(*) into n from students;
  set local role postgres;
  if n = 1 then
    raise notice 'PASS  %  sees only their own student (%)', rpad('Grammar-only family', 22), n;
  else
    raise exception 'FAIL  a parent saw % student rows, expected 1', n;
  end if;

  -- Unpublished drafts are invisible to families.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000d1', true);
  set local role authenticated;
  select count(*) into n from posts where title like 'DRAFT%';
  set local role postgres;
  if n = 0 then
    raise notice 'PASS  %  cannot see unpublished drafts', rpad('Any family', 22);
  else
    raise exception 'FAIL  a family saw % draft posts', n;
  end if;

  -- Auto-membership: the two-division family is in both grade channels.
  select count(*) into n
  from memberships m
  join channels c on c.id = m.channel_id
  where m.user_id = '11111111-0000-0000-0000-0000000000d1'
    and c.grade in ('3', '11');
  if n = 2 then
    raise notice 'PASS  %  auto-joined both grade channels', rpad('Grammar + Rhetoric', 22);
  else
    raise exception 'FAIL  expected 2 grade channels, got %', n;
  end if;

  -- And not in a grade channel for a grade they have no child in.
  select count(*) into n
  from memberships m
  join channels c on c.id = m.channel_id
  where m.user_id = '11111111-0000-0000-0000-0000000000d1'
    and c.grade = '7';
  if n = 0 then
    raise notice 'PASS  %  not joined to unrelated grades', rpad('Grammar + Rhetoric', 22);
  else
    raise exception 'FAIL  family joined to grade 7 channel it has no child in';
  end if;

  -- Every division has its own feed channel, and every grade K-12 has its
  -- own channel. Regression guard: an earlier build had these in the
  -- database but filtered out of every navigation, which made them
  -- unreachable without anything failing.
  select count(*) into n
  from channels
  where kind = 'feed' and division in ('grammar', 'logic', 'rhetoric');
  if n = 3 then
    raise notice 'PASS  %  Grammar, Logic and Rhetoric each have a feed', rpad('Structure', 22);
  else
    raise exception 'FAIL  expected 3 division feeds, found %', n;
  end if;

  select count(*) into n from channels where grade is not null;
  if n = 13 then
    raise notice 'PASS  %  all 13 grades K-12 have their own channel', rpad('Structure', 22);
  else
    raise exception 'FAIL  expected 13 grade channels, found %', n;
  end if;

  -- A parent CAN post in their own grade channel (it is conversational),
  -- which is what distinguishes it from a division feed.
  select count(*) into n
  from memberships m
  join channels c on c.id = m.channel_id
  where m.user_id = '11111111-0000-0000-0000-0000000000b1'
    and c.grade = '2'
    and m.can_post;
  if n = 1 then
    raise notice 'PASS  %  can post in their own grade channel', rpad('Grammar-only family', 22);
  else
    raise exception 'FAIL  parent cannot post in their own grade channel';
  end if;
end;
$$;

\echo ''
\echo '=== Calendar visibility ==='

create or replace function assert_events(
  p_auth uuid,
  p_label text,
  p_expected text[]
) returns void
language plpgsql
as $$
declare
  got text[];
begin
  perform set_config('request.jwt.claim.sub', p_auth::text, true);
  set local role authenticated;

  select coalesce(array_agg(title order by title), '{}') into got from events;

  set local role postgres;

  if got = p_expected then
    raise notice 'PASS  %  sees: %', rpad(p_label, 22), array_to_string(got, ', ');
  else
    raise exception E'FAIL  %\n  expected: %\n  actual:   %',
      p_label, array_to_string(p_expected, ', '), array_to_string(got, ', ');
  end if;
end;
$$;

do $$
declare
  ok boolean;
begin
  -- The calendar inherits the feed's isolation because events hang off
  -- channels. If this ever diverges from the post assertions above, the two
  -- permission systems have drifted apart, which is the thing that design
  -- exists to prevent.
  perform assert_events(
    '00000000-0000-0000-0000-0000000000b1',
    'Grammar-only family',
    array['All-Campus event', 'Grammar event']
  );

  perform assert_events(
    '00000000-0000-0000-0000-0000000000d1',
    'Grammar + Rhetoric fam',
    array['All-Campus event', 'Grammar event', 'Rhetoric event']
  );

  -- A parent must not be able to schedule on a division feed.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  begin
    insert into events (channel_id, created_by, title, starts_at)
    select id, '11111111-0000-0000-0000-0000000000b1', 'Parent event', now()
    from channels where slug = 'grammar';
    ok := false;
  exception when insufficient_privilege or check_violation then
    ok := true;
  end;
  set local role postgres;
  if ok then
    raise notice 'PASS  %  blocked from scheduling on a division feed', rpad('Parent', 22);
  else
    raise exception 'FAIL  a parent scheduled an event on the Grammar feed';
  end if;
end;
$$;

\echo ''
\echo '=== Channel structure a family can actually reach ==='

do $$
declare
  rec record;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000d1', true);
  set local role authenticated;

  for rec in
    select c.name, c.kind, m.can_post
    from memberships m
    join channels c on c.id = m.channel_id
    where m.user_id = '11111111-0000-0000-0000-0000000000d1'
    order by c.sort_order
  loop
    raise notice '      %  %',
      rpad(rec.name, 24),
      case when rec.kind = 'feed' then 'announcements' else
        case when rec.can_post then 'can post' else 'read only' end end;
  end loop;

  set local role postgres;
end;
$$;

\echo ''
\echo '=== Account linking and lockdown ==='

do $$
declare
  n int;
  total int;
  ok boolean;
  linked uuid;
  kept uuid;
  other_token uuid;
begin
  -- A confirmed login attaches to the matching roster row, once.
  -- The stored email differs in case on purpose.
  insert into auth.users (id, email, email_confirmed_at) values
    ('00000000-0000-0000-0000-0000000000f1', 'new.parent@test', now());
  insert into users (id, email, first_name, last_name, role) values
    ('11111111-0000-0000-0000-0000000000f1', 'New.Parent@test', 'Nina', 'New', 'parent');

  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f1', true);
  set local role authenticated;
  select (link_my_account()).auth_user_id into linked;
  set local role postgres;

  if linked = '00000000-0000-0000-0000-0000000000f1' then
    raise notice 'PASS  %  first sign-in links the roster row', rpad('New parent', 22);
  else
    raise exception 'FAIL  link_my_account did not attach the confirmed login (got %)', linked;
  end if;

  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f1', true);
  set local role authenticated;
  select (link_my_account()).id into linked;
  set local role postgres;
  select count(*) into n from users where lower(email) = 'new.parent@test';
  if linked = '11111111-0000-0000-0000-0000000000f1' and n = 1 then
    raise notice 'PASS  %  linking again keeps the same row', rpad('New parent', 22);
  else
    raise exception 'FAIL  a second link changed the account (id %, rows %)', linked, n;
  end if;

  -- An unconfirmed login must not attach, even when the email matches.
  insert into auth.users (id, email, email_confirmed_at) values
    ('00000000-0000-0000-0000-0000000000f2', 'unconfirmed.parent@test', null);
  insert into users (id, email, first_name, last_name, role) values
    ('11111111-0000-0000-0000-0000000000f2', 'unconfirmed.parent@test', 'Una', 'Pending', 'parent');

  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f2', true);
  set local role authenticated;
  select (link_my_account()).id into linked;
  set local role postgres;
  if linked is null then
    raise notice 'PASS  %  unconfirmed email is not linked', rpad('New parent', 22);
  else
    raise exception 'FAIL  an unconfirmed login was linked';
  end if;

  -- A different confirmed person cannot take over a row that is already linked.
  insert into auth.users (id, email, email_confirmed_at) values
    ('00000000-0000-0000-0000-0000000000f3', 'someone.else@test', now());

  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f3', true);
  set local role authenticated;
  select (link_my_account()).id into linked;
  set local role postgres;
  select auth_user_id into kept from users where id = '11111111-0000-0000-0000-0000000000f1';
  if linked is null and kept = '00000000-0000-0000-0000-0000000000f1' then
    raise notice 'PASS  %  cannot take over a linked row', rpad('Someone else', 22);
  else
    raise exception 'FAIL  another login took over a linked roster row';
  end if;

  -- Grammar parent: cannot become admin, cannot edit protected fields,
  -- and still cannot see another family's students.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  begin
    update users set role = 'admin'
     where id = '11111111-0000-0000-0000-0000000000b1';
    ok := false;
  exception when insufficient_privilege or check_violation then
    ok := true;
  end;
  set local role postgres;
  if ok and exists (
    select 1 from users
     where id = '11111111-0000-0000-0000-0000000000b1' and role = 'parent'
  ) then
    raise notice 'PASS  %  cannot become an administrator', rpad('Grammar parent', 22);
  else
    raise exception 'FAIL  a parent changed their own role';
  end if;

  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  select count(*) into n from students;
  set local role postgres;
  if n = 1 then
    raise notice 'PASS  %  still sees only their own student', rpad('Grammar parent', 22);
  else
    raise exception 'FAIL  after the lockdown a parent saw % students', n;
  end if;

  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  select count(*) into n from users where email <> 'grammar.parent@test';
  set local role postgres;
  if n = 0 then
    raise notice 'PASS  %  cannot read other users'' emails', rpad('Grammar parent', 22);
  else
    raise notice 'FAIL  a parent read % other email rows', n;
    raise exception 'FAIL  a parent read other users'' emails';
  end if;

  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  select count(*) into n from staff_directory where role = 'parent';
  set local role postgres;
  if n = 0 and exists (select 1 from staff_directory where email = 'admin@test') then
    raise notice 'PASS  %  staff directory hides parents and shows staff', rpad('Grammar parent', 22);
  else
    raise exception 'FAIL  staff directory leaked parents or hid staff (parent rows %)', n;
  end if;

  select token into other_token
    from calendar_feeds
   where user_id = '11111111-0000-0000-0000-0000000000c1';

  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  select count(*) into n from calendar_feeds;
  set local role postgres;
  if n = 1 then
    raise notice 'PASS  %  sees only their own calendar link', rpad('Grammar parent', 22);
  else
    raise exception 'FAIL  a parent saw % calendar links, expected 1', n;
  end if;

  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  select count(*) into n from calendar_feeds where token = other_token;
  set local role postgres;
  if n = 0 then
    raise notice 'PASS  %  cannot read another family''s calendar token', rpad('Grammar parent', 22);
  else
    raise exception 'FAIL  a parent read another calendar token';
  end if;

  -- Ordinary self-service still works: last seen, and muting a channel.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  begin
    update users set last_seen_at = now()
     where id = '11111111-0000-0000-0000-0000000000b1';
    update memberships m set notify = false
      from channels c
     where m.channel_id = c.id and c.slug = 'all-campus'
       and m.user_id = '11111111-0000-0000-0000-0000000000b1';
    ok := true;
  exception when others then
    ok := false;
  end;
  set local role postgres;
  if ok then
    raise notice 'PASS  %  can update last seen and notification preference', rpad('Grammar parent', 22);
  else
    raise exception 'FAIL  a parent could not update an allowed field';
  end if;

  -- Cannot grant themselves All-Campus posting, and cannot post there.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  begin
    update memberships m set can_post = true
      from channels c
     where m.channel_id = c.id and c.slug = 'all-campus'
       and m.user_id = '11111111-0000-0000-0000-0000000000b1';
    ok := false;
  exception when insufficient_privilege or check_violation then
    ok := true;
  end;
  set local role postgres;
  if ok and not exists (
    select 1 from memberships m
    join channels c on c.id = m.channel_id
    where m.user_id = '11111111-0000-0000-0000-0000000000b1'
      and c.slug = 'all-campus' and m.can_post
  ) then
    raise notice 'PASS  %  cannot grant themselves All-Campus posting', rpad('Grammar parent', 22);
  else
    raise exception 'FAIL  a parent turned on All-Campus posting';
  end if;

  -- Cannot file another adult under their own family.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  begin
    insert into family_members values (
      '22222222-0000-0000-0000-0000000000b1',
      '11111111-0000-0000-0000-0000000000c1'
    );
    ok := false;
  exception when insufficient_privilege or check_violation then
    ok := true;
  end;
  set local role postgres;
  if ok then
    raise notice 'PASS  %  cannot edit family membership', rpad('Grammar parent', 22);
  else
    raise exception 'FAIL  a parent added someone to their family';
  end if;

  -- A grade parent may post an ordinary note, and may not mark it urgent.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  begin
    insert into posts (channel_id, author_id, title, body, priority, published_at)
    select id, '11111111-0000-0000-0000-0000000000b1', 'Class note', 'body', 'normal', now()
    from channels where slug = 'grade-2';
    ok := true;
  exception when others then
    ok := false;
  end;
  set local role postgres;
  if ok then
    raise notice 'PASS  %  can post an ordinary grade note', rpad('Grammar parent', 22);
  else
    raise exception 'FAIL  a parent could not post in their own grade channel';
  end if;

  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  set local role authenticated;
  begin
    insert into posts (channel_id, author_id, title, body, priority, published_at)
    select id, '11111111-0000-0000-0000-0000000000b1', 'Fake closing', 'body', 'emergency', now()
    from channels where slug = 'grade-2';
    ok := false;
  exception when insufficient_privilege or check_violation then
    ok := true;
  end;
  set local role postgres;
  if ok and not exists (select 1 from posts where title = 'Fake closing') then
    raise notice 'PASS  %  cannot send an urgent notice', rpad('Grammar parent', 22);
  else
    raise exception 'FAIL  a parent created an urgent notice';
  end if;

  -- An administrator still can.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  set local role authenticated;
  begin
    insert into posts (channel_id, author_id, title, body, priority, published_at)
    select id, '11111111-0000-0000-0000-0000000000a1', 'Real closing', 'body', 'emergency', now()
    from channels where slug = 'all-campus';
    ok := true;
  exception when others then
    ok := false;
  end;
  set local role postgres;
  if ok then
    raise notice 'PASS  %  can send an urgent notice', rpad('Administrator', 22);
  else
    raise exception 'FAIL  an administrator was blocked from an urgent notice';
  end if;

  -- The administrator still sees every account. Parents do not.
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  set local role authenticated;
  select count(*) into n from users;
  set local role postgres;
  select count(*) into total from users;
  if n = total then
    raise notice 'PASS  %  still sees every account', rpad('Administrator', 22);
  else
    raise exception 'FAIL  administrator saw % of % accounts', n, total;
  end if;
end;
$$;

\echo ''
\echo 'All assertions passed.'
\echo ''
