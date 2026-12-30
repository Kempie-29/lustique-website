# P7 — Money (invoices, payments, deposits)

**Status:** **core shipped 2026-12-29** — migration `0010` (+ `0013`), Money
screen, portal invoices, PDF via Browserless, `void`. **Open:** the outbox drain
(needs a valid provider key) and Yoco (checkout + webhook). See "What shipped"
and "Follow-ups closed" at the bottom.
**Goal:** a request becomes a quote, a quote becomes an invoice, an invoice gets
paid — with a human approving every message that leaves the building.

## What exists today

- Tables (migration `0003`): `lux.invoices` (`number` unique, gap-free
  `LQ-INV-YYMM-####`; `request_id`; `client_email`; `line_items jsonb`;
  `total_cents`; `due_date`; `status lux.invoice_status`; `bank_snapshot`;
  `yoco_checkout_id`; `pdf_url`; `issued_at`; `paid_at`), `lux.payments`
  (`invoice_id`, `request_id`, `amount_cents`, `method card|eft|cash`,
  `status pending|paid|failed|refunded`, `yoco_checkout_id`, `reference`,
  `paid_at`), `lux.contracts`, `lux.outbox` (`kind acknowledgement|quote|invoice|
  reminder|review_ask`, `approved_by/at`, `cancelled_at`, `run_after`, `sent_at`,
  `provider_id`, `error`).
- RPCs (migration `0006`): `send_quote` (human only — refuses the service role),
  `claim_outbox`, `mark_outbox_sent`, `cancel_outbox`, `set_request_status`,
  `revenue_summary(from,to)`.
- Yoco keys in `.env.local` (`YOCO_TEST_*`, `YOCO_LIVE_*`); Resend key too.
- `agent_policies` has `invoice_send` at **level 1** and `money_move` at level 4.
- Booking funnel statuses already include the money steps: `quote_sent →
  awaiting_acceptance → accepted → awaiting_fee → fee_paid → contract_signed →
  confirmed`.

## What is missing

1. Nothing creates invoices, issues them, or numbers them.
2. Nothing **sends** from `lux.outbox` — there is no worker calling
   `claim_outbox` (the outbox is written by `send_quote`, nothing drains it).
3. No PDF, no Yoco checkout, no webhook, no payment recording.
4. No dashboard screen for invoices/payments.

## Decisions to pin down

- **Who may send an invoice?** The table says `invoice_send` level 1, but the P5
  guardrail says only a human sends client-facing documents. Recommendation:
  treat invoices exactly like quotes — Aria may `propose('invoice_build')` and
  draft, a human approves the send (the outbox `approved_by` column already
  models this). Change `invoice_send` to level 4 in `agent_policies` so the rule
  is in data, not in a prompt.
- **VAT**: assume not VAT-registered for now; the invoice template takes a
  `vat_rate` field (default 0) so it is a one-line change if that changes.
- **Bank details** are frozen into `bank_snapshot` at issue time (column exists)
  so later edits never rewrite an issued invoice.
- **Numbering**: gap-free means a lock. `lux.next_invoice_number()` takes
  `pg_advisory_xact_lock`, formats `LQ-INV-YYMM-` + zero-padded counter stored in
  `lux.settings` (`invoice_counter`), and is only called inside `issue_invoice`.

## Data — `0010_money.sql` (proposal)

- `lux.invoices`: add `created_by uuid`, `vat_rate numeric default 0`,
  `deposit_cents int` (a deposit invoice is just an invoice with this set and
  `kind='deposit'`); add `kind text default 'final'`.
- `lux.settings` keys: `invoice_counter`, `bank_details` (name, bank, account,
  branch, reference rule) — the UI edits `bank_details`, `issue_invoice` copies
  it into `bank_snapshot`.
- `lux.payments`: add `raw jsonb` (Yoco webhook payload, for disputes).
- `lux.audit_log`: `invoice.issued`, `invoice.sent`, `invoice.paid`,
  `payment.recorded`, `payment.refunded`.

