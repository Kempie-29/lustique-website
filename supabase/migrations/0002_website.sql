-- 0002_website.sql — settings, clients, content, products, portfolio, tasks,
-- research briefs, budgets, and the media bucket. Run after 0001.

create table if not exists lux.settings (
  key        text primary key,          -- e.g. 'bank', 'hours', 'socials', 'brand_voice'
  value      jsonb not null default '{}'::jsonb,
  updated_by uuid,
  updated_at timestamptz not null default now()
);

-- clients: one row per email, upserted whenever an enquiry lands
create table if not exists lux.clients (
  id         uuid primary key default gen_random_uuid(),
  full_name  text,
  email      text not null,
  phone      text,
  notes      text,
  consent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists clients_email_idx on lux.clients (lower(email));

create or replace function lux.touch_client()
returns trigger language plpgsql security definer set search_path = lux, public as $$
begin
  if new.email is not null then
    insert into lux.clients (full_name, email, phone, consent_at)
    values (new.full_name, lower(new.email), new.mobile, now())
    on conflict ((lower(email))) do update
      set full_name  = coalesce(lux.clients.full_name, excluded.full_name),
          phone      = coalesce(lux.clients.phone, excluded.phone),
          updated_at = now();
  end if;
  return new;
end;
$$;

drop trigger if exists booking_requests_client on lux.booking_requests;
create trigger booking_requests_client
  after insert on lux.booking_requests
  for each row execute function lux.touch_client();

-- site content overrides (keyed: 'faq', 'guides', 'journal', 'testimonials', …)
create table if not exists lux.content (
  key        text primary key,
  payload    jsonb not null default '{}'::jsonb,
  updated_by uuid,
  updated_at timestamptz not null default now()
);

-- products: simple catalogue (name, price in cents, image, category)
create table if not exists lux.products (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  description text,
  price_cents integer not null check (price_cents >= 0),
  image_url   text,
  category    text,
  active      boolean not null default true,
  sort_order  int not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- portfolio: the gallery the site renders once photography exists
create table if not exists lux.portfolio (
  id         uuid primary key default gen_random_uuid(),
  title      text,
  alt        text not null default '',
  image_url  text not null,
  category   text,
  artist_id  text references lux.artists(id) on delete set null,
  sort_order int not null default 0,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

-- tasks: the to-do list Zandeline and Aria share
create table if not exists lux.tasks (
  id          uuid primary key default gen_random_uuid(),
  title       text not null,
  detail      text,
  due_date    date,
  status      text not null default 'open',      -- open | done | dropped
  priority    int not null default 3,            -- 1 = highest
  source      text not null default 'human',     -- human | aria
  request_id  uuid references lux.booking_requests(id) on delete set null,
  assigned_to uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  done_at     timestamptz
);

-- research briefs (Phase 10 / on-demand research) + their sources
create table if not exists lux.briefs (
  id         uuid primary key default gen_random_uuid(),
  question   text not null,
  body_md    text,
  confidence text,
  gaps       text,
  status     text not null default 'draft',      -- draft | ready | archived
  as_of      timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists lux.research_sources (
  id         uuid primary key default gen_random_uuid(),
  brief_id   uuid references lux.briefs(id) on delete cascade,
  url        text not null,
  title      text,
  quote      text,
  fetched_at timestamptz not null default now()
);

create table if not exists lux.budgets (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  period_start  date,
  period_end    date,
  planned_cents integer not null default 0,
  actual_cents  integer not null default 0,
  notes         text,
  created_at    timestamptz not null default now()
);

-- ── Media bucket ────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public)
values ('lux-media', 'lux-media', true)
on conflict (id) do nothing;

-- ── Grants ──────────────────────────────────────────────────────────────────
grant select on lux.content, lux.products, lux.portfolio to anon, authenticated;
grant select, insert, update, delete on
  lux.clients, lux.tasks, lux.briefs, lux.research_sources, lux.budgets, lux.settings
  to authenticated;
grant insert, update, delete on lux.content, lux.products, lux.portfolio to authenticated;

-- ── Row level security ──────────────────────────────────────────────────────
alter table lux.settings         enable row level security;
alter table lux.clients          enable row level security;
alter table lux.content          enable row level security;
alter table lux.products         enable row level security;
alter table lux.portfolio        enable row level security;
alter table lux.tasks            enable row level security;
alter table lux.briefs           enable row level security;
alter table lux.research_sources enable row level security;
alter table lux.budgets          enable row level security;

create policy settings_admin on lux.settings
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

create policy clients_admin on lux.clients
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

create policy tasks_read on lux.tasks
  for select to authenticated
  using (lux.current_role() = 'admin' or assigned_to = auth.uid());
create policy tasks_write on lux.tasks
  for all to authenticated
  using (lux.current_role() = 'admin' or assigned_to = auth.uid())
  with check (lux.current_role() = 'admin' or assigned_to = auth.uid());

create policy briefs_admin on lux.briefs
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

create policy sources_admin on lux.research_sources
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

create policy budgets_admin on lux.budgets
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

-- site content: world-readable, owner-writable
create policy content_read on lux.content
  for select to anon, authenticated using (true);
create policy content_admin on lux.content
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

create policy products_read on lux.products
  for select to anon, authenticated using (active);
create policy products_admin on lux.products
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

create policy portfolio_read on lux.portfolio
  for select to anon, authenticated using (active);
create policy portfolio_admin on lux.portfolio
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

-- media: public read, owner write (the bucket is public)
create policy lux_media_read on storage.objects
  for select to anon, authenticated using (bucket_id = 'lux-media');
create policy lux_media_admin_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'lux-media' and lux.current_role() = 'admin');
create policy lux_media_admin_update on storage.objects
  for update to authenticated
  using (bucket_id = 'lux-media' and lux.current_role() = 'admin');
create policy lux_media_admin_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'lux-media' and lux.current_role() = 'admin');
