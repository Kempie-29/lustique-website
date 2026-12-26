-- 0001_init.sql — Lustique Co. core schema (funnel + messaging + audit)
--
-- Apply in the Supabase SQL editor, then expose the `lux` schema:
--   Project Settings → API → Exposed schemas → add `lux`.
-- All access is RLS-scoped; the anon key can only file an enquiry.

create schema if not exists lux;

-- ── Roles ────────────────────────────────────────────────────────────────────
create type lux.app_role as enum ('owner', 'artist', 'bride');

-- ── Team roster: the 7 artists (mirrors src/content/artists.ts) ─────────────
create table lux.artists (
  id         text primary key,
  name       text not null,
  role       text not null,
  bio        text,
  photo_url  text,
  active     boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

insert into lux.artists (id, name, role, sort_order) values
  ('lindiwe',   'Lindiwe Mokoena',       'Lead Makeup Artist & Founder', 1),
  ('anelle',    'Anelle van der Merwe',  'Bridal Hair Stylist',          2),
  ('naledi',    'Naledi Dlamini',        'Makeup Artist',                3),
  ('chantelle', 'Chantelle Botha',       'Hair & Makeup Artist',         4),
  ('zanele',    'Zanele Khumalo',        'Makeup Artist',                5),
  ('megan',     'Megan Pretorius',       'Bridal Hair Stylist',          6),
  ('karabo',    'Karabo Sithole',        'Makeup & Hair Artist',         7);

-- ── Profiles: one per auth user ─────────────────────────────────────────────
create table lux.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  role       lux.app_role not null default 'bride',
  full_name  text,
  email      text,
  phone      text,
  artist_id  text references lux.artists(id),
  created_at timestamptz not null default now()
);

-- Every new auth user gets a profile (role defaults to bride).
create or replace function lux.handle_new_user()
returns trigger language plpgsql security definer set search_path = lux, public as $$
begin
  insert into lux.profiles (id, email, full_name)
  values (new.id, new.email, new.raw_user_meta_data ->> 'full_name')
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function lux.handle_new_user();

-- ── The booking funnel ──────────────────────────────────────────────────────
-- One row per enquiry; the status walks the deliberate human-gated flow:
--   new → reviewing → quote_sent → awaiting_acceptance → accepted
--       → awaiting_fee → fee_paid → contract_signed → confirmed → assigned → completed
create type lux.request_status as enum (
  'new', 'reviewing', 'quote_sent', 'awaiting_acceptance', 'accepted',
  'awaiting_fee', 'fee_paid', 'contract_signed', 'confirmed', 'assigned',
  'completed', 'declined', 'expired', 'cancelled'
);

create or replace function lux.gen_reference()
returns text language sql volatile as $$
  select 'LQ-' || to_char(now(), 'YYMM') || '-' ||
         upper(substr(md5(random()::text || clock_timestamp()::text), 1, 4));
$$;

