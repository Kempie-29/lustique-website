-- 0010_money.sql — P7: quotes become invoices, invoices get issued, paid and
-- receipted. Every rule lives here: draft → issue (number + frozen bank
-- details) → send (outbox, human only) → payment (admin or service).
--
-- Run after 0009.

-- ── Invoice shape ──────────────────────────────────────────────────────────
alter table lux.invoices
  add column if not exists created_by uuid,
  add column if not exists vat_rate   numeric not null default 0,
  add column if not exists deposit_cents int,
  add column if not exists kind       text not null default 'final';

alter table lux.payments add column if not exists raw jsonb;

-- A draft has no number yet: the number is assigned by issue_invoice().
alter table lux.invoices alter column number drop not null;
alter table lux.invoices drop constraint if exists invoices_number_key;
create unique index if not exists invoices_number_idx
  on lux.invoices (number) where number is not null;

-- Invoices join quotes at the human gate: only the owner may send one.
update lux.agent_policies
   set level = 4,
       demoted_reason = 'P7: invoices are sent by a human, like quotes'
 where action_type = 'invoice_send' and level <> 4;

-- ── Numbering: gap-free, per month, advisory-locked ────────────────────────
-- The sequence from 0003 incremented even on a rolled-back transaction, which
-- leaves gaps. The counter lives in lux.settings instead and moves inside the
-- issuing transaction only.
create or replace function lux.next_invoice_number()
returns text language plpgsql security definer set search_path = lux, public as $$
declare
  v_period text := to_char(now(), 'YYMM');
  v_key    text := 'invoice_counter:' || v_period;
  v_n      int;
begin
  perform pg_advisory_xact_lock(hashtext('lux.invoice_number'));

  select coalesce((value->>'n')::int, 0) into v_n from lux.settings where key = v_key;
  v_n := coalesce(v_n, 0) + 1;

  insert into lux.settings (key, value, updated_at)
  values (v_key, jsonb_build_object('n', v_n), now())
  on conflict (key) do update set value = jsonb_build_object('n', v_n), updated_at = now();

  return 'LQ-INV-' || v_period || '-' || lpad(v_n::text, 4, '0');
end;
$$;
revoke all on function lux.next_invoice_number() from public;
drop sequence if exists lux.invoice_number_seq;

-- ── Line items: validated once, reused everywhere ──────────────────────────
create or replace function lux.invoice_lines(p_line_items jsonb)
returns jsonb language plpgsql immutable set search_path = lux, public as $$
declare
  v_out   jsonb := '[]'::jsonb;
  v_line  jsonb;
  v_name  text;
  v_qty   int;
  v_unit  int;
  v_total int := 0;
begin
  if p_line_items is null or jsonb_typeof(p_line_items) <> 'array'
     or jsonb_array_length(p_line_items) = 0 then
    raise exception 'an invoice needs at least one line item';
  end if;

  for v_line in select * from jsonb_array_elements(p_line_items) loop
    v_name := btrim(coalesce(v_line->>'name', ''));
    if v_name = '' then raise exception 'every line item needs a name'; end if;

    v_qty  := coalesce((v_line->>'qty')::int, 1);
    v_unit := coalesce((v_line->>'unit_cents')::int, 0);
    if v_qty <= 0 then raise exception 'a line quantity must be positive'; end if;
    if v_unit < 0 then raise exception 'a line price cannot be negative'; end if;

    v_out := v_out || jsonb_build_object('name', v_name, 'qty', v_qty,
                                         'unit_cents', v_unit, 'amount_cents', v_qty * v_unit);
    v_total := v_total + v_qty * v_unit;
  end loop;

  return jsonb_build_object('lines', v_out, 'total_cents', v_total);
end;
$$;
revoke all on function lux.invoice_lines(jsonb) from public;

-- ── Draft an invoice ───────────────────────────────────────────────────────
create or replace function lux.create_invoice(
  p_request    uuid,
  p_line_items jsonb,
  p_due        date default null,
  p_kind       text default 'final',
  p_vat_rate   numeric default 0
) returns uuid language plpgsql security definer set search_path = lux, public as $$
declare
  v_id    uuid;
  v_lines jsonb;
  v_total int;
  v_email text;
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;
  if p_kind not in ('deposit', 'final') then
    raise exception 'kind must be deposit or final (got %)', coalesce(p_kind, 'null');
  end if;

  select email into v_email from lux.booking_requests where id = p_request;

  select (l->'lines'), (l->>'total_cents')::int into v_lines, v_total
    from (select lux.invoice_lines(p_line_items) as l) x;

  insert into lux.invoices
    (number, request_id, client_email, line_items, total_cents, due_date, status,
     kind, vat_rate, deposit_cents, created_by)
  values (null, p_request, v_email, v_lines, v_total, coalesce(p_due, current_date + 14),
          'draft', p_kind, coalesce(p_vat_rate, 0),
          case when p_kind = 'deposit' then v_total end, auth.uid())
  returning id into v_id;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (auth.uid(), 'human', 'invoice.created', 'invoices', v_id::text,
          jsonb_build_object('kind', p_kind, 'total_cents', v_total));

  return v_id;