## API / guards (RPCs)

| Function | Who | What |
|---|---|---|
| `lux.create_invoice(p_request uuid, p_line_items jsonb, p_due date, p_kind text default 'final')` | admin | draft invoice, no number yet, line items validated (name, qty, unit_cents) |
| `lux.issue_invoice(p_id uuid)` | admin | assigns `number` via `next_invoice_number()`, freezes `bank_snapshot`, stamps `issued_at`, sets `status='sent'` |
| `lux.queue_invoice_email(p_id uuid, p_to text, p_subject text, p_body text)` | admin | inserts an `outbox` row (`kind='invoice'`, `invoice_id`, `approved_by=auth.uid()`), exactly like `send_quote` does for quotes |
| `lux.record_payment(p_invoice uuid, p_amount int, p_method text, p_reference text, p_paid_at timestamptz)` | admin + service | inserts `payments`, marks the invoice `paid_at`/status when the total covers it |
| `lux.mark_invoice_paid(p_id uuid)` | admin | convenience: full payment row + status |
| `lux.next_invoice_number()` | internal only | advisory-locked counter |

Yoco: a **worker route on `lux-broker`** (`POST /payments/yoco/checkout`) creates
a checkout for an invoice and stores `yoco_checkout_id`; the **webhook** lands on
a small Worker route (`POST /payments/yoco/webhook`) which verifies the Yoco
signature (secret in the Worker, not in n8n), then calls `record_payment` with
the service key. `YOCO_TEST_*` vs `YOCO_LIVE_*` is a Worker secret pair so the
test/live switch is not a code change.

PDF: `lux-broker` calls Browserless on the VPS (`POST /render/pdf`) with an HTML
invoice template → stores the PDF in `lux-media` (`invoices/<number>.pdf`) →
`pdf_url` on the invoice. (Depends on secrets-migration phase 4 / the
`cloudflared` tunnel; until then the dashboard prints via the browser.)

## Outbox worker

`lux.outbox` needs a drain. Recommended: an n8n schedule every 5 minutes:
`claim_outbox` (service role via broker) → send with Resend (broker
`/email/resend`, key stays in Cloudflare) → `mark_outbox_sent(id, provider_id)`;
on failure leave `error` and let the retry window re-claim. Cancellation inside
60 s already exists (`cancel_outbox` + Undo in the Bookings screen).

## UI

- **Dashboard → Money** (new screen): invoice list (number, client, total,
  status, due), filters by status; invoice detail with line items, totals,
  deposit vs final, "Issue", "Download PDF", "Send" (approve → outbox, 60 s undo),
  "Record EFT payment", "Mark paid".
- **Create invoice from a request** (Bookings screen): prefills line items from
  the request's estimate / `lux.products`.
- **Portal** (`/portal`): the bride sees her invoices, a Pay button (Yoco
  checkout link), receipts.
- Mobile-first: every action one-handed at 393 px; the send gate stays a
  deliberate gesture (hold-to-confirm lands in P9).

## Acceptance checks

1. Create an invoice for a request → draft has no number; **Issue** assigns
   `LQ-INV-YYMM-0001`; issuing twice fails; issuing two in parallel gives two
   different gaps-free numbers.
2. Send → outbox row with `approved_by` = the admin, no email until the worker
   runs; Undo within 60 s cancels it.
3. Yoco **test** checkout → webhook → `payments` row `paid` → invoice `paid_at`
   set, `revenue_summary()` `collected_cents` reflects it.
4. `record_payment` with a wrong amount does not mark the invoice paid; a
   partial payment leaves it open with the balance shown.
5. Aria can `propose('invoice_build')` (job + suggestion) but `send_quote` /
   invoice sending refuse a service-role call (`quotes are sent by a human`
   style error) — verified in SQL.
6. The bank snapshot on an issued invoice does **not** change after
   `bank_details` is edited.

