import { useEffect, useState } from "react";
import { Seo } from "@/components/Seo";
import { StatusPill } from "@/components/dashboard/StatusPill";
import { Button } from "@/components/primitives/Button";
import { useBookings } from "@/hooks/useBookings";
import { useAuth } from "@/lib/auth/auth";
import type { BookingRequest } from "@/lib/data/bookings";
import { cancelOutbox, sendQuote, setRequestStatus } from "@/lib/data/rpc";
import { formatZar } from "@/lib/format";

function draftFor(r: BookingRequest): string {
  const first = (r.full_name ?? "").split(" ")[0] || "there";
  const when = r.wedding_date
    ? new Date(r.wedding_date).toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric" })
    : "your date";
  return [
    `Hi ${first},`,
    "",
    `Thank you for telling us about your day — ${when}${r.venue_name ? ` at ${r.venue_name}` : ""} sounds lovely.`,
    "",
    `Your estimate came to ${formatZar(r.estimate_total ?? 0)}. This quote holds that figure and the details we discussed.`,
    "",
    "If it all looks right, reply to confirm and we'll hold your date.",
    "",
    "Warmly,",
    "Lustique Co.",
  ].join("\n");
}

export default function BookingsPage() {
  const { isAdmin } = useAuth();
  const { requests, loading, error, reload } = useBookings();
  const [openId, setOpenId] = useState<string | null>(null);
  const [bodies, setBodies] = useState<Record<string, string>>({});
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ id: string; left: number } | null>(null);

  useEffect(() => {
    if (!undo) return;
    const t = setInterval(() => {
      setUndo((u) => (u && u.left > 1 ? { ...u, left: u.left - 1 } : null));
    }, 1000);
    return () => clearInterval(t);
  }, [undo]);

  const send = async (r: BookingRequest) => {
    if (!r.email) {
      setNotice("That request has no email address.");
      return;
    }
    setBusyId(r.id);
    setNotice(null);
    const res = await sendQuote({
      requestId: r.id,
      to: r.email,
      subject: `Your quote from Lustique Co. (${r.reference})`,
      body: bodies[r.id] ?? draftFor(r),
    });
    setBusyId(null);
    if (!res.ok || !res.outboxId) {
      setNotice(res.error ?? "Could not send the quote.");
      return;
    }
    setUndo({ id: res.outboxId, left: 60 });
    setConfirmingId(null);
    setOpenId(null);
    await reload();
    setNotice("Quote queued — press Undo if that was too quick.");
  };

  const undoLast = async () => {
    if (!undo) return;
    const ok = await cancelOutbox(undo.id);
    setUndo(null);
    setNotice(ok ? "Cancelled — nothing was sent." : "Too late — it had already gone out.");
    await reload();
  };

  const move = async (r: BookingRequest, status: string) => {
    setBusyId(r.id);
    const res = await setRequestStatus(r.id, status);
    setBusyId(null);
    setNotice(res.ok ? "Status saved." : res.error ?? "Could not save.");
    if (res.ok) await reload();
  };

  return (
    <>
      <Seo title="Bookings" description="Requests and the quote gate." path="/dashboard/bookings" noindex />
      <header className="dash__head">
        <h1>Bookings</h1>
        <p className="muted">Nothing goes to a client until you approve it.</p>
      </header>

      {error ? <p className="dash__error">{error}</p> : null}
      {notice ? <p className="dash__notice">{notice}</p> : null}
      {loading ? <p className="muted">Loading…</p> : null}

      <div className="booking-list">
        {requests.map((r) => {
          const open = openId === r.id;
          const confirming = confirmingId === r.id;
          return (
            <article key={r.id} className="booking-card">
              <div className="booking-card__top">
                <div>
                  <strong>{r.full_name ?? "Unnamed request"}</strong>
                  <span className="booking-card__ref">{r.reference}</span>
                </div>
                <StatusPill status={r.status} />
              </div>

              <p className="booking-card__meta">
                {r.wedding_date ? new Date(r.wedding_date).toLocaleDateString("en-ZA") : "date TBC"}
                {r.venue_name ? ` · ${r.venue_name}` : ""}
                {r.estimate_total ? ` · ${formatZar(r.estimate_total)}` : ""}
              </p>

              {isAdmin && !open ? (
                <div className="btn-row">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setOpenId(r.id);
                      setConfirmingId(null);
                      setBodies((b) => ({ ...b, [r.id]: b[r.id] ?? draftFor(r) }));
                    }}
                  >
                    Write quote
                  </Button>
                  {r.status === "new" ? (
                    <Button variant="outline" size="sm" onClick={() => move(r, "reviewing")} disabled={busyId === r.id}>
                      Mark in review
                    </Button>
                  ) : null}
                  <Button variant="outline" size="sm" to={`/dashboard/money?request=${r.id}`}>
                    Invoice this
                  </Button>
                </div>
              ) : null}

              {isAdmin && open ? (
                <div className="quote-composer">
                  <label className="quote-composer__label" htmlFor={`q-${r.id}`}>
                    Quote to {r.email ?? "—"}
                  </label>
                  <textarea
                    id={`q-${r.id}`}
                    rows={8}
                    value={bodies[r.id] ?? draftFor(r)}
                    onChange={(e) => setBodies((b) => ({ ...b, [r.id]: e.target.value }))}
                  />
                  <div className="btn-row">
                    {!confirming ? (
                      <Button variant="primary" size="sm" onClick={() => setConfirmingId(r.id)}>
                        Send quote…
                      </Button>
                    ) : (
                      <Button variant="primary" size="sm" onClick={() => send(r)} disabled={busyId === r.id}>
                        Confirm — send to {r.email}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setOpenId(null);
                        setConfirmingId(null);
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                  <p className="muted quote-composer__hint">
                    You have 60 seconds to undo after sending. Aria can draft these, but only you can send.
                  </p>
                </div>
              ) : null}
            </article>
          );
        })}
      </div>

      {undo ? (
        <div className="undo-bar" role="status">
          <span>Quote queued · {undo.left}s to undo</span>
          <button type="button" className="undo-bar__btn" onClick={() => void undoLast()}>
            Hold to undo
          </button>
        </div>
      ) : null}
    </>
  );
}
