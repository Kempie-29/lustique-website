import { useEffect, useState } from "react";
import { Button } from "@/components/primitives/Button";
import { Field } from "@/components/primitives/Field";
import { resetContent, saveContent, type ContentRow, type WriteResult } from "@/lib/data/website";

interface HeroState {
  eyebrow: string;
  title: string;
  intro: string;
}

type Tone = "info" | "attention" | "urgent";

interface BannerState {
  text: string;
  tone: Tone;
  href: string;
}

interface ReviewState {
  quote: string;
  author: string;
  context: string;
  rating: number;
}

const EMPTY_HERO: HeroState = { eyebrow: "", title: "", intro: "" };
const EMPTY_BANNER: BannerState = { text: "", tone: "info", href: "" };

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function payloadOf(rows: ContentRow[], key: string): Record<string, unknown> | null {
  const row = rows.find((r) => r.key === key);
  return row ? record(row.payload) : null;
}

function heroFrom(rows: ContentRow[]): HeroState {
  const raw = payloadOf(rows, "home.hero");
  if (!raw) return EMPTY_HERO;
  return { eyebrow: asText(raw.eyebrow), title: asText(raw.title), intro: asText(raw.intro) };
}

function bannerFrom(rows: ContentRow[]): BannerState {
  const raw = payloadOf(rows, "banner");
  if (!raw) return EMPTY_BANNER;
  const tone: Tone = raw.tone === "attention" || raw.tone === "urgent" ? raw.tone : "info";
  return { text: asText(raw.text), tone, href: asText(raw.href) };
}

function reviewsFrom(rows: ContentRow[]): ReviewState[] {
  const raw = rows.find((r) => r.key === "testimonials")?.payload;
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const r = record(item);
    return {
      quote: asText(r.quote),
      author: asText(r.author),
      context: asText(r.context),
      rating: typeof r.rating === "number" ? r.rating : 5,
    };
  });
}

interface ContentTabProps {
  rows: ContentRow[];
  onChanged: () => Promise<void>;
}

/**
 * The copy the owner can change without a deploy: the home hero, the site-wide
 * banner and the verified reviews. Everything else stays bundled in
 * `src/content/*.ts` (prices, policies) — see docs/p6-content-editing.md.
 */