## Risks / decisions

- **`invoice_send` policy level** — recommend raising to 4 (see above).
- **Webhook security** — verify the Yoco signature; never trust the payload;
  idempotent on `yoco_checkout_id` (a duplicate webhook must not double-pay).
- **Live vs test keys** — keep both in the Worker and switch by secret; the
  dashboard shows which mode an invoice was created in.
- **PDF dependency** — needs Browserless via the broker tunnel; ship the
  dashboard "print" path first so P7 is not blocked on phase 4.
- **Refunds** — an admin action that writes a negative `payments` row
  (`status='refunded'`); Yoco refund API can follow later.

## What shipped (2026-12-29)

**Database — `0010_money.sql` (applied)**
- `lux.invoices`: `created_by`, `vat_rate`, `deposit_cents`, `kind` (`final` |
  `deposit`). A draft has **no number**; the number is assigned at issue.
- `lux.payments.raw` (for a future webhook payload); `lux.outbox.attempts`.
- **Numbering replaced**: `lux.next_invoice_number()` now uses an
  advisory-locked monthly counter in `lux.settings` (`invoice_counter:YYMM`) so a
  rolled-back transaction leaves no gap; the 0003 sequence is dropped and the
  function is revoked from public.
- `lux.invoice_send` policy raised to **level 4** (a human sends, like quotes).
- RPCs: `create_invoice`, `issue_invoice`, `queue_invoice_email`,
  `record_payment`, `mark_invoice_paid`, `save_bank_details`, `fail_outbox`;
  `claim_outbox` rewritten to increment `attempts` and give up after 5.
- RLS: a bride reads her own `invoices` and `payments`
  (`invoices_owner_read`, `payments_owner_read`).
- Audit actions: `invoice.created`, `invoice.issued`, `invoice.queued`,
  `payment.recorded`, `invoice.paid`, `settings.bank_details`.

**App**
- `src/lib/data/invoices.ts` — row types + RPC wrappers.
- `src/pages/dashboard/MoneyPage.tsx` (+ route `/dashboard/money`, rail link):
  invoice list, "New invoice" (pick a request, line items, due date, kind),
  open card with line items, bank snapshot, **Issue**, **Send…** (composer →
  two-step confirm → outbox → 60 s Undo), **Record payment** (amount/method/
  reference), **Mark paid in full**, **Print / PDF**, and the **Bank details**
  panel (frozen onto an invoice at issue).
- `BookingsPage` — "Invoice this" links to `/dashboard/money?request=<id>` and
  prefills the first line from the request's estimate.
- `Portal` — the bride sees issued invoices, what is outstanding, and the EFT
  details + reference to pay.
- CSS: invoice status pills, line-item grid.

**Acceptance — run 2026-12-29**
1. ✅ Draft has no number; **Issue** assigned `LQ-INV-2612-0001`; issuing twice
   raised `invoice LQ-INV-2612-0001 is already issued`; total 419 000 from two
   lines; kind `deposit`.
2. ✅ `queue_invoice_email` → outbox row with `approved_by`, linked to the
   invoice; called with the service role it raised `invoices are sent by a
   human`; `cancel_outbox` (Undo) unchanged.
3. ⏳ Yoco checkout/webhook — **not built** (see blockers).
4. ✅ Partial payment (R1 000 of R4 190) left the invoice `sent` with
   `balance_cents 319000`; `mark_invoice_paid` then recorded the R3 190 balance
   and set `paid`/`paid_at`.
5. ✅ `send_quote` / `queue_invoice_email` refuse a service-role call; Aria's
   `propose('invoice_build')` (0008) is unchanged.
6. ✅ After `bank_details` was changed from FNB to Nedbank, the issued invoice's
   `bank_snapshot` still said FNB.
7. ✅ All new RPC signatures resolve through PostgREST with the documented
   parameter names (admin-only ones refuse the service key with their message).

