-- 0006_api.sql — the RPC API (P3). Every write goes through a function that
-- checks who is calling, so the rules live in the database, not in a prompt.
--
-- Callers: 'admin' (Zandeline's JWT) · 'service_role' (n8n / Aria)
--          · 'artist' / 'bride' (no write access to requests).

create or replace function lux.caller_is_admin()
returns boolean language sql stable security definer set search_path = lux, public as $$
  select coalesce(lux.current_role()::text, '') = 'admin';
$$;

create or replace function lux.caller_is_service()
returns boolean language sql stable set search_path = lux, public as $$
  select coalesce(auth.jwt() ->> 'role', '') = 'service_role';
$$;

-- ── The snapshot Aria reads: one small, deterministic JSON ───────────────────
create or replace function lux.snapshot()
returns jsonb language plpgsql stable security definer set search_path = lux, public as $$
begin
  if not (lux.caller_is_admin() or lux.caller_is_service()) then
    raise exception 'admin only';
  end if;

  return jsonb_build_object(
    'today', current_date,
    'new_enquiries',      (select count(*) from lux.booking_requests where status = 'new'),
    'in_review',          (select count(*) from lux.booking_requests where status = 'reviewing'),
    'awaiting_acceptance',(select count(*) from lux.booking_requests where status in ('quote_sent','awaiting_acceptance')),
    'confirmed_upcoming', (select count(*) from lux.booking_requests where status in ('confirmed','assigned') and wedding_date >= current_date),
    'weddings_next_7d',   (select count(*) from lux.booking_requests where wedding_date between current_date and current_date + 7),
    'oldest_new_hours',   (select coalesce(round(max(extract(epoch from now() - created_at) / 3600)), 0)
                             from lux.booking_requests where status = 'new'),
    'pipeline_value',     (select coalesce(sum(estimate_total), 0) from lux.booking_requests
                             where status not in ('completed','declined','expired','cancelled')),
    'enquiries_7d',       (select count(*) from lux.booking_requests where created_at > now() - interval '7 days'),
    'unpaid_invoices',    (select count(*) from lux.invoices where status = 'sent'),
    'open_tasks',         (select count(*) from lux.tasks where status = 'open'),
    'generated_at',       now()
  );
end;
$$;

-- ── Job queue (slow work must never block Aria) ─────────────────────────────
create or replace function lux.enqueue(p_kind text, p_payload jsonb, p_dedupe text default null)
returns uuid language plpgsql security definer set search_path = lux, public as $$
declare v_id uuid;
begin
  if not (lux.caller_is_admin() or lux.caller_is_service()) then
    raise exception 'admin only';
  end if;

  insert into lux.jobs (kind, payload, dedupe_key, created_by)
  values (p_kind, coalesce(p_payload, '{}'::jsonb), p_dedupe, auth.uid())
  on conflict (dedupe_key) where dedupe_key is not null do nothing
  returning id into v_id;

  if v_id is null then
    select id into v_id from lux.jobs where dedupe_key = p_dedupe limit 1;
  end if;
  return v_id;
end;
$$;

-- Service role only: the worker claims up to N jobs, skipping locked rows.
create or replace function lux.claim_jobs(p_limit int default 5)
returns setof lux.jobs language plpgsql security definer set search_path = lux, public as $$
begin
  if not lux.caller_is_service() then raise exception 'service role only'; end if;

  return query
  update lux.jobs j
     set status = 'running', locked_at = now(), attempts = j.attempts + 1, updated_at = now()
   where j.id in (
     select id from lux.jobs
      where status = 'queued' and run_after <= now()
      order by priority asc, run_after asc
      limit p_limit
      for update skip locked
   )
  returning j.*;
end;
$$;

create or replace function lux.finish_job(p_id uuid, p_result jsonb default null, p_error text default null)
returns void language plpgsql security definer set search_path = lux, public as $$
begin
  if not lux.caller_is_service() then raise exception 'service role only'; end if;

  update lux.jobs
     set status = case when p_error is null then 'done'
                       when attempts >= 3 then 'failed' else 'queued' end,
         result = coalesce(p_result, result),
         error  = p_error,
         locked_at = null,
         run_after = case when p_error is null then run_after
                          else now() + (attempts * interval '2 minutes') end,
         updated_at = now()
   where id = p_id;
end;
$$;

-- ── Outbox: the human gate lives here ───────────────────────────────────────
alter table lux.outbox add column if not exists claimed_at timestamptz;

-- Aria drafts a quote; only a human admin can approve it for sending.
create or replace function lux.send_quote(
  p_request uuid, p_to text, p_subject text, p_body text
) returns uuid language plpgsql security definer set search_path = lux, public as $$
declare v_id uuid;
begin
  if lux.caller_is_service() then
    raise exception 'quotes are sent by a human';
  end if;
  if not lux.caller_is_admin() then
    raise exception 'only the owner can send a quote';
  end if;

  insert into lux.outbox (kind, to_email, subject, body, request_id, approved_by, approved_at)
  values ('quote', p_to, p_subject, p_body, p_request, auth.uid(), now())
  returning id into v_id;

  update lux.booking_requests set status = 'quote_sent' where id = p_request;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (auth.uid(), 'human', 'quote.approved', 'booking_requests', p_request::text,
          jsonb_build_object('outbox_id', v_id));

  return v_id;
end;
$$;

-- The worker (service role) takes approved rows only.
create or replace function lux.claim_outbox(p_limit int default 10)
returns setof lux.outbox language plpgsql security definer set search_path = lux, public as $$
begin
  if not lux.caller_is_service() then raise exception 'service role only'; end if;

  return query
  update lux.outbox o
     set claimed_at = now()
   where o.id in (
     select id from lux.outbox
      where sent_at is null and cancelled_at is null and claimed_at is null
        and approved_by is not null and run_after <= now()
      order by created_at asc
      limit p_limit
      for update skip locked
   )
  returning o.*;
end;
$$;

create or replace function lux.mark_outbox_sent(p_id uuid, p_provider_id text default null)
returns void language plpgsql security definer set search_path = lux, public as $$
begin
  if not lux.caller_is_service() then raise exception 'service role only'; end if;
  update lux.outbox set sent_at = now(), provider_id = p_provider_id where id = p_id;
end;
$$;

-- The 60-second hold-to-undo: cancels anything not yet sent.
create or replace function lux.cancel_outbox(p_id uuid)
returns boolean language plpgsql security definer set search_path = lux, public as $$
declare v_ok boolean;
begin
  if not lux.caller_is_admin() then raise exception 'only the owner can cancel a send'; end if;

  update lux.outbox set cancelled_at = now()
   where id = p_id and sent_at is null and cancelled_at is null
  returning true into v_ok;

  if coalesce(v_ok, false) then
    insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id)
    values (auth.uid(), 'human', 'outbox.cancelled', 'outbox', p_id::text);
  end if;
  return coalesce(v_ok, false);
