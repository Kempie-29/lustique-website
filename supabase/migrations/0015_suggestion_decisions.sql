-- 0015_suggestion_decisions.sql — P8 follow-up: decide a suggestion on the Aria screen.
--
-- Until now `lux.agent_suggestions` rows (written by `lux.propose` and by
-- `decide_reflection` for kinds without a worker) had no way to be closed from the
-- dashboard. Approving or dismissing only records the decision — nothing is applied
-- on its own; a queued job, where one exists, already sits in `lux.jobs`.

create or replace function lux.decide_suggestion(p_id uuid, p_decision text)
returns boolean language plpgsql security definer set search_path = lux, public as $$
declare
  v_sug lux.agent_suggestions;
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;
  if p_decision not in ('approved', 'dismissed') then
    raise exception 'decision must be approved or dismissed';
  end if;

  select * into v_sug from lux.agent_suggestions where id = p_id for update;
  if not found then raise exception 'no such suggestion'; end if;
  if v_sug.status <> 'open' then
    raise exception 'suggestion is already %', v_sug.status;
  end if;

  update lux.agent_suggestions
     set status = p_decision, decided_at = now(), decided_by = auth.uid()
   where id = p_id;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, before, after)
  values (auth.uid(), 'human', 'suggestion.' || p_decision, 'agent_suggestions', p_id::text,
          to_jsonb(v_sug), jsonb_build_object('status', p_decision));

  return true;
end;
$$;

-- New functions get Postgres' default PUBLIC grant — close it the way 0014 does.
revoke execute on function lux.decide_suggestion(uuid, text) from public;
revoke execute on function lux.decide_suggestion(uuid, text) from anon;
grant execute on function lux.decide_suggestion(uuid, text) to authenticated;
grant execute on function lux.decide_suggestion(uuid, text) to service_role;
