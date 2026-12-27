import { useEffect, useState } from "react";
import { Seo } from "@/components/Seo";
import { lux } from "@/lib/supabase";
import { fetchSnapshot, type Snapshot } from "@/lib/data/rpc";

interface Note { id: string; title: string; body: string | null; severity: string; created_at: string }
interface Use { day: string; model: string; tokens_in: number; tokens_out: number; cost_usd: number }

export default function AriaPage() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [usage, setUsage] = useState<Use[]>([]);
  const [error, setError] = useState<string | null>(null);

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
