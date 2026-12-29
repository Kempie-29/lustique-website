# P7 — Money (invoices, payments, deposits)

**Status:** spec only (not started). Written 2026-12-29.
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

