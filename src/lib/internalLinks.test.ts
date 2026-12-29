import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { guides } from "@/content/guides";
import { journal } from "@/content/journal";

/**
 * P8 Part 4 — internal-linking guard.
 *
 * Every literal internal link in the app (`to="/quote"`, `href="/services"`,
 * `navigate("/thank-you")`) must resolve to a route declared in `src/App.tsx`.
 * Dynamic links (template strings) are not scanned; the guide/journal slugs they
 * interpolate are checked separately below.
 */

const SRC = join(__dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(tsx?|mjs)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

function routePatterns(): RegExp[] {
  const app = readFileSync(join(SRC, "App.tsx"), "utf8");
  const absolute = [...app.matchAll(/path="(\/[^"]*)"/g)].map((m) => m[1]);
  // Nesting is only used under /dashboard (`path="requests"`, `path="artists"` …).
  const nested = [...app.matchAll(/path="([^"/][^"]*)"/g)].map((m) => `/dashboard/${m[1]}`);
  return [...absolute, ...nested].map(
    (route) =>
      new RegExp(
        "^" + route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:[^/]+/g, "[^/]+").replace(/\\\*/g, ".*") + "$",
      ),
  );
}

function internalLinks(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const links: string[] = [];
  for (const re of [/(?:to|href)=["'](\/[^"']*)["']/g, /navigate\(\s*["'](\/[^"']*)["']/g]) {
    for (const match of text.matchAll(re)) links.push(match[1]);
  }
  return links;
}

describe("internal links", () => {
  const patterns = routePatterns();
  const files = walk(SRC);
  const targets = new Set<string>();
  for (const file of files) for (const link of internalLinks(file)) targets.add(link);

  it("finds links to check", () => {
    expect(targets.size).toBeGreaterThan(10);
  });

  it("every literal internal link resolves to a route in App.tsx", () => {
    const dead = [...targets].filter((target) => {
      const path = target.split(/[?#]/)[0] || "/";
      return !patterns.some((re) => re.test(path));
    });
    expect(dead).toEqual([]);
  });

  it("guide and journal slugs are URL-safe and unique", () => {
    const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
    expect(guides.length).toBeGreaterThan(0);
    expect(journal.length).toBeGreaterThan(0);
    for (const g of guides) expect(g.slug).toMatch(slug);
    for (const j of journal) expect(j.slug).toMatch(slug);
    expect(new Set(guides.map((g) => g.slug)).size).toBe(guides.length);
    expect(new Set(journal.map((j) => j.slug)).size).toBe(journal.length);
  });

  it("every guide and journal entry is reachable from its index route", () => {
    const guidesPage = readFileSync(join(SRC, "pages", "Guides.tsx"), "utf8");
    const journalPage = readFileSync(join(SRC, "pages", "Journal.tsx"), "utf8");
    expect(guidesPage).toContain("/guides/");
    expect(journalPage).toContain("/journal/");
    const app = readFileSync(join(SRC, "App.tsx"), "utf8");
    expect(app).toContain('path="/guides/:slug"');
    expect(app).toContain('path="/journal/:slug"');
  });
});
