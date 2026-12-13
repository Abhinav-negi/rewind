// Bump VERSION to drop old caches, and whenever a cache-first file below changes without a new name (openings.json, icons, /sf/).
// HTML: network first, cache fallback (so /app opens offline once visited). Hashed assets, engine, openings, icons: cache first.
// Cross-origin requests (api.chess.com) are never touched.
const VERSION = "ply-v1";
const PRECACHE = ["/app", "/sf/stockfish-19-lite-single.js", "/sf/stockfish-19-lite-single.wasm"];

self.addEventListener("install", (e) => {
  // Each add is caught on its own: one 404 must not fail the install and leave no service worker at all.
  e.waitUntil(caches.open(VERSION)
    .then((c) => Promise.all(PRECACHE.map((u) => c.add(u).catch(() => {}))))
    .then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const put = (req, res) => {
  if (res.status === 200) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
  return res;
};

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === "navigate" || (req.headers.get("accept") || "").includes("text/html")) {
    e.respondWith(fetch(req).then((res) => put(req, res))
      .catch(() => caches.match(req, { ignoreSearch: true }).then((m) => m || caches.match("/app"))));
  } else if (/^\/(_astro|sf)\//.test(url.pathname) || /^\/(openings\.json|favicon\.svg|[\w-]+\.png)$/.test(url.pathname)) {
    e.respondWith(caches.match(req).then((m) => m || fetch(req).then((res) => put(req, res))));
  }
});