end;
$$;

-- ── Issue: assign the number, freeze the bank details ──────────────────────
create or replace function lux.issue_invoice(p_id uuid)
returns jsonb language plpgsql security definer set search_path = lux, public as $$
declare
  v_inv    lux.invoices;
  v_bank   jsonb;
  v_number text;
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;

  select * into v_inv from lux.invoices where id = p_id for update;
  if not found then raise exception 'no such invoice'; end if;
  if v_inv.status <> 'draft' or v_inv.number is not null then
    raise exception 'invoice % is already issued', coalesce(v_inv.number, p_id::text);
  end if;

  select value into v_bank from lux.settings where key = 'bank_details';
  if v_bank is null or coalesce(btrim(v_bank->>'account'), '') = '' then
    raise exception 'set the bank details before issuing an invoice';
  end if;

  v_number := lux.next_invoice_number();

  update lux.invoices
     set number = v_number, bank_snapshot = v_bank, issued_at = now(), status = 'sent'
   where id = p_id;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, before, after)
  values (auth.uid(), 'human', 'invoice.issued', 'invoices', p_id::text, to_jsonb(v_inv),
          jsonb_build_object('number', v_number));

  return jsonb_build_object('ok', true, 'number', v_number);
end;
$$;

-- ── Send: the human gate (same shape as send_quote) ────────────────────────
create or replace function lux.queue_invoice_email(
  p_id uuid, p_to text, p_subject text, p_body text
) returns uuid language plpgsql security definer set search_path = lux, public as $$
declare
  v_inv lux.invoices;
  v_id  uuid;
begin
  if lux.caller_is_service() then
    raise exception 'invoices are sent by a human';
  end if;
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;

  select * into v_inv from lux.invoices where id = p_id;
  if not found then raise exception 'no such invoice'; end if;
  if v_inv.number is null then raise exception 'issue the invoice before sending it'; end if;
  if coalesce(btrim(p_to), '') = '' then raise exception 'an email address is required'; end if;

  insert into lux.outbox (kind, to_email, subject, body, request_id, invoice_id, approved_by, approved_at)
  values ('invoice', btrim(p_to), p_subject, p_body, v_inv.request_id, p_id, auth.uid(), now())
  returning id into v_id;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (auth.uid(), 'human', 'invoice.queued', 'invoices', p_id::text,
          jsonb_build_object('outbox_id', v_id));

  return v_id;
end;
$$;

-- ── Payments ───────────────────────────────────────────────────────────────
create or replace function lux.record_payment(
  p_invoice   uuid,
  p_amount    int,
  p_method    text default 'eft',
  p_reference text default null,
  p_paid_at   timestamptz default now(),
  p_raw       jsonb default null
) returns jsonb language plpgsql security definer set search_path = lux, public as $$
declare
  v_inv  lux.invoices;
  v_paid int;
  v_bal  int;
begin
  if not (lux.caller_is_admin() or lux.caller_is_service()) then
    raise exception 'admin only';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'a payment must be a positive amount';
  end if;
  if p_method not in ('card', 'eft', 'cash') then
    raise exception 'method must be card, eft or cash (got %)', coalesce(p_method, 'null');
  end if;

  select * into v_inv from lux.invoices where id = p_invoice for update;
  if not found then raise exception 'no such invoice'; end if;
  if v_inv.number is null then raise exception 'issue the invoice before recording a payment'; end if;

  insert into lux.payments (invoice_id, request_id, amount_cents, method, status, reference, paid_at, raw)
  values (p_invoice, v_inv.request_id, p_amount, p_method, 'paid',
          nullif(btrim(coalesce(p_reference, '')), ''), coalesce(p_paid_at, now()), p_raw);

  select coalesce(sum(amount_cents), 0) into v_paid
    from lux.payments where invoice_id = p_invoice and status = 'paid';
  v_bal := greatest(v_inv.total_cents - v_paid, 0);

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (auth.uid(), case when lux.caller_is_service() then 'agent' else 'human' end,
          'payment.recorded', 'invoices', p_invoice::text,
          jsonb_build_object('amount_cents', p_amount, 'method', p_method,
                             'paid_cents', v_paid, 'balance_cents', v_bal));

  if v_bal = 0 then
    update lux.invoices
       set status = 'paid', paid_at = coalesce(paid_at, coalesce(p_paid_at, now()))
     where id = p_invoice;

    insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
    values (auth.uid(), 'human', 'invoice.paid', 'invoices', p_invoice::text,
            jsonb_build_object('paid_cents', v_paid));
  end if;

  return jsonb_build_object('ok', true, 'paid_cents', v_paid, 'balance_cents', v_bal,
                            'invoice_status', case when v_bal = 0 then 'paid' else v_inv.status::text end);
