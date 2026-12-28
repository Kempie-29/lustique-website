-- 0007_current_role_grant.sql
--
-- `lux.current_role()` is `security definer` (it reads `lux.profiles` as the
-- owner so RLS policies don't recurse), but 0001 revoked EXECUTE on every
-- function in `lux` from public and only re-granted `submit_enquiry`. The RLS
-- policies on `profiles`, `booking_requests`, `agent_notifications`,
-- `agent_usage` … all call `lux.current_role()` directly, so an authenticated
-- caller got `42501 permission denied for function current_role` on any row the
-- policy had to test — i.e. every dashboard list read as the owner.
--
-- The function only ever returns the caller's own role, so granting it to
-- `authenticated` (never `anon`) is what the policies were written against.

grant execute on function lux.current_role() to authenticated;
