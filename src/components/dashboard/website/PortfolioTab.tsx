import { useRef, useState } from "react";
import { BlurUpImage } from "@/components/shell/BlurUpImage";
import { Button } from "@/components/primitives/Button";
import { Field } from "@/components/primitives/Field";
import { artists } from "@/content/artists";
import { portfolioObjectKey, prepareImage } from "@/lib/image";
import { supabase } from "@/lib/supabase";
import {
  removePortfolioPhoto,
  savePortfolioPhoto,
  type PortfolioRow,
} from "@/lib/data/website";

const BUCKET = "lux-media";
const CATEGORIES = ["Bridal", "Party", "Editorial"] as const;

interface Pending {
  id: string;
  file: File;
  preview: string;
  title: string;
  alt: string;
  category: string;
  artist: string;
  status: "ready" | "uploading" | "error";
  message?: string;
}

function pendingOf(file: File): Pending {
  return {
    id: crypto.randomUUID(),
    file,
    preview: URL.createObjectURL(file),
    title: file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " "),
    alt: "",
    category: "Bridal",
    artist: "",
    status: "ready",
  };
}

interface PortfolioTabProps {
  rows: PortfolioRow[];
  onChanged: () => Promise<void>;
}

/**
 * The portfolio. Photographs are resized and re-encoded as WebP in the browser
 * (see `src/lib/image.ts`) before upload to the `lux-media` bucket; every photo
 * must carry alt text, and removal is a soft delete plus a storage cleanup.
 */
