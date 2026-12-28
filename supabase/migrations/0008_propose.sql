-- 0008_propose.sql — Aria's only write path (P5 task 4).
--
-- She may *propose*; she can never send, price or delete. This is the single
-- function her `propose` tool calls: it queues a job for the worker and records
-- a suggestion for Zandeline to Approve/Reject. Only three kinds exist, and
-- `send_quote` / `money_move` / `delete_record` (level 4) are not among them.

-- The payload arrives from a language model, so it is taken as text and parsed
-- here: a malformed payload is parked under `note` instead of failing the call.
create or replace function lux.propose(
  p_kind    text,
  p_title   text,
  p_body    text default null,
  p_payload text default '{}',
  p_dedupe  text default null
) returns jsonb language plpgsql security definer set search_path = lux, public as $$
declare
  v_job     uuid;
  v_sug     uuid;
  v_key     text;
  v_payload jsonb;
begin
  if not (lux.caller_is_admin() or lux.caller_is_service()) then
    raise exception 'admin only';
  end if;

  if p_kind is null or p_kind not in ('draft_quote', 'research', 'invoice_build') then
    raise exception 'aria can only propose draft_quote, research or invoice_build (got %)', coalesce(p_kind, 'null');
  end if;

  begin
    v_payload := coalesce(nullif(btrim(p_payload), ''), '{}')::jsonb;
  exception when others then
    v_payload := jsonb_build_object('note', p_payload);
  end;

  v_job := lux.enqueue(p_kind, v_payload, p_dedupe);
  v_key := case when p_dedupe is null then null else 'sug:' || p_dedupe end;

  insert into lux.agent_suggestions (kind, title, body, evidence, confidence, dedupe_key)
  values (p_kind,
          coalesce(nullif(btrim(p_title), ''), p_kind),
          p_body,
          jsonb_build_object('job_id', v_job, 'payload', v_payload),
          0.7,
          v_key)
  on conflict (dedupe_key) where dedupe_key is not null do nothing
  returning id into v_sug;

  if v_sug is null then
    select id into v_sug from lux.agent_suggestions where dedupe_key = v_key limit 1;
  end if;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (auth.uid(), 'agent', 'proposal.created', 'agent_suggestions', v_sug::text,
          jsonb_build_object('kind', p_kind, 'job_id', v_job, 'title', p_title));

  return jsonb_build_object('ok', true, 'kind', p_kind, 'job_id', v_job, 'suggestion_id', v_sug);
end;
$$;

drop function if exists lux.propose(text, text, text, jsonb, text);
grant execute on function lux.propose(text, text, text, text, text) to authenticated;
