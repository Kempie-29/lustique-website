-- 0005_guard_fix.sql — the guards must block ordinary signed-in users only.
-- A direct psql session (operator) and the service role must pass; the first
-- version denied anyone without a JWT, which blocked bootstrapping an admin.

create or replace function lux.guard_profile()
returns trigger language plpgsql security definer set search_path = lux, public as $$
begin
  if (new.role is distinct from old.role
      or new.artist_id is distinct from old.artist_id)
     and auth.uid() is not null                                  -- a real app user
     and coalesce(auth.jwt() ->> 'role', '') <> 'service_role'
     and coalesce(lux.current_role()::text, '') <> 'admin' then
    raise exception 'only the owner can change a role or roster link';
  end if;
  return new;
end;
$$;

create or replace function lux.guard_message_update()
returns trigger language plpgsql security definer set search_path = lux, public as $$
begin
  if new.body is distinct from old.body
     or new.thread_id is distinct from old.thread_id
     or new.sender_id is distinct from old.sender_id
     or new.sender_role is distinct from old.sender_role then
    if auth.uid() is not null
       and coalesce(auth.jwt() ->> 'role', '') <> 'service_role'
       and coalesce(lux.current_role()::text, '') <> 'admin' then
      raise exception 'messages may only be marked as read';
    end if;
  end if;
  return new;
end;
$$;
