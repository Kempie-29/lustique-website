import { lux } from "@/lib/supabase";

/**
 * Typed wrappers for the P6 website RPCs (supabase/migrations/0009_website_editing.sql).
 * Reads go straight through RLS (admin sees inactive rows too); every write is an
 * RPC so it is audited and admin-checked in the database.
 */

export interface ContentRow {
  key: string;
  payload: unknown;
  updated_at: string;
}

export interface ProductRow {
  id: string;
  name: string;
  description: string | null;
  price_cents: number;
  image_url: string | null;
  category: string | null;
  active: boolean;
  sort_order: number;
}

export interface PortfolioRow {
  id: string;
  title: string | null;
  alt: string;
  image_url: string;
  category: string | null;
  artist_id: string | null;
  sort_order: number;
  active: boolean;
  width: number | null;
  height: number | null;
  bytes: number | null;
  storage_path: string | null;
}

export interface WriteResult {
  ok: boolean;
  id?: string;
  error?: string;
}

function fail(error: { message: string } | null): WriteResult {
  return { ok: false, error: error?.message ?? "Something went wrong." };
}

export async function fetchContentRows(): Promise<ContentRow[]> {
  const { data, error } = await lux().from("content").select("key,payload,updated_at").order("key");
  if (error) throw new Error(error.message);
  return (data as ContentRow[]) ?? [];
}

export async function fetchProductRows(): Promise<ProductRow[]> {
  const { data, error } = await lux()
    .from("products")
    .select("id,name,description,price_cents,image_url,category,active,sort_order")
    .order("sort_order");
  if (error) throw new Error(error.message);
  return (data as ProductRow[]) ?? [];
}

export async function fetchPortfolioRows(): Promise<PortfolioRow[]> {
  const { data, error } = await lux()
    .from("portfolio")
    .select("id,title,alt,image_url,category,artist_id,sort_order,active,width,height,bytes,storage_path")
    .order("sort_order");
  if (error) throw new Error(error.message);
  return (data as PortfolioRow[]) ?? [];
}

/** When the owner last pressed Publish (null when never). */
export async function fetchLastPublish(): Promise<string | null> {
  const { data, error } = await lux()
    .from("settings")
    .select("value")
    .eq("key", "site_publish")
    .maybeSingle();
  if (error) return null;
  const value = (data as { value?: { at?: string } } | null)?.value;
  return typeof value?.at === "string" ? value.at : null;
}

export async function saveContent(key: string, payload: unknown): Promise<WriteResult> {
  const { error } = await lux().rpc("save_content", { p_key: key, p_payload: payload });
  return error ? fail(error) : { ok: true };
}

export async function resetContent(key: string): Promise<WriteResult> {
  const { error } = await lux().rpc("reset_content", { p_key: key });
  return error ? fail(error) : { ok: true };
}

export async function saveProduct(input: Partial<ProductRow> & { name: string }): Promise<WriteResult> {
  const { data, error } = await lux().rpc("save_product", { p: input });
  if (error) return fail(error);
  return { ok: true, id: typeof data === "string" ? data : undefined };
}

export async function retireProduct(id: string): Promise<WriteResult> {
  const { error } = await lux().rpc("delete_product", { p_id: id });
  return error ? fail(error) : { ok: true };
}

export async function savePortfolioPhoto(
  input: Partial<PortfolioRow> & { alt: string; image_url: string },
): Promise<WriteResult> {
  const { data, error } = await lux().rpc("save_portfolio", { p: input });
  if (error) return fail(error);
  return { ok: true, id: typeof data === "string" ? data : undefined };
}

export async function removePortfolioPhoto(id: string): Promise<{ ok: boolean; storagePath: string | null }> {
  const { data, error } = await lux().rpc("delete_portfolio", { p_id: id });
  if (error) return { ok: false, storagePath: null };
  return { ok: true, storagePath: typeof data === "string" ? data : null };
}

export async function publishSite(): Promise<{ ok: boolean; publishedAt?: string; error?: string }> {
  const { data, error } = await lux().rpc("publish_site");
  if (error) return { ok: false, error: error.message };
  const result = (data ?? {}) as { published_at?: string };
  return { ok: true, publishedAt: result.published_at };
}