end;
$$;

-- ── Admin moves on a request ────────────────────────────────────────────────
create or replace function lux.set_request_status(p_id uuid, p_status lux.request_status, p_note text default null)
returns void language plpgsql security definer set search_path = lux, public as $$
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;

  update lux.booking_requests
     set status = p_status, notes = coalesce(p_note, notes)
   where id = p_id;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (auth.uid(), 'human', 'request.status', 'booking_requests', p_id::text,
          jsonb_build_object('status', p_status, 'note', p_note));
end;
$$;

create or replace function lux.assign_artist(p_request uuid, p_artist uuid)
returns void language plpgsql security definer set search_path = lux, public as $$
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;

  update lux.booking_requests set assigned_artist_id = p_artist where id = p_request;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (auth.uid(), 'human', 'request.assign', 'booking_requests', p_request::text,
          jsonb_build_object('artist', p_artist));
end;
$$;

-- ── Reports ─────────────────────────────────────────────────────────────────
create or replace function lux.revenue_summary(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = lux, public as $$
begin
  if not (lux.caller_is_admin() or lux.caller_is_service()) then raise exception 'admin only'; end if;

  return jsonb_build_object(
    'from', p_from, 'to', p_to,
    'quoted', (select coalesce(sum(estimate_total), 0) from lux.booking_requests
                where wedding_date between p_from and p_to
                  and status not in ('declined','expired','cancelled')),
    'collected_cents', (select coalesce(sum(amount_cents), 0) from lux.payments
                         where status = 'paid' and paid_at::date between p_from and p_to),
    'confirmed', (select count(*) from lux.booking_requests
                   where wedding_date between p_from and p_to
                     and status in ('confirmed','assigned','completed'))
  );
end;
$$;

-- ── Grants ──────────────────────────────────────────────────────────────────
grant usage on schema lux to service_role;
grant all on all tables in schema lux to service_role;
grant all on all sequences in schema lux to service_role;
grant execute on all functions in schema lux to service_role;

grant execute on function lux.snapshot() to authenticated;
grant execute on function lux.enqueue(text, jsonb, text) to authenticated;
grant execute on function lux.send_quote(uuid, text, text, text) to authenticated;
grant execute on function lux.cancel_outbox(uuid) to authenticated;
grant execute on function lux.set_request_status(uuid, lux.request_status, text) to authenticated;
grant execute on function lux.assign_artist(uuid, uuid) to authenticated;
grant execute on function lux.revenue_summary(date, date) to authenticated;
