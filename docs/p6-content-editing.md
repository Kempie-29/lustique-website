# P6 — Website content editing

**Status:** **shipped 2026-12-29** — migration `0009_website_editing.sql`, build-time
snapshot (`scripts/pull-content.mjs`), runtime read (`src/lib/siteContent.ts`),
Website screen with three tabs. See "What shipped" at the bottom.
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

## The one design decision to settle first — decided

The spec originally proposed "Publish → rebuild". **What shipped instead: the
site reads the database at runtime**, because `scripts/prerender.mjs` only swaps
the `<head>` — the body of every page is rendered by React on the client anyway,
so a rebuild buys nothing for the body copy.

| Layer | What it does |
|---|---|
| **Runtime read** (`src/lib/siteContent.ts`) | plain `fetch` to PostgREST (`Accept-Profile: lux`, anon key) — no Supabase SDK in the public bundle. One cached fetch per page load. A save is visible on the next page load. |
| **Build snapshot** (`scripts/pull-content.mjs` → `public/content.json`, gitignored) | runs first in `pnpm build`; if the database is unreachable at runtime the site falls back to what the last build saw. |
| **Bundled copy** (`src/content/*.ts`) | the final fallback and the type source; the site is unchanged when the tables are empty. |
| **Publish** (`lux.publish_site()`) | stamps `lux.settings.site_publish` (`{at, by}`) + an audit row. The dashboard shows "Last published …". A rebuild hook (GitHub Actions → `wrangler pages deploy`) can hang off this later — the pages project is direct-upload, so there is no deploy hook today. |

**Keys the dashboard exposes (and the site reads):** `home.hero`
(`{eyebrow,title,intro}`), `banner` (`{text,tone,href}`), `testimonials`
(array). Prices, policies, FAQ and the rest of `src/content/*.ts` stay
code-defined — they are the estimator's source of truth and must not drift from
`src/lib/pricing.ts`.

## Scope

**In:** content keys (define the list — start with `home.*`, `pricing.intro`,
`faq`, `about.story`, `banner`), products CRUD, portfolio CRUD with image
upload, `active`/published toggles, alt text, audit entries, the Publish action,
mobile-first editing UI on the Website screen.

**Out:** multi-language, per-row version history beyond `audit_log`, editing
`src/content/pricing.ts` numbers from the dashboard (prices stay code-defined in
P6; a catalogue of extras is `lux.products`), scheduling/future-dated content.

## Data — `0009_website_editing.sql` (applied)

- `lux.portfolio`: `width int`, `height int`, `bytes int` (reserve space — no
  layout shift), `storage_path text` (the object key, so a delete can remove the
  file), `updated_at timestamptz`.
- `lux.products`, `lux.content`: unchanged (existing columns cover it).
- `lux.settings`: `site_publish` = `{at, by}` stamped by `publish_site()`.
- `lux.audit_log` entries: `content.updated`, `content.reset`,
  `product.created`, `product.updated`, `product.retired`, `portfolio.added`,
  `portfolio.updated`, `portfolio.removed`, `site.published`.

## API / guards

The repo convention (see `src/lib/data/rpc.ts`) is that the dashboard never
writes tables directly, so every mutation is an audited, admin-checked RPC:

| Function | What |
|---|---|
| `lux.save_content(p_key text, p_payload jsonb)` | upsert an override; key must match `^[a-z][a-z0-9_.]*$` |
| `lux.reset_content(p_key text)` | drop the override (site falls back to bundled copy) |
| `lux.save_product(p jsonb)` | insert or update by `id`; returns the uuid |
| `lux.delete_product(p_id uuid)` | soft delete (`active=false`) |
| `lux.save_portfolio(p jsonb)` | insert or update; **requires `alt` and `image_url`** |
| `lux.delete_portfolio(p_id uuid)` | soft delete; returns `storage_path` for the caller to remove the file |
| `lux.publish_site()` | stamps `site_publish` + audit row; returns `{ok, published_at}` |

- Uploads: browser → `lux-media` under `portfolio/<uuid>.webp`. Downscaled to
  1600 px on the long edge and re-encoded as WebP (`src/lib/image.ts`, quality
  steps down to 0.5 if over ~450 KB). Alt text is validated in the form **and**
  in the RPC.