export function ContentTab({ rows, onChanged }: ContentTabProps) {
  const [hero, setHero] = useState<HeroState>(() => heroFrom(rows));
  const [banner, setBanner] = useState<BannerState>(() => bannerFrom(rows));
  const [reviews, setReviews] = useState<ReviewState[]>(() => reviewsFrom(rows));
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setHero(heroFrom(rows));
    setBanner(bannerFrom(rows));
    setReviews(reviewsFrom(rows));
  }, [rows]);

  const run = async (label: string, action: () => Promise<WriteResult>) => {
    setBusy(label);
    setError(null);
    setNotice(null);
    const result = await action();
    if (!result.ok) {
      setError(result.error ?? "Could not save that.");
      setBusy(null);
      return;
    }
    await onChanged();
    setNotice(`${label} saved.`);
    setBusy(null);
  };

  const saveHero = () => {
    if (!hero.title.trim()) {
      setError("The hero needs a headline.");
      return;
    }
    void run("Hero", () =>
      saveContent("home.hero", {
        eyebrow: hero.eyebrow.trim(),
        title: hero.title.trim(),
        intro: hero.intro.trim(),
      }),
    );
  };

  const saveBanner = () => {
    if (!banner.text.trim()) {
      setError("A banner needs some text — or reset it to remove the banner.");
      return;
    }
    void run("Banner", () =>
      saveContent("banner", {
        text: banner.text.trim(),
        tone: banner.tone,
        href: banner.href.trim() || null,
      }),
    );
  };

  const saveReviews = () => {
    const cleaned = reviews.map((r) => ({
      quote: r.quote.trim(),
      author: r.author.trim(),
      context: r.context.trim() || undefined,
      rating: r.rating,
    }));
    if (cleaned.some((r) => !r.quote || !r.author)) {
      setError("Every review needs a quote and an author.");
      return;
    }
    void run("Reviews", () => saveContent("testimonials", cleaned));
  };

  const hasHeroRow = rows.some((r) => r.key === "home.hero");
  const hasBannerRow = rows.some((r) => r.key === "banner");
  const hasReviewsRow = rows.some((r) => r.key === "testimonials");

  return (
    <>
      {error ? <p className="dash__error">{error}</p> : null}
      {notice ? <p className="dash__notice">{notice}</p> : null}

      <section className="dash__panel">
        <div className="dash__panel-head">
          <h2>Home hero</h2>
          <span className="dash__meta">{hasHeroRow ? "override live" : "bundled copy"}</span>
        </div>
        <Field label="Eyebrow" htmlFor="hero-eyebrow">
          <input
            id="hero-eyebrow"
            type="text"
            value={hero.eyebrow}
            onChange={(e) => setHero({ ...hero, eyebrow: e.target.value })}
          />
        </Field>
        <Field label="Headline" htmlFor="hero-title" required>
          <input
            id="hero-title"
            type="text"
            value={hero.title}
            onChange={(e) => setHero({ ...hero, title: e.target.value })}
          />
        </Field>
        <Field label="Sub-line" htmlFor="hero-intro">
          <textarea
            id="hero-intro"
            rows={3}
            value={hero.intro}
            onChange={(e) => setHero({ ...hero, intro: e.target.value })}
          />
        </Field>
        <div className="btn-row">
          <Button size="sm" onClick={saveHero} disabled={busy !== null}>
            {busy === "Hero" ? "Saving…" : "Save hero"}
          </Button>
          {hasHeroRow ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void run("Hero", () => resetContent("home.hero"))}
            >
              Use bundled copy
            </Button>
          ) : null}
        </div>
      </section>

      <section className="dash__panel">
        <div className="dash__panel-head">
          <h2>Announcement banner</h2>
          <span className="dash__meta">{hasBannerRow ? "showing on every page" : "no banner"}</span>
        </div>
        <Field label="Text" htmlFor="banner-text" hint="Shown under the header on every public page.">
          <input
            id="banner-text"
            type="text"
            value={banner.text}
            onChange={(e) => setBanner({ ...banner, text: e.target.value })}
          />
        </Field>
        <div className="dash__form-row">
          <Field label="Tone" htmlFor="banner-tone">
            <select
              id="banner-tone"
              value={banner.tone}
              onChange={(e) => setBanner({ ...banner, tone: e.target.value as Tone })}
            >
              <option value="info">Info</option>
              <option value="attention">Attention</option>
              <option value="urgent">Urgent</option>
            </select>
          </Field>
          <Field label="Link (optional)" htmlFor="banner-href">
            <input
              id="banner-href"
              type="text"
              placeholder="/pricing or https://…"
              value={banner.href}
              onChange={(e) => setBanner({ ...banner, href: e.target.value })}
            />
          </Field>
        </div>
        <div className="btn-row">
          <Button size="sm" onClick={saveBanner} disabled={busy !== null}>
            {busy === "Banner" ? "Saving…" : "Save banner"}
          </Button>
          {hasBannerRow ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void run("Banner", () => resetContent("banner"))}
            >
              Remove banner
            </Button>
          ) : null}
        </div>
      </section>

      <section className="dash__panel">
        <div className="dash__panel-head">
          <h2>Verified reviews</h2>
          <span className="dash__meta">
            {reviews.length === 0 ? "none — section hidden" : `${reviews.length} on the home page`}
          </span>
        </div>
        {reviews.length === 0 ? (
          <p className="muted">
            No reviews yet — the home page hides its reviews section until there is a real one to show.
          </p>
        ) : (
          <ul className="dash__list">
            {reviews.map((review, index) => (
              <li key={index} className="dash__review">
                <div className="dash__form-row">
                  <Field label="Author" htmlFor={`review-author-${index}`} required>
                    <input
                      id={`review-author-${index}`}
                      type="text"
                      value={review.author}
                      onChange={(e) =>
                        setReviews(reviews.map((r, i) => (i === index ? { ...r, author: e.target.value } : r)))
                      }
                    />
                  </Field>
                  <Field label="Context (optional)" htmlFor={`review-context-${index}`}>
                    <input
                      id={`review-context-${index}`}
                      type="text"
                      placeholder="Bride, 14 March 2026"
                      value={review.context}
                      onChange={(e) =>
                        setReviews(reviews.map((r, i) => (i === index ? { ...r, context: e.target.value } : r)))
                      }
                    />
                  </Field>
                </div>
                <Field label="Quote" htmlFor={`review-quote-${index}`} required>
                  <textarea
                    id={`review-quote-${index}`}
                    rows={3}
                    value={review.quote}
                    onChange={(e) =>
                      setReviews(reviews.map((r, i) => (i === index ? { ...r, quote: e.target.value } : r)))
                    }
                  />
                </Field>
                <div className="dash__review-foot">
                  <Field label="Stars" htmlFor={`review-rating-${index}`}>
                    <select
                      id={`review-rating-${index}`}
                      value={review.rating}
                      onChange={(e) =>
                        setReviews(
                          reviews.map((r, i) => (i === index ? { ...r, rating: Number(e.target.value) } : r)),
                        )
                      }
                    >
                      {[5, 4, 3, 2, 1].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setReviews(reviews.filter((_, i) => i !== index))}
                  >
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="btn-row" style={{ marginTop: "0.9rem" }}>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setReviews([...reviews, { quote: "", author: "", context: "", rating: 5 }])}
          >
            Add a review
          </Button>
          <Button size="sm" onClick={saveReviews} disabled={busy !== null || reviews.length === 0}>
            {busy === "Reviews" ? "Saving…" : "Save reviews"}
          </Button>
          {hasReviewsRow ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void run("Reviews", () => resetContent("testimonials"))}
            >
              Clear all
            </Button>
          ) : null}
        </div>
      </section>
    </>
  );
}


