-- 0009_website_editing.sql — P6: the Website screen becomes writable.
--
-- Portfolio photos gain the fields the UI needs to reserve space (no layout
-- shift) and to clean up storage after a soft delete. Seven RPCs give the
-- dashboard audited, admin-only writes — the dashboard never writes tables
-- directly — and publish_site() stamps a publish for the audit trail.

alter table lux.portfolio
  add column if not exists width        int,
  add column if not exists height       int,
  add column if not exists bytes        int,
  add column if not exists storage_path text,
  add column if not exists updated_at   timestamptz not null default now();

-- ── Content overrides (key → payload) ───────────────────────────────────────

create or replace function lux.save_content(p_key text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = lux, public as $$
declare v_before jsonb;
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;
  if p_key is null or p_key !~ '^[a-z][a-z0-9_.]*$' then
    raise exception 'bad content key: %', coalesce(p_key, 'null');
  end if;
  if p_payload is null then raise exception 'a payload is required'; end if;

  select payload into v_before from lux.content where key = p_key;

  insert into lux.content (key, payload, updated_by, updated_at)
  values (p_key, p_payload, auth.uid(), now())
  on conflict (key) do update
    set payload = excluded.payload, updated_by = excluded.updated_by, updated_at = now();

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, before, after)
  values (auth.uid(), 'human', 'content.updated', 'content', p_key, v_before, p_payload);

  return jsonb_build_object('ok', true, 'key', p_key, 'updated_at', now());
end;
$$;

-- Drop the override so the site falls back to the copy bundled in the app.
create or replace function lux.reset_content(p_key text)
returns boolean language plpgsql security definer set search_path = lux, public as $$
declare v_before jsonb;
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;

  select payload into v_before from lux.content where key = p_key;
  if v_before is null then return false; end if;

  delete from lux.content where key = p_key;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, before)
  values (auth.uid(), 'human', 'content.reset', 'content', p_key, v_before);

  return true;
end;
$$;

-- ── Products ────────────────────────────────────────────────────────────────

create or replace function lux.save_product(p jsonb)
returns uuid language plpgsql security definer set search_path = lux, public as $$
declare
  v_id     uuid := nullif(p->>'id', '')::uuid;
  v_before jsonb;
  v_after  jsonb;
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;
  if coalesce(btrim(p->>'name'), '') = '' then raise exception 'a product needs a name'; end if;
  if coalesce((p->>'price_cents')::int, 0) < 0 then raise exception 'a price cannot be negative'; end if;

  if v_id is null then
    insert into lux.products (name, description, price_cents, image_url, category, active, sort_order)
    values (btrim(p->>'name'),
            nullif(btrim(coalesce(p->>'description', '')), ''),
            coalesce((p->>'price_cents')::int, 0),
            nullif(btrim(coalesce(p->>'image_url', '')), ''),
            nullif(btrim(coalesce(p->>'category', '')), ''),
            coalesce((p->>'active')::boolean, true),
            coalesce((p->>'sort_order')::int, 0))
    returning id into v_id;

    select to_jsonb(x) into v_after from lux.products x where x.id = v_id;

    insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
    values (auth.uid(), 'human', 'product.created', 'products', v_id::text, v_after);
  else
    select to_jsonb(x) into v_before from lux.products x where x.id = v_id;
    if v_before is null then raise exception 'no such product'; end if;

    update lux.products
       set name        = btrim(p->>'name'),
           description = nullif(btrim(coalesce(p->>'description', '')), ''),
           price_cents = coalesce((p->>'price_cents')::int, price_cents),
           image_url   = nullif(btrim(coalesce(p->>'image_url', '')), ''),
           category    = nullif(btrim(coalesce(p->>'category', '')), ''),
           active      = coalesce((p->>'active')::boolean, active),
           sort_order  = coalesce((p->>'sort_order')::int, sort_order),
           updated_at  = now()
     where id = v_id;

    select to_jsonb(x) into v_after from lux.products x where x.id = v_id;

    insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, before, after)
    values (auth.uid(), 'human', 'product.updated', 'products', v_id::text, v_before, v_after);
  end if;

  return v_id;
end;
$$;

-- Deleting is always a soft delete: the row stays, hidden from the site.
create or replace function lux.delete_product(p_id uuid)
returns boolean language plpgsql security definer set search_path = lux, public as $$
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;

  update lux.products set active = false, updated_at = now() where id = p_id and active;
  if not found then return false; end if;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id)
  values (auth.uid(), 'human', 'product.retired', 'products', p_id::text);

  return true;
end;
$$;

