-- 0001_init.sql — Lustique Co. core schema (identity, funnel, messaging, audit)
--
-- Run ONCE in the Supabase SQL editor, then:
--   Project Settings → API → Exposed schemas → add `lux`
-- and promote the owner:
--   update lux.profiles set role = 'admin' where email = 'zandeline@…';
--
-- Access model: anon has NO table privileges — it may only call
-- lux.submit_enquiry(jsonb). A bride sees her own rows, an artist sees what is
-- assigned to her, `admin` (Zandeline) sees everything.

create schema if not exists lux;

create type lux.app_role as enum ('admin', 'artist', 'bride');

-- ── Regions (the multi-region seam; only Pretoria is active today) ───────────
create table lux.regions (
  id         text primary key,
  name       text not null,
  currency   text not null default 'ZAR',
  timezone   text not null default 'Africa/Johannesburg',
  origin_lat double precision,
  origin_lng double precision,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

insert into lux.regions (id, name, origin_lat, origin_lng) values
  ('pretoria', 'Pretoria', -25.7986, 28.3127);

-- ── Team roster — mirrors src/content/artists.ts ─────────────────────────────
-- NOTE: display names are pending Zandeline's confirmation; see CONTRIBUTING.
create table lux.artists (
  id            text primary key,
  name          text not null,
  role          text not null,
  bio           text,
  photo_url     text,
  skills        text[] not null default '{}',   -- hair | makeup | bridal | editorial
  contact_email text,
  active        boolean not null default true,
  sort_order    int not null default 0,
  created_at    timestamptz not null default now()
);

insert into lux.artists (id, name, role, skills, sort_order) values
  ('lindiwe',   'Lindiwe Mokoena',       'Lead Makeup Artist & Founder', '{makeup,bridal}',  1),
  ('anelle',    'Anelle van der Merwe',  'Bridal Hair Stylist',          '{hair,bridal}',    2),
  ('naledi',    'Naledi Dlamini',        'Makeup Artist',                '{makeup,bridal}',  3),
  ('chantelle', 'Chantelle Botha',       'Hair & Makeup Artist',         '{hair,makeup}',    4),
  ('zanele',    'Zanele Khumalo',        'Makeup Artist',                '{makeup,bridal}',  5),
  ('megan',     'Megan Pretorius',       'Bridal Hair Stylist',          '{hair,bridal}',    6),
  ('karabo',    'Karabo Sithole',        'Makeup & Hair Artist',         '{hair,makeup}',    7);

-- ── Profiles: one per auth user ─────────────────────────────────────────────
create table lux.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  role       lux.app_role not null default 'bride',
  full_name  text,
  email      text,
  phone      text,
  artist_id  text references lux.artists(id),   -- links an account to the roster
  created_at timestamptz not null default now()
);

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
-- new → reviewing → availability_confirmed → quote_sent → awaiting_acceptance
-- → accepted → awaiting_fee → fee_paid → contract_signed → confirmed
-- → assigned → completed        (terminal: declined, expired, cancelled)
create type lux.request_status as enum (
  'new', 'reviewing', 'availability_confirmed', 'quote_sent', 'awaiting_acceptance',
  'accepted', 'awaiting_fee', 'fee_paid', 'contract_signed', 'confirmed',
  'assigned', 'completed', 'declined', 'expired', 'cancelled'
);

create or replace function lux.gen_reference()
returns text language sql volatile as $$
  select 'LQ-' || to_char(now(), 'YYMM') || '-' ||
         upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
$$;

