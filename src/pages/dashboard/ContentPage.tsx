import { useCallback, useEffect, useState } from "react";
import { Seo } from "@/components/Seo";
import { Button } from "@/components/primitives/Button";
import { ContentTab } from "@/components/dashboard/website/ContentTab";
import { ProductsTab } from "@/components/dashboard/website/ProductsTab";
import { PortfolioTab } from "@/components/dashboard/website/PortfolioTab";
import { useAuth } from "@/lib/auth/auth";
import {
  fetchContentRows,
  fetchLastPublish,
  fetchPortfolioRows,
  fetchProductRows,
  publishSite,
  type ContentRow,
  type PortfolioRow,
  type ProductRow,
} from "@/lib/data/website";

type Tab = "content" | "products" | "portfolio";

const TABS: { id: Tab; label: string }[] = [
  { id: "content", label: "Content" },
  { id: "products", label: "Products" },
  { id: "portfolio", label: "Portfolio" },
];

/**
 * The Website screen (P6). The owner edits the copy, the add-ons and the
 * portfolio; the public site reads the same tables over RLS, so a save is live
 * immediately. Publish stamps the change in the audit trail.
 */
export default function ContentPage() {
  const { isAdmin } = useAuth();
  const [tab, setTab] = useState<Tab>("content");
  const [content, setContent] = useState<ContentRow[]>([]);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [portfolio, setPortfolio] = useState<PortfolioRow[]>([]);
  const [publishedAt, setPublishedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [c, p, s, last] = await Promise.all([
        fetchContentRows(),
        fetchProductRows(),
        fetchPortfolioRows(),
        fetchLastPublish(),
      ]);
      setContent(c);
      setProducts(p);
      setPortfolio(s);
      setPublishedAt(last);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the website content.");
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const publish = async () => {
    setPublishing(true);
    setNotice(null);
    setError(null);
    const result = await publishSite();
    setPublishing(false);
    if (!result.ok) {
      setError(result.error ?? "Could not publish.");
      return;
    }
    setPublishedAt(result.publishedAt ?? new Date().toISOString());
    setNotice("Published — the stamp is recorded and the change is already live on the site.");
  };

  if (!isAdmin) {
    return (
      <>
        <Seo title="Website" description="Content, products and portfolio." path="/dashboard/content" noindex />
        <header className="dash__head">
          <h1>Website</h1>
          <p className="muted">The website editor is for the owner.</p>
        </header>
      </>
    );
  }

  return (
    <>
      <Seo title="Website" description="Content, products and portfolio." path="/dashboard/content" noindex />
      <header className="dash__head">
        <h1>Website</h1>
        <p className="muted">What the site says and shows. A save is live as soon as it lands.</p>
      </header>

      <div className="dash__publish">
        <Button size="sm" onClick={() => void publish()} disabled={publishing}>
          {publishing ? "Publishing…" : "Publish"}
        </Button>
        <span className="dash__meta">
          {publishedAt
            ? `Last published ${new Date(publishedAt).toLocaleString("en-ZA")}`
            : "Never published from here"}
        </span>
      </div>

      {error ? <p className="dash__error">{error}</p> : null}
      {notice ? <p className="dash__notice">{notice}</p> : null}

      <div className="dash__tabs" role="tablist" aria-label="Website sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`dash__tab ${tab === t.id ? "is-active" : ""}`.trim()}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "content" ? <ContentTab rows={content} onChanged={reload} /> : null}
      {tab === "products" ? <ProductsTab rows={products} onChanged={reload} /> : null}
      {tab === "portfolio" ? <PortfolioTab rows={portfolio} onChanged={reload} /> : null}
    </>
  );
}
