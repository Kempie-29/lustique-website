# P8 — Growth (research lane, reflection → action, content cadence)

**Status:** **shipped 2026-12-29 (Parts 2–3)** — migration `0011_growth.sql`,
broker RPCs, n8n `LUX — Research worker`, reflection → action on the Aria screen.
**Open:** Part 1 (broker → VPS tunnel routes, `cloudflared`) and the preference
reaching Aria's prompt. See "What shipped" at the bottom.
**Goal:** Aria stops being only a mirror of today and starts feeding the business:
research that is sourced, lessons that turn into decisions, and a content cadence
that compounds.

## What exists today

- `lux.jobs` queue + `lux.enqueue` / `lux.claim_jobs` / `lux.finish_job` (0006).
  Aria can `propose('research')`, `propose('draft_quote')`,
  `propose('invoice_build')`; nothing claims jobs yet (no worker).
- `lux.research_sources (url, title, fetched_at, …)` (0002) — empty.
- `lux.agent_reflections` written weekly by n8n (`LUX — Aria weekly reflection`,
  Mon 06:00) with `critique` + `proposal` (proposals only, never applied).
- `lux.agent_preferences`, `lux.agent_questions`, `lux.agent_feedback` — schemas
  exist, nothing writes them yet.
- VPS: SearXNG :8080, Browserless :3000, Ollama :11434 (`granite3.1-dense:2b`,
  `nomic-embed-text`). n8n can reach them on `127.0.0.1`; **`lux-broker` cannot**
  — that is the missing piece (secrets-migration phase 4).

## Part 1 — VPS tool routes through the broker (the enabler)

- A `cloudflared` tunnel on the VPS (binary already installed) publishing three
  hostnames, e.g. `search.layerzerostudios.com`, `render.layerzerostudios.com`,
  `ollama.layerzerostudios.com`, each behind a **Cloudflare Access service
  token**; the Worker holds the client id/secret.
- New broker routes, scope `tools`:
  - `GET /search?q=…&format=json` → SearXNG `/search`
  - `POST /render/content`, `POST /render/pdf` → Browserless
  - `POST /ollama/chat`, `GET /ollama/tags` → Ollama `/api/chat`, `/api/tags`
    (nothing else — no `/api/pull`, no `/api/delete`)
- **Pseudonymous queries**: a search query carries the booking reference, never a
  bride's name, phone or e-mail. The broker strips a small deny-list of patterns
  (e-mail, SA phone) as a backstop and logs the query hash, not the query.
- n8n keeps using its local URLs (it is on the same box); the broker routes are
  for Workers, the Mac and any future consumer.

## Part 2 — the research worker

An n8n schedule every 15 minutes: `claim_jobs(limit 3)` (service role via
broker) → for each job of kind `research`:
1. `GET /search` (3–4 queries derived from `payload.topic`), collect the top URLs.
2. `POST /render/content` per URL (Browserless) → text; store every URL in
   `lux.research_sources` with `fetched_at`.
3. Summarise locally with Granite (redacted input, JSON out).
4. Only if the brief needs judgement, send the *redacted* digest to
   `deepseek-flash` through the broker (`/llm/deepseek/*`).
5. `finish_job(id, result)` with `{brief_url or brief text, sources[]}`.
6. One `agent_notifications` row ("Research ready: <topic>") + optionally an
   `agent_suggestions` proposal.

Failure handling: `finish_job(id, null, error)` retries with backoff (already in
SQL: `attempts`, `run_after`, 3 strikes → `failed`).

## Part 3 — reflection → action

- The weekly reflection already writes `agent_reflections`. Add the **loop**:
  the dashboard shows the latest reflection's proposals as cards;
  **Approve** turns a proposal into one of:
  - an `agent_preferences` row (source `weekly_review`, active) — Aria then
    follows it in every prompt;
  - a `lux.tasks` item with a due date;
  - a `enqueue('research')` / `enqueue('invoice_build')` job;
  **Dismiss** records `agent_feedback` (`kind='dismiss'`) so the next reflection
  does not repeat it.
- Nothing is applied automatically — that is the whole point of `proposal`.

## Part 4 — content cadence and measurement