-- ── Portfolio ───────────────────────────────────────────────────────────────

create or replace function lux.save_portfolio(p jsonb)
returns uuid language plpgsql security definer set search_path = lux, public as $$
declare
  v_id     uuid := nullif(p->>'id', '')::uuid;
  v_before jsonb;
  v_after  jsonb;
  v_action text;
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;

  -- Accessibility is not optional: every photograph carries alt text.
  if coalesce(btrim(p->>'alt'), '') = '' then raise exception 'alt text is required'; end if;
  if coalesce(btrim(p->>'image_url'), '') = '' then raise exception 'an image is required'; end if;

  if v_id is null then
    insert into lux.portfolio
      (title, alt, image_url, category, artist_id, sort_order, active,
       width, height, bytes, storage_path)
    values (nullif(btrim(coalesce(p->>'title', '')), ''),
            btrim(p->>'alt'),
            btrim(p->>'image_url'),
            nullif(btrim(coalesce(p->>'category', '')), ''),
            nullif(p->>'artist_id', ''),
            coalesce((p->>'sort_order')::int, 0),
            coalesce((p->>'active')::boolean, true),
            (p->>'width')::int, (p->>'height')::int, (p->>'bytes')::int,
            nullif(p->>'storage_path', ''))
    returning id into v_id;

    select to_jsonb(x) into v_after from lux.portfolio x where x.id = v_id;
    v_action := 'portfolio.added';
  else
    select to_jsonb(x) into v_before from lux.portfolio x where x.id = v_id;
    if v_before is null then raise exception 'no such photograph'; end if;

    update lux.portfolio
       set title        = nullif(btrim(coalesce(p->>'title', '')), ''),
           alt          = btrim(p->>'alt'),
           image_url    = btrim(p->>'image_url'),
           category     = nullif(btrim(coalesce(p->>'category', '')), ''),
           artist_id    = nullif(p->>'artist_id', ''),
           sort_order   = coalesce((p->>'sort_order')::int, sort_order),
           active       = coalesce((p->>'active')::boolean, active),
           width        = coalesce((p->>'width')::int, width),
           height       = coalesce((p->>'height')::int, height),
           bytes        = coalesce((p->>'bytes')::int, bytes),
           storage_path = coalesce(nullif(p->>'storage_path', ''), storage_path),
           updated_at   = now()
     where id = v_id;

    select to_jsonb(x) into v_after from lux.portfolio x where x.id = v_id;
    v_action := 'portfolio.updated';
  end if;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, before, after)
  values (auth.uid(), 'human', v_action, 'portfolio', v_id::text, v_before, v_after);

  return v_id;
end;
$$;

-- Soft delete. Returns the object key so the caller can remove the file.
create or replace function lux.delete_portfolio(p_id uuid)
returns text language plpgsql security definer set search_path = lux, public as $$
declare v_path text;
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;

  update lux.portfolio
     set active = false, updated_at = now()
   where id = p_id and active
  returning storage_path into v_path;

  if not found then return null; end if;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id)
  values (auth.uid(), 'human', 'portfolio.removed', 'portfolio', p_id::text);

  return v_path;
end;
$$;

-- ── Publish ─────────────────────────────────────────────────────────────────

-- Stamps the publish. With the runtime read the site shows the change at once;
-- the stamp records who published and when (and is what a later rebuild hook
-- would hang off).
create or replace function lux.publish_site()
returns jsonb language plpgsql security definer set search_path = lux, public as $$
declare v_at timestamptz := now();
begin
  if not lux.caller_is_admin() then raise exception 'admin only'; end if;

  insert into lux.settings (key, value, updated_by, updated_at)
  values ('site_publish', jsonb_build_object('at', v_at, 'by', auth.uid()), auth.uid(), v_at)
  on conflict (key) do update
    set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;

  insert into lux.audit_log (actor_id, actor_type, action, entity, entity_id, after)
  values (auth.uid(), 'human', 'site.published', 'settings', 'site_publish',
          jsonb_build_object('at', v_at));

  return jsonb_build_object('ok', true, 'published_at', v_at);
end;
$$;

-- ── Grants ──────────────────────────────────────────────────────────────────

grant execute on function lux.save_content(text, jsonb)   to authenticated;
grant execute on function lux.reset_content(text)          to authenticated;
grant execute on function lux.save_product(jsonb)          to authenticated;
grant execute on function lux.delete_product(uuid)         to authenticated;
grant execute on function lux.save_portfolio(jsonb)        to authenticated;
grant execute on function lux.delete_portfolio(uuid)       to authenticated;
grant execute on function lux.publish_site()               to authenticated;


