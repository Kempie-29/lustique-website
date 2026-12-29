-- 0014_function_grants.sql — P9 hardening: grep the default PUBLIC grant off the lux
-- functions.
--
-- 0001 ran `revoke execute on all functions in schema lux from public` before any
-- of the functions existed, so it did nothing. Postgres grants EXECUTE to PUBLIC on
-- every new function, which meant `anon` could POST to /rest/v1/rpc/<fn> for all of
-- them (create_invoice, record_payment, claim_jobs, publish_site …). Each function
-- checks the caller itself, so nothing was exploitable, but anon should only be able
-- to reach the one RPC the public quote form uses.
--
-- RLS policies only call lux.current_role() for `authenticated` (see 0007) and the
-- anon-readable tables (artists, content, portfolio, products, regions) never touch
-- it, so revoking anon here breaks nothing public.

revoke execute on all functions in schema lux from public;
revoke execute on all functions in schema lux from anon;

grant execute on all functions in schema lux to authenticated;
grant execute on all functions in schema lux to service_role;

-- The one function the public site calls with the anon key (/quote -> submit_enquiry).
grant execute on function lux.submit_enquiry(jsonb) to anon;
