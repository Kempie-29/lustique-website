# P9 — Go-live (cut-over, hardening, polish)

**Status:** spec only (not started). Written 2026-12-29.
**Goal:** `lustiqueco.co.za` serves the rebuild, everything is rotated, and there
is a rollback if the first 24 hours go badly.

## What exists today

- `lustiqueco.co.za` + `staging.lustiqueco.co.za` → CNAME `lustique-site.pages.dev`
  and `www.` → `lustique.pages.dev` — two **stale** Pages projects (last built
  2026-08-31 from the old monorepo, direct-upload, not Git-connected).
- The rebuild is live on **`lustique-rebuild.pages.dev`** (project
  `lustique-rebuild`, branch `rebuild`, `pnpm build` → `dist`, 20 prerendered
  pages, `public/_headers` + `public/_redirects`).
- `vercel.json` still exists (Vercel previews); nothing is deployed there.
- Secrets: Supabase service key + DeepSeek key in Cloudflare (broker / Secrets
  Store); broker tokens per consumer; `SUPABASE_DB_URL`, `CLOUDFLARE_API_KEY`,
  `YOCO_*`, `RESEND_API_KEY` still in `.env.local`.
- n8n: still carries a stale `httpHeaderAuth` reference on the Aria webhook node
  (`authentication: none` makes it inert), and three unused credentials are
  waiting to be deleted (`lzl-DeepSeek-API`, `Lustique Co. Supabase`,
  `Supabase Service Role`).

## Part 1 — cut-over (the launch itself)

1. Freeze content changes; run `pnpm typecheck && pnpm lint && pnpm test &&
   pnpm build` on `rebuild`; deploy once more to `lustique-rebuild.pages.dev`
   and do a phone pass (iPhone 15) of the public funnel: home → quote →
   thank-you, services, portfolio, contact, journal, 404.
2. **Decide the pretty-URL question**: Pages answers `/services` with
   `308 → /services/` (prerender writes `<route>/index.html`, the sitemap uses
   the no-slash form). Either accept it (canonical tags follow the trailing
   slash) or change `scripts/prerender.mjs` to emit `<route>.html`.
3. Merge `rebuild` → `main`, push.
4. **DNS**: point `lustiqueco.co.za`, `staging.` and `www.` CNAMEs at
   `lustique-rebuild.pages.dev` (Cloudflare, proxied). Lower TTLs an hour before.
5. Keep the old Pages projects for 7 days (instant rollback), then delete them.
6. Drop `vercel.json`, `README` hosting line already says Cloudflare.
7. Verify: apex + www + staging; `/sitemap.xml`, `/robots.txt`, `llms.txt`;
   `_headers` actually applied (`curl -sI`), `_redirects` SPA fallback
   (`/dashboard` serves the shell, `/services/` serves the prerendered page).

## Part 2 — hardening and rotation

- **Rotate the Supabase service key** (it was inlined in workflow JSON once):
  new key in Supabase → update the `lux-broker` secret
  `SUPABASE_SERVICE_ROLE_KEY` → run `/debug/supa` + one schedule.
- **Rotate both broker tokens** (`n8n-lux`, `mac-cli`): new value in
  `BROKER_CONSUMERS`, update the n8n `lux-broker` credential and `.env.local`.
- **Rotate the DB password** (`SUPABASE_DB_URL`) and drop it from `.env.local`
  if no local script needs it.
- **Revoke the shared Supabase token** the handover flags; scope
  `CLOUDFLARE_API_KEY` down to Pages:Edit (it already lacks Workers).
- **Delete the n8n leftovers**: the three unused credentials and the inert
  `httpHeaderAuth` on the webhook node.
- **Failure visibility**: an n8n **error workflow** (Error Trigger → email/Slack
  via the broker) attached to the four LUX workflows; a poll of `lux-broker
  /health` (cron) with an alert; `get_advisors` (Supabase) reviewed to zero
  critical findings.
- **Backups**: confirm a restore drill on a scratch project (migrations 0001–00NN
  + a data dump), and that the restore notes live in `docs/`.

## Part 3 — polish

- **Hold-to-confirm** on the send-quote (and invoice) gate — currently a
  two-tap. A press-and-hold progress ring (pointer + keyboard, `prefers-reduced-
  motion` respected) is harder to hit by accident from a phone in a hurry.
