# Backup and restore

What the Lusitique Co. rebuild depends on, and how to get it back if the Supabase
project (or something in it) is lost. The runbook was written and the dump step
verified on 2026-12-29; the full drill on a scratch project is still to be
rehearsed.

## What holds state

| Where | What | Rebuilt from |
| --- | --- | --- |
| Postgres schema `lux` | 36 tables, 45 functions, RLS policies | `supabase/migrations/0001…0014` |
| Postgres rows in `lux` | enquiries, invoices, payments, content overrides, research, notifications, audit | Supabase daily backups / a `pg_dump` |
| `storage` bucket `gallery` | portfolio images (currently ~129 objects) | re-upload / backup dump |
| `storage` bucket `lux-media` | invoice PDFs etc. | re-render via `POST /invoices/pdf` |
| Cloudflare Pages (`lustique-rebuild`) | the site | `git push` → build |
| `lux-broker` Worker | API surface | `workers/lux-broker/src/index.js` + its bindings |
| n8n workflows | schedules + Aria | exported JSON / the MCP |
| n8n credentials, Worker secrets | tokens | re-issue (see `docs/p9-go-live.md` for the list) |

Migrations are applied with `psql` directly — there is no
`supabase_migrations` bookkeeping table to replay, so the files in
`supabase/migrations` are the source of truth, applied in filename order.

## Taking a dump (verified)

```bash
set -a && . ./.env.local && set +a

# schema only (fast, small — ~130 KB for lux)
pg_dump "$SUPABASE_DB_URL" --schema-only --schema=lux -f lux-schema.sql

# everything: schema + data for lux, plus the storage metadata tables
pg_dump "$SUPABASE_DB_URL" --schema=lux --format=custom -f lux-full-$(date +%F).dump

# the storage objects table lives in another schema
pg_dump "$SUPABASE_DB_URL" --schema=storage --data-only -f storage-rows-$(date +%F).sql
```

Supabase also keeps its own daily backups (plan-dependent — check the project's
Database → Backups page before relying on them), and Point-in-Time-Recovery
where enabled.

## Restore on a scratch project

The point of the drill: prove the migrations replay clean and the site works on
the restored database.

1. Create a scratch Supabase project (`supabase__create_project`; it costs
   nothing extra on the org's plan — check the quote in the tool).
2. From the repo, push the migrations in order:

   ```bash
   for f in supabase/migrations/*.sql; do
     psql "$SCRATCH_DB_URL" -v ON_ERROR_STOP=1 -1 -f "$f" || { echo "FAILED: $f"; break; }
   done
   ```

   Expected: all 14 apply with no error. If one fails, the file and the error
   belong in the migration — fix there, not in the scratch database.
3. Restore data: `pg_restore --dbname "$SCRATCH_DB_URL" --data-only
   lux-full-YYYY-MM-DD.dump` (or replay `storage-rows-*.sql`), then re-create the
   `gallery` / `lux-media` buckets and re-upload the objects (files come from the
   storage backup or the originals).
4. Recreate the two admins: sign in once via magic link — `handle_new_user`
   creates the profile; then `update lux.profiles set role = 'admin' where id = …`.
5. Point a local build at the scratch project (`VITE_SUPABASE_URL`,
   `VITE_SUPABASE_ANON_KEY` in `.env.local`) and check: `/` renders content,
   `/quote` submits an enquiry (appears in `lux.booking_requests`), `/dashboard`
   signs in and `/dashboard/money` lists an invoice.
6. Delete the scratch project (or pause it) when done.

## What a restore does **not** cover

- **Storage files** — the `lux-media` PDFs are derivable (`POST /invoices/pdf`),
  the `gallery` images are not (originals must be kept somewhere).
- **n8n** — its own `database.sqlite` on the VPS; workflows can be recreated
  from the repo notes (`docs/n8n/aria-pa.md`, `docs/p8-growth.md`), credentials
  cannot (they hold the tokens).
- **Worker secrets** — Secrets Store holds `DEEPSEEK_API_KEY` / `BREVO_API_KEY`;
  the rest are plain `secret_text` bindings.
- **Auth users** — Supabase auth emails/passwords are not in `lux`; re-invite
  the two admins.

## Quick health signals after any restore or cut-over

```bash
curl -s https://lux-broker.summer-cake-2b02.workers.dev/health
curl -s -o /dev/null -w '%{http_code}\n' \
  "$VITE_SUPABASE_URL/rest/v1/content?select=key&limit=1" \
  -H "apikey: $VITE_SUPABASE_ANON_KEY" -H "Authorization: Bearer $VITE_SUPABASE_ANON_KEY" \
  -H 'Accept-Profile: lux'
```

`/health` → `{"ok":true}`; the content read → `200`. Then check the Aria screen
(no red rows) and that one scheduled run has succeeded in n8n.