end;
$$;

-- "It was paid in full" — records whatever is still outstanding as an EFT.
create or replace function lux.mark_invoice_paid(p_id uuid)
returns jsonb language plpgsql security definer set search_path = lux, public as $$
declare
  v_inv  lux.invoices;
  v_paid int;
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;

  select * into v_inv from lux.invoices where id = p_id;
  if not found then raise exception 'no such invoice'; end if;
  if v_inv.number is null then raise exception 'issue the invoice first'; end if;

  select coalesce(sum(amount_cents), 0) into v_paid
    from lux.payments where invoice_id = p_id and status = 'paid';
  if v_paid >= v_inv.total_cents then
    raise exception 'invoice % is already paid', v_inv.number;
  end if;

  return lux.record_payment(p_id, v_inv.total_cents - v_paid, 'eft', 'marked paid');
end;
$$;

-- ── Outbox: retries and failures ───────────────────────────────────────────
alter table lux.outbox add column if not exists attempts int not null default 0;

-- Replaces the 0006 version: a row is given up on after five failed attempts.
create or replace function lux.claim_outbox(p_limit int default 10)
returns setof lux.outbox language plpgsql security definer set search_path = lux, public as $$
begin
  if not lux.caller_is_service() then raise exception 'service role only'; end if;

  return query
  update lux.outbox o
     set claimed_at = now(), attempts = o.attempts + 1
   where o.id in (
     select id from lux.outbox
      where sent_at is null and cancelled_at is null and claimed_at is null
        and approved_by is not null and run_after <= now() and attempts < 5
      order by created_at asc
      limit p_limit
      for update skip locked
   )
  returning o.*;
end;
$$;

-- The worker could not send it: release the claim and back off.
create or replace function lux.fail_outbox(p_id uuid, p_error text)
returns void language plpgsql security definer set search_path = lux, public as $$
begin
  if not lux.caller_is_service() then raise exception 'service role only'; end if;

  update lux.outbox
     set claimed_at = null,
         error = left(coalesce(p_error, 'send failed'), 500),
         run_after = now() + (greatest(attempts, 1) * interval '2 minutes')
   where id = p_id and sent_at is null and cancelled_at is null;
end;
$$;

-- ── Bank details (frozen onto an invoice at issue) ─────────────────────────
create or replace function lux.save_bank_details(p jsonb)
returns void language plpgsql security definer set search_path = lux, public as $$
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;
  if p is null or coalesce(btrim(p->>'account'), '') = ''
     or coalesce(btrim(p->>'name'), '') = '' then
    raise exception 'bank details need at least an account name and number';
  end if;

  insert into lux.settings (key, value, updated_by, updated_at)
  values ('bank_details', p, auth.uid(), now())
  on conflict (key) do update
    set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (auth.uid(), 'human', 'settings.bank_details', 'settings', 'bank_details', p);
end;
$$;

-- ── A bride sees her own invoices and payments ─────────────────────────────
drop policy if exists invoices_owner_read on lux.invoices;
create policy invoices_owner_read on lux.invoices
  for select to authenticated
  using (request_id in (select id from lux.booking_requests where user_id = auth.uid()));

drop policy if exists payments_owner_read on lux.payments;
create policy payments_owner_read on lux.payments
  for select to authenticated
  using (request_id in (select id from lux.booking_requests where user_id = auth.uid()));

-- ── Grants ─────────────────────────────────────────────────────────────────
grant execute on function lux.create_invoice(uuid, jsonb, date, text, numeric) to authenticated;
grant execute on function lux.issue_invoice(uuid)                                    to authenticated;
grant execute on function lux.queue_invoice_email(uuid, text, text, text)            to authenticated;
grant execute on function lux.record_payment(uuid, int, text, text, timestamptz, jsonb) to authenticated, service_role;
grant execute on function lux.mark_invoice_paid(uuid)                                to authenticated;
grant execute on function lux.save_bank_details(jsonb)                               to authenticated;
grant execute on function lux.claim_outbox(int)                                      to service_role;
grant execute on function lux.fail_outbox(uuid, text)                                to service_role;