**Still open (blockers, not code)**
- **Outbox drain — built, waiting on a working email key.** `lux-broker` has
  `POST /email/send` with **two providers**: Resend when `RESEND_API_KEY` is
  bound, otherwise Brevo (`BREVO_API_KEY`, Secrets Store) — sender
  `EMAIL_FROM = Lustique Co. <info@lustiqueco.co.za>`. The outbox RPCs are
  allowed through the broker and `LUX — Outbox drain` (`v43KM6K7Z3xKmHn1`,
  every 5 min) is created with the `lux-broker` credential — **not published
  yet**, because the stored Brevo key is rejected (`401 Key not found`; it dates
  from 2026-06-14). Owner action: either a new **Brevo** API key (update the
  `BREVO_API_KEY` secret) or a **Resend** key with Sending access (add Worker
  secret `RESEND_API_KEY`; Resend takes precedence when present) — then publish
  the workflow and send a test.
- **Yoco — keys are in place, routes not built.** `YOCO_TEST_SECRET_KEY` and
  `YOCO_LIVE_SECRET_KEY` are now Worker secrets on `lux-broker` (both were
  validated against Yoco first). Still needed from the owner: register the
  webhook `https://lux-broker.summer-cake-2b02.workers.dev/payments/yoco/webhook`
  in Yoco and store the signing secret as `YOCO_WEBHOOK_SECRET` (or
  `YOCO_TEST_WEBHOOK_SECRET` / `YOCO_LIVE_WEBHOOK_SECRET`). Then: the checkout
  route, the signature-verified webhook, and the portal "Pay now" button.
  Payments recorded by hand (EFT/cash) work today.

**Closed later the same day — see "Follow-ups closed" below**: the served invoice
PDF and `void`.

## Follow-ups closed (2026-12-29, later the same day)

**The served invoice PDF**
- `lux-broker` gained `POST /invoices/pdf` — authorised by the caller's **Supabase
  user JWT** (GoTrue `/auth/v1/user`, then `lux.profiles.role = 'admin'`), not a
  broker token, because the dashboard calls it. It renders the posted HTML with
  Browserless (`/pdf`, A4, printBackground), stores it at
  `lux-media/invoices/<number>.pdf`, stamps `pdf_url` on the invoice and returns
  `{ ok, pdf_url, bytes }`.
- `src/lib/invoiceHtml.ts` — the printable invoice (Lustique Co. header, invoice
  number, issued/due dates, line items, total due, EFT block from the bank
  snapshot, footer), pure and escaped; 4 vitest cases (now 59 tests).
- `renderInvoicePdf(invoice, accessToken, clientName)` in `lib/data/invoices.ts`;
  Money screen: **Make PDF / Remake PDF** and a **Download PDF** link when
  `pdf_url` exists (Print stays).
- Verified: fixture invoice → `POST /invoices/pdf` 401 without a token, 200 with
  the admin JWT; `{ ok:true, bytes:28562 }`; the returned URL served
  `application/pdf`; the row carried the `pdf_url`; the template rendered via
  `/render/pdf` looks right (A4, R4 190 total). Fixture removed afterwards
  (invoice, request, bank placeholder, stored PDF, counter).

**`void` + deposit helper — migration `0013_money_followups.sql` (applied)**
- `lux.void_invoice(p_id)` — admin only; refuses when any payment is recorded,
  returns `false` when already void; audit `invoice.voided`.
- `record_payment` re-created with a guard: a void invoice cannot take a payment.
- Money screen: **Void… → Confirm void / Keep** (only for unpaid invoices) and
  the void pill; `kind = deposit` now prefills the line from the request's
  `booking_fee_amount` when the invoice form is still empty.
- Verified in SQL: void → `true`, second call → `false`, payment on void →
  `invoice … is void`, void on a paid invoice → `invoice … has payments
  recorded — refund or adjust them first`, audit rows present.
- Still open from the money list: the **outbox drain** (email provider) and
  **Yoco** — both need a working key from the owner.




