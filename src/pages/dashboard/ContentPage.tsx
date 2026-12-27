import { useEffect, useState } from "react";
import { Seo } from "@/components/Seo";
import { lux } from "@/lib/supabase";
import { formatZar } from "@/lib/format";

interface ContentRow { key: string; updated_at: string }
interface Product { id: string; name: string; price_cents: number; active: boolean }
interface Shot { id: string; title: string | null; image_url: string }

export default function ContentPage() {
  const [content, setContent] = useState<ContentRow[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [shots, setShots] = useState<Shot[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const c = await lux().from("content").select("key,updated_at").order("key");
        if (c.error) throw c.error;
        setContent((c.data as ContentRow[]) ?? []);
        const p = await lux().from("products").select("id,name,price_cents,active").order("sort_order");
        if (p.error) throw p.error;
        setProducts((p.data as Product[]) ?? []);
        const s = await lux().from("portfolio").select("id,title,image_url").order("sort_order");
        if (s.error) throw s.error;
        setShots((s.data as Shot[]) ?? []);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not load the website content.");
      }
    })();
  }, []);

  return (
    <>
      <Seo title="Website" description="Content, products and portfolio." path="/dashboard/content" noindex />
      <header className="dash__head">
        <h1>Website</h1>
        <p className="muted">What the site is serving from the database today.</p>
      </header>

      {error ? <p className="dash__error">{error}</p> : null}

      <section className="dash__panel">
        <div className="dash__panel-head"><h2>Content overrides</h2></div>
        {content.length === 0 ? (
          <p className="muted">None yet — the site is using the copy bundled in the app.</p>
        ) : (
          <ul className="booking-list">
            {content.map((row) => (
              <li key={row.key} className="booking-card">
                <strong>{row.key}</strong>
                <span className="booking-card__ref">updated {new Date(row.updated_at).toLocaleDateString("en-ZA")}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="dash__panel">
        <div className="dash__panel-head"><h2>Products</h2></div>
        {products.length === 0 ? (
          <p className="muted">No products yet.</p>
        ) : (
          <ul className="booking-list">
            {products.map((p) => (
              <li key={p.id} className="booking-card">
                <strong>{p.name}</strong>
                <span className="booking-card__ref">
                  {formatZar(Math.round(p.price_cents / 100))} · {p.active ? "live" : "hidden"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="dash__panel">
        <div className="dash__panel-head"><h2>Portfolio</h2></div>
        {shots.length === 0 ? (
          <p className="muted">No photographs yet — the site shows its honest empty state.</p>
        ) : (
          <ul className="booking-list">
            {shots.map((s) => (
              <li key={s.id} className="booking-card">
                <strong>{s.title ?? "Untitled"}</strong>
                <span className="booking-card__ref">{s.image_url}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
