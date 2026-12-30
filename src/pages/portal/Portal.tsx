import { useEffect, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { Seo } from "@/components/Seo";
import { Chat } from "@/components/Chat";
import { StatusPill } from "@/components/dashboard/StatusPill";
import { Button } from "@/components/primitives/Button";
import { useAuth } from "@/lib/auth/auth";
import { useBookings } from "@/hooks/useBookings";
import { fetchThreads, type Thread } from "@/lib/data/messages";
import { STATUS_FLOW, statusLabel } from "@/lib/data/bookings";
import {
  fetchInvoices,
  fetchPayments,
  paidFor,
  startYocoCheckout,
  type InvoiceRow,
  type PaymentRow,
} from "@/lib/data/invoices";
import { formatDate, formatZar } from "@/lib/format";

const PAY_ERRORS: Record<string, string> = {
  yoco_failed: "Yoco refused the payment — try again, or use EFT below.",
  nothing_due: "That invoice is already settled.",
  not_payable: "That invoice cannot be paid by card.",
  forbidden: "That invoice is not on your account.",
  no_yoco_key: "Card payments are not switched on yet — please use EFT.",
};

function payErrorText(code?: string): string {
  return (code && PAY_ERRORS[code]) || code || "Could not start the card payment.";
}

export default function Portal() {
  const { user, session, role, profile, isAdmin, isArtist } = useAuth();
  const { requests, loading, error } = useBookings();
  const [threads, setThreads] = useState<Thread[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [search] = useSearchParams();
  const [paying, setPaying] = useState<string | null>(null);
  const [payError, setPayError] = useState<string | null>(null);
  const returnedPaid = search.get("paid");
  const returnedCancelled = search.get("cancelled");
  const returnedFailed = search.get("failed");

  useEffect(() => {
    if (!user) return;
    fetchThreads()
      .then(setThreads)
      .catch(() => setThreads([]));
    Promise.all([fetchInvoices(), fetchPayments()])
      .then(([inv, pay]) => {
        setInvoices(inv);
        setPayments(pay);
      })
      .catch(() => {
        setInvoices([]);
        setPayments([]);
      });
  }, [user]);

  // Back from Yoco: the payment is confirmed by webhook a moment later, so
  // refresh the invoices twice — once quickly, once after a few seconds.
  useEffect(() => {
    if (!user || !returnedPaid) return;
    const timers = [1500, 5000].map((ms) =>
      window.setTimeout(() => {
        void Promise.all([fetchInvoices(), fetchPayments()])
          .then(([inv, pay]) => {
            setInvoices(inv);
            setPayments(pay);
          })
          .catch(() => {});
      }, ms),
    );
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [user, returnedPaid]);

  // Studio accounts belong in the dashboard.
  if (isAdmin || isArtist) return <Navigate to="/dashboard" replace />;

  const request = requests[0] ?? null;

  const pay = async (invoice: InvoiceRow) => {
    const token = session?.access_token;
    if (!token) {
      setPayError("Your session has expired — sign in again to pay.");
      return;
    }
    setPaying(invoice.id);
    setPayError(null);
    const res = await startYocoCheckout(invoice.id, token);
    if (!res.ok || !res.redirectUrl) {
      setPaying(null);
      setPayError(payErrorText(res.error));
      return;
    }
    window.location.assign(res.redirectUrl);
  };

  if (error) return <p className="dash__error">{error}</p>;

  if (loading) {
    return (
      <section className="section">
        <div className="wrap--narrow">
          <p className="muted">Loading your portal…</p>
        </div>
      </section>
    );
  }

  if (!request) {
    return (
      <>
        <Seo title="Your portal" description="Your Lustique Co. booking portal." path="/portal" />
        <section className="section">
          <div className="wrap--narrow">
            <h1>Welcome{profile?.full_name ? `, ${profile.full_name.split(" ")[0]}` : ""}.</h1>
            <p className="muted">
              You don't have a booking on file yet. Build an estimate and we'll take it from there.
            </p>
            <div className="btn-row">
              <Button to="/quote" variant="primary">
                Build your estimate
              </Button>
            </div>
          </div>
        </section>
      </>
    );
  }

  const currentIndex = STATUS_FLOW.indexOf(request.status as (typeof STATUS_FLOW)[number]);

  return (
    <>
      <Seo title="Your portal" description="Your Lustique Co. booking portal." path="/portal" />
      <section className="section">
        <div className="wrap--narrow">
          <header className="portal__head">
            <p className="eyebrow">Your portal</p>
            <h1>Hello{profile?.full_name ? `, ${profile.full_name.split(" ")[0]}` : ""}.</h1>
            <p className="muted">
              Booking {request.reference} · <StatusPill status={request.status} />
            </p>
          </header>

          <div className="portal__panel">
            <h2>Your booking so far</h2>
            <ol className="timeline">
              {STATUS_FLOW.map((step, i) => (
                <li
                  key={step}
                  className={`timeline__step ${i <= currentIndex ? "is-done" : ""} ${
                    i === currentIndex ? "is-current" : ""
                  }`.trim()}
                >
                  <span className="timeline__dot" aria-hidden="true" />
                  <span className="timeline__label">{statusLabel(step)}</span>
                </li>
              ))}
            </ol>

            <dl className="dash__facts">
              <div>
                <dt>Date</dt>
                <dd>{request.wedding_date ?? "To be confirmed"}</dd>
              </div>
              <div>
                <dt>Venue</dt>
                <dd>{request.venue_name ?? request.venue_address ?? "To be confirmed"}</dd>
              </div>
              <div>
                <dt>Estimate</dt>
                <dd>{request.estimate_total != null ? formatZar(request.estimate_total) : "—"}</dd>
              </div>
              {request.booking_fee_amount != null ? (
                <div>
                  <dt>Booking fee</dt>
                  <dd>
                    {formatZar(request.booking_fee_amount)}
                    {request.booking_fee_percent ? ` (${request.booking_fee_percent}%)` : ""}
                  </dd>
                </div>
              ) : null}
            </dl>

            <p className="muted">
              Questions about a payment or your contract? Message your artist below, or email{" "}
              <a href="mailto:hello@lustiqueco.co.za">hello@lustiqueco.co.za</a>.
            </p>
          </div>

          <div className="portal__panel">
            <h2>Invoices</h2>
            {payError ? <p className="dash__error">{payError}</p> : null}
            {returnedPaid ? (
              <p className="dash__notice">
                Payment received — thank you. It can take a minute to show on the invoice below.
              </p>
            ) : null}
            {returnedCancelled ? (
              <p className="muted">Card payment cancelled — nothing was charged.</p>
            ) : null}
            {returnedFailed ? (
              <p className="dash__error">The card payment did not go through. Try again, or use EFT below.</p>
            ) : null}
            {invoices.filter((invoice) => invoice.status !== "draft").length === 0 ? (
              <p className="muted">No invoices yet. When one is ready for you it will appear here.</p>
            ) : (
              <ul className="booking-list">
                {invoices
                  .filter((invoice) => invoice.status !== "draft")
                  .map((invoice) => {
                    const paid = paidFor(payments, invoice.id);
                    const balance = Math.max(invoice.total_cents - paid, 0);
                    const payable = invoice.status === "sent" && balance >= 200;
                    return (
                      <li key={invoice.id} className="booking-card">
                        <strong>{invoice.number}</strong>
                        <span className="booking-card__ref">
                          {formatZar(Math.round(invoice.total_cents / 100))}
                          {invoice.due_date ? ` · due ${formatDate(invoice.due_date)}` : ""}
                        </span>
                        <p className="booking-card__meta">
                          {invoice.status === "paid"
                            ? "Paid — thank you."
                            : paid > 0
                              ? `${formatZar(Math.round(paid / 100))} received · ${formatZar(Math.round(balance / 100))} outstanding`
                              : `${formatZar(Math.round(balance / 100))} outstanding`}
                        </p>
                        {invoice.status === "sent" && balance > 0 && balance < 200 ? (
                          <p className="booking-card__ref">
                            Card payments start at R2.00 — please use EFT for this balance.
                          </p>
                        ) : null}
                        {payable ? (
                          <div className="btn-row">
                            <Button size="sm" onClick={() => void pay(invoice)} disabled={paying !== null}>
                              {paying === invoice.id
                                ? "Opening Yoco…"
                                : `Pay ${formatZar(Math.round(balance / 100))} by card`}
                            </Button>
                          </div>
                        ) : null}
                        {invoice.status !== "paid" && invoice.bank_snapshot?.account ? (
                          <p className="booking-card__ref">
                            EFT: {invoice.bank_snapshot.bank} · {invoice.bank_snapshot.name} ·{" "}
                            {invoice.bank_snapshot.account}
                            {invoice.bank_snapshot.branch ? ` · ${invoice.bank_snapshot.branch}` : ""} · reference{" "}
                            {invoice.number}
                          </p>
                        ) : null}
                      </li>
                    );
                  })}
              </ul>
            )}
          </div>

          <div className="portal__panel">
            <h2>Messages</h2>
            {threads.length > 0 && user && role ? (
              <Chat
                key={threads[0].id}
                threadId={threads[0].id}
                currentUserId={user.id}
                currentRole={role}
                emptyText="Your artist will say hello here."
              />
            ) : (
              <p className="muted">
                Your conversation will open here once your artist is assigned.{" "}
                <Link to="/contact">Get in touch</Link> in the meantime.
              </p>
            )}
          </div>
        </div>
      </section>
    </>
  );
}