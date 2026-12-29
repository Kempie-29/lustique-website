-- 0013_money_followups.sql — P7 follow-up: void an invoice.
--
-- Voiding is only allowed while nothing has been paid against the invoice —
-- a paid invoice would need a refund first. The row is kept (status = 'void'),
-- so the number stays consumed and the audit trail is intact.

create or replace function lux.void_invoice(p_id uuid)
returns boolean language plpgsql security definer set search_path = lux, public as $$
declare
  v_inv  lux.invoices;
  v_paid int;
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;

  select * into v_inv from lux.invoices where id = p_id for update;
  if not found then raise exception 'no such invoice'; end if;
  if v_inv.status = 'void' then return false; end if;

  select coalesce(sum(amount_cents), 0) into v_paid
    from lux.payments where invoice_id = p_id and status = 'paid';
  if v_paid > 0 then
    raise exception 'invoice % has payments recorded — refund or adjust them first',
      coalesce(v_inv.number, p_id::text);
  end if;

  update lux.invoices set status = 'void' where id = p_id;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, before, after)
  values (auth.uid(), 'human', 'invoice.voided', 'invoices', p_id::text, to_jsonb(v_inv),
          jsonb_build_object('status', 'void'));

  return true;
end;
$$;
grant execute on function lux.void_invoice(uuid) to authenticated;

-- record_payment (from 0010) now refuses a void invoice.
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
  if v_inv.status = 'void' then
    raise exception 'invoice % is void', v_inv.number;
  end if;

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
grant execute on function lux.record_payment(uuid, int, text, text, timestamptz, jsonb) to authenticated, service_role;
