import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Seo } from "@/components/Seo";
import { Button } from "@/components/primitives/Button";
import { Field } from "@/components/primitives/Field";
import { useBookings } from "@/hooks/useBookings";
import { useAuth } from "@/lib/auth/auth";
import { cancelOutbox } from "@/lib/data/rpc";
import { formatDate, formatZar } from "@/lib/format";
import {
  INVOICE_STATUS_LABELS,
  createInvoice,
  fetchBankDetails,
  fetchInvoices,
  fetchPayments,
  issueInvoice,
  markInvoicePaid,
  paidFor,
  queueInvoiceEmail,
  recordPayment,
  renderInvoicePdf,
  saveBankDetails,
  voidInvoice,
  type BankDetails,
  type InvoiceRow,
  type PaymentRow,
} from "@/lib/data/invoices";

const EMPTY_BANK: BankDetails = { name: "", bank: "", account: "", branch: "", reference: "" };

interface LineDraft {
  name: string;
  qty: string;
  unit: string;
}

function isoInDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function draftBody(invoice: InvoiceRow, firstName: string): string {
  const lines = [
    `Hi ${firstName},`,
    "",
    `Your invoice ${invoice.number ?? ""} from Lustique Co. is ready.`,
    "",
    `Total: ${formatZar(Math.round(invoice.total_cents / 100))}`,
    invoice.due_date ? `Due: ${formatDate(invoice.due_date)}` : "",
    `Reference: ${invoice.number ?? ""}`,
    "",
  ];
  const bank = invoice.bank_snapshot;
  if (bank?.account) {
    lines.push(
      "Bank details:",
      `${bank.bank} · ${bank.name}`,
      `Account ${bank.account}${bank.branch ? ` · branch ${bank.branch}` : ""}`,
      "",
    );
  }
  lines.push("Rather pay by card, or have a question? Just reply to this email.", "", "Warmly,", "Lustique Co.");
  return lines.filter((l, i, all) => !(l === "" && all[i - 1] === "")).join("\n");
}

