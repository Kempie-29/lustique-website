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

