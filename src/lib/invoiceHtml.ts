import { site } from "@/content/site";
import { formatDate, formatZar } from "@/lib/format";
import type { InvoiceRow } from "@/lib/data/invoices";

/** Escape everything that reaches the template — names and descriptions are user input. */
export function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const zar = (cents: number) => formatZar(Math.round(cents / 100));

/**
 * The printable invoice. Pure, so it can be tested; the dashboard posts the
 * result to lux-broker `/invoices/pdf`, which renders it with Browserless.
 */
export function invoiceHtml(invoice: InvoiceRow, clientName?: string | null): string {
  const number = invoice.number ?? "Draft";
  const rows = invoice.line_items
    .map((line) => {
      const amount = line.amount_cents ?? line.qty * line.unit_cents;
      return `<tr>
        <td>${esc(line.name)}</td>
        <td class="num">${line.qty}</td>
        <td class="num">${zar(line.unit_cents)}</td>
        <td class="num">${zar(amount)}</td>
      </tr>`;
    })
    .join("");

  const bank = invoice.bank_snapshot;
  const bankBlock =
    bank && bank.account
      ? `<div class="bank">
          <strong>Pay by EFT</strong>
          <p>${esc(bank.bank ?? "")} · ${esc(bank.name ?? "")}<br />
          Account ${esc(bank.account)}${bank.branch ? ` · branch ${esc(bank.branch)}` : ""}<br />
          Reference: <strong>${esc(number)}</strong></p>
          ${bank.reference ? `<p class="muted">${esc(bank.reference)}</p>` : ""}
        </div>`
      : "";

  const attention = clientName
    ? `${esc(clientName)}${invoice.client_email ? ` (${esc(invoice.client_email)})` : ""}`
    : invoice.client_email
      ? esc(invoice.client_email)
      : "our client";

  const kindLabel = invoice.kind === "deposit" ? "Deposit invoice" : "Invoice";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(number)} — Lustique Co.</title>
<style>
  @page { margin: 18mm 16mm; }
  body { font-family: Georgia, "Times New Roman", serif; color: #3a2e26; font-size: 11pt; line-height: 1.5; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 1px solid #c9b8a8; padding-bottom: 12px; }
  h1 { font-size: 24pt; margin: 0 0 4px; font-weight: normal; letter-spacing: 0.02em; }
  .muted { color: #8a7d74; font-size: 9.5pt; }
  .right { text-align: right; }
  table { width: 100%; border-collapse: collapse; margin-top: 22px; }
  th, td { text-align: left; padding: 7px 4px; border-bottom: 1px solid #e3d8cc; }
  th { font-size: 9pt; letter-spacing: 0.08em; text-transform: uppercase; color: #8a7d74; font-weight: normal; }
  .num { text-align: right; white-space: nowrap; }
  .total { font-size: 13pt; border-bottom: 0; }
  .bank { margin-top: 26px; background: #faf6f0; border: 1px solid #e3d8cc; border-radius: 8px; padding: 12px 14px; }
  .bank p { margin: 4px 0 0; }
  .foot { margin-top: 28px; color: #8a7d74; font-size: 9pt; }
</style>
</head>
<body>
  <div class="head">
    <div>
      <h1>${esc(site.name)}</h1>
      <div class="muted">${esc(site.address.full)}</div>
      <div class="muted">${esc(site.email)} · ${esc(site.phoneDisplay)}</div>
    </div>
    <div class="right">
      <div class="muted">${esc(kindLabel)}</div>
      <strong>${esc(number)}</strong>
      ${invoice.issued_at ? `<div class="muted">Issued ${esc(formatDate(invoice.issued_at.slice(0, 10)))}</div>` : ""}
      ${invoice.due_date ? `<div class="muted">Due ${esc(formatDate(invoice.due_date))}</div>` : ""}
    </div>
  </div>

  <p>For the attention of ${attention}</p>

  <table>
    <thead>
      <tr><th>Description</th><th class="num">Qty</th><th class="num">Unit</th><th class="num">Amount</th></tr>
    </thead>
    <tbody>${rows}</tbody>
    <tfoot>
      <tr><td colspan="3" class="num total">Total due</td><td class="num total">${zar(invoice.total_cents)}</td></tr>
    </tfoot>
  </table>

  ${bankBlock}

  <p class="foot">${esc(site.name)} · ${esc(site.address.full)}<br />
  Questions about this invoice? Reply to ${esc(site.email)} or message ${esc(site.phoneDisplay)}.</p>
</body>
</html>`;
}
