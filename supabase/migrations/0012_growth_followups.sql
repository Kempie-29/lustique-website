-- 0012_growth_followups.sql — P8 follow-ups.
--
-- 1. active_preferences(): the standing rules the owner has saved, so Aria's
--    system prompt can carry them.
-- 2. decide_reflection(): only `research` has a worker. Approving an
--    invoice_build / draft_quote proposal now records a suggestion without
--    queuing a job nobody would ever claim.

create or replace function lux.active_preferences()
returns jsonb language plpgsql stable security definer set search_path = lux, public as $$
begin
  if not (lux.caller_is_admin() or lux.caller_is_service()) then
    raise exception 'admin only';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object('rule', rule, 'scope', scope, 'source', source)
                              order by created_at), '[]'::jsonb)
      from lux.agent_preferences
     where active
  );
end;
$$;
grant execute on function lux.active_preferences() to authenticated, service_role;

create or replace function lux.decide_reflection(
  p_id uuid, p_decision text, p_index int default null
) returns jsonb language plpgsql security definer set search_path = lux, public as $$
declare
  v_ref    lux.agent_reflections;
  v_prop   jsonb;
  v_props  jsonb;
  v_kind   text;
  v_why    text;
  v_args   jsonb;
  v_result jsonb;
  v_sug    uuid;
  v_key    text;
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;
  if p_decision not in ('approved', 'dismissed') then
    raise exception 'decision must be approved or dismissed';
  end if;

  select * into v_ref from lux.agent_reflections where id = p_id for update;
  if not found then raise exception 'no such reflection'; end if;

  v_props := coalesce(v_ref.proposal->'proposals', '[]'::jsonb);

  if p_index is not null then
    if p_index < 0 or p_index >= jsonb_array_length(v_props) then
      raise exception 'proposal % does not exist', p_index;
    end if;
    v_prop := v_props->p_index;
    v_kind := v_prop->>'kind';
    v_why  := coalesce(v_prop->>'why', v_kind);
    v_args := coalesce(v_prop->'args', '{}'::jsonb);
  end if;

  if p_decision = 'approved' then
    if p_index is null then raise exception 'say which proposal is approved'; end if;
    if v_kind is null or v_kind not in ('research', 'draft_quote', 'invoice_build') then
      raise exception 'proposal % is not a job kind (got %)', p_index, coalesce(v_kind, 'null');
    end if;

    v_key := 'reflection:' || p_id::text || ':' || p_index::text;

    if v_kind = 'research' then
      -- A worker claims research jobs.
      v_result := lux.propose(v_kind, left(v_why, 120), v_why, v_args::text, v_key);
    else
      -- No worker claims these yet: record the suggestion, not a stuck job.
      insert into lux.agent_suggestions (kind, title, body, evidence, confidence, dedupe_key)
      values (v_kind, left(v_why, 120), v_why,
              jsonb_build_object('payload', v_args, 'reflection_id', p_id, 'index', p_index),
              0.7, 'sug:' || v_key)
      on conflict (dedupe_key) where dedupe_key is not null do nothing
      returning id into v_sug;

      if v_sug is null then
        select id into v_sug from lux.agent_suggestions where dedupe_key = 'sug:' || v_key limit 1;
      end if;

      insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
      values (auth.uid(), 'agent', 'proposal.created', 'agent_suggestions', v_sug::text,
              jsonb_build_object('kind', v_kind, 'title', left(v_why, 120), 'queued', false));

      v_result := jsonb_build_object('ok', true, 'kind', v_kind, 'suggestion_id', v_sug);
    end if;
  else
    insert into lux.agent_feedback (kind, context, correction)
    values ('dismiss', 'reflection:' || p_id::text || coalesce(':' || p_index::text, ''),
            coalesce(v_why, left(coalesce(v_ref.critique, ''), 500)));
  end if;

  update lux.agent_reflections
     set decision = p_decision, decided_at = now(), decided_by = auth.uid()
   where id = p_id;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (auth.uid(), 'human', 'reflection.decided', 'agent_reflections', p_id::text,
          jsonb_build_object('decision', p_decision, 'index', p_index, 'kind', v_kind,
                             'result', v_result));

  return jsonb_build_object('ok', true, 'decision', p_decision, 'result', v_result);
end;
$$;
grant execute on function lux.decide_reflection(uuid, text, int) to authenticated;
