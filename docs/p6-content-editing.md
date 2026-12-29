# P6 — Website content editing

**Status:** spec only (not started). Written 2026-12-29.
**Goal:** Zandeline can change what the site says and shows — copy, packages,
photos — from the dashboard, instead of asking for a code change.

## What exists today

- `lux.content (key text pk, payload jsonb, updated_by, updated_at)`,
  `lux.products (id, name, description, price_cents, image_url, category, active,
  sort_order)`, `lux.portfolio (id, title, alt, image_url, category, artist_id,
  sort_order, active)` — migration `0002`. Grants + admin RLS already allow
  insert/update/delete for an authenticated admin, and `anon`/`authenticated` may
  `select`.
- Storage bucket **`lux-media`** (public read) with admin-only write policies.
- The dashboard screen `/dashboard/content` (`src/pages/dashboard/ContentPage.tsx`)
  **reads** those three tables and nothing else — it cannot edit, and the
  public site does not read them at all.
- The public site's copy lives in `src/content/*.ts` and is compiled in;
  `gallery`, `testimonials` and `venues` are empty arrays, artist photos are
  monogram placeholders.
- The site is **prerendered at build time** (`vite build` + `scripts/prerender.mjs`
  → `dist`) and served as static files from Cloudflare Pages (`lustique-rebuild`).

## The one design decision to settle first

Because the site is prerendered, "editable content" has to reach the page either
at **build time** or at **run time**. Recommendation: **both, by content type.**

| Content | Path | Why |
|---|---|---|
| Core marketing copy (headline, about, policies, FAQ, pricing table) | **Publish → rebuild** | must be in the HTML for SEO and first paint |
| Portfolio photos, testimonials, products | **Publish → rebuild**, with a client-side fetch fallback | same reason; the fallback keeps old content visible during the ~1 min rebuild |
| Anything urgent (banner, "closed for December") | **client-side fetch** of a single `banner` key | must not wait for a build |

**Publish = rebuild.** A `publish` action (dashboard button → `lux.publish_site()`
RPC → Cloudflare Pages deploy hook, or a broker route that calls the Pages API
with `CLOUDFLARE_API_KEY`) runs `pnpm build` in GitHub Actions and deploys `dist`
to `lustique-rebuild`. The content tables are read by a **build-time script**
(`scripts/pull-content.mjs`) which fetches the published rows and writes
`src/content/generated/*.json`; the `*.ts` files stay as the fallback and the
type source. This keeps the site static, keeps crawlers happy, and gives
Zandeline a "Publish" button with a visible "live in ~1 min" state.

## Scope

**In:** content keys (define the list — start with `home.*`, `pricing.intro`,
`faq`, `about.story`, `banner`), products CRUD, portfolio CRUD with image
upload, `active`/published toggles, alt text, audit entries, the Publish action,
mobile-first editing UI on the Website screen.

**Out:** multi-language, per-row version history beyond `audit_log`, editing
`src/content/pricing.ts` numbers from the dashboard (prices stay code-defined in
P6; a catalogue of extras is `lux.products`), scheduling/future-dated content.

## Data

`0009_website_editing.sql` (proposal):
- `lux.portfolio`: add `width int`, `height int`, `bytes int` (so the page can
  reserve space — avoids layout shift), and `storage_path text` (the object key,
  so deleting a row can delete the file).
- `lux.products`: nothing needed (existing columns cover it).
- `lux.content`: nothing needed; `updated_at` is the published marker.
- `lux.audit_log` entries: `content.updated`, `product.created/updated`,
  `portfolio.added/removed`, `site.published`.

## API / guards

- Editing is **direct table writes under admin RLS** (already granted) — no new
  RPCs needed except:
  - `lux.publish_site()` — admin only, returns a `publish_id`, inserts an audit
    row, and calls the deploy hook (or the broker does).
  - `lux.delete_portfolio(p_id uuid)` — admin only, soft-deletes (`active=false`)
    and returns the `storage_path` so the client can remove the object.
- Uploads: browser → `lux-media` under `portfolio/<uuid>.webp` and
  `artists/<id>.webp`. Client-side downscale (canvas) to max 1600 px on the long
  edge, WebP, ≤ 400 KB target. Alt text required (form validation).
- `anon` keeps read access to `content`/`products`/`portfolio` so the client-side
  fallback and the build script work without a service key.

## UI (Website screen → three tabs)

1. **Content** — a form per key (text, textarea, list-of-strings, FAQ pairs),
   "Save draft", "Publish" (with last-published time and pending-change count).
2. **Products** — table (name, price, active, order), add/edit dialog, drag
   order, active toggle.
3. **Portfolio** — grid with thumbnails, upload drop-zone (multiple files),
   per-photo title/alt/category/artist, active toggle, delete (confirm).
   Reuses `BlurUpImage` for previews; the whole tab must work one-handed at
   393 px (iPhone 15) — uploads come from the camera roll.

## Acceptance checks

1. Upload 3 photos on the phone → they appear in `lux.portfolio`, files exist in
   `lux-media`, `/portfolio` shows them **after Publish** (≤ 2 min).
2. Edit `home.headline` → Publish → the prerendered `dist/index.html` contains the
   new sentence (view-source check) and the page renders it without JS.
3. Add a product at R450 → `/pricing` lists it; deactivate → gone after Publish.
4. A non-admin (artist, bride) gets a 403/RLS error from any write attempt, and
   the Website screen hides the edit controls for them.
5. `audit_log` has one row per change, with `actor_id` = the admin.
6. Turn JS off: core copy is still in the HTML (the fallback read is not the
   source of truth for SEO copy).

## Risks / decisions

- **Publish latency** (~1–2 min) must be visible in the UI; urgent changes go
  through the client-fetched `banner` key.
- **Image weight** — a 4 MB phone photo would tank LCP; the client-side downscale
  is not optional.
- **Two sources of truth** — `src/content/*.ts` (code) vs `lux.content` (DB).
  The build script must fail loudly if a DB payload does not match the TS type.
- **Rollback** — until revisions exist, reverting means editing back; the audit
  row keeps the previous payload (`before`), which is enough to restore by hand.
- **Who may edit**: admin only (RLS already enforces it). Artists stay read-only.