## Yoco card payments (2026-12-30)

**Broker (`workers/lux-broker/src/index.js`)**

- `POST /payments/yoco/checkout {invoice_id}` — authorised by the client's Supabase
  JWT (GoTrue `/auth/v1/user`). Only the invoice's own client may pay (the
  `client_email`, or the request's email, must equal the session email). The
  amount is the **outstanding balance** (`total_cents − paid`); a `draft` or `void`
  invoice is refused, and so is anything under R2 (Yoco's floor). Creates the
  Yoco checkout (`amount`, `currency: ZAR`, success/cancel/failure URLs from the
  `SITE_ORIGINS` allowlist, `metadata.invoice_id`, idempotency key
  `lux-<invoice>-<amount>`), stores `invoices.yoco_checkout_id`, returns
  `{ redirect_url, checkout_id, amount, mode }`.
- `POST /payments/yoco/webhook` — Standard Webhooks signature: HMAC-SHA256 over
  `webhook-id.webhook-timestamp.<raw body>`, keyed by the base64-decoded `whsec_`
  secret, compared (constant time) against the `v1,<sig>` entries in
  `webhook-signature`; timestamps older/newer than 3 minutes are refused. The
  secret is chosen by the event's own `payload.mode` (live/test). Only
  `payment.succeeded` with `status: succeeded` is acted on; the invoice comes
  from `payload.metadata.invoice_id`, and `record_payment(method: 'card',
  reference: <payment id>)` is called as the service role. The same payment id is
  recorded once (an existing `payments.reference` short-circuits as `duplicate`).

**Worker secrets / vars** (values never in the repo):
`YOCO_TEST_SECRET_KEY`, `YOCO_LIVE_SECRET_KEY` (already bound),
`YOCO_TEST_WEBHOOK_SECRET`, `YOCO_LIVE_WEBHOOK_SECRET` (from the registration
response, shown once). Var `YOCO_MODE` = `test` (default) or `live`; optional
`SITE_ORIGINS` (comma list).

**Yoco webhooks registered via the API** (POST `payments.yoco.com/api/webhooks`):
`lux-broker test` → `sub_DLzA6O1JRJKSoefbo1TjlKxa` (test) and `lux-broker live` →
`sub_4LVKW73wOBBhyMQUZPvuYWEB` (live), both to
`https://lux-broker.summer-cake-2b02.workers.dev/payments/yoco/webhook` for
`payment.succeeded` + `checkout.expired`. (An older `lustique-prod` subscription
still points at a Supabase function — left alone.)

**Portal** (`src/pages/portal/Portal.tsx`, `startYocoCheckout` in
`src/lib/data/invoices.ts`) — an issued invoice with a balance of R2 or more gets
"Pay R… by card"; below R2 the card button is hidden with an EFT note. Back from
Yoco the portal reads `?paid=`, `?cancelled=`, `?failed=` and, on `paid`, refreshes
invoices at 1.5 s and 5 s (the webhook lands a moment after the redirect). Error
codes are mapped to plain text (`PAY_ERRORS`).

**Verified end to end (test mode, then the rows were removed)**: invoice
`LQ-INV-2612-0001` (R2) → checkout `ch_DLzA6O1yAXNcq0BtbrNfj3Qx` (redirect
`https://c.yoco.com/checkout/…`, `mode: test`, `yoco_checkout_id` stamped) → a
signed `payment.succeeded` → `{recorded: true}` → payment `200 card pay_t1`,
invoice `paid`, audit `payment.recorded` + `invoice.paid`; the same webhook again
→ `{duplicate: true}`; bad signature → `401`, no session → `401`, unknown invoice
→ "no such invoice".

**Notes**: Yoco's minimum is R2.00 ("You cannot process a payment for less than
R2.00"). On a refusal the Worker's `message` is generic — Yoco sends the reason in
`description`, which the Worker does not read yet; the portal maps `yoco_failed` to
a friendly line instead.
