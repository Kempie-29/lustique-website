-- 0003_money_agent.sql — invoices, payments, contracts, the outbox, the job
-- queue, and Aria's policies / memory / usage. Run after 0002.

-- ── Money ───────────────────────────────────────────────────────────────────
create type lux.invoice_status as enum ('draft', 'sent', 'paid', 'void');

create table if not exists lux.invoices (
  id               uuid primary key default gen_random_uuid(),
  number           text not null unique,          -- LQ-INV-YYMM-####, gap-free
  request_id       uuid references lux.booking_requests(id) on delete set null,
  client_email     text,
  line_items       jsonb not null default '[]'::jsonb,
  total_cents      integer not null default 0,
  due_date         date,
  status           lux.invoice_status not null default 'draft',
  bank_snapshot    jsonb,                          -- EFT details frozen at issue
  yoco_checkout_id text,
  pdf_url          text,
  issued_at        timestamptz,
  paid_at          timestamptz,
  created_at       timestamptz not null default now()
);

create sequence if not exists lux.invoice_number_seq;

create or replace function lux.next_invoice_number()
returns text language sql volatile as $$
  select 'LQ-INV-' || to_char(now(), 'YYMM') || '-' ||
         lpad(nextval('lux.invoice_number_seq')::text, 4, '0');
$$;

create table if not exists lux.payments (
  id               uuid primary key default gen_random_uuid(),
  invoice_id       uuid references lux.invoices(id) on delete set null,
  request_id       uuid references lux.booking_requests(id) on delete set null,
  amount_cents     integer not null,
  method           text not null default 'card',   -- card | eft | cash
  status           text not null default 'pending',-- pending | paid | failed | refunded
  yoco_checkout_id text,
  reference        text,
  paid_at          timestamptz,
  created_at       timestamptz not null default now()
);

create table if not exists lux.contracts (
  id         uuid primary key default gen_random_uuid(),
  request_id uuid references lux.booking_requests(id) on delete cascade,
  version    int not null default 1,
  body_md    text,
  sent_at    timestamptz,
  signed_at  timestamptz,
  signature  text,
  created_at timestamptz not null default now()
);

-- ── Outbox: every outbound email/message waits here first ────────────────────
-- approved_by is required to send: the gate is a column, not a promise.
create table if not exists lux.outbox (
  id               uuid primary key default gen_random_uuid(),
  kind             text not null,                  -- acknowledgement | quote | invoice | reminder | review_ask
  to_email         text not null,
  subject          text,
  body             text not null,
  request_id       uuid references lux.booking_requests(id) on delete set null,
  invoice_id       uuid references lux.invoices(id) on delete set null,
  approved_by      uuid references auth.users(id) on delete set null,
  approved_at      timestamptz,
  cancelled_at     timestamptz,
  run_after        timestamptz not null default now(),
  sent_at          timestamptz,
  provider_id      text,
  error            text,
  created_at       timestamptz not null default now()
);

create index outbox_pending_idx on lux.outbox (run_after)
  where sent_at is null and cancelled_at is null;

