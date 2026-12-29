/**
 * Public site content (P6).
 *
 * Reads the `lux` schema over plain REST (PostgREST) — deliberately without the
 * Supabase SDK, so the marketing pages keep their lean bundle. If the database
 * cannot be reached it falls back to the build-time snapshot (`/content.json`),
 * and from there to the copy bundled in `src/content/*.ts`.
 *
 * Only `active` products and photos are visible to anon, enforced by RLS.
 */
import { useEffect, useState } from "react";
import { SUPABASE_ANON_KEY, SUPABASE_URL, isSupabaseConfigured } from "@/lib/supabase-env";
import type { GalleryItem } from "@/content/gallery";
import type { Testimonial } from "@/content/testimonials";

export interface SiteProduct {
  id: string;
  name: string;
  description: string | null;
  price_cents: number;
  image_url: string | null;
  category: string | null;
}

export interface HeroCopy {
  eyebrow: string;
  title: string;
  intro: string;
}

export type BannerTone = "info" | "attention" | "urgent";

export interface SiteBanner {
  text: string;
  tone: BannerTone;
  href: string | null;
}

export interface SiteData {
  content: Record<string, unknown>;
  products: SiteProduct[];
  portfolio: GalleryItem[];
}

export const EMPTY_SITE_DATA: SiteData = { content: {}, products: [], portfolio: [] };

const CATEGORIES: GalleryItem["category"][] = ["Bridal", "Party", "Editorial"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function toGalleryItem(row: unknown): GalleryItem | null {
  if (!isRecord(row)) return null;
  const imageUrl = str(row.image_url);
  if (!imageUrl) return null;
  const category = CATEGORIES.find((c) => c === row.category) ?? "Bridal";
  return {
    id: str(row.id) ?? imageUrl,
    title: str(row.title) ?? "",
    category,
    artist: str(row.artist_id) ?? undefined,
    imageUrl,
    alt: str(row.alt) ?? "",
    width: typeof row.width === "number" ? row.width : undefined,
    height: typeof row.height === "number" ? row.height : undefined,
  };
}

function toProduct(row: unknown): SiteProduct | null {
  if (!isRecord(row)) return null;
  const name = str(row.name);
  if (!name) return null;
  return {
    id: str(row.id) ?? name,
    name,
    description: str(row.description),
    price_cents: typeof row.price_cents === "number" ? row.price_cents : 0,
    image_url: str(row.image_url),
    category: str(row.category),
  };
}

function normalise(raw: unknown): SiteData {
  const root = isRecord(raw) ? raw : {};
  return {
    content: isRecord(root.content) ? root.content : {},
    products: Array.isArray(root.products)
      ? root.products.map(toProduct).filter((p): p is SiteProduct => p !== null)
      : [],
    portfolio: Array.isArray(root.portfolio)
      ? root.portfolio.map(toGalleryItem).filter((g): g is GalleryItem => g !== null)
      : [],
  };
}

async function restGet(query: string): Promise<unknown> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${query}`, {
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      "Accept-Profile": "lux",
    },
  });
  if (!res.ok) throw new Error(`${query} → HTTP ${res.status}`);
  return res.json();
}

async function fetchLive(): Promise<unknown> {
  const [content, products, portfolio] = await Promise.all([
    restGet("content?select=key,payload&order=key"),
    restGet("products?select=id,name,description,price_cents,image_url,category&active=is.true&order=sort_order.asc"),
    restGet("portfolio?select=id,title,alt,image_url,category,artist_id,width,height&active=is.true&order=sort_order.asc"),
  ]);

  const overrides: Record<string, unknown> = {};
  if (Array.isArray(content)) {
    for (const row of content) {
      if (isRecord(row) && typeof row.key === "string") overrides[row.key] = row.payload;
    }
  }
  return { content: overrides, products, portfolio };
}

async function fetchSnapshot(): Promise<unknown | null> {
  try {
    const res = await fetch("/content.json", { cache: "no-store" });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

let pending: Promise<SiteData> | null = null;

/** One fetch per page load, shared by every component that asks. */
export function loadSiteData(): Promise<SiteData> {
  if (!pending) {
    pending = (async () => {
      if (isSupabaseConfigured) {
        try {
          return normalise(await fetchLive());
        } catch {
          // fall through to the build-time snapshot
        }
      }
      const snapshot = await fetchSnapshot();
      return snapshot ? normalise(snapshot) : EMPTY_SITE_DATA;
    })();
  }
  return pending;
}

/** The live site content, with the bundled copy showing until it arrives. */
export function useSiteData(): SiteData & { loading: boolean } {
  const [data, setData] = useState<SiteData>(EMPTY_SITE_DATA);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    void loadSiteData().then((next) => {
      if (!alive) return;
      setData(next);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, []);

  return { ...data, loading };
}

/** `home.hero` → the home hero copy, or null when no override is set. */
export function heroCopy(content: Record<string, unknown>): HeroCopy | null {
  const raw = content["home.hero"];
  if (!isRecord(raw)) return null;
  const title = str(raw.title);
  if (!title) return null;
  return { eyebrow: str(raw.eyebrow) ?? "", title, intro: str(raw.intro) ?? "" };
}

/** `banner` → the site-wide announcement, or null when there is none. */
export function siteBanner(content: Record<string, unknown>): SiteBanner | null {
  const raw = content.banner;
  if (!isRecord(raw)) return null;
  const text = str(raw.text);
  if (!text) return null;
  const tone: BannerTone = raw.tone === "urgent" || raw.tone === "attention" ? raw.tone : "info";
  return { text, tone, href: str(raw.href) };
}

/** `testimonials` → verified reviews, or [] when none have been added. */
export function siteTestimonials(content: Record<string, unknown>): Testimonial[] {
  const raw = content.testimonials;
  if (!Array.isArray(raw)) return [];
  const out: Testimonial[] = [];
  raw.forEach((item, index) => {
    if (!isRecord(item)) return;
    const quote = str(item.quote);
    const author = str(item.author);
    if (!quote || !author) return;
    const rating = typeof item.rating === "number" ? Math.min(5, Math.max(1, item.rating)) : 5;
    out.push({
      id: str(item.id) ?? `t${index + 1}`,
      quote,
      author,
      context: str(item.context) ?? undefined,
      rating,
    });
  });
  return out;
}
