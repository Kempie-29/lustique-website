# Handover — close out P5 (Aria)

**Next session starts here.** Work this list top to bottom until P5 is closed.
Everything is on branch `rebuild`. The DB URL is in `.env.local` (`SUPABASE_DB_URL`).

## Already built (do not rebuild)

- `LUX — Aria (PA)` — n8n workflow **`4uUB6KiSJiFY4t6S`**, published
  (active version `3122e31e-3f0d-4bc3-a423-8f7a5a0e9bad`), project *Pieter Kemp*
- Nodes: webhook `POST /webhook/lux/aria` → AI Agent "Aria" → DeepSeek Flash
  (`deepseek-flash`, credential `lzl-DeepSeek-API`)
- Spec: `docs/n8n/aria-pa.md` · VPS tool lane: `docs/aria-vps-tools.md`
- API already live: `snapshot()`, `enqueue`, `claim_jobs`, `finish_job`,
  `send_quote` (human only), `claim_outbox`, `mark_outbox_sent`, `cancel_outbox`,
  `set_request_status`, `assign_artist`, `revenue_summary`

## Remaining P5 tasks — check each off

- [x] **1. Auth gate on the webhook.** DONE (2026-12-28). The shared
  `X-Agent-Auth-Token` header is gone (a browser cannot hold it, and the
  dashboard panel sends only the user's Supabase token) — the webhook is now
  `authentication: none` and the **Supabase JWT is the gate**:
  `Chat — Aria` → `Get auth user` (GET `/auth/v1/user`, `apikey: <publishable>`,
  `Authorization: Bearer {{ incoming }}`, `neverError`) → `Token valid?`
  (`$json.id`) → false ⇒ `401 — invalid session`;
  → `Look up profile` (Supabase node, credential **Lustique Co. Supabase**,
  schema `lux`, table `profiles`, filter `id = <uid>`, `alwaysOutputData`)
  → `Admin?` (`role = admin`) → false ⇒ `401 — not admin`;
  → `Aria` → `Respond 200` `{ "reply": … }`. Webhook `responseMode: responseNode`.
  **Verified live** (`POST /webhook/lux/aria`, active version
  `8771a6b3-e38f-4cef-819f-b1bc6e80be25`): no header ⇒ 401 `unauthorized`;
  bogus token ⇒ 401 `unauthorized`; valid bride token ⇒ 401 `forbidden`;
  admin token ⇒ 200 `{"reply":"…"}` (throwaway user created, promoted, then
  deleted — `lux.profiles` is back to the two real admins).

- [x] **2. Snapshot into her context.** DONE (2026-12-28). `Get snapshot` (HTTP
  POST `/rest/v1/rpc/snapshot`, `Content-Profile: lux`) runs with the verified
  admin's **own JWT** — `snapshot()` is granted to `authenticated` and is
  `security definer`, so no service key is needed on the chat path. The JSON is
  appended **last** in `options.systemMessage` (stable house rules first → DeepSeek
  prefix cache), with a rule that every number must come from it.
  Also fixed: agent v3.1 reads the system prompt from `options.systemMessage`; the
  top-level `systemMessage` the workflow carried was silently ignored (Aria had
  been answering as a bare model). Verified: "what's on today?" → real figures,
  `llm.tokens.in` 35 → 324.

- [x] **3. Redaction before DeepSeek.** DONE (2026-12-28) — with one external
  requirement (see below). Lane: `Client names` (GET `booking_requests`
  `select=full_name,venue_name,venue_address,email,mobile`, admin JWT) →
  `Redact before DeepSeek` (regex: e-mails, SA ID numbers, SA phone numbers, plus
  any name / venue / address on file → `[[EMAIL_1]]`-style placeholders) →
  `Granite PII pass` (Ollama `granite3.1-dense:2b` on the VPS, `onError:
  continueRegularOutput`, returns `{"entities":[…]}`) → `Apply model redactions`
  (merges those into the map) → `Aria` → `Rehydrate reply`.
  Verified with a message carrying on-file PII (name, venue, address, e-mail,
  phone): the raw model output contains **placeholders only** and Zandeline's
  reply is rehydrated. The Granite node currently degrades cleanly — it returns
  `{"error":"model 'granite3.1-dense:2b' not found"}` and the regex result stands.
  **Requirement:** the VPS Ollama has no chat model installed at all (probed 8
  tags: granite3 / 3-dense / 3.1-dense / 3.2 / 3.3, qwen2.5:0.5b, qwen3:0.6b,
  qwen3.5:0.8b, llama3.2:1b — all "model not found"; the `nomic-embed-text`
  ollamaApi credential reaches it fine). Run `ollama pull granite3.1-dense:2b` on
  the VPS and the NER leg switches on with no further change; until then, a name
  said in chat that is **not** on file still reaches DeepSeek.

- [x] **4. Tools.** DONE (2026-12-28). `0008_propose.sql` adds `lux.propose(kind,
  title, body, payload, dedupe)`: admin/service only, kinds limited to
  `draft_quote | invoice_build | research` (anything else raises), queues a job
  and records an `agent_suggestions` row + audit entry. Aria has one tool —
  `Propose a job` (`httpRequestTool`, `$fromAI` args, caller JWT). Verified:
  "draft a quote for …" → 1 job (`queued`) + 1 suggestion (`open`), **0 rows in
  `lux.outbox`**.

- [x] **5. The three scheduled workflows.** DONE (2026-12-28), all published in
  project *Pieter Kemp*, timezone `Africa/Johannesburg`:
  - `LUX — Aria hourly sweep` **`G6wTdsotocIRNiYy`** (cron `5 * * * *`)
  - `LUX — Aria morning brief` **`0aRnb6l5F0TdrRab`** (cron `30 6 * * *`)
  - `LUX — Aria weekly reflection` **`feIwq5zxgUexiocS`** (cron `0 6 * * 1`)
  Each reads `lux.snapshot()` with the service key, dedupes against
  `agent_notifications` from the last 20 h / 12 h / 7 days (title match), and
  posts only what is due. The reflection writes `lux.agent_reflections`
  (`week_start`, `critique`, `proposal` — proposals only, never applied).
  Verified by manual runs: the brief landed in the dashboard Aria screen under
  "For your attention", a second run produced **no** duplicate, the reflection
  wrote one row + one notification.

- [x] **6. Dashboard chat panel** DONE (2026-12-28). `src/pages/dashboard/AriaPage.tsx`:
  "Ask Aria" panel (reuses the `.chat*` classes), textarea + Send, POST
  `{ message }` to the webhook with `Authorization: Bearer <session access_token>`
  (`VITE_ARIA_WEBHOOK_URL` overrides the host), renders the reply, surfaces the
  401 message, hidden for non-admins. Verified in Chrome at iPhone-15 viewport
  (393×852, mobile+touch): signed in as an admin, asked "what's on today?", got
  the snapshot answer rendered.

- [x] **7. Close out:** DONE (2026-12-28) — committed on `rebuild`,
  `docs/n8n/aria-pa.md` Status updated. Remaining phases: **P6** content editing,
  **P7** money, **P8** growth, **P9** go-live (none of P6–P9 is specced yet).

## Open after P5 (do these next)

- **Pull the Granite model on the VPS** — `ollama pull granite3.1-dense:2b`.
  Nothing to change in n8n; the `Granite PII pass` node starts returning entities
  and `Apply model redactions` starts using them (also add the `[[PII_n]]`
  placeholders to Aria's privacy paragraph if you want her told about them).
- ~~Service key inlined~~ — **done, see "Secrets broker (lux-broker)"**. The
  three scheduled workflows now carry only the broker token; n8n still warns
  `HARDCODED_CREDENTIALS` for that header (it is a scoped, rotatable token, not
  the master key).
- The inert `httpHeaderAuth` credential reference is still attached to the Aria
  webhook node (`authentication: none` makes it a no-op).
- `0007` was needed because `lux.current_role()` had no EXECUTE grant for
  `authenticated`, so every RLS policy that calls it raised `42501` — the
  dashboard's list reads (bookings, notifications, usage) were broken for an
  admin. Applied and verified.
- Overview now reads `lux.snapshot()` for its four headline figures (owner only;
  artists keep the list-based numbers), so the dashboard and Aria can't drift.

## Known gaps deliberately left for later phases

- `agent_usage` is never written yet, so "Last 7 days of model use" on the Aria
  screen stays empty (n8n keeps token counts in node run metadata, not in the
  item payload, so recording it needs a small node after the agent).
- No Approve/Reject UI for `agent_suggestions` (Aria's proposals land there; the
  Aria screen still lists `agent_notifications` only).


## Guardrails — do not weaken

- `send_quote`, `money_move`, `delete_record` are `agent_policies` level 4.
- Deletion = restate + confirm, soft delete, 30-day restore.
- Unsure ⇒ clarify (≤2 questions, with a default).
- VPS lane first (SearXNG, Browserless, Ollama/Granite, nomic-embed-text);
  `deepseek-flash` only for reasoning/drafting, only after redaction.

## Still outstanding (not P5, but noted)

- Content / Products / Portfolio **editing** on the Website screen (it is read-only).
- Overview still uses client-side maths instead of `snapshot()`.
- Hold-to-confirm gesture (currently two-tap), PWA install + web push.
- Rotate the DB password, revoke the shared Supabase token.
- P9: merge `rebuild` → `main`, push, cut the site over to Cloudflare Pages (see
  "Hosting" below).

## Secrets broker (lux-broker) — 2026-12-28

A Cloudflare Worker, source in `workers/lux-broker/`, live at
**`https://lux-broker.summer-cake-2b02.workers.dev`** (account
`d5ae10088a019ff6975fcbe128f8e0be`). It is the only place the Supabase
service-role key lives now; n8n never sees it.

| Route | What it does |
|---|---|
| `GET /health` | `{ok:true}` — no auth, for uptime checks |
| `POST /rpc/snapshot` | `lux.snapshot()` |
| `POST /rpc/revenue_summary` | `lux.revenue_summary()` (body `{p_from,p_to}`) |
| `GET /notifications/since?hours=N&limit=M` | titles only, for the dedupe check |
| `POST /notifications` | insert `agent_notifications` (object or array; severity validated) |
| `POST /reflections` | insert `agent_reflections` (proposal only) |
| `GET /debug/supa` | two fixed probes, tells you if the key/URL still work |

Auth: `Authorization: Bearer <BROKER_TOKEN>` on everything except `/health`;
anything not in the table is 403/404, so a leaked token can only read the
snapshot/revenue numbers, add a notification and add a reflection.

- **Secrets in the Worker:** `BROKER_TOKEN`,
  `SUPABASE_SERVICE_ROLE_KEY`; var `SUPABASE_URL`.
- **Token:** `LUX_BROKER_TOKEN` in `.env.local`. Rotate with
  `wrangler secret put BROKER_TOKEN` (or the API) and update the three
  scheduled workflows — they are the only consumers.
- **Deploy:** `cd workers/lux-broker && npx wrangler@4 deploy` (needs
  `CLOUDFLARE_ACCOUNT_ID` + a token with *Workers Scripts: Edit*; the
  `CLOUDFLARE_API_KEY` in `.env.local` has Pages but not Workers, so the last
  two deploys went through the Cloudflare API with a module upload).
- **`workers.dev` flakiness:** for ~1–2 minutes after a deploy, requests can
  return **404 `error code: 1042`** — that is Cloudflare saying the new version
  has not reached that colo yet. Not a bug; wait and retry.
- **Next (not built yet):** the same Worker is where the VPS tools and the LLM
  keys should live — `POST /llm/deepseek/*` (inject the DeepSeek key, speak
  OpenAI-compatible so n8n's OpenAI node can point its base URL at the broker),
  `GET /search/*` → SearXNG, `POST /render/*` → Browserless, `POST /ollama/*` →
  the VPS Ollama. Those need the VPS reachable from Cloudflare (a
  `cloudflared` tunnel with an Access service token), which is why it is not
  done yet.

## Hosting (Cloudflare Pages) — 2026-12-28

**Where things stand.** `lustiqueco.co.za` and `staging.lustiqueco.co.za` are
CNAMEs to `lustique-site.pages.dev`, `www.` to `lustique.pages.dev` — i.e. the
public site already resolves to Cloudflare Pages, not to the VPS. But those
Pages projects are **stale** (last built 2026-08-31 from the old monorepo,
build `npm run build --workspace site` → `site/dist`), they are **direct-upload**
(`source: null`, not Git-connected), so nothing deploys them automatically.

**What the rebuild uses.** New project **`lustique-rebuild`** in the account
`d5ae10088a019ff6975fcbe128f8e0be`, production branch `rebuild`, live at
<https://lustique-rebuild.pages.dev>. Build output is `dist` (root Vite app,
`pnpm build` runs `vite build` + `scripts/prerender.mjs` → 20 prerendered
pages). `public/_headers` and `public/_redirects` in the repo carry what
`vercel.json` used to do (security headers, `/assets/*` caching, SPA fallback).

**Deploy:**
```bash
pnpm build
CLOUDFLARE_ACCOUNT_ID=d5ae10088a019ff6975fcbe128f8e0be \
CLOUDFLARE_API_TOKEN="$CLOUDFLARE_API_KEY" \
  npx wrangler@4 pages deploy dist --project-name=lustique-rebuild --branch=rebuild
```
(`CLOUDFLARE_API_KEY` in `.env.local` can drive the Pages API/wrangler as long as
`CLOUDFLARE_ACCOUNT_ID` is set — wrangler cannot look the account up itself.)

**Cut-over (P9), still to do:** point the `lustiqueco.co.za`, `staging.` and
`www.` CNAMEs at `lustique-rebuild.pages.dev` (or delete the old projects and
rename), then drop `vercel.json` if Vercel previews are no longer wanted.

**Known wrinkle:** Pages "pretty URLs" 308 `/services` → `/services/`, because
the prerender writes `<route>/index.html`. The sitemap uses the no-slash form.
Either accept the redirect or change `scripts/prerender.mjs` to emit
`<route>.html`.

**Not to be confused with:** the site *is* on Cloudflare; the VPS only runs n8n.

