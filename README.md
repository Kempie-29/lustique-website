# Lustique Co. — website & business platform

Official site for **Lustique Co.**, a bridal hair & makeup studio in La Montagne,
Pretoria. The site markets the studio (services, pricing, portfolio, journal,
guides) and is the funnel for bookings: a bride builds a live estimate, submits
an enquiry, and the studio takes it from there.

Owner: **Zandeline**. Studio team: **7 artists** (see `src/content/artists.ts` —
the single source of truth for the roster).

## Stack

| Layer | Choice |
| --- | --- |
| Site + dashboard | React 19 + Vite 8 + TypeScript, React Router, hand-written CSS |
| API | Supabase Edge Functions (Deno/TypeScript) — one contract for the dashboard and the agent |
| Data | Supabase Postgres (`lux` schema) + RLS |
| Orchestration / PA agent | n8n (AI agent + schedules + email/calendar/Yoco) |
| Hosting | Cloudflare Pages (`public/_headers` + `public/_redirects`; `vercel.json` kept for Vercel previews) |

Everything is TypeScript. n8n **never** touches the database directly — it calls
the API, so the site, the dashboard and the agent can never drift apart.

## Getting started

```bash
pnpm install        # or: npm install
pnpm dev            # http://localhost:8080
pnpm test           # 55 engine tests (pricing, promo, distance, venues)
pnpm typecheck      # tsc --noEmit
pnpm build          # production build
pnpm sitemap        # regenerate public/sitemap.xml from src/routes.json
```

### Environment

Copy `.env.example` to `.env.local` and fill in what you have. Everything is
optional and the site degrades gracefully without it:

| Variable | Effect when absent |
| --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Portal/dashboard show a "not connected" state; the public site is unaffected |
| `VITE_HERE_API_KEY` (or `VITE_MAPS_API_KEY`) | Venue suggestions fall back to OpenStreetMap; travel shows "to be confirmed" |
| `VITE_ENQUIRY_ENDPOINT` | Enquiries are persisted to Supabase only (and to `localStorage` in dev) |
| `VITE_GA_ID` | No analytics is loaded at all (and none loads before consent — POPIA) |

Server-only secrets (Supabase service role, Yoco, Resend, Google OAuth,
Cloudflare) live in Supabase Edge Function secrets and **never** in `VITE_`
variables.

## Database (`lux` schema)

The Supabase project is a fresh instance; everything app-specific lives in the
`lux` schema — see `supabase/migrations/0001_init.sql` (7 artists seeded,
`booking_requests`, `threads`, `messages`, `audit_log`, RLS).

1. Paste each file in `supabase/migrations/` into the Supabase **SQL editor** and
   run them in order.
2. **Project Settings → API → Exposed schemas** → add `lux`. Without this
   PostgREST cannot see the schema and every query 404s.
3. Sign in once through `/signin`, then promote the owner:

   ```sql
   update lux.profiles set role = 'admin' where email = 'zandeline@…';
   ```

Access model: **anon has no table privileges at all** — it may only call
`lux.submit_enquiry(jsonb)`, which files one enquiry and returns its reference.
A bride sees her own rows, an artist sees what is assigned to her, the owner
sees everything. A trigger stops anyone but the owner (or the service role)
from changing a role.

`SUPABASE_SERVICE_ROLE_KEY` is server-side only (it bypasses RLS): keep it in
`.env.local` for local scripts and in Supabase Edge Function secrets for
anything deployed. Never put it in a `VITE_` variable.

## How a booking flows

```
estimate → enquiry (status: new) → Zandeline reviews → QUOTE SENT BY A HUMAN
        → accepted → deposit (Yoco) → contract → confirmed → assigned → completed
```

The human gate between *enquiry* and *quote* is deliberate and enforced in the
API: only an owner session can send a quote. The agent may draft one and propose
the send, never perform it.

## Project map

```
src/
  content/      business truth: prices, services, FAQ, guides, journal, site, roster
  lib/          pure engines: pricing, promo, distance, venues (+ tests), data layer
  pages/        one module per route; dashboard/ and portal/ are the private areas
  components/   shell (header/footer/…), primitives, quote/ (estimator parts)
  styles/       tokens.css → base.css → components.css (plain CSS, no Tailwind)
  routes.json   route manifest: titles, descriptions, priority, public/private
scripts/        generate-sitemap.mjs
docs/brand/     art direction for photography and grading
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) before editing.
Where the build goes next: [docs/roadmap.md](./docs/roadmap.md) (P6–P9 specs).

