/**
 * Build-time content snapshot (P6).
 *
 * Writes `public/content.json` — what the public site was showing when this
 * build was cut: the `lux.content` overrides, the live products and the live
 * portfolio. The site reads the database at runtime (so an edit in the dashboard
 * shows at once); this snapshot is the fallback for when the database cannot be
 * reached, so a rebuild always ships yesterday's content rather than nothing.
 *
 * Never fails the build: if the environment is missing or the fetch fails, the
 * existing snapshot is left as it was.
 *
 * Usage: node scripts/pull-content.mjs
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "public", "content.json");

/** Read a variable from the environment, falling back to `.env.local`. */
function env(name) {
  if (process.env[name]) return process.env[name];
  for (const file of [".env.local", ".env"]) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    const line = readFileSync(path, "utf8")
      .split("\n")
      .find((l) => l.startsWith(`${name}=`));
    if (line) return line.slice(name.length + 1).trim().replace(/^["']|["']$/g, "");
  }
  return "";
}

const url = env("VITE_SUPABASE_URL").replace(/\/$/, "");
const key = env("VITE_SUPABASE_ANON_KEY");

if (!url || !key) {
  // eslint-disable-next-line no-console
  console.warn("pull-content: VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY not set — keeping the existing snapshot");
  process.exit(0);
}

async function get(path) {
  const res = await fetch(`${url}/rest/v1/${path}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Accept-Profile": "lux" },
  });
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}`);
  return res.json();
}

try {
  const [content, products, portfolio] = await Promise.all([
    get("content?select=key,payload&order=key"),
    get("products?select=id,name,description,price_cents,image_url,category,sort_order&active=is.true&order=sort_order.asc"),
    get("portfolio?select=id,title,alt,image_url,category,artist_id,sort_order,width,height&active=is.true&order=sort_order.asc"),
  ]);

  const snapshot = {
    generated_at: new Date().toISOString(),
    content: Object.fromEntries(content.map((row) => [row.key, row.payload])),
    products,
    portfolio,
  };
  writeFileSync(target, `${JSON.stringify(snapshot, null, 1)}\n`);
  // eslint-disable-next-line no-console
  console.log(
    `pull-content: ${Object.keys(snapshot.content).length} override(s), ${products.length} product(s), ${portfolio.length} photo(s) → public/content.json`,
  );
} catch (error) {
  // eslint-disable-next-line no-console
  console.warn(`pull-content: kept the existing snapshot (${error instanceof Error ? error.message : error})`);
}