- `anon` keeps read access to `content`/`products`/`portfolio` (the runtime read).

## UI (Website screen → three tabs)

- **Content** — Home hero (`eyebrow`, `headline`, `sub-line`), Announcement
  banner (`text`, `tone`, optional `href`), Verified reviews (list editor with
  author, context, quote, stars). Save / "use bundled copy" per section.
- **Products** — list with live/hidden, add/edit form (name, description, price
  in rand, category, order, shown on the site), Retire / Bring back.
- **Portfolio** — "Choose photos" (multiple) → a queue where each photo needs
  alt text and optionally gets title/category/artist → downscale → upload →
  save. Existing photos: grid with Hide/Show and two-step Remove.
- Publish button + "Last published …" at the top. Artists see a plain message
  instead of the editor.

## Acceptance checks — run 2026-12-29

1. ✅ `save_content` / `save_product` / `save_portfolio` / `publish_site` called
   as an authenticated admin (rolled-back SQL) → rows written, audit rows
   present, `publish_site` returned `{ok:true, published_at}`.
2. ✅ Same call with a non-admin JWT → `ERROR: admin only`.
3. ✅ Anon REST reads of `content`, `products`, `portfolio` with
   `Accept-Profile: lux` → 200 all three.
4. ✅ Seeded `banner` → showed under the header on `/` and `/pricing`
   (`site-banner--attention`); `home.hero` override replaced eyebrow, headline
   and sub-line; `testimonials` → the home slider rendered it.
5. ✅ Seeded product at R450 → `/pricing` showed "Extras & add-ons" with the row
   and `R450`.
6. ✅ Seeded photo → `/portfolio` rendered it in the gallery grid with
   width/height and the artist chips; the empty state disappeared.
7. ✅ Rows deleted → `/` reverted to bundled copy, monogram hero, no banner,
   reviews section hidden.
8. ⏳ Still to check on the phone (needs a signed-in admin): upload 3 camera-roll
   photos through the Website screen and confirm the WebP files land in
   `lux-media/portfolio/`.

## Risks / decisions

- **No rebuild needed** — a save is visible on the next page load; the only
  reason to rebuild is to refresh `public/content.json` (the offline fallback).
- **Image weight** — a 4 MB phone photo would tank LCP; the client-side downscale
  is not optional.
- **Two sources of truth** — `src/content/*.ts` (code) vs `lux.content` (DB).
  Only the three keys above are read from the database; everything else stays
  bundled. If a new key is added, add it to `siteContent.ts` and the tab that
  edits it.
- **Rollback** — no revision history; the audit row keeps `before`, enough to
  restore by hand. "Use bundled copy" resets an override instantly.
- **Who may edit**: admin only (RPCs raise `admin only`; RLS backs it up).
  Artists see a plain message.

## What shipped (2026-12-29)

| File | Change |
|---|---|
| `supabase/migrations/0009_website_editing.sql` | portfolio columns + 7 RPCs + grants (applied) |
| `scripts/pull-content.mjs` | build-time snapshot → `public/content.json` (gitignored); first step of `pnpm build` |
| `src/lib/siteContent.ts` | runtime read + parsers (`heroCopy`, `siteBanner`, `siteTestimonials`) + `useSiteData()` |
| `src/lib/data/website.ts` | dashboard RPC wrappers and row types |
| `src/lib/image.ts` | canvas downscale → WebP, `portfolioObjectKey()` |
| `src/components/dashboard/website/{ContentTab,ProductsTab,PortfolioTab}.tsx` | the three editing tabs |
| `src/pages/dashboard/ContentPage.tsx` | tabs, loading, Publish |
| `src/components/shell/SiteBanner.tsx` + `SiteLayout.tsx` | the announcement banner |
| `src/pages/Index.tsx`, `Portfolio.tsx`, `Pricing.tsx` | hero copy/photo, reviews, gallery, extras |
| `src/styles/components.css` | site banner + Website screen styles |

Verified: `pnpm typecheck`, `pnpm lint` (0 errors, no new warnings),
`pnpm test` (55 passed), `pnpm build` (20 pages prerendered, snapshot written).