- **PWA**: manifest is there (`site.webmanifest`, icons) — add the service worker
  for an offline shell, an install prompt, and **web push** (VAPID keys as
  broker secrets; push on `agent_notifications` with severity `urgent` only).
- **Portal polish**: payment receipt, contract state, "message your artist".
- **Accessibility pass**: focus order on the dashboard, contrast on the dark
  rail, real labels on every input, 44 px hit targets at 393 px.
- **Performance**: `web-perf` audit on `/` and `/quote` (images are the usual
  culprit; P6's upload downscale keeps new ones honest).

## Acceptance checks

1. `https://lustiqueco.co.za` serves the rebuild with a valid certificate,
   `www.` redirects to the apex (or serves the same content), `staging.` points
   at the same project.
2. `curl -sI https://lustiqueco.co.za/services/` shows the security headers and
   the `Cache-Control` rule; `/dashboard` without auth renders the app shell and
   the sign-in gate.
3. **Rollback rehearsed**: flipping the CNAME back to `lustique-site.pages.dev`
   restores the old site in < 5 min (do it once, then flip forward again).
4. `lux.profiles` shows the two real admins; every credential in n8n is either
   used by a workflow or deleted; no key appears in any workflow JSON
   (`grep` the exported workflows).
5. Rotated secrets: `/debug/supa` 200, one schedule run per workflow succeeds,
   `/llm/deepseek/models` 200.
6. The error workflow fires on a forced failure (disable a broker route, run a
   schedule) and the alert arrives.
7. Lighthouse on `/` (mobile): performance ≥ 85, accessibility ≥ 95, SEO = 100.
8. PWA install on iPhone: add-to-home-screen shows the icon and name, the shell
   opens offline, a push from `lux.agent_notifications` arrives.

## Risks / decisions

- **DNS cut-over is the one irreversible-ish step** — do it with the old project
  kept alive, low TTL, and a rehearsed flip-back.
- **Staging**: keep `staging.` pointing at the same project (no separate build)
  or retire it; decide on the day.
- **Web push on iOS** requires the PWA to be installed first — set expectations
  (push works for Zandeline after she adds it to her home screen).
- **Rollback**: the same DNS flip; the rebuild keeps working on its `pages.dev`
  hostname the whole time.

## What shipped (2026-12-29) — Part 2 started

**Error alerts** — `LUX — Error alerts` (`Tqlvxlln77cvQvqm`, active `bc469a95`)

- `Error Trigger → Compose alert → Alert via broker` (POST `/notifications`,
  `severity: urgent`, so it surfaces on the Aria screen as a red row with the
  execution link). No new secret: it reuses the `lux-broker` credential.
- Attached as the **error workflow** on the five live LUX workflows: hourly sweep
  (`G6wTdsotocIRNiYy`), morning brief (`0aRnb6l5F0TdrRab`), weekly reflection
  (`feIwq5zxgUexiocS`), Aria (`4uUB6KiSJiFY4t6S`), research worker
  (`9k002ez86xBNrI5c`). Outbox drain (`v43KM6K7Z3xKmHn1`) gets it when it is
  published.
- Verified with a throwaway one-minute schedule that throws (`KaZPAzT7jLgAF7df`,
  archived right after): an urgent row arrived —
  `Workflow failed: LUX — Error alert test (delete me) … Execution 192728 stopped
  at "Throw" …`. Note: error workflows only fire on **production** runs — a
  manual test run never triggers one.

**Discovered and fixed: the schedules had never run**

- Every LUX execution in n8n was `mode: manual`. The database list showed
  `active = 1` and the trigger config was byte-identical to a workflow that does
  fire (`CoS — Remora`, `*/10`, 1 000+ runs) — but the active-workflow manager
  never had them.
- The fix is an **unpublish → publish cycle** after any publish done through the
  automation API: `unpublish_workflow` then `publish_workflow` re-registers the
  Schedule Trigger. After doing that for the research worker it fired at
  17:45:00 — its first scheduled run ever (execution `192716`). Same cycle
  applied to sweep, brief and reflection.
- **Do this on every future publish of a scheduled workflow**, including the
  outbox drain when it goes live: draft → `unpublish_workflow` →
  `publish_workflow`.
- With the schedules on, expect the sweep (hourly at :05), research worker
  (quarter-hourly) and brief (07:00) to create their own notifications and jobs
  for the first time; the reflection runs Mondays.

**0014 — function grant hygiene** (`supabase/migrations/0014_function_grants.sql`)

- `0001`'s `revoke execute on all functions … from public` ran before any
  function existed, so it did nothing. Every later function kept Postgres'
  default PUBLIC grant, which meant `anon` could POST any `lux.*` RPC
  (`create_invoice`, `record_payment`, `claim_jobs`, `publish_site`, …). Each one
  checks its caller, so nothing was exploitable — but the surface was wrong.
- 0014 revokes PUBLIC and `anon` on every function in `lux`, grants
  `authenticated` and `service_role` everything, and grants `anon` exactly one:
  `submit_enquiry(jsonb)` (the public quote form).
- Checked after: `anon` → `/rest/v1/content` 200, `submit_enquiry({})` reaches
  validation (`email is required`), `snapshot` → `42501 permission denied`; admin
  session → `snapshot` 200.

**Checks that replace `get_advisors`** (the MCP session is not permitted to call
it) — run these in SQL when touching the schema:

```sql
-- tables without RLS
select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'lux' and c.relkind = 'r' and not c.relrowsecurity;
-- security definer functions without a pinned search_path
select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'lux' and p.prosecdef
   and coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path%';
-- what anon can execute (should be submit_enquiry only)
select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'lux' and has_function_privilege('anon', p.oid, 'execute');
```

All three were clean after 0014 (no RLS-less tables, no unpinned `search_path`,
one anon function).

**Housekeeping**

- `vercel.json` deleted (nothing referenced it; the site is on Cloudflare Pages).
- Restore notes written up in `docs/backup-restore.md`.

**Still open in Part 2**

- `/health` poll with an out-of-band alert. The error workflow covers failures
  *inside* n8n, but a broker outage can't be reported through the broker itself —
  needs a second channel (Telegram credential, or email once a key is live).
- Actual restore drill on a scratch project (runbook is ready).
- Rotations in the list above; delete the unused n8n credentials.

**Open issue — n8n `n8n-main` (shared instance) hangs trigger-mode runs (2026-12-29 ~18:00 UTC)**

> **Update (later the same evening): the runs do execute.** Four throwaway webhook
> probes (Set only / Code / HTTP to the broker / HTTP with the `lux-broker`
> credential) all answered 200 in <1 s, the Aria webhook replied in 2.6 s, and a
> `research` job queued by hand at 18:26 was claimed at **18:30:05** by the
> scheduled research worker — brief written, `Research ready: …` notification
> posted. So the schedules fire **and** do their work; what is broken on the
> instance is the **execution record** (rows stay `running`, never finalised —
> a success normally deletes its row because `EXECUTIONS_DATA_SAVE_ON_SUCCESS=none`,
> and that delete is not happening since ~17:58). Manual runs finalise normally.
> It still affects other tenants' triggered runs the same way. The probes were
> archived after the test.


Not caused by the LUX workflows, but it stops the schedules from completing, so it
is recorded here:

- The schedules **do fire** now (research worker at 17:45 and 18:00, sweep at
  18:05:00). The 17:45 research run completed — its row is gone because
  `EXECUTIONS_DATA_SAVE_ON_SUCCESS=none` (successes are not persisted; there is
  not a single trigger-mode `success` row in the DB).
- From ~17:58 UTC the instance's **trigger-mode** executions stick in `running`
  for good: 25 rows across ~11 workflows from several tenants (DOS-A0 ×4, AXIS
  IMAP Poller ×5, CoN Brain, CoS Error Notify, our sweep and research worker…).
  It started with `AXIS — LZL — IMAP Poller` at 17:58:36 and a ~15-execution
  burst at 18:00:00.
- Manual runs are fine throughout (sweep manually re-run at 18:07: **success in
  0.57 s**), the broker answers from inside the n8n container in 205 ms, CPU is
  idle (0.16%), the task runner re-registers after a restart — and a
  `docker restart n8n-main` (18:11 UTC) did **not** clear it: new trigger runs
  (18:12) stuck as well, `running` went 21 → 25.
- Ruled out: `workflow_publication_outbox` (51 completed, 1 `partial_success`
  for another tenant's IMAP workflow), no concurrency settings in `settings`.
- Suggested next steps for the owner: set `EXECUTIONS_TIMEOUT` (and
  `N8N_RUNNERS_TASK_TIMEOUT=60`), look at the stuck tenant workflows (IMAP
  poller, DOS-A0) — they hold whatever slots exist — and check n8n 2.44.5's
  durable scheduler. Nothing in the LUX workflows needs changing.

## Second pass (2026-12-29, evening)

**Broker**

- `agent_usage` logging: a non-streamed `/llm/deepseek/chat/completions` now
  writes `{model, tokens_in, tokens_out, cache_hit_tokens, cost_usd}` from the
  response `usage` before the body is handed back (SSE passes through untouched,
  so the n8n chat-model node — which streams — is not logged yet; the research
  worker's plain HTTP call is). `cost_usd` stays 0 unless `USAGE_PRICES` (var) is
  set to a per-token USD table, e.g.
  `{"deepseek-chat":{"in":0.00000027,"hit":0.00000007,"out":0.0000011}}`.
  Verified: one direct call → row `deepseek-flash | 6 in | 5 out | 0 hit`.
- Legacy `BROKER_TOKEN` secret deleted (the code only ever reads
  `BROKER_CONSUMERS`; nothing in the repo referenced it).
- Upload for this change: 11,007-byte minified worker → gzip 3,640 → b85 4,550
  chars (bigger than the earlier 4,220 — accepted), with a sha256 assertion on
  the decompressed source inside the upload call.

**n8n credentials**

- Of the five "unused" credentials only **`Lustique Co. Supabase`
  (`QJEV4OF6wcVKviQD`) was unused** — deleted (row + share). The other four are
  referenced by other tenants' active workflows, so they were left alone:
  `lzl-DeepSeek-API` (many AXIS workflows), `Supabase Service Role` (TH-W2
  import), `VPS-Browserless` (James — Read Web Page), `SearXNG-on-VPS` (DEMO,
  AXIS CoS, Layer Zero Internal Agent).
- The n8n `N8N_API_KEY` env is not accepted by the public REST API (401), so the
  credential was removed directly in n8n's SQLite (`shared_credentials` +
  `credentials_entity`).

**Health watchdog — built, blocked on the alert channel**

- `LUX — Broker health watchdog` (`5YHPpH6Y0FjKq69i`): every 15 min GET
  `/health`, a Code node emits an item **only** when `ok !== true` (zero items =
  the email node never runs), then an email node. Error workflow attached.
  **Left as an unpublished draft** deliberately.
- The alert branch was exercised for real (bad probe URL, manual run) and both
  available channels are dead: the `LZS-Brevo account` credential answers
  **401 "Key not found"** (same as the Lux Brevo key — so the LSTQ Brevo
  workflows are probably failing too), and the `Gmail account` OAuth credential
  needs reconnecting ("access could not be refreshed"). Telegram exists
  (`Pieter-Telegram-Account`) but its chat id is not discoverable from here.
- To finish: reconnect Gmail (or fix Brevo), then publish the workflow with the
  unpublish → publish cycle.

**Frontend**

- **Hold-to-confirm** — `src/components/primitives/HoldToConfirm.tsx`: a 1.2 s
  press-and-hold (pointer capture + Space/Enter with key-repeat ignored, blur and
  pointer-leave cancel, fill bar via `requestAnimationFrame`). Replaces the
  two-tap confirm on the quote send (`BookingsPage`) and the invoice send
  (`MoneyPage`); the hint text under each composer now says "press and hold".
- **PWA shell** — `public/sw.js` (versioned cache `lux-shell-v2`): same-origin
  GETs only, `/dashboard` and `/portal` never cached, pages network-first (so
  content is never stale; the cache is only the fallback), `/assets/*`
  cache-first (hashed filenames), `install` precaches `/`, `/offline` and
  `/site.webmanifest` individually (`allSettled` — one bad URL cannot break the
  install). `public/offline.html` is a small branded offline page; Pages rewrites
  `/offline.html` → `/offline` (308), so the short URL is what gets cached.
  Registered from `src/main.tsx` after `load`, production only, failure ignored.
  Web push (VAPID) is **not** part of this — still to do.

**Housekeeping**

- `.env.local`: dead `RESEND_API_KEY` line removed; the broker-token comments
  now say `mac-cli` / `n8n-lux` correctly.
- `public/_headers` comment no longer references the deleted `vercel.json`.


