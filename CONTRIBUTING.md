# Contributing — Lustique Co.

This is a bespoke, quiet-luxury bridal site. It deliberately does **not** use
Tailwind, shadcn/ui or any utility-class styling. Read this before editing.

## Styling

- Plain CSS with custom properties. Import order is fixed in `src/main.tsx`:
  `styles/tokens.css` → `styles/base.css` → `styles/components.css`.
- Add new styles to those three files. Never reintroduce Tailwind.
- Colours, spacing, type scale and motion all come from tokens in
  `styles/tokens.css` — use `var(--…)`, not raw hex values.
- `components.css` is the visual identity (~450 class rules). Reuse existing
  classes before inventing new ones.

## Components

- Our primitives live in `src/components/primitives/` (Button, Card, Field,
  Accordion, StarRow). Build on those.
- `src/components/shell/` is the page chrome (Header, Footer, TopBar, PageHero,
  CookieConsent, Reveal, …).
- `src/components/quote/` holds the estimator's field components.

## Routing

- All routes are registered in `src/App.tsx`.
- `src/routes.json` is the single source of truth for SEO metadata, public vs
  private routes, and the sitemap. `src/routes.ts` exposes it; `npm run sitemap`
  regenerates `public/sitemap.xml` from it. Never hand-edit the sitemap.
- Private routes (`/portal`, `/dashboard`, `/signin`, `/thank-you`, …) are
  noindex and disallowed in `public/robots.txt`.

## Content integrity

- Every price, count, promotion and photo comes from `src/content/*.ts`.
  Nothing factual is hard-coded in markup.
- **Never fabricate** photos, reviews, venues or facts. When a photo is missing
  the `Monogram` placeholder is used; when an array is empty the related section
  hides itself.
- The artist roster is `src/content/artists.ts` — 7 artists. Counts are derived
  (`artists.length`, `artistCount`), never hard-coded.
- Anything marked `TO CONFIRM` needs owner sign-off before it is treated as
  published fact.

## Engines

- `src/lib/pricing.ts`, `promo.ts`, `distance.ts`, `venues.ts` are pure and
  unit-tested (`*.test.ts`, `npm test`, 55 tests). Keep them pure — no React, no
  network, no globals.
- The site and the API must share these rules; never re-implement a price
  calculation somewhere else.

## Data & the agent

- n8n talks to the app through the API. It never reads or writes Postgres
  directly.
- A quote is only ever sent by a human (`owner` role). The agent may draft and
  propose; it cannot send. This is enforced in the API, not in a prompt.
- Without `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` the private areas show
  a "not connected" state instead of failing. Keep that behaviour.

## Before you push

```bash
npm run typecheck && npm run lint && npm test && npm run build
```

`strict` is on — keep it that way.