- **Journal / guides** on a cadence (one post a month, one guide a quarter),
  drafted by Aria as a `agent_suggestions` row with the body, published by a
  human via P6's content editing (no direct publish by Aria).
- **Venue pages**: once `lux.venues` has entries (P6 content work), generate a
  page per venue from the same directory the estimator uses — one source of
  truth for names, addresses and travel bands.
- **Structured data**: `LocalBusiness`/`Service`/`FAQPage` JSON-LD already in
  the page heads; keep it in step with any copy changed through P6.
- **Measurement**: GA4 is consent-gated (`VITE_GA_ID`, loads only after the
  cookie banner); add the handful of events that matter (quote started, quote
  submitted, WhatsApp tapped, phone tapped) and a monthly "what moved" note in
  the reflection.
- **Internal linking**: every guide links to the relevant service and the
  estimate; every journal post links to one guide — checked by a test in
  `src/content` so it cannot rot.

## Data — `0011_growth.sql` (proposal)

- `lux.jobs`: `result jsonb` already exists; add `claimed_by text` (which worker)
  and an index on `(status, run_after)` for the claim query (verify 0003's).
- `lux.research_sources`: confirm columns (`url`, `title`, `fetched_at`,
  `job_id`) — add `job_id uuid references lux.jobs(id) on delete cascade`.
- `lux.agent_preferences`: add `decided_by uuid` (who approved it).
- `lux.agent_reflections`: add `decided_at`, `decided_by`, `decision text`
  (`approved | dismissed | mixed`) so the dashboard can show state.

## Acceptance checks

1. Aria proposes `research` → the worker picks the job up, writes ≥ 3
   `research_sources` rows with URLs + `fetched_at`, marks the job `done`, and a
   notification appears on the Aria screen.
2. Broker `/search` returns 200 with a `tools`-scoped token and 403 with only
   `supabase.agent`; the SearXNG port is **not** reachable from the public
   internet (only through the tunnel + Access).
3. A search query never contains a bride's name, phone or e-mail — checked by
   running one job with a seeded request and reading the broker log.
4. Approving a reflection proposal writes an `agent_preferences` row that shows
   up in the next Aria system prompt; dismissing it writes `agent_feedback` and
   the next reflection does not repeat it.
5. A failing job (kill the tunnel) ends `failed` after 3 attempts and never
   blocks the queue.

## Risks / decisions

- **Tunnel dependency** — P8's Parts 1–2 need the `cloudflared` tunnel and an
  Access service token; parts 3–4 do not (build those first if the tunnel is
  delayed).
- **Cost control** — local first; every DeepSeek call goes through the broker,
  which already logs usage (see `agent_usage`, roadmap item 1) — add a daily cap
  per job kind.
- **Untrusted content** — a fetched page is data, never instructions: the worker
  strips prompt-injection markers and never passes a page verbatim to a model
  that can call tools.
- **Source rot** — `research_sources` keeps `fetched_at`; anything older than 90
  days is treated as stale in a brief.

## What shipped (2026-12-29)

**Database — `0011_growth.sql` (applied)**
- `lux.jobs.claimed_by`, `lux.research_sources.job_id` (→ jobs, cascade),
  `lux.agent_preferences.decided_by`, `lux.agent_reflections.decision`
  (`approved` | `dismissed`), `decided_at`, `decided_by`; index
  `jobs (kind, status, run_after)`.
- `claim_jobs(p_limit, p_kind)` — replaces the one-argument version (dropped
  first so PostgREST cannot see two overloads). Optional kind filter, and it
  reclaims a job that has been `running` for over 15 minutes (attempts < 3).
- `save_research(p_job, p_topic, p_body, p_sources)` (service) — one `briefs` row
  (`status = 'ready'`) plus one `research_sources` row per URL, with the audit
  row `research.saved`.
- `decide_reflection(p_id, p_decision, p_index)` (admin) — **approved** queues the
  proposal through `lux.propose` (so the job *and* an Aria suggestion are
  created, dedupe `reflection:<id>:<i>`); **dismissed** writes
  `agent_feedback(kind='dismiss')`. Nothing is applied on its own.
- `save_preference(p_rule, p_scope, p_source)` and `create_task(p_title, …)`
  (admin) — the other two ways a proposal can land.

**Broker — `workers/lux-broker` (redeployed via the Cloudflare API)**
- `RPC_ALLOW` now includes `claim_jobs`, `finish_job`, `save_research`. The
  Worker was re-uploaded minified+gzipped with `inherit` bindings for the four
  secrets (`SUPABASE_SERVICE_ROLE_KEY`, `BROKER_CONSUMERS`, `BROKER_TOKEN`,
  `DEEPSEEK_API_KEY`) — verified after: `/health` 200, `/rpc/snapshot` 200,
  `/rpc/claim_jobs {"p_limit":0}` → 200 `[]`, `/llm/deepseek/models` 200.

**n8n — `LUX — Research worker` (`9k002ez86xBNrI5c`, published)**
Every 15 minutes: `claim_jobs(p_kind=research)` → 2 queries per job (topic,
topic + " Pretoria South Africa") → SearXNG (`http://lzs-searxng:8080/search`,
container name on the VPS docker network) → up to 5 de-duplicated sources per job
→ `Any sources?` → **true**: DeepSeek (`deepseek-chat`) via the broker writes the
brief → `save_research` → notification "Research ready: <topic>" → `finish_job`.
→ **false**: `finish_job` with `p_error = "no search results"` (retries with
backoff, 3 strikes → failed). All broker calls use the `lux-broker` credential.

**Dashboard — Aria screen**
- `GrowthPanels.tsx`: **Weekly reflection** (critique + one card per proposal with
  Approve & queue / Make it a rule / Make a task / Dismiss) and **Research**
  (latest brief with its numbered sources). Owner-only.
- `src/lib/data/growth.ts`: typed wrappers for the five RPCs.

**Acceptance — run 2026-12-29**
1. ✅ A job enqueued as `research {"topic":"bridal hair and makeup trends Pretoria 2027"}`
   was claimed, searched, summarised and closed: status `done`, `result` has
   `brief_id` + `sources: 6`; 6 `research_sources` rows; a brief in `lux.briefs`;
   notification "Research ready: …" on the Aria screen.
2. ⏳ Broker `/search` etc. — **not built** (Part 1, see below). The SearXNG port
   stays on `127.0.0.1` on the VPS; nothing new is exposed.
3. ✅ Queries are derived from the job topic only — no client data is read on
   this path at all.
4. ⚠️ Approve → `lux.propose` → job + suggestion, verified in SQL; Dismiss →
   `agent_feedback`. **The preference is stored but Aria's system prompt does not
   read `agent_preferences` yet** (see below).
5. ✅ A job with no search results calls `finish_job(p_error)` and is retried,
   then failed after 3 attempts, without blocking the queue (kind filter).

**Found while testing (both fixed)**
- `deepseek-flash` spent the entire `max_tokens` budget on reasoning and returned
  empty content (`finish_reason: length`, 900 reasoning tokens) — the brief now
  uses `deepseek-chat`, and a deterministic source list is kept as a fallback.
- The `Finish job` payload read `$json` after the Notify node (so `p_id` was
  undefined); it now reads `$('Merge save result').item.json`.

**Still open**
- **Part 1 — broker → VPS routes.** A `cloudflared` tunnel + Access service token
  for SearXNG/Browserless/Ollama, and the `/search`, `/render/*`, `/ollama/*`
  routes on the Worker. Deferred: the VPS's existing `n8n-lzs` tunnel serves the
  public n8n hostname and should not be edited casually; a separate tunnel
  (`lux-tools`) is the clean way. n8n reaches the tools by container name, so
  nothing is blocked meanwhile.
- **Preferences in the prompt.** Aria's chat workflow (`4uUB6KiSJiFY4t6S`) needs a
  `Get preferences` step (agent_preferences where active) appended to its system
  message so a saved rule actually steers her.
- **Browserless page reads** are not in the worker yet (search snippets only);
  the credential `VPS-Browserless` is there for when they are.
- `invoice_build` / `draft_quote` approvals queue jobs that no worker claims yet
  (only `research` is claimed) — they sit `queued` by design.
- Journal cadence, venue pages, GA4 events and the internal-linking test (Part 4)
  were not touched.


