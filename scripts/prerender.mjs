/**
 * Post-build prerender.
 *
 * Writes a static HTML file per public route — `dist/<route>/index.html` —
 * with that route's <title>, description, canonical and Open Graph/Twitter
 * tags baked into the markup. Crawlers and social scrapers that never run
 * JavaScript then see the correct head; browsers still boot the React app,
 * which takes over as usual.
 *
 * Sources of truth: src/routes.json (static routes), src/content/*.ts (dynamic
 * slugs plus their titles/excerpts), src/content/site.ts (origin).
 *
 * Usage: node scripts/prerender.mjs [outDir]      (default: dist)
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, process.argv[2] ?? "dist");
const read = (relative) => readFileSync(resolve(root, relative), "utf8");

const manifest = JSON.parse(read("src/routes.json"));
const siteUrl = read("src/content/site.ts").match(/url:\s*"([^"]+)"/)[1].replace(/\/$/, "");
const SITE_NAME = "Lustique Co.";

const esc = (value) =>
  String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Pull { slug, title, excerpt } out of a content module without importing TS. */
function entriesOf(source) {
  const marks = [...source.matchAll(/slug:\s*"([^"]+)"/g)].map((m) => ({ slug: m[1], at: m.index }));
  return marks.map((mark, i) => {
    const block = source.slice(mark.at, i + 1 < marks.length ? marks[i + 1].at : source.length);
    return {
      slug: mark.slug,
      title: block.match(/title:\s*"([^"]*)"/)?.[1] ?? mark.slug,
      excerpt: block.match(/excerpt:\s*\n?\s*"([^"]*)"/)?.[1] ?? "",
    };
  });
}

/** Every page that gets its own static HTML file. */
const pages = manifest.public.map((route) => ({
  path: route.path,
  title: route.title.includes(SITE_NAME) ? route.title : `${route.title} — ${SITE_NAME}`,
  description: route.description,
}));

for (const dynamic of manifest.dynamic) {
  for (const entry of entriesOf(read(dynamic.source))) {
    pages.push({
      path: `${dynamic.prefix}${entry.slug}`,
      title: `${entry.title} — ${SITE_NAME}`,
      description: entry.excerpt,
    });
  }
}

const template = readFileSync(join(outDir, "index.html"), "utf8");
const shareImage = `${siteUrl}${manifest.ogImage}`;

function renderHtml(page) {
  const url = `${siteUrl}${page.path === "/" ? "/" : page.path}`;
  let html = template;

  const swap = (pattern, replacement) => {
    if (pattern.test(html)) html = html.replace(pattern, replacement);
  };

  swap(/<title>[\s\S]*?<\/title>/, `<title>${esc(page.title)}</title>`);
  swap(
    /<meta\s+name="description"[\s\S]*?\/>/,
    `<meta name="description" content="${esc(page.description)}" />`,
  );
  swap(/<meta\s+property="og:title"[\s\S]*?\/>/, `<meta property="og:title" content="${esc(page.title)}" />`);
  swap(
    /<meta\s+property="og:description"[\s\S]*?\/>/,
    `<meta property="og:description" content="${esc(page.description)}" />`,
  );
  swap(/<meta property="og:url"[\s\S]*?\/>/, `<meta property="og:url" content="${url}" />`);
  swap(/<meta\s+name="twitter:title"[\s\S]*?\/>/, `<meta name="twitter:title" content="${esc(page.title)}" />`);
  swap(
    /<meta\s+name="twitter:description"[\s\S]*?\/>/,
    `<meta name="twitter:description" content="${esc(page.description)}" />`,
  );
  swap(/<meta property="og:image"[\s\S]*?\/>/, `<meta property="og:image" content="${shareImage}" />`);
  swap(/<meta name="twitter:image"[\s\S]*?\/>/, `<meta name="twitter:image" content="${shareImage}" />`);
  swap(/<link rel="canonical"[\s\S]*?\/>/, `<link rel="canonical" href="${url}" />`);

  return html;
}

let written = 0;
for (const page of pages) {
  const target =
    page.path === "/" ? join(outDir, "index.html") : join(outDir, page.path, "index.html");
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, renderHtml(page));
  written += 1;
}

// eslint-disable-next-line no-console
console.log(`prerendered ${written} pages into ${outDir}`);
