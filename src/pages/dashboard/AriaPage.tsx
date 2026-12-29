import { useEffect, useRef, useState } from "react";
import { Seo } from "@/components/Seo";
import { Button } from "@/components/primitives/Button";
import { ReflectionPanel, ResearchPanel, SuggestionsPanel } from "@/components/dashboard/GrowthPanels";
import { useAuth } from "@/lib/auth/auth";
import { lux } from "@/lib/supabase";
import { fetchSnapshot, type Snapshot } from "@/lib/data/rpc";

interface Note { id: string; title: string; body: string | null; severity: string; created_at: string }
interface Use { day: string; model: string; tokens_in: number; tokens_out: number; cost_usd: number }
interface Bubble { who: "me" | "aria"; text: string }

/** The Aria PA webhook. Override with VITE_ARIA_WEBHOOK_URL if the host changes. */
const ARIA_WEBHOOK =
  (import.meta.env.VITE_ARIA_WEBHOOK_URL as string | undefined) ??
  "https://n8n.layerzerostudios.com/webhook/lux/aria";

export default function AriaPage() {
  const { session, isAdmin } = useAuth();
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [usage, setUsage] = useState<Use[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [bubbles, thinking]);

  const ask = async () => {
    const text = draft.trim();
    if (!text || thinking) return;
    if (!session?.access_token) {
      setChatError("Your session has expired — sign in again.");
      return;
    }
    setBubbles((b) => [...b, { who: "me", text }]);
    setDraft("");
    setChatError(null);
    setThinking(true);
    try {
      const res = await fetch(ARIA_WEBHOOK, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ message: text }),
      });
      const body = (await res.json().catch(() => null)) as { reply?: string; message?: string } | null;
      if (!res.ok) {
        setChatError(body?.message ?? "Aria could not answer that.");
        return;
      }
      setBubbles((b) => [...b, { who: "aria", text: body?.reply?.trim() || "…" }]);
    } catch {
      setChatError("Could not reach Aria — check your connection and try again.");
    } finally {
      setThinking(false);
    }
  };

  useEffect(() => {
    void (async () => {
      try {
        setSnap(await fetchSnapshot());
        const n = await lux().from("agent_notifications")
          .select("id,title,body,severity,created_at")
          .order("created_at", { ascending: false }).limit(10);
        if (n.error) throw n.error;
        setNotes((n.data as Note[]) ?? []);
        const u = await lux().from("agent_usage")
          .select("day,model,tokens_in,tokens_out,cost_usd")
          .order("day", { ascending: false }).limit(7);
        if (u.error) throw u.error;
        setUsage((u.data as Use[]) ?? []);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Aria's data is unavailable.");
      }
    })();
  }, []);

  const spent = usage.reduce((s, u) => s + Number(u.cost_usd ?? 0), 0);

  return (
    <>
      <Seo title="Aria" description="Aria's view of the business." path="/dashboard/aria" noindex />
      <header className="dash__head">
        <h1>Aria</h1>
        <p className="muted">What she sees, what she has flagged, and what she has cost.</p>
      </header>

      {error ? <p className="dash__error">{error}</p> : null}

      <section className="dash__panel">
        <div className="dash__panel-head"><h2>Ask Aria</h2></div>
        {isAdmin ? (
          <div className="chat">
            <div className="chat__scroll" ref={scrollRef}>
              {bubbles.length === 0 ? (
                <p className="muted chat__empty">
                  Ask her anything — what today looks like, who is waiting, what to quote. She can queue work for
                  your approval, but she never sends, prices or deletes anything.
                </p>
              ) : (
                bubbles.map((b, i) => (
                  <div key={i} className={`chat__row ${b.who === "me" ? "is-mine" : ""}`.trim()}>
                    <div className="chat__bubble">
                      <p>{b.text}</p>
                    </div>
                  </div>
                ))
              )}
              {thinking ? (
                <div className="chat__row">
                  <div className="chat__bubble">
                    <p className="muted">Aria is thinking…</p>
                  </div>
                </div>
              ) : null}
            </div>

            {chatError ? <p className="chat__error">{chatError}</p> : null}

            <form
              className="chat__compose"
              onSubmit={(e) => {
                e.preventDefault();
                void ask();
              }}
            >
              <textarea
                rows={2}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void ask();
                  }
                }}
                placeholder="Ask Aria…"
                aria-label="Message Aria"
                disabled={thinking}
              />
              <Button type="submit" size="sm" disabled={thinking || !draft.trim()}>Send</Button>
            </form>
          </div>
        ) : (
          <p className="muted">Aria is only available to the owner.</p>
        )}
      </section>

      {snap ? (
        <div className="dash__stats">
          <div className="dash__stat"><span className="dash__stat-label">New enquiries</span><strong>{snap.new_enquiries}</strong></div>
          <div className="dash__stat"><span className="dash__stat-label">Awaiting acceptance</span><strong>{snap.awaiting_acceptance}</strong></div>
          <div className="dash__stat"><span className="dash__stat-label">Weddings next 7 days</span><strong>{snap.weddings_next_7d}</strong></div>
          <div className="dash__stat"><span className="dash__stat-label">Pipeline</span><strong>R{Number(snap.pipeline_value ?? 0).toLocaleString("en-ZA")}</strong></div>
        </div>
      ) : null}

      <section className="dash__panel">
        <div className="dash__panel-head"><h2>For your attention</h2></div>
        {notes.length === 0 ? (
          <p className="muted">Nothing flagged yet. Aria will post here when she notices something.</p>
        ) : (
          <ul className="booking-list">
            {notes.map((n) => (
              <li key={n.id} className="booking-card">
                <strong>{n.title}</strong>
                {n.body ? <p className="booking-card__meta">{n.body}</p> : null}
                <span className="booking-card__ref">{new Date(n.created_at).toLocaleString("en-ZA")} · {n.severity}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {isAdmin ? <SuggestionsPanel /> : null}
      {isAdmin ? <ReflectionPanel /> : null}
      {isAdmin ? <ResearchPanel /> : null}

      <section className="dash__panel">
        <div className="dash__panel-head"><h2>Last 7 days of model use</h2></div>

        {usage.length === 0 ? (
          <p className="muted">No model calls recorded yet.</p>
        ) : (
          <>
            <p className="muted">Estimated spend: ${spent.toFixed(4)}</p>
            <ul className="booking-list">
              {usage.map((u, i) => (
                <li key={`${u.day}-${i}`} className="booking-card">
                  <strong>{u.day} · {u.model}</strong>
                  <p className="booking-card__meta">{u.tokens_in} in · {u.tokens_out} out · ${Number(u.cost_usd).toFixed(4)}</p>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </>
  );
}