export function PortfolioTab({ rows, onChanged }: PortfolioTabProps) {
  const [queue, setQueue] = useState<Pending[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);

  const addFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const next = Array.from(files).map(pendingOf);
    setQueue((q) => [...q, ...next]);
    if (fileInput.current) fileInput.current.value = "";
    setNotice(null);
    setError(null);
  };

  const dropPending = (id: string) => {
    setQueue((q) => {
      const item = q.find((p) => p.id === id);
      if (item) URL.revokeObjectURL(item.preview);
      return q.filter((p) => p.id !== id);
    });
  };

  const patchPending = (id: string, patch: Partial<Pending>) =>
    setQueue((q) => q.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const submitPending = async (item: Pending) => {
    if (!item.alt.trim()) {
      patchPending(item.id, { status: "error", message: "Alt text is required." });
      return;
    }
    patchPending(item.id, { status: "uploading", message: undefined });
    setError(null);
    setNotice(null);
    try {
      const image = await prepareImage(item.file);
      const key = portfolioObjectKey();
      const up = await supabase.storage.from(BUCKET).upload(key, image.blob, {
        contentType: "image/webp",
        upsert: false,
      });
      if (up.error) throw up.error;

      const { data } = supabase.storage.from(BUCKET).getPublicUrl(key);
      const saved = await savePortfolioPhoto({
        title: item.title.trim() || null,
        alt: item.alt.trim(),
        image_url: data.publicUrl,
        category: item.category,
        artist_id: item.artist || null,
        sort_order: rows.length,
        active: true,
        width: image.width,
        height: image.height,
        bytes: image.bytes,
        storage_path: key,
      });
      if (!saved.ok) {
        await supabase.storage.from(BUCKET).remove([key]);
        throw new Error(saved.error ?? "Could not save the photograph.");
      }

      URL.revokeObjectURL(item.preview);
      setQueue((q) => q.filter((p) => p.id !== item.id));
      await onChanged();
      setNotice(`“${item.title.trim() || "Photo"}” added — ${Math.round(image.bytes / 1024)} KB, ${image.width}×${image.height}.`);
    } catch (e) {
      patchPending(item.id, {
        status: "error",
        message: e instanceof Error ? e.message : "Upload failed.",
      });
    }
  };

  const toggleActive = async (photo: PortfolioRow) => {
    setBusy(photo.id);
    setError(null);
    setNotice(null);
    const result = await savePortfolioPhoto({ ...photo, active: !photo.active });
    setBusy(null);
    if (!result.ok) {
      setError(result.error ?? "Could not change that photo.");
      return;
    }
    await onChanged();
  };

  const remove = async (photo: PortfolioRow) => {
    setBusy(photo.id);
    setError(null);
    setNotice(null);
    const result = await removePortfolioPhoto(photo.id);
    setBusy(null);
    if (!result.ok) {
      setError("Could not remove that photo.");
      return;
    }
    if (result.storagePath) {
      await supabase.storage.from(BUCKET).remove([result.storagePath]);
    }
    await onChanged();
    setNotice("Photo removed from the site.");
  };

  const [confirming, setConfirming] = useState<string | null>(null);

  const artistName = (id: string | null) => artists.find((a) => a.id === id)?.name ?? null;

  return (
    <>
      {error ? <p className="dash__error">{error}</p> : null}
      {notice ? <p className="dash__notice">{notice}</p> : null}

      <section className="dash__panel">
        <div className="dash__panel-head">
          <h2>Photographs</h2>
          <span className="dash__meta">
            {rows.filter((p) => p.active).length} live · {rows.length} in the library
          </span>
        </div>

        <label className="btn btn--outline btn--sm dash__upload">
          Choose photos
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => addFiles(e.target.files)}
          />
        </label>
        <p className="field__hint dash__hint">
          Resized to 1600 px and converted to WebP in your browser before upload. Every photo needs
          alt text.
        </p>

        {queue.length > 0 ? (
          <ul className="dash__queue">
            {queue.map((item) => (
              <li key={item.id} className="dash__queue-item">
                <img src={item.preview} alt="" className="dash__thumb" />
                <div className="dash__form">
                  <Field
                    label="Alt text"
                    htmlFor={`alt-${item.id}`}
                    required
                    error={item.status === "error" ? item.message : undefined}
                  >
                    <input
                      id={`alt-${item.id}`}
                      type="text"
                      placeholder="What the photo shows"
                      value={item.alt}
                      onChange={(e) =>
                        patchPending(item.id, { alt: e.target.value, status: "ready", message: undefined })
                      }
                    />
                  </Field>
                  <div className="dash__form-row">
                    <Field label="Title (optional)" htmlFor={`title-${item.id}`}>
                      <input
                        id={`title-${item.id}`}
                        type="text"
                        value={item.title}
                        onChange={(e) => patchPending(item.id, { title: e.target.value })}
                      />
                    </Field>
                    <Field label="Category" htmlFor={`cat-${item.id}`}>
                      <select
                        id={`cat-${item.id}`}
                        value={item.category}
                        onChange={(e) => patchPending(item.id, { category: e.target.value })}
                      >
                        {CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <Field label="Artist (optional)" htmlFor={`artist-${item.id}`}>
                    <select
                      id={`artist-${item.id}`}
                      value={item.artist}
                      onChange={(e) => patchPending(item.id, { artist: e.target.value })}
                    >
                      <option value="">Not attributed</option>
                      {artists.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <div className="btn-row">
                    <Button
                      size="sm"
                      disabled={item.status === "uploading"}
                      onClick={() => void submitPending(item)}
                    >
                      {item.status === "uploading" ? "Uploading…" : "Add to portfolio"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={item.status === "uploading"}
                      onClick={() => dropPending(item.id)}
                    >
                      Discard
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : null}

        {rows.length === 0 ? (
          <p className="muted" style={{ marginTop: "1rem" }}>
            No photographs yet — the portfolio shows its honest empty state until the first one is
            live.
          </p>
        ) : (
          <ul className="dash__photos">
            {rows.map((photo) => (
              <li key={photo.id} className={`dash__photo ${photo.active ? "" : "is-hidden"}`.trim()}>
                <div className="dash__photo-media">
                  <BlurUpImage
                    src={photo.image_url}
                    alt={photo.alt}
                    width={photo.width ?? undefined}
                    height={photo.height ?? undefined}
                  />
                </div>
                <strong>{photo.title ?? "Untitled"}</strong>
                <span className="dash__photo-meta">{photo.alt}</span>
                <span className="booking-card__ref">
                  {photo.category ?? "Bridal"}
                  {artistName(photo.artist_id) ? ` · ${artistName(photo.artist_id)}` : ""}
                  {photo.bytes ? ` · ${Math.round(photo.bytes / 1024)} KB` : ""}
                  {photo.active ? "" : " · hidden"}
                </span>
                <div className="btn-row" style={{ marginTop: "0.5rem" }}>
                  {confirming === photo.id ? (
                    <>
                      <Button size="sm" disabled={busy !== null} onClick={() => void remove(photo)}>
                        {busy === photo.id ? "Removing…" : "Confirm remove"}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setConfirming(null)}>
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy !== null}
                        onClick={() => void toggleActive(photo)}
                      >
                        {photo.active ? "Hide" : "Show"}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setConfirming(photo.id)}>
                        Remove
                      </Button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}