create table lux.booking_requests (
  id                  uuid primary key default gen_random_uuid(),
  reference           text not null unique default lux.gen_reference(),
  user_id             uuid references auth.users(id) on delete set null,
  status              lux.request_status not null default 'new',
  occasion            text,
  full_name           text,
  email               text,
  mobile              text,
  wedding_date        date,
  venue_name          text,
  venue_address       text,
  estimate_total      integer,          -- rand, the bride's self-serve figure
  booking_fee_percent integer,
  booking_fee_amount  integer,
  assigned_artist_id  text references lux.artists(id),
  payload             jsonb not null default '{}'::jsonb,
  notes               text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index booking_requests_status_idx on lux.booking_requests (status);
create index booking_requests_created_idx on lux.booking_requests (created_at desc);
create index booking_requests_user_idx on lux.booking_requests (user_id);

create or replace function lux.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger booking_requests_touch
  before update on lux.booking_requests
  for each row execute function lux.touch_updated_at();

-- ── Messaging ───────────────────────────────────────────────────────────────
create table lux.threads (
  id              uuid primary key default gen_random_uuid(),
  request_id      uuid references lux.booking_requests(id) on delete set null,
  bride_user_id   uuid references auth.users(id) on delete set null,
  artist_user_id  uuid references auth.users(id) on delete set null,
  subject         text,
  last_message_at timestamptz not null default now(),
  created_at      timestamptz not null default now()
);

create table lux.messages (
  id          uuid primary key default gen_random_uuid(),
  thread_id   uuid not null references lux.threads(id) on delete cascade,
  sender_id   uuid references auth.users(id) on delete set null,
  sender_role text,
  body        text not null,
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);

create index messages_thread_idx on lux.messages (thread_id, created_at);

create or replace function lux.touch_thread()
returns trigger language plpgsql security definer set search_path = lux, public as $$
begin
  update lux.threads set last_message_at = now() where id = new.thread_id;
  return new;
end;
$$;

create trigger messages_touch_thread
  after insert on lux.messages
  for each row execute function lux.touch_thread();

-- ── Audit trail (every human and agent write) ───────────────────────────────
create table lux.audit_log (
  id         bigserial primary key,
  actor_id   uuid,
  actor_type text not null default 'human',   -- human | agent | system
  action     text not null,
  entity     text not null,
  entity_id  text,
  before     jsonb,
  after      jsonb,
  created_at timestamptz not null default now()
);

create index audit_log_created_idx on lux.audit_log (created_at desc);

-- ── Public intake: the only thing anon can do ───────────────────────────────
-- Anon has no table privileges. It may only call this function, which inserts
-- one enquiry and hands back its reference. (The site's quote form calls it.)
create or replace function lux.submit_enquiry(input jsonb)
returns jsonb language plpgsql security definer set search_path = lux, public as $$
declare
  new_id  uuid;
  new_ref text;
begin
  if coalesce(trim(input ->> 'email'), '') = '' then
    raise exception 'email is required';
  end if;

  insert into lux.booking_requests (
    user_id, occasion, full_name, email, mobile, wedding_date, venue_name,
    venue_address, estimate_total, payload
  ) values (
    auth.uid(),
    nullif(input ->> 'occasion', ''),
    nullif(input ->> 'full_name', ''),
    nullif(input ->> 'email', ''),
    nullif(input ->> 'mobile', ''),
    nullif(input ->> 'wedding_date', '')::date,
    nullif(input ->> 'venue_name', ''),
    nullif(input ->> 'venue_address', ''),
    nullif(input ->> 'estimate_total', '')::integer,
    coalesce(input -> 'payload', '{}'::jsonb)
  )
  returning id, reference into new_id, new_ref;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (auth.uid(), 'human', 'enquiry.created', 'booking_requests', new_id::text,
          jsonb_build_object('reference', new_ref, 'occasion', input ->> 'occasion'));

  return jsonb_build_object('ok', true, 'id', new_id, 'reference', new_ref);
end;
$$;

-- ── Role helpers (security definer: they read profiles without recursing) ────
create or replace function lux.current_role()
returns lux.app_role language sql stable security definer set search_path = lux, public as $$
  select role from lux.profiles where id = auth.uid();
$$;

create or replace function lux.my_artist_id()
returns text language sql stable security definer set search_path = lux, public as $$
  select artist_id from lux.profiles where id = auth.uid();
$$;

-- Only the owner (or the service role) may change a profile's role.
create or replace function lux.guard_profile_role()
returns trigger language plpgsql security definer set search_path = lux, public as $$
begin
  if new.role is distinct from old.role
     and coalesce(auth.jwt() ->> 'role', '') <> 'service_role'
     and coalesce(lux.current_role()::text, '') <> 'owner' then
    raise exception 'only the owner can change a role';
  end if;
  return new;
end;
$$;

create trigger profiles_guard_role
  before update on lux.profiles
  for each row execute function lux.guard_profile_role();

-- ── Grants ──────────────────────────────────────────────────────────────────
grant usage on schema lux to anon, authenticated;

-- anon: no table privileges at all — only the intake RPC.
grant execute on function lux.submit_enquiry(jsonb) to anon, authenticated;

grant select on lux.artists to anon, authenticated;
grant select, insert, update on lux.profiles to authenticated;
grant select, insert, update on lux.booking_requests to authenticated;
grant select, insert, update on lux.threads to authenticated;
grant select, insert, update on lux.messages to authenticated;
grant select, insert on lux.audit_log to authenticated;
grant usage, select on sequence lux.audit_log_id_seq to authenticated;

-- ── Row level security ──────────────────────────────────────────────────────
alter table lux.artists enable row level security;
alter table lux.profiles enable row level security;
alter table lux.booking_requests enable row level security;
alter table lux.threads enable row level security;
alter table lux.messages enable row level security;
alter table lux.audit_log enable row level security;

-- artists: public read, owner write.
create policy artists_read on lux.artists
  for select to anon, authenticated using (true);
create policy artists_owner_write on lux.artists
  for all to authenticated
  using (lux.current_role() = 'owner') with check (lux.current_role() = 'owner');

-- profiles: you see and edit yourself; the owner sees and edits everyone.
create policy profiles_self_read on lux.profiles
  for select to authenticated
  using (id = auth.uid() or lux.current_role() = 'owner');
create policy profiles_self_update on lux.profiles
  for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
create policy profiles_owner_all on lux.profiles
  for all to authenticated
  using (lux.current_role() = 'owner') with check (lux.current_role() = 'owner');

-- booking_requests: owner sees all; a bride sees hers; an artist sees hers
-- being worked on. Nobody but the owner can move a request along.
create policy bookings_read on lux.booking_requests
  for select to authenticated
  using (
    lux.current_role() = 'owner'
    or user_id = auth.uid()
    or assigned_artist_id = lux.my_artist_id()
  );
create policy bookings_owner_write on lux.booking_requests
  for all to authenticated
  using (lux.current_role() = 'owner') with check (lux.current_role() = 'owner');

-- threads: participants and the owner can see them.
create policy threads_read on lux.threads
  for select to authenticated
  using (
    lux.current_role() = 'owner'
    or bride_user_id = auth.uid()
    or artist_user_id = auth.uid()
  );
create policy threads_owner_write on lux.threads
  for all to authenticated
  using (lux.current_role() = 'owner') with check (lux.current_role() = 'owner');

-- messages: readable and writable only inside a thread you belong to.
create policy messages_read on lux.messages
  for select to authenticated
  using (
    exists (
      select 1 from lux.threads t
      where t.id = thread_id
        and (
          lux.current_role() = 'owner'
          or t.bride_user_id = auth.uid()
          or t.artist_user_id = auth.uid()
        )
    )
  );
create policy messages_insert on lux.messages
  for insert to authenticated
  with check (
    sender_id = auth.uid()
    and exists (
      select 1 from lux.threads t
      where t.id = thread_id
        and (
          lux.current_role() = 'owner'
          or t.bride_user_id = auth.uid()
          or t.artist_user_id = auth.uid()
        )
    )
  );
create policy messages_mark_read on lux.messages
  for update to authenticated
  using (
    exists (
      select 1 from lux.threads t
      where t.id = thread_id
        and (t.bride_user_id = auth.uid() or t.artist_user_id = auth.uid())
    )
  )
  with check (true);
create policy messages_owner_all on lux.messages
  for all to authenticated
  using (lux.current_role() = 'owner') with check (lux.current_role() = 'owner');

-- audit_log: the owner reads it; anyone authenticated may record their own act.
create policy audit_owner_read on lux.audit_log
  for select to authenticated using (lux.current_role() = 'owner');
create policy audit_insert_self on lux.audit_log
  for insert to authenticated with check (actor_id = auth.uid());