/** Dashboard → Money (P7): draft, issue, send, and record payment. */
export default function MoneyPage() {
  const { isAdmin, session } = useAuth();
  const { requests } = useBookings();
  const [params] = useSearchParams();

  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [bank, setBank] = useState<BankDetails | null>(null);
  const [bankDraft, setBankDraft] = useState<BankDetails>(EMPTY_BANK);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [openId, setOpenId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [newRequest, setNewRequest] = useState("");
  const [lines, setLines] = useState<LineDraft[]>([{ name: "", qty: "1", unit: "" }]);
  const [dueDate, setDueDate] = useState(isoInDays(14));
  const [kind, setKind] = useState<"deposit" | "final">("final");

  const [composer, setComposer] = useState<{ id: string; to: string; subject: string; body: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ id: string; left: number } | null>(null);

  const [payDraft, setPayDraft] = useState<{ id: string; amount: string; method: "eft" | "cash" | "card"; reference: string } | null>(null);
  const [voiding, setVoiding] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [inv, pay, details] = await Promise.all([fetchInvoices(), fetchPayments(), fetchBankDetails()]);
      setInvoices(inv);
      setPayments(pay);
      setBank(details);
      setBankDraft(details ?? EMPTY_BANK);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load invoices.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!undo) return;
    const t = setInterval(() => setUndo((u) => (u && u.left > 1 ? { ...u, left: u.left - 1 } : null)), 1000);
    return () => clearInterval(t);
  }, [undo]);

  // "Invoice this" on the Bookings screen arrives as ?request=<id>.
  const fromRequest = params.get("request");
  useEffect(() => {
    if (!fromRequest || requests.length === 0) return;
    const req = requests.find((r) => r.id === fromRequest);
    if (!req) return;
    setShowCreate(true);
    setNewRequest(req.id);
    setLines([
      {
        name: `${req.occasion ?? "Wedding"} — bridal hair & makeup (${req.reference})`,
        qty: "1",
        unit: String(req.estimate_total ?? ""),
      },
    ]);
  }, [fromRequest, requests]);

  const pickRequest = (id: string) => {
    setNewRequest(id);
    const req = requests.find((r) => r.id === id);
    if (req && lines.length === 1 && !lines[0].name.trim()) {
      setLines([
        { name: `${req.occasion ?? "Wedding"} — bridal hair & makeup (${req.reference})`, qty: "1", unit: String(req.estimate_total ?? "") },
      ]);
    }
  };

  const createDraft = async () => {
    if (!newRequest) {
      setError("Choose the request this invoice belongs to.");
      return;
    }
    const cleaned = lines
      .filter((l) => l.name.trim())
      .map((l) => ({ name: l.name.trim(), qty: Number(l.qty) || 1, unit_cents: Math.round(Number(l.unit) * 100) }));
    if (cleaned.length === 0) {
      setError("Add at least one line item.");
      return;
    }
    if (cleaned.some((l) => !Number.isFinite(l.unit_cents) || l.unit_cents < 0)) {
      setError("Every line needs a price in rand (0 is fine).");
      return;
    }

    setBusy("create");
    setError(null);
    setNotice(null);
    const res = await createInvoice({ requestId: newRequest, lines: cleaned, due: dueDate, kind });
    setBusy(null);
    if (!res.ok) {
      setError(res.error ?? "Could not create the invoice.");
      return;
    }
    setShowCreate(false);
    setNewRequest("");
    setLines([{ name: "", qty: "1", unit: "" }]);
    setKind("final");
    await reload();
    if (res.id) setOpenId(res.id);
    setNotice("Draft invoice created — issue it to assign a number.");
  };

  const issue = async (invoice: InvoiceRow) => {
    setBusy(invoice.id);
    setError(null);
    setNotice(null);
    const res = await issueInvoice(invoice.id);
    setBusy(null);
    if (!res.ok) {
      setError(res.error ?? "Could not issue the invoice.");
      return;
    }
    await reload();
    setNotice(`Issued as ${res.number}.`);
  };

  const openComposer = (invoice: InvoiceRow) => {
    const req = requests.find((r) => r.id === invoice.request_id);
    const firstName = (req?.full_name ?? "").split(" ")[0] || "there";
    setComposer({
      id: invoice.id,
      to: invoice.client_email ?? req?.email ?? "",
      subject: `Invoice ${invoice.number} from Lustique Co.`,
      body: draftBody(invoice, firstName),
    });
    setConfirming(null);
  };

  const send = async () => {
    if (!composer) return;
    setBusy(composer.id);
    setError(null);
    const res = await queueInvoiceEmail(composer);
    setBusy(null);
    if (!res.ok || !res.outboxId) {
      setError(res.error ?? "Could not queue the invoice.");
      return;
    }
    setUndo({ id: res.outboxId, left: 60 });
    setComposer(null);
    setConfirming(null);
    await reload();
    setNotice("Invoice queued — press Undo if that was too quick.");
  };

  const undoLast = async () => {
    if (!undo) return;
    const ok = await cancelOutbox(undo.id);
    setUndo(null);
    setNotice(ok ? "Cancelled — nothing was sent." : "Too late — it had already gone out.");
    await reload();
  };

  const savePayment = async () => {
    if (!payDraft) return;
    const rands = Number(payDraft.amount);
    if (!Number.isFinite(rands) || rands <= 0) {
      setError("Enter the amount received, in rand.");
      return;
    }
    setBusy(payDraft.id);
    setError(null);
    const res = await recordPayment({
      invoiceId: payDraft.id,
      amountCents: Math.round(rands * 100),
      method: payDraft.method,
      reference: payDraft.reference.trim() || null,
    });
    setBusy(null);
    if (!res.ok) {
      setError(res.error ?? "Could not record the payment.");
      return;
    }
    const balance = res.balanceCents ?? 0;
    setPayDraft(null);
    await reload();
    setNotice(
      balance === 0
        ? "Payment recorded — the invoice is paid in full."
        : `Payment recorded — ${formatZar(Math.round(balance / 100))} still outstanding.`,
    );
  };

  const markPaid = async (invoice: InvoiceRow) => {
    setBusy(invoice.id);
    setError(null);
    const res = await markInvoicePaid(invoice.id);
    setBusy(null);
    if (!res.ok) {
      setError(res.error ?? "Could not mark the invoice paid.");
      return;
    }
    await reload();
    setNotice("Marked paid in full.");
  };

  const doVoid = async (invoice: InvoiceRow) => {
    setBusy(invoice.id);
    setError(null);
    setNotice(null);
    const res = await voidInvoice(invoice.id);
    setBusy(null);
    setVoiding(null);
    if (!res.ok) {
      setError(res.error ?? "Could not void the invoice.");
      return;
    }
    await reload();
    setNotice("Invoice voided.");
  };

  const makePdf = async (invoice: InvoiceRow) => {
    if (!session?.access_token) {
      setError("Your session has expired — sign in again.");
      return;
    }
    const req = requests.find((r) => r.id === invoice.request_id);
    setBusy(invoice.id);
    setError(null);
    setNotice(null);
    const res = await renderInvoicePdf(invoice, session.access_token, req?.full_name ?? null);
    setBusy(null);
    if (!res.ok) {
      setError(res.error ?? "Could not make the PDF.");
      return;
    }
    await reload();
    setNotice("PDF saved — use Download PDF.");
  };

  const saveBank = async () => {
    if (!bankDraft.name.trim() || !bankDraft.account.trim()) {
      setError("Bank details need at least an account name and number.");
      return;
    }
    setBusy("bank");
    setError(null);
    const res = await saveBankDetails({
      name: bankDraft.name.trim(),
      bank: bankDraft.bank.trim(),
      account: bankDraft.account.trim(),
      branch: bankDraft.branch.trim(),
      reference: bankDraft.reference?.trim(),
    });
    setBusy(null);
    if (!res.ok) {
      setError(res.error ?? "Could not save the bank details.");
      return;
    }
    await reload();
    setNotice("Bank details saved. Invoices already issued keep their own snapshot.");
  };

  if (!isAdmin) {
    return (
      <>
        <Seo title="Money" description="Invoices and payments." path="/dashboard/money" noindex />
        <header className="dash__head">
          <h1>Money</h1>
          <p className="muted">Invoices are the owner's desk.</p>
        </header>
      </>
    );
  }

  return (
    <>
      <Seo title="Money" description="Invoices and payments." path="/dashboard/money" noindex />
      <header className="dash__head">
        <h1>Money</h1>
        <p className="muted">Draft, issue, send and record. Aria can draft; only you send.</p>
      </header>

      {error ? <p className="dash__error">{error}</p> : null}
      {notice ? <p className="dash__notice">{notice}</p> : null}
      {loading ? <p className="muted">Loading…</p> : null}
      <section className="dash__panel">
        <div className="dash__panel-head">
          <h2>Invoices</h2>
          <span className="dash__meta">{invoices.length} on file</span>
        </div>

        {!showCreate ? (
          <div className="btn-row" style={{ marginBottom: "1rem" }}>
            <Button size="sm" onClick={() => setShowCreate(true)}>
              New invoice
            </Button>
          </div>
        ) : (
          <div className="dash__form" style={{ marginBottom: "1.4rem" }}>
            <h3 style={{ fontSize: "var(--step-1)" }}>New invoice</h3>
            <Field label="For which request?" htmlFor="inv-request" required>
              <select id="inv-request" value={newRequest} onChange={(e) => pickRequest(e.target.value)}>
                <option value="">Choose a request…</option>
                {requests.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.reference} · {r.full_name ?? "Unnamed"}
                    {r.wedding_date ? ` · ${r.wedding_date}` : ""}
                  </option>
                ))}
              </select>
            </Field>

            <p className="field__hint">Line items — description, quantity, price in rand.</p>
            <div className="inv-lines">
              {lines.map((line, i) => (
                <div className="inv-line" key={i}>
                  <input
                    aria-label="Line description"
                    type="text"
                    placeholder="Description"
                    value={line.name}
                    onChange={(e) => setLines(lines.map((l, n) => (n === i ? { ...l, name: e.target.value } : l)))}
                  />
                  <input
                    aria-label="Quantity"
                    type="number"
                    min={1}
                    value={line.qty}
                    onChange={(e) => setLines(lines.map((l, n) => (n === i ? { ...l, qty: e.target.value } : l)))}
                  />
                  <input
                    aria-label="Unit price in rand"
                    type="number"
                    min={0}
                    step={10}
                    placeholder="Price (R)"
                    value={line.unit}
                    onChange={(e) => setLines(lines.map((l, n) => (n === i ? { ...l, unit: e.target.value } : l)))}
                  />
                  <button
                    type="button"
                    className="dash__more"
                    aria-label="Remove line"
                    onClick={() => setLines(lines.length > 1 ? lines.filter((_, n) => n !== i) : lines)}
                  >
                    Remove
                  </button>
                </div>
              ))}
              <button type="button" className="dash__more" onClick={() => setLines([...lines, { name: "", qty: "1", unit: "" }])}>
                + Add a line
              </button>
            </div>

            <div className="dash__form-row">
              <Field label="Due date" htmlFor="inv-due">
                <input id="inv-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              </Field>
              <Field label="Kind" htmlFor="inv-kind">
                <select
                  id="inv-kind"
                  value={kind}
                  onChange={(e) => {
                    const next = e.target.value as "deposit" | "final";
                    setKind(next);
                    // A deposit starts from the request's booking fee when known.
                    const req = requests.find((r) => r.id === newRequest);
                    if (next === "deposit" && req?.booking_fee_amount && lines.length === 1 && !lines[0].name.trim()) {
                      setLines([
                        { name: `Deposit — ${req.reference}`, qty: "1", unit: String(req.booking_fee_amount) },
                      ]);
                    }
                  }}
                >
                  <option value="final">Final invoice</option>
                  <option value="deposit">Deposit</option>
                </select>
              </Field>
            </div>

            <div className="btn-row">
              <Button size="sm" onClick={() => void createDraft()} disabled={busy !== null}>
                {busy === "create" ? "Creating…" : "Create draft"}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setShowCreate(false)} disabled={busy !== null}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        {invoices.length === 0 && !loading ? (
          <p className="muted">No invoices yet — create one from a request and it starts as a draft.</p>
        ) : null}

        <div className="booking-list">
          {invoices.map((inv) => {
            const paid = paidFor(payments, inv.id);
            const balance = Math.max(inv.total_cents - paid, 0);
            const open = openId === inv.id;
            const req = requests.find((r) => r.id === inv.request_id);
            const isDraft = inv.status === "draft";
            const isPaid = inv.status === "paid";
            const isVoid = inv.status === "void";
            const sending = composer?.id === inv.id;

            return (
              <article key={inv.id} className="booking-card">
                <div className="booking-card__top">
                  <div>
                    <strong>{inv.number ?? "Draft invoice"}</strong>
                    <span className="booking-card__ref">
                      {req?.reference ?? "no request"} · {inv.kind}
                      {inv.due_date ? ` · due ${formatDate(inv.due_date)}` : ""}
                    </span>
                  </div>
                  <span className={`status-pill status-pill--${inv.status}`}>
                    {INVOICE_STATUS_LABELS[inv.status] ?? inv.status}
                  </span>
                </div>

                <p className="booking-card__meta">
                  {formatZar(Math.round(inv.total_cents / 100))}
                  {paid > 0 && !isPaid
                    ? ` · ${formatZar(Math.round(paid / 100))} paid · ${formatZar(Math.round(balance / 100))} outstanding`
                    : ""}
                  {inv.client_email ? ` · ${inv.client_email}` : ""}
                </p>

                {!open ? (
                  <div className="btn-row">
                    <Button size="sm" variant="outline" onClick={() => setOpenId(inv.id)}>
                      Open
                    </Button>
                  </div>
                ) : (
                  <div className="quote-composer dash__form">
                    <ul className="booking-list">
                      {inv.line_items.map((line, i) => (
                        <li key={i} className="booking-card__meta">
                          {line.qty} × {line.name} —{" "}
                          {formatZar(Math.round((line.amount_cents ?? line.qty * line.unit_cents) / 100))}
                        </li>
                      ))}
                    </ul>

                    {inv.bank_snapshot?.account ? (
                      <p className="booking-card__ref">
                        EFT: {inv.bank_snapshot.bank} · {inv.bank_snapshot.name} · {inv.bank_snapshot.account}
                        {inv.bank_snapshot.branch ? ` · ${inv.bank_snapshot.branch}` : ""} · ref {inv.number}
                      </p>
                    ) : null}

                    {isPaid ? (
                      <p className="dash__notice">
                        Paid in full{inv.paid_at ? ` on ${formatDate(inv.paid_at.slice(0, 10))}` : ""}.
                      </p>
                    ) : null}

                    {sending && composer ? (
                      <>
                        <label className="quote-composer__label" htmlFor={`inv-to-${inv.id}`}>
                          Invoice to
                        </label>
                        <input
                          id={`inv-to-${inv.id}`}
                          type="email"
                          value={composer.to}
                          onChange={(e) => setComposer({ ...composer, to: e.target.value })}
                        />
                        <label className="quote-composer__label" htmlFor={`inv-subj-${inv.id}`}>
                          Subject
                        </label>
                        <input
                          id={`inv-subj-${inv.id}`}
                          type="text"
                          value={composer.subject}
                          onChange={(e) => setComposer({ ...composer, subject: e.target.value })}
                        />
                        <label className="quote-composer__label" htmlFor={`inv-body-${inv.id}`}>
                          Message
                        </label>
                        <textarea
                          id={`inv-body-${inv.id}`}
                          rows={10}
                          value={composer.body}
                          onChange={(e) => setComposer({ ...composer, body: e.target.value })}
                        />
                        <div className="btn-row">
                          {!confirming ? (
                            <Button size="sm" onClick={() => setConfirming(inv.id)}>
                              Send invoice…
                            </Button>
                          ) : (
                            <Button size="sm" onClick={() => void send()} disabled={busy === inv.id}>
                              Confirm — send to {composer.to}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setComposer(null);
                              setConfirming(null);
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                        <p className="muted quote-composer__hint">
                          You have 60 seconds to undo. Only you can send; the outbox holds it until the
                          worker picks it up.
                        </p>
                      </>
                    ) : null}

                    {payDraft?.id === inv.id ? (
                      <>
                        <div className="dash__form-row">
                          <Field label="Amount received (R)" htmlFor={`pay-amt-${inv.id}`} required>
                            <input
                              id={`pay-amt-${inv.id}`}
                              type="number"
                              min={1}
                              step={10}
                              value={payDraft.amount}
                              onChange={(e) => setPayDraft({ ...payDraft, amount: e.target.value })}
                            />
                          </Field>
                          <Field label="Method" htmlFor={`pay-method-${inv.id}`}>
                            <select
                              id={`pay-method-${inv.id}`}
                              value={payDraft.method}
                              onChange={(e) =>
                                setPayDraft({ ...payDraft, method: e.target.value as "eft" | "cash" | "card" })
                              }
                            >
                              <option value="eft">EFT</option>
                              <option value="cash">Cash</option>
                              <option value="card">Card</option>
                            </select>
                          </Field>
                        </div>
                        <Field label="Reference (optional)" htmlFor={`pay-ref-${inv.id}`}>
                          <input
                            id={`pay-ref-${inv.id}`}
                            type="text"
                            placeholder="Bank reference"
                            value={payDraft.reference}
                            onChange={(e) => setPayDraft({ ...payDraft, reference: e.target.value })}
                          />
                        </Field>
                        <div className="btn-row">
                          <Button size="sm" onClick={() => void savePayment()} disabled={busy === inv.id}>
                            Record payment
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setPayDraft(null)}>
                            Cancel
                          </Button>
                        </div>
                      </>
                    ) : null}

                    <div className="btn-row" style={{ marginTop: "0.6rem" }}>
                      {isDraft ? (
                        <Button size="sm" onClick={() => void issue(inv)} disabled={busy === inv.id}>
                          {busy === inv.id ? "Issuing…" : "Issue invoice"}
                        </Button>
                      ) : null}
                      {!isDraft && !isPaid && !isVoid && !sending ? (
                        <Button size="sm" onClick={() => openComposer(inv)}>
                          Send invoice…
                        </Button>
                      ) : null}
                      {!isDraft && !isPaid && !isVoid ? (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setPayDraft({
                                id: inv.id,
                                amount: String(Math.round(balance / 100)),
                                method: "eft",
                                reference: inv.number ?? "",
                              })
                            }
                          >
                            Record payment
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void markPaid(inv)}
                            disabled={busy === inv.id}
                          >
                            Mark paid in full
                          </Button>
                        </>
                      ) : null}
                      {!isPaid && !isVoid && paid === 0 ? (
                        voiding === inv.id ? (
                          <>
                            <Button size="sm" disabled={busy === inv.id} onClick={() => void doVoid(inv)}>
                              {busy === inv.id ? "Voiding…" : "Confirm void"}
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => setVoiding(null)}>
                              Keep
                            </Button>
                          </>
                        ) : (
                          <Button size="sm" variant="outline" onClick={() => setVoiding(inv.id)}>
                            Void…
                          </Button>
                        )
                      ) : null}
                      {!isDraft && !isVoid ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === inv.id}
                          onClick={() => void makePdf(inv)}
                        >
                          {busy === inv.id ? "Rendering…" : inv.pdf_url ? "Remake PDF" : "Make PDF"}
                        </Button>
                      ) : null}
                      {inv.pdf_url ? (
                        <Button size="sm" variant="outline" href={inv.pdf_url} target="_blank" rel="noreferrer">
                          Download PDF
                        </Button>
                      ) : null}
                      <Button size="sm" variant="outline" onClick={() => window.print()}>
                        Print
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setOpenId(null)}>
                        Close
                      </Button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </section>

      <section className="dash__panel">
        <div className="dash__panel-head">
          <h2>Bank details</h2>
          <span className="dash__meta">{bank ? "used on new invoices" : "not set — issuing needs them"}</span>
        </div>
        <div className="dash__form">
          <div className="dash__form-row">
            <Field label="Account name" htmlFor="bank-name" required>
              <input
                id="bank-name"
                type="text"
                value={bankDraft.name}
                onChange={(e) => setBankDraft({ ...bankDraft, name: e.target.value })}
              />
            </Field>
            <Field label="Bank" htmlFor="bank-bank">
              <input
                id="bank-bank"
                type="text"
                value={bankDraft.bank}
                onChange={(e) => setBankDraft({ ...bankDraft, bank: e.target.value })}
              />
            </Field>
          </div>
          <div className="dash__form-row">
            <Field label="Account number" htmlFor="bank-account" required>
              <input
                id="bank-account"
                type="text"
                value={bankDraft.account}
                onChange={(e) => setBankDraft({ ...bankDraft, account: e.target.value })}
              />
            </Field>
            <Field label="Branch code" htmlFor="bank-branch">
              <input
                id="bank-branch"
                type="text"
                value={bankDraft.branch}
                onChange={(e) => setBankDraft({ ...bankDraft, branch: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Reference instruction" htmlFor="bank-reference" hint="What the bride should write on the payment.">
            <input
              id="bank-reference"
              type="text"
              value={bankDraft.reference ?? ""}
              onChange={(e) => setBankDraft({ ...bankDraft, reference: e.target.value })}
            />
          </Field>
          <div className="btn-row">
            <Button size="sm" onClick={() => void saveBank()} disabled={busy !== null}>
              {busy === "bank" ? "Saving…" : "Save bank details"}
            </Button>
          </div>
          <p className="field__hint">
            Issued invoices keep their own snapshot — changing this never rewrites an invoice already
            sent.
          </p>
        </div>
      </section>

      {undo ? (
        <div className="undo-bar" role="status">
          <span>Invoice queued · {undo.left}s to undo</span>
          <button type="button" className="undo-bar__btn" onClick={() => void undoLast()}>
            Hold to undo
          </button>
        </div>
      ) : null}

    </>
  );
}