-- ── Job queue: slow work runs here so Aria is never blocked ──────────────────
create table if not exists lux.jobs (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null,                       -- research | draft_quote | invoice_build | report | triage | summary
  payload     jsonb not null default '{}'::jsonb,
  status      text not null default 'queued',      -- queued | running | done | failed
  priority    int not null default 3,
  run_after   timestamptz not null default now(),
  attempts    int not null default 0,
  locked_at   timestamptz,
  dedupe_key  text,
  result      jsonb,
  error       text,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create unique index if not exists jobs_dedupe_idx
  on lux.jobs (dedupe_key) where dedupe_key is not null;
create index if not exists jobs_queue_idx on lux.jobs (status, priority, run_after);

-- ── Aria: settings, authority, memory ───────────────────────────────────────
create table if not exists lux.agent_settings (
  id                 smallint primary key default 1 check (id = 1),
  enabled            boolean not null default true,
  artist_mode        boolean not null default false,
  paused_until       timestamptz,
  daily_decision_cap int not null default 3,
  updated_at         timestamptz not null default now()
);
insert into lux.agent_settings (id) values (1) on conflict (id) do nothing;

-- The autonomy ladder as data: 0 observe · 1 propose · 2 internal+reversible
-- · 3 external templated · 4 never granted.
create table if not exists lux.agent_policies (
  action_type    text primary key,
  level          int not null default 1 check (level between 0 and 4),
  caps           jsonb not null default '{}'::jsonb,
  conditions     jsonb not null default '{}'::jsonb,
  promoted_by    uuid,
  promoted_at    timestamptz,
  demoted_reason text
);

insert into lux.agent_policies (action_type, level, caps) values
  ('enquiry_ack',     3, '{"max_per_day": 25}'),
  ('quote_draft',     1, '{}'),
  ('quote_send',      4, '{}'),
  ('invoice_draft',   1, '{}'),
  ('invoice_send',    1, '{}'),
  ('reminder_send',   1, '{}'),
  ('status_move',     2, '{"max_per_day": 20}'),
  ('assign_artist',   1, '{}'),
  ('block_date',      2, '{"max_per_day": 10}'),
  ('publish_content', 1, '{}'),
  ('tag_request',     2, '{"max_per_day": 50}'),
  ('money_move',      4, '{}'),
  ('delete_record',   4, '{}')
on conflict (action_type) do nothing;

create table if not exists lux.agent_suggestions (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null,
  title      text not null,
  body       text,
  evidence   jsonb not null default '{}'::jsonb,
  impact     text,
  confidence numeric,
  status     text not null default 'open',      -- open | approved | dismissed | snoozed | done
  dedupe_key text,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid
);
create unique index if not exists suggestions_dedupe_idx
  on lux.agent_suggestions (dedupe_key) where dedupe_key is not null;

create table if not exists lux.agent_preferences (
  id         uuid primary key default gen_random_uuid(),
  rule       text not null,                       -- "quotes always include a trial"
  scope      text,
  confidence numeric not null default 0.6,
  source     text,                                -- explicit | inferred | weekly_review
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists lux.agent_feedback (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null,                       -- edit | dismiss | correction | praise
  context    text,
  correction text,
  created_at timestamptz not null default now()
);

create table if not exists lux.agent_episodes (
  id         uuid primary key default gen_random_uuid(),
  summary    text not null,
  tokens     int,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists lux.agent_reflections (
  id         uuid primary key default gen_random_uuid(),
  week_start date not null,
  critique   text,
  proposal   jsonb,
  created_at timestamptz not null default now()
);

create table if not exists lux.agent_questions (
  id             uuid primary key default gen_random_uuid(),
  question       text not null,
  options        jsonb,
  default_choice text,
  status         text not null default 'open',   -- open | answered | dropped
  asked_at       timestamptz not null default now(),
  answered_at    timestamptz
);

create table if not exists lux.agent_usage (
  id               bigserial primary key,
  day              date not null default current_date,
  model            text not null,
  route            text not null default 'deepseek',  -- local | deepseek
  tokens_in        int not null default 0,
  tokens_out       int not null default 0,
  cache_hit_tokens int not null default 0,
  cost_usd         numeric(10,6) not null default 0,
  created_at       timestamptz not null default now()
);
create index if not exists agent_usage_day_idx on lux.agent_usage (day);

create table if not exists lux.agent_notifications (
  id         uuid primary key default gen_random_uuid(),
  title      text not null,
  body       text,
  severity   text not null default 'info',        -- info | attention | urgent
  read_at    timestamptz,
  created_at timestamptz not null default now()
);

-- executed instructions (Zandeline said "do it" — recorded, single-use)
create table if not exists lux.agent_instructions (
  id          uuid primary key default gen_random_uuid(),
  thread_id   uuid,
  verbatim    text not null,
  action_type text not null,
  expires_at  timestamptz not null default now() + interval '10 minutes',
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);

-- prompt-coaching telemetry (the "How you ask" chart)
create table if not exists lux.coaching_events (
  id                bigserial primary key,
  clarity           int,
  clarified         boolean not null default false,
  corrected         boolean not null default false,
  first_try_success boolean not null default false,
  features          jsonb not null default '{}'::jsonb,
  created_at        timestamptz not null default now()
);

create table if not exists lux.coaching_weekly (
  week_start    date primary key,
  clarity_avg   numeric,
  clarified_pct numeric,
  first_try_pct numeric,
  turns_avg     numeric,
  notes         text
);

-- Which task goes to which tool: the VPS lane is the default.
create table if not exists lux.model_routing (
  task  text primary key,
  route text not null default 'local',            -- local | deepseek
  model text not null,
  notes text
);

insert into lux.model_routing (task, route, model, notes) values
  ('intent_classify',      'local',    'granite3:3b',      'VPS Ollama'),
  ('pii_redact',           'local',    'granite3:3b',      'VPS Ollama — before DeepSeek'),
  ('lang_detect',          'local',    'granite3:3b',      'VPS Ollama'),
  ('summary_short',        'local',    'granite3:3b',      'VPS Ollama'),
  ('embed',                'local',    'nomic-embed-text', 'VPS Ollama'),
  ('web_search',           'local',    'searxng',          'VPS SearXNG'),
  ('page_read',            'local',    'browserless',      'VPS Browserless'),
  ('small_fallback',       'local',    'qwen3.5:0.8b',     'VPS Ollama — degraded mode'),
  ('draft_client_message', 'deepseek', 'deepseek-flash',   'only after redaction'),
  ('plan',                 'deepseek', 'deepseek-flash',   ''),
  ('critic',               'deepseek', 'deepseek-flash',   'second chair — high stakes only'),
  ('weekly_reflection',    'deepseek', 'deepseek-flash',   '')
on conflict (task) do nothing;

-- ── Access: everything in this file is owner-only through PostgREST ─────────
-- (n8n uses the service role, which bypasses RLS by design; every RPC it calls
-- checks auth.jwt()->>'role' before doing anything.)
do $$
declare t text;
begin
  foreach t in array array[
    'invoices','payments','contracts','outbox','jobs',
    'agent_settings','agent_policies','agent_suggestions','agent_preferences',
    'agent_feedback','agent_episodes','agent_reflections','agent_questions',
    'agent_usage','agent_notifications','agent_instructions',
    'coaching_events','coaching_weekly','model_routing'
  ]
  loop
    execute format('alter table lux.%I enable row level security', t);
    execute format('grant select on lux.%I to authenticated', t);
    execute format(
      'create policy %I on lux.%I for all to authenticated '
      || 'using (lux.current_role() = ''admin'') with check (lux.current_role() = ''admin'')',
      t || '_admin', t);
  end loop;
end $$;

grant usage, select on sequence lux.agent_usage_id_seq, lux.coaching_events_id_seq
  to authenticated;