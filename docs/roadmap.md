# Roadmap — P6 to P9

Everything up to and including **P5 (Aria)** is built and live on `rebuild`.
This file is the index; each phase has its own spec:

| Phase | Spec | One line |
|---|---|---|
| P6 | [`p6-content-editing.md`](./p6-content-editing.md) | **shipped 2026-12-29** — Website screen writable: content, products, portfolio + photos |
| P7 | [`p7-money.md`](./p7-money.md) | **shipped 2026-12-29** — invoices, payments, portal, PDF, void; open: outbox drain + Yoco (need a provider key) |
| P8 | [`p8-growth.md`](./p8-growth.md) | **shipped 2026-12-29 (Parts 1–3)** — tunnel + broker tools lane, research worker, reflection → action; Part 4 open |
| P9 | [`p9-go-live.md`](./p9-go-live.md) | DNS cut-over to Cloudflare Pages, hardening, rotation, PWA/push |

## Conventions every phase must keep

- **Gates live in SQL, not in prompts.** `send_quote`, `money_move`, `delete_record`
  are `agent_policies` level 4. Aria may *propose* (`lux.propose`); a human
  approves. Deletion is soft, restate + confirm, 30-day restore.
- **Secrets never sit in a workflow.** n8n holds scoped broker tokens (Header
  Auth credential `lux-broker`); provider keys live in Cloudflare Secrets Store /
  Worker secrets and are injected by `lux-broker`.
- **VPS lane first.** Search, page reads, classification and redaction run on the
  VPS (SearXNG :8080, Browserless :3000, Ollama :11434). `deepseek-flash` is for
  reasoning/drafting only, and only after redaction.
- **Every phase ends with acceptance checks that can be run by hand**, and a
  commit on `rebuild` that updates its spec's Status block.
- **The site is prerendered** (`vite build` + `scripts/prerender.mjs` → `dist`,
  deployed to Cloudflare Pages project `lustique-rebuild`). Anything that makes
  content dynamic has to say how it still renders for crawlers.

## Two small Aria items to slot before (or with) P6

1. **`agent_usage` logging.** The Aria screen's "Last 7 days of model use" is
   empty because nothing writes the table. `lux-broker` already proxies every
   DeepSeek call and sees `usage` (`prompt_tokens`, `completion_tokens`,
   `prompt_cache_hit_tokens`, model) — it can append one row per call after the
   response. Cost: a small table in the Worker (`SUPABASE_SERVICE_ROLE_KEY` is
   already bound) or a `POST /usage` call; plus a `cost_usd` map per model.
   ~1 hour, no n8n change.
2. **Approve / Reject for `agent_suggestions`.** Proposals are written by
   `lux.propose` but have no surface — the Aria screen lists notifications only.
   A minimal UI (list open suggestions → Approve / Dismiss → `status`,
   `decided_at`, `decided_by`) closes the propose → decide loop the reply
   contract assumes. ~2 hours.

## Order of work

1. Aria items above (optional, small).
2. **P6** — unblocks real content/photos on the site, which is what testing needs.
3. **P7** — money is the next business-critical gap.
4. **P8** — research + growth (needs secrets-migration phase 4: the `cloudflared`
   tunnel + `/search`, `/render`, `/ollama` broker routes).
5. **P9** — cut the DNS over, rotate everything, polish and watch for 24 h.

## Where the secrets stand (for whoever picks this up)

| Secret | Home | Consumers |
|---|---|---|
| Supabase service role | `lux-broker` worker secret `SUPABASE_SERVICE_ROLE_KEY` | broker (`supabase.agent`) |
| DeepSeek API key | Secrets Store `lux_deepseek_default` (scopes `ai_gateway` + `workers`) | broker `/llm/deepseek/*`, AI Gateway `lux` (BYOK) |
| Broker tokens | `BROKER_CONSUMERS` (sha256 → consumer) | `n8n-lux` (schedules), `mac-cli` (local) |
| Yoco / Resend | still in `.env.local` only | nobody yet — P7 moves them behind the broker |

Details and rotation steps: `docs/aria-p5-handover.md` → "Secrets broker" and
"Secrets migration".
