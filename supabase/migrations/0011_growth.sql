-- 0011_growth.sql — P8: the research lane and the reflection → action loop.
--
-- claim_jobs gains a kind filter (the research worker must not swallow the
-- other kinds) and reclaims stalled rows; save_research writes a brief with its
-- sources; decide_reflection turns a weekly proposal into a queued job (via
-- lux.propose — Aria's only write path) or records a dismissal.

-- ── Shape ──────────────────────────────────────────────────────────────────
alter table lux.jobs add column if not exists claimed_by text;

alter table lux.research_sources
  add column if not exists job_id uuid references lux.jobs(id) on delete cascade;

alter table lux.agent_preferences add column if not exists decided_by uuid;

alter table lux.agent_reflections
  add column if not exists decision   text,
  add column if not exists decided_at timestamptz,
  add column if not exists decided_by uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'agent_reflections_decision_check') then
    alter table lux.agent_reflections
      add constraint agent_reflections_decision_check
      check (decision is null or decision in ('approved', 'dismissed'));
  end if;
end $$;

create index if not exists jobs_kind_queue_idx on lux.jobs (kind, status, run_after);

-- ── Claiming: optional kind filter + stalled-row recovery ──────────────────
-- The one-argument version from 0006 is replaced by a two-argument overload;
-- dropped first so PostgREST cannot see both and refuse to choose.
drop function if exists lux.claim_jobs(int);

create or replace function lux.claim_jobs(p_limit int default 5, p_kind text default null)
returns setof lux.jobs language plpgsql security definer set search_path = lux, public as $$
begin
  if not lux.caller_is_service() then raise exception 'service role only'; end if;

  return query
  update lux.jobs j
     set status = 'running', locked_at = now(), attempts = j.attempts + 1, updated_at = now()
   where j.id in (
     select id from lux.jobs
      where (p_kind is null or kind = p_kind)
        and (
          (status = 'queued' and run_after <= now())
          or (status = 'running' and locked_at < now() - interval '15 minutes' and attempts < 3)
        )
      order by priority asc, run_after asc
      limit p_limit
      for update skip locked
   )
  returning j.*;
end;
$$;
grant execute on function lux.claim_jobs(int, text) to service_role;

-- ── Research: one brief with its sources, written by the worker ────────────
create or replace function lux.save_research(
  p_job uuid, p_topic text, p_body text, p_sources jsonb
) returns jsonb language plpgsql security definer set search_path = lux, public as $$
declare
  v_brief uuid;
  v_count int := 0;
  v_src   jsonb;
begin
  if not lux.caller_is_service() then raise exception 'service role only'; end if;
  if coalesce(btrim(p_topic), '') = '' then raise exception 'a research brief needs a topic'; end if;

  insert into lux.briefs (question, body_md, status, as_of)
  values (btrim(p_topic), p_body, 'ready', now())
  returning id into v_brief;

  if p_sources is not null and jsonb_typeof(p_sources) = 'array' then
    for v_src in select * from jsonb_array_elements(p_sources) loop
      if coalesce(btrim(v_src->>'url'), '') = '' then continue; end if;
      insert into lux.research_sources (brief_id, job_id, url, title, quote)
      values (v_brief, p_job, btrim(v_src->>'url'),
              nullif(btrim(coalesce(v_src->>'title', '')), ''),
              nullif(btrim(coalesce(v_src->>'quote', '')), ''));
      v_count := v_count + 1;
    end loop;
  end if;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (null, 'agent', 'research.saved', 'briefs', v_brief::text,
          jsonb_build_object('job_id', p_job, 'sources', v_count, 'topic', p_topic));

  return jsonb_build_object('ok', true, 'brief_id', v_brief, 'sources', v_count);
end;
$$;
grant execute on function lux.save_research(uuid, text, text, jsonb) to service_role;

-- ── Reflection → action ────────────────────────────────────────────────────
-- Approving proposal #p_index of a reflection queues it as a job through
-- lux.propose (so it also lands on the Aria screen for a final look); the job
-- is what the worker picks up. Dismissing records agent_feedback so the next
-- reflection does not repeat it. Nothing is ever applied on its own.
create or replace function lux.decide_reflection(
  p_id uuid, p_decision text, p_index int default null
) returns jsonb language plpgsql security definer set search_path = lux, public as $$
declare
  v_ref      lux.agent_reflections;
  v_prop     jsonb;
  v_props    jsonb;
  v_kind     text;
  v_why      text;
  v_args     jsonb;
  v_result   jsonb;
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
    v_result := lux.propose(v_kind, left(v_why, 120), v_why, v_args::text,
                            'reflection:' || p_id::text || ':' || p_index::text);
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

-- A standing rule from the owner (the "make it a rule" button).
create or replace function lux.save_preference(
  p_rule text, p_scope text default null, p_source text default 'weekly_review'
) returns uuid language plpgsql security definer set search_path = lux, public as $$
declare v_id uuid;
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;
  if coalesce(btrim(p_rule), '') = '' then raise exception 'a preference needs a rule'; end if;

  insert into lux.agent_preferences (rule, scope, source, active, decided_by)
  values (btrim(p_rule), nullif(btrim(coalesce(p_scope, '')), ''),
          coalesce(nullif(btrim(coalesce(p_source, '')), ''), 'weekly_review'), true, auth.uid())
  returning id into v_id;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (auth.uid(), 'human', 'preference.saved', 'agent_preferences', v_id::text,
          jsonb_build_object('rule', p_rule, 'scope', p_scope, 'source', p_source));

  return v_id;
end;
$$;
grant execute on function lux.save_preference(text, text, text) to authenticated;

-- "Turn it into a task" — the third way a proposal can land.
create or replace function lux.create_task(
  p_title text, p_detail text default null, p_due date default null
) returns uuid language plpgsql security definer set search_path = lux, public as $$
declare v_id uuid;
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;
  if coalesce(btrim(p_title), '') = '' then raise exception 'a task needs a title'; end if;

  insert into lux.tasks (title, detail, due_date, source, assigned_to)
  values (btrim(p_title), p_detail, p_due, 'human', auth.uid())
  returning id into v_id;

  return v_id;
end;
$$;
grant execute on function lux.create_task(text, text, date) to authenticated;

