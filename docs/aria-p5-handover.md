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

- [~] **1. Auth gate on the webhook.** DONE (2026-12-27): webhook set to
  `authentication: headerAuth` with credential "Header Auth account" →
  verified 403 with no header and with a bogus header. REMAINING: the Supabase
  JWT + `role = 'admin'` check below.
  In the workflow, before Aria runs: HTTP GET
  `https://qvosevcuyturiconiegh.supabase.co/auth/v1/user` with
  `apikey: <publishable>` + `Authorization: Bearer {{ $json.headers.authorization }}`
  → take `id` → query `lux.profiles` (service role) → require `role = 'admin'`,
  else respond 401. *Accept: a non-admin or bogus token gets 401; admin gets a reply.*

- [ ] **2. Snapshot into her context.** HTTP POST
  `https://qvosevcuyturiconiegh.supabase.co/rest/v1/rpc/snapshot`,
  headers `Content-Profile: lux` + service role, body `{}` → inject the JSON
  into Aria's system message (stable prompt first, snapshot last, for DeepSeek
  cache hits). *Accept: "what's on today?" returns real numbers.*

- [ ] **3. Redaction before DeepSeek.** Local pass on the VPS (Granite via
  Ollama, regex backstop) replacing names / phones / emails / addresses with
  placeholders; re-hydrate in code after the model replies.
  *Accept: no client PII leaves for DeepSeek (log the outbound prompt once to check).*

- [ ] **4. Tools.** Aria gets `enqueue('draft_quote' | 'research' | 'invoice_build',
  payload, dedupe)` and nothing else. She may *propose*; `send_quote` stays
  human-only (already enforced in SQL). *Accept: "draft a quote for X" creates a
  job and a suggestion; no outbox row appears.*

- [ ] **5. The three scheduled workflows.** hourly sweep (at :05, time-based
  conditions only, dedupe keys), 06:30 morning brief, Monday 06:00 weekly
  reflection (writes `agent_reflections`, proposal only). Each calls
  `lux.snapshot()` and posts to `lux.agent_notifications`.
  *Accept: brief appears in the dashboard Aria screen ("For your attention").*

- [ ] **6. Dashboard chat panel** on `/dashboard/aria`: textarea + send →
  `POST https://n8n.layerzerostudios.com/webhook/lux/aria` with the user's
  Supabase access token as `Authorization: Bearer …`; render the reply; mobile
  first (iPhone 15). *Accept: Zandeline can chat from her phone and get an answer.*

- [ ] **7. Close out:** commit, update `docs/n8n/aria-pa.md` Status to "built +
  live", and report remaining phases (P6 content editing, P7 money, P8 growth,
  P9 go-live).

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
- P9: merge `rebuild` → `main`, push, confirm Vercel.
