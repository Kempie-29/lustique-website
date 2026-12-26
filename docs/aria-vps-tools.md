# Aria — the VPS tool lane

**Rule: if it can live on the VPS, it does.** The paid API is reserved for the one
thing only it can do — reasoning and drafting. This keeps cost near zero for the
high-volume work, keeps client data off third-party servers where possible, and
means the VPS is the search/browse/embedding tool of record.

## What runs where

| Capability | Runs on | n8n credential | Used for |
|---|---|---|---|
| Web search | **VPS — SearXNG** | `SearXNG-on-VPS` | research briefs, venue/competitor lookups, weather |
| Page reading, screenshots | **VPS — Browserless** | `VPS-Browserless` | reading pages, rendering invoice PDFs |
| Embeddings | **VPS — Ollama** | `nomic-embed-text` | knowledge base / retrieval over FAQs, guides, past quotes |
| Local classification | **VPS — Ollama (Granite 3B)** | `ollamaApi` | intent pre-filter, **PII redaction before DeepSeek**, language detect, thread summaries, spam |
| Small fallback model | **VPS — Ollama** | `VPS Resident Qwen3.5-0.8B` | degraded-mode short answers |
| Reasoning + drafting | **DeepSeek API** (`deepseek-flash`) | `lzl-DeepSeek-API` | the only call that leaves the building |

No paid SERP API, no DeepSeek server-side search — SearXNG on the VPS is the
search of record, and every claim Aria keeps is written to `lux.research_sources`
with its URL and fetch time.

## Escalation (never a dead end)

```
local task → validate output (schema / allow-list)
   ├─ valid + confident  → use it            (free)
   └─ invalid/low conf.  → escalate to DeepSeek
                              ├─ ok        → use it
                              └─ down/fail → deterministic reply + queue the job
```

## Hard limits

- **Never on the local lane:** client-facing wording, anything numeric (prices,
  totals, dates, availability), tool arguments, or a final decision.
- Local models are truthed by **structure**, not vibes: enum labels or JSON only.
- **Health:** a nightly ping per VPS tool (SearXNG, Browserless, Ollama). On
  failure Aria routes to DeepSeek and says so in the morning brief — it does not
  silently degrade.
- The VPS holds **no client data**: search queries are pseudonymous (booking
  reference, never the bride's name or number).

## Redaction lane (POPIA)

Before any text leaves for DeepSeek, a local pass (regex + Granite) replaces
names, phone numbers, emails and addresses with placeholders; Aria re-hydrates
them in code **after** the model replies. Client contact details never cross the
border.
