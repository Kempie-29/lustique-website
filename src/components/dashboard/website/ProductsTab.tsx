import { useState } from "react";
import { Button } from "@/components/primitives/Button";
import { Field } from "@/components/primitives/Field";
import { formatZar } from "@/lib/format";
import { retireProduct, saveProduct, type ProductRow } from "@/lib/data/website";

interface Draft {
  id?: string;
  name: string;
  description: string;
  price: string;
  category: string;
  sort_order: number;
  active: boolean;
}

const EMPTY_DRAFT: Draft = {
  name: "",
  description: "",
  price: "",
  category: "",
  sort_order: 0,
  active: true,
};

function draftOf(product: ProductRow): Draft {
  return {
    id: product.id,
    name: product.name,
    description: product.description ?? "",
    price: String(product.price_cents / 100),
    category: product.category ?? "",
    sort_order: product.sort_order,
    active: product.active,
  };
}

interface ProductsTabProps {
  rows: ProductRow[];
  onChanged: () => Promise<void>;
}

/**
 * The add-ons catalogue. Active products appear under "Extras & add-ons" on the
 * pricing page; retiring one hides it there but keeps the row (soft delete).
 */
export function ProductsTab({ rows, onChanged }: ProductsTabProps) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const save = async () => {
    if (!draft) return;
    const rands = Number(draft.price);
    if (!draft.name.trim()) {
      setError("A product needs a name.");
      return;
    }
    if (!Number.isFinite(rands) || rands < 0) {
      setError("Enter the price in rand, for example 450.");
      return;
    }

    setBusy("save");
    setError(null);
    setNotice(null);
    const result = await saveProduct({
      id: draft.id,
      name: draft.name.trim(),
      description: draft.description.trim() || null,
      price_cents: Math.round(rands * 100),
      category: draft.category.trim() || null,
      sort_order: draft.sort_order,
      active: draft.active,
    });
    setBusy(null);
    if (!result.ok) {
      setError(result.error ?? "Could not save the product.");
      return;
    }
    setDraft(null);
    await onChanged();
    setNotice(`“${draft.name.trim()}” saved.`);
  };

  const retire = async (product: ProductRow) => {
    setBusy(product.id);
    setError(null);
    setNotice(null);
    const result = await retireProduct(product.id);
    setBusy(null);
    if (!result.ok) {
      setError(result.error ?? "Could not retire that product.");
      return;
    }
    await onChanged();
    setNotice(`“${product.name}” is no longer shown on the site.`);
  };

  const reactivate = async (product: ProductRow) => {
    setBusy(product.id);
    setError(null);
    setNotice(null);
    const result = await saveProduct({ ...product, active: true });
    setBusy(null);
    if (!result.ok) {
      setError(result.error ?? "Could not bring that product back.");
      return;
    }
    await onChanged();
    setNotice(`“${product.name}” is live again.`);
  };

  return (
    <>
      {error ? <p className="dash__error">{error}</p> : null}
      {notice ? <p className="dash__notice">{notice}</p> : null}

      <section className="dash__panel">
        <div className="dash__panel-head">
          <h2>Extras &amp; add-ons</h2>
          <span className="dash__meta">{rows.filter((p) => p.active).length} live</span>
        </div>

        {rows.length === 0 ? (
          <p className="muted">
            No products yet — add the extras you charge for and they appear on the pricing page.
          </p>
        ) : (
          <ul className="booking-list">
            {rows.map((product) => (
              <li key={product.id} className="booking-card">
                <strong>{product.name}</strong>
                {product.description ? <p className="booking-card__meta">{product.description}</p> : null}
                <span className="booking-card__ref">
                  {formatZar(Math.round(product.price_cents / 100))} · {product.active ? "live" : "hidden"}
                  {product.category ? ` · ${product.category}` : ""}
                </span>
                <div className="btn-row" style={{ marginTop: "0.6rem" }}>
                  <Button size="sm" variant="outline" onClick={() => setDraft(draftOf(product))}>
                    Edit
                  </Button>
                  {product.active ? (
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void retire(product)}>
                      {busy === product.id ? "Working…" : "Retire"}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() => void reactivate(product)}
                    >
                      {busy === product.id ? "Working…" : "Bring back"}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {draft ? (
          <div className="dash__form" style={{ marginTop: "1.2rem" }}>
            <h3 style={{ fontSize: "var(--step-1)" }}>{draft.id ? "Edit product" : "New product"}</h3>
            <Field label="Name" htmlFor="product-name" required>
              <input
                id="product-name"
                type="text"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </Field>
            <Field label="Description" htmlFor="product-description">
              <textarea
                id="product-description"
                rows={2}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </Field>
            <div className="dash__form-row">
              <Field label="Price (rand)" htmlFor="product-price" required>
                <input
                  id="product-price"
                  type="number"
                  min={0}
                  step={10}
                  value={draft.price}
                  onChange={(e) => setDraft({ ...draft, price: e.target.value })}
                />
              </Field>
              <Field label="Order" htmlFor="product-order" hint="Lower shows first.">
                <input
                  id="product-order"
                  type="number"
                  value={draft.sort_order}
                  onChange={(e) => setDraft({ ...draft, sort_order: Number(e.target.value) || 0 })}
                />
              </Field>
            </div>
            <div className="dash__form-row">
              <Field label="Category (optional)" htmlFor="product-category">
                <input
                  id="product-category"
                  type="text"
                  placeholder="e.g. Hair, Makeup, Travel"
                  value={draft.category}
                  onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                />
              </Field>
              <Field label="Shown on the site" htmlFor="product-active">
                <select
                  id="product-active"
                  value={draft.active ? "yes" : "no"}
                  onChange={(e) => setDraft({ ...draft, active: e.target.value === "yes" })}
                >
                  <option value="yes">Yes</option>
                  <option value="no">No — keep it hidden</option>
                </select>
              </Field>
            </div>
            <div className="btn-row">
              <Button size="sm" onClick={() => void save()} disabled={busy !== null}>
                {busy === "save" ? "Saving…" : "Save product"}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDraft(null)} disabled={busy !== null}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="btn-row" style={{ marginTop: "1rem" }}>
            <Button size="sm" onClick={() => setDraft({ ...EMPTY_DRAFT, sort_order: rows.length })}>
              Add a product
            </Button>
          </div>
        )}
      </section>
    </>
  );
}

