import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/primitives/Button";
import {
  createTask,
  decideReflection,
  decideSuggestion,
  fetchBriefs,
  fetchReflections,
  fetchSuggestions,
  savePreference,
  type BriefRow,
  type ReflectionRow,
  type SourceRow,
  type SuggestionRow,
} from "@/lib/data/growth";
import { formatDate } from "@/lib/format";

const KIND_LABELS: Record<string, string> = {
  research: "Research",
  draft_quote: "Draft a quote",
  invoice_build: "Build an invoice",
};

function isoInDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The weekly reflection's proposals. Approving queues the proposal as a job
 * (through lux.propose, so it also lands on the Aria screen); nothing is
 * applied on its own. A proposal can also become a standing rule or a task.
 */
export function ReflectionPanel() {
  const [reflections, setReflections] = useState<ReflectionRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setReflections(await fetchReflections(3));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the reflection.");
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const latest = reflections[0] ?? null;
  const proposals = latest?.proposal?.proposals ?? [];

  const act = async (label: string, fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(label);
    setError(null);
    setNotice(null);
    const res = await fn();
    setBusy(null);
    if (!res.ok) {
      setError(res.error ?? "That did not work.");
      return;
    }
    await reload();
    setNotice(label);
  };

  return (
    <section className="dash__panel">
      <div className="dash__panel-head">
        <h2>Weekly reflection</h2>
        {latest ? (
          <span className="dash__meta">
            week of {formatDate(latest.week_start)}
            {latest.decision ? ` · ${latest.decision}` : ""}
          </span>
        ) : null}
      </div>

      {error ? <p className="dash__error">{error}</p> : null}
      {notice ? <p className="dash__notice">{notice}</p> : null}

      {!latest ? (
        <p className="muted">
          No reflection yet — one is written every Monday morning from the week just gone.
        </p>
      ) : (
        <>
          {latest.critique ? <p className="muted">{latest.critique}</p> : null}

          {proposals.length === 0 ? (
            <p className="muted">That reflection proposed nothing.</p>
          ) : (
            <ul className="booking-list">
              {proposals.map((proposal, index) => (
                <li key={index} className="booking-card">
                  <strong>{KIND_LABELS[proposal.kind] ?? proposal.kind}</strong>
                  <p className="booking-card__meta">{proposal.why}</p>
                  <div className="btn-row" style={{ marginTop: "0.6rem" }}>
                    <Button
                      size="sm"
                      disabled={busy !== null}
                      onClick={() =>
                        void act("Queued as a job.", () => decideReflection(latest.id, "approved", index))
                      }
                    >
                      Approve &amp; queue
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() =>
                        void act("Saved as a standing rule.", () => savePreference(proposal.why.slice(0, 300)))
                      }
                    >
                      Make it a rule
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() =>
                        void act("Added as a task for next week.", () =>
                          createTask(proposal.why.slice(0, 120), "From the weekly reflection", isoInDays(7)),
                        )
                      }
                    >
                      Make a task
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() =>
                        void act("Dismissed — noted so it is not proposed again.", () =>
                          decideReflection(latest.id, "dismissed", index),
                        )
                      }
                    >
                      Dismiss
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/**
 * Open suggestions the agent wrote — a proposal from the chat, or a reflection
 * proposal whose kind has no worker yet. Approving or dismissing only records the
 * decision; a job, where there is one, was queued when the suggestion was made.
 */
export function SuggestionsPanel() {
  const [rows, setRows] = useState<SuggestionRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setRows(await fetchSuggestions(10));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the suggestions.");
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const decide = async (id: string, decision: "approved" | "dismissed") => {
    setBusy(id);
    setError(null);
    const res = await decideSuggestion(id, decision);
    setBusy(null);
    if (!res.ok) {
      setError(res.error ?? "That did not work.");
      return;
    }
    await reload();
  };

  return (
    <section className="dash__panel">
      <div className="dash__panel-head">
        <h2>Suggestions</h2>
        {rows.length > 0 ? <span className="dash__meta">{rows.length} open</span> : null}
      </div>

      {error ? <p className="dash__error">{error}</p> : null}

      {rows.length === 0 ? (
        <p className="muted">
          Nothing waiting. Aria adds one here when she proposes something in the chat, or when the weekly
          reflection suggests a kind of work that has no worker yet.
        </p>
      ) : (
        <ul className="booking-list">
          {rows.map((suggestion) => (
            <li key={suggestion.id} className="booking-card">
              <strong>
                {KIND_LABELS[suggestion.kind] ?? suggestion.kind} · {suggestion.title}
              </strong>
              {suggestion.body ? <p className="booking-card__meta">{suggestion.body}</p> : null}
              <span className="booking-card__ref">
                {new Date(suggestion.created_at).toLocaleString("en-ZA")}
              </span>
              <div className="btn-row" style={{ marginTop: "0.6rem" }}>
                <Button
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => void decide(suggestion.id, "approved")}
                >
                  Approve
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => void decide(suggestion.id, "dismissed")}
                >
                  Dismiss
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The research briefs the worker has written, with their sources. */
export function ResearchPanel() {
  const [briefs, setBriefs] = useState<BriefRow[]>([]);
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const { briefs: rows, sources: srcs } = await fetchBriefs(3);
        setBriefs(rows);
        setSources(srcs);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not load the research.");
      }
    })();
  }, []);

  const latest = briefs[0] ?? null;
  const latestSources = latest ? sources.filter((s) => s.brief_id === latest.id) : [];
  const paragraphs = (latest?.body_md ?? "")
    .split(/\n+/)
    .map((p) => p.replace(/\*\*/g, "").trim())
    .filter(Boolean);

  return (
    <section className="dash__panel">
      <div className="dash__panel-head">
        <h2>Research</h2>
        {latest ? (
          <span className="dash__meta">
            {latest.status} · {formatDate(latest.as_of.slice(0, 10))}
          </span>
        ) : null}
      </div>

      {error ? <p className="dash__error">{error}</p> : null}

      {!latest ? (
        <p className="muted">
          No research yet. Approve a research proposal and the worker writes the brief within a quarter
          of an hour.
        </p>
      ) : (
        <>
          <h3 style={{ fontSize: "var(--step-1)" }}>{latest.question}</h3>
          <div className="article" style={{ marginTop: "0.6rem" }}>
            {paragraphs.map((text, i) => (
              <p key={i} className="muted" style={{ marginBottom: "0.6rem" }}>
                {text}
              </p>
            ))}
          </div>
          {latestSources.length > 0 ? (
            <ol className="booking-list" style={{ marginTop: "0.6rem" }}>
              {latestSources.map((source) => (
                <li key={source.id} className="booking-card__ref">
                  <a href={source.url} target="_blank" rel="noreferrer noopener">
                    {source.title ?? source.url}
                  </a>
                </li>
              ))}
            </ol>
          ) : null}
        </>
      )}
    </section>
  );
}

