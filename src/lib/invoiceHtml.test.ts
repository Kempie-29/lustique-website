import { describe, expect, it } from "vitest";
import { esc, invoiceHtml } from "@/lib/invoiceHtml";
import type { InvoiceRow } from "@/lib/data/invoices";

const base: InvoiceRow = {
  id: "00000000-0000-0000-0000-000000000000",
  number: "LQ-INV-2612-0007",
  request_id: null,
  client_email: "bride@example.com",
  line_items: [
    { name: "Bridal makeup", qty: 1, unit_cents: 269000, amount_cents: 269000 },
    { name: "Bridal hair", qty: 2, unit_cents: 75000, amount_cents: 150000 },
  ],
  total_cents: 419000,
  due_date: "2027-01-14",
  status: "sent",
  bank_snapshot: { name: "Lustique Co.", bank: "FNB", account: "1234567890", branch: "250655", reference: "Use the invoice number" },
  pdf_url: null,
  issued_at: "2026-12-29T10:00:00+00:00",
  paid_at: null,
  created_at: "2026-12-29T09:00:00+00:00",
  kind: "final",
  vat_rate: 0,
  deposit_cents: null,
};

describe("invoiceHtml", () => {
  it("renders the number, totals and bank details", () => {
    const html = invoiceHtml(base, "Zanele Mokoena");
    expect(html).toContain("LQ-INV-2612-0007");
    expect(html).toContain("R4 190"); // total due
    expect(html).toContain("R2 690");
    expect(html).toContain("R750"); // 2 × R750 = R1 500 line
    expect(html).toContain("FNB");
    expect(html).toContain("1234567890");
    expect(html).toContain("Zanele Mokoena (bride@example.com)");
    expect(html).toContain("14 January 2027"); // due date
  });

  it("escapes client-supplied text", () => {
    const html = invoiceHtml({
      ...base,
      line_items: [{ name: "<script>alert(1)</script> & co", qty: 1, unit_cents: 100, amount_cents: 100 }],
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; co");
  });

  it("labels a deposit invoice and omits the bank block when there is no snapshot", () => {
    const html = invoiceHtml({ ...base, kind: "deposit", bank_snapshot: null });
    expect(html).toContain("Deposit invoice");
    expect(html).not.toContain("Pay by EFT");
  });

  it("esc() escapes all four characters", () => {
    expect(esc(`<a href="x">&`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;");
  });
});
