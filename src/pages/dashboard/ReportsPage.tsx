import { useEffect, useState } from "react";
import { Seo } from "@/components/Seo";
import { fetchRevenue, type RevenueSummary } from "@/lib/data/rpc";
import { formatZar } from "@/lib/format";

export default function ReportsPage() {
  const [data, setData] = useState<RevenueSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
    const to = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().slice(0, 10);
    fetchRevenue(from, to)
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load the report."));
  }, []);

  return (
    <>
      <Seo title="Reports" description="Revenue this month." path="/dashboard/reports" noindex />
      <header className="dash__head">
        <h1>Reports</h1>
        <p className="muted">Quoted versus actually collected, this month.</p>
      </header>

      {error ? <p className="dash__error">{error}</p> : null}

      {data ? (
        <div className="dash__stats">
          <div className="dash__stat">
            <span className="dash__stat-label">Quoted (weddings this month)</span>
            <strong>{formatZar(data.quoted)}</strong>
          </div>
          <div className="dash__stat">
            <span className="dash__stat-label">Collected</span>
            <strong>{formatZar(Math.round((data.collected_cents ?? 0) / 100))}</strong>
          </div>
          <div className="dash__stat">
            <span className="dash__stat-label">Confirmed weddings</span>
            <strong>{data.confirmed}</strong>
          </div>
        </div>
      ) : !error ? (
        <p className="muted">Loading…</p>
      ) : null}
    </>
  );
}