create table lux.booking_requests (
  id                  uuid primary key default gen_random_uuid(),
  reference           text not null unique default lux.gen_reference(),
  user_id             uuid references auth.users(id) on delete set null,
  region              text not null default 'pretoria' references lux.regions(id),
  status              lux.request_status not null default 'new',
  occasion            text,
  full_name           text,
  email               text,
  mobile              text,
  wedding_date        date,
  venue_name          text,
  venue_address       text,
  estimate_total      integer,   -- rand; the bride's own estimate, never invoiced from
  booking_fee_percent integer,
  booking_fee_amount  integer,
  assigned_artist_id  uuid references lux.profiles(id) on delete set null,
  payload             jsonb not null default '{}'::jsonb,
  notes               text,
  idempotency_key     text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index booking_requests_status_idx  on lux.booking_requests (status);
create index booking_requests_created_idx on lux.booking_requests (created_at desc);
create index booking_requests_user_idx    on lux.booking_requests (user_id);
create unique index booking_requests_idem_idx
  on lux.booking_requests (idempotency_key) where idempotency_key is not null;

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

-- A participant may only mark a message read — never rewrite what was said.
create or replace function lux.guard_message_update()
returns trigger language plpgsql security definer set search_path = lux, public as $$
begin
  if new.body is distinct from old.body
     or new.thread_id is distinct from old.thread_id
     or new.sender_id is distinct from old.sender_id
     or new.sender_role is distinct from old.sender_role then
    if coalesce(auth.jwt() ->> 'role', '') <> 'service_role'
       and coalesce(lux.current_role()::text, '') <> 'admin' then
      raise exception 'messages may only be marked as read';
    end if;
  end if;
  return new;
end;
$$;

create trigger messages_guard_update
  before update on lux.messages
  for each row execute function lux.guard_message_update();

-- ── Calendar: per-artist day blocks ─────────────────────────────────────────
create table lux.availability_blocks (
  id              uuid primary key default gen_random_uuid(),
  artist_user_id  uuid not null references auth.users(id) on delete cascade,
  date            date not null,
  status          text not null default 'hold',   -- hold | open | blocked
  note            text,
  created_at      timestamptz not null default now(),
  unique (artist_user_id, date)
);

-- ── Audit trail (every human, agent and system write) ───────────────────────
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

-- The chat lives on Supabase Realtime (Chat.tsx / MessagesPage.tsx).
do $$
begin
  alter publication supabase_realtime add table lux.messages, lux.threads, lux.booking_requests;
exception when duplicate_object then null;
end $$;

-- ── Public intake: the only thing anon can do ───────────────────────────────
-- Idempotent (same key ⇒ same enquiry), throttled per email, size-capped,
-- honeypot-aware. Returns the reference the site shows the bride.
create or replace function lux.submit_enquiry(input jsonb)
returns jsonb language plpgsql security definer set search_path = lux, public as $$
declare
  v_email text := lower(trim(coalesce(input ->> 'email', '')));
  v_idem  text := nullif(input ->> 'idempotency_key', '');
  v_id    uuid;
  v_ref   text;
begin
  if v_email = '' then raise exception 'email is required'; end if;
  if length(input::text) > 20000 then raise exception 'payload too large'; end if;
  if coalesce(input ->> 'hp', '') <> '' then raise exception 'rejected'; end if;

  if v_idem is not null then
    select id, reference into v_id, v_ref
      from lux.booking_requests where idempotency_key = v_idem limit 1;
    if v_id is not null then
      return jsonb_build_object('ok', true, 'id', v_id, 'reference', v_ref, 'duplicate', true);
    end if;
  end if;

  if (select count(*) from lux.booking_requests
        where lower(email) = v_email
          and created_at > now() - interval '10 minutes') >= 3 then
    raise exception 'too many enquiries — please try again shortly';
  end if;

  insert into lux.booking_requests (
    user_id, occasion, full_name, email, mobile, wedding_date, venue_name,
    venue_address, estimate_total, payload, idempotency_key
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
    coalesce(input -> 'payload', '{}'::jsonb),
    v_idem
  )
  returning id, reference into v_id, v_ref;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (auth.uid(), 'human', 'enquiry.created', 'booking_requests', v_id::text,
          jsonb_build_object('reference', v_ref, 'occasion', input ->> 'occasion'));

  return jsonb_build_object('ok', true, 'id', v_id, 'reference', v_ref);
end;
$$;

-- ── Role helpers (security definer: read profiles without recursing) ─────────
create or replace function lux.current_role()
returns lux.app_role language sql stable security definer set search_path = lux, public as $$
  select role from lux.profiles where id = auth.uid();
$$;

-- Only the owner (or the service role) may change role or roster link.
create or replace function lux.guard_profile()
returns trigger language plpgsql security definer set search_path = lux, public as $$
begin
  if (new.role is distinct from old.role
      or new.artist_id is distinct from old.artist_id)
     and coalesce(auth.jwt() ->> 'role', '') <> 'service_role'
     and coalesce(lux.current_role()::text, '') <> 'admin' then
    raise exception 'only the owner can change a role or roster link';
  end if;
  return new;
end;
$$;

create trigger profiles_guard
  before update on lux.profiles
  for each row execute function lux.guard_profile();

-- ── Grants ──────────────────────────────────────────────────────────────────
grant usage on schema lux to anon, authenticated;

-- Postgres grants EXECUTE on functions to PUBLIC by default; undo that first.
revoke all on all functions in schema lux from public;
grant execute on function lux.submit_enquiry(jsonb) to anon, authenticated;

grant select on lux.artists to anon, authenticated;
grant select, insert, update on lux.profiles to authenticated;
grant select, insert, update on lux.booking_requests to authenticated;
grant select, insert, update on lux.threads to authenticated;
grant select, insert, update on lux.messages to authenticated;
grant select, insert, update on lux.availability_blocks to authenticated;
grant select, insert on lux.audit_log to authenticated;
grant usage, select on sequence lux.audit_log_id_seq to authenticated;

-- ── Row level security ──────────────────────────────────────────────────────
alter table lux.artists enable row level security;
alter table lux.profiles enable row level security;
alter table lux.booking_requests enable row level security;
alter table lux.threads enable row level security;
alter table lux.messages enable row level security;
alter table lux.availability_blocks enable row level security;
alter table lux.audit_log enable row level security;

-- ── Policies ────────────────────────────────────────────────────────────────
-- artists: public read, owner write.
create policy artists_read on lux.artists
  for select to anon, authenticated using (true);
create policy artists_admin_write on lux.artists
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

-- profiles: you see and edit yourself; the owner sees and edits everyone.
create policy profiles_self_read on lux.profiles
  for select to authenticated
  using (id = auth.uid() or lux.current_role() = 'admin');
create policy profiles_self_update on lux.profiles
  for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
create policy profiles_admin_all on lux.profiles
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

-- booking_requests: owner sees all; a bride sees hers; an artist sees the ones
-- assigned to her. Only the owner moves a request along (and the RPCs).
create policy bookings_read on lux.booking_requests
  for select to authenticated
  using (
    lux.current_role() = 'admin'
    or user_id = auth.uid()
    or assigned_artist_id = auth.uid()
  );
create policy bookings_admin_write on lux.booking_requests
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

-- threads: participants and the owner.
create policy threads_read on lux.threads
  for select to authenticated
  using (
    lux.current_role() = 'admin'
    or bride_user_id = auth.uid()
    or artist_user_id = auth.uid()
  );
create policy threads_admin_write on lux.threads
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

-- messages: readable and writable only inside a thread you belong to.
create policy messages_read on lux.messages
  for select to authenticated
  using (
    exists (
      select 1 from lux.threads t
      where t.id = thread_id
        and (
          lux.current_role() = 'admin'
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
          lux.current_role() = 'admin'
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
  with check (
    exists (
      select 1 from lux.threads t
      where t.id = thread_id
        and (t.bride_user_id = auth.uid() or t.artist_user_id = auth.uid())
    )
  );
create policy messages_admin_all on lux.messages
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

-- availability: an artist manages her own calendar; the owner manages all.
create policy availability_read on lux.availability_blocks
  for select to authenticated
  using (artist_user_id = auth.uid() or lux.current_role() = 'admin');
create policy availability_self_write on lux.availability_blocks
  for all to authenticated
  using (artist_user_id = auth.uid()) with check (artist_user_id = auth.uid());
create policy availability_admin_write on lux.availability_blocks
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

-- audit_log: the owner reads it; anyone authenticated may record their own act.
create policy audit_admin_read on lux.audit_log
  for select to authenticated using (lux.current_role() = 'admin');
create policy audit_insert_self on lux.audit_log
  for insert to authenticated with check (actor_id = auth.uid());
