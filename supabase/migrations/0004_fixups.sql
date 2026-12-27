-- 0004_fixups.sql — gaps found when 0001–0003 were applied for real.
-- Idempotent: safe to re-run.

-- 1. lux.regions was created without RLS.
alter table lux.regions enable row level security;

drop policy if exists regions_read on lux.regions;
create policy regions_read on lux.regions
  for select to anon, authenticated using (true);

drop policy if exists regions_admin on lux.regions;
create policy regions_admin on lux.regions
  for all to authenticated
  using (lux.current_role() = 'admin') with check (lux.current_role() = 'admin');

-- 2. The profile trigger only fires on new signups; backfill existing users.
insert into lux.profiles (id, email, full_name)
select u.id,
       u.email,
       coalesce(u.raw_user_meta_data ->> 'full_name', split_part(u.email, '@', 1))
from auth.users u
on conflict (id) do nothing;

-- 3. PostgREST must be told to serve the `lux` schema (the dashboard's
--    "Exposed schemas" setting writes exactly this).
do $$
begin
  execute 'alter role authenticator set pgrst.db_schemas = ''public, lux''';
exception when insufficient_privilege then
  raise notice 'could not set pgrst.db_schemas — add lux under Project Settings -> API -> Exposed schemas';
end $$;

notify pgrst, 'reload config';
