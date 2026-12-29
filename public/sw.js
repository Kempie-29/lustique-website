/* Lustique Co. service worker — the installed app opens offline.
 *
 * Deliberately small and cautious:
 *  - only same-origin GETs are handled (Supabase, the broker, n8n and GA pass
 *    straight through to the network);
 *  - /dashboard and /portal are never cached (private areas);
 *  - pages are network-first, so content is never hidden behind an old copy —
 *    the cache is only the fallback when the network is gone;
 *  - /assets/* is content-hashed by Vite, so it can be cache-first.
 */

const CACHE = "lux-shell-v2";
// Cloudflare Pages rewrites /offline.html -> /offline, so the clean URL is used
// (cache.add() rejects a redirected response and would fail the whole install).
const CORE = ["/", "/offline", "/site.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => Promise.allSettled(CORE.map((path) => cache.add(path))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/dashboard") || url.pathname.startsWith("/portal")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE);
          const hit = (await cache.match(request)) || (await cache.match("/"));
          if (hit) return hit;
          const offline = await cache.match("/offline");
          return offline || Response.error();
        }),
    );
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok) cache.put(request, response.clone());
        return response;
      }),
    );
  }
});
