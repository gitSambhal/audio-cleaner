// Service worker: makes the browser version work with no network after the first visit.
// App files: show the cached copy at once and refresh it in the background. The 12 MB engine: cache first (it never changes).
// Fonts from Google: cached the first time. Offline, the page falls back to system fonts if they were never loaded.
const VERSION = "lc-v7";
const FONTS = "lc-fonts";
const SHELL = [
  "./", "index.html", "style.css", "themes.css", "themes.js", "partpicker.css", "partpicker.js", "controls.css", "controls.js", "app.js", "abplayer.js", "manifest.webmanifest",
  "engine/dsp.js", "engine/encode.js", "engine/worker.js",
  "vendor/df/df.js", "vendor/df/df_bg.wasm.gz", "vendor/wasm-media-encoders.mjs",
  "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png",
];
const HEAVY = /\/vendor\/df\/df_bg\.wasm\.gz$/;

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION && k !== FONTS) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET") return;
  if (/(^|\.)fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) { e.respondWith(fonts(req)); return; }
  if (url.origin !== location.origin) return;
  e.respondWith(HEAVY.test(url.pathname) ? cacheFirst(req) : staleWhileRevalidate(req));
});

async function cacheFirst(req) {
  const c = await caches.open(VERSION), hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) c.put(req, res.clone());
  return res;
}

async function staleWhileRevalidate(req) {
  const c = await caches.open(VERSION);
  const hit = await c.match(req, { ignoreSearch: true }) || (req.mode === "navigate" ? await c.match("index.html") : undefined);
  const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => undefined);
  if (hit) { net.catch(() => { }); return hit; }
  return (await net) || new Response("Offline and not cached yet.", { status: 503, statusText: "Offline" });
}

async function fonts(req) {
  const c = await caches.open(FONTS), hit = await c.match(req);
  const net = fetch(req).then((res) => { if (res.ok || res.type === "opaque") c.put(req, res.clone()); return res; }).catch(() => undefined);
  return hit || (await net) || new Response("", { status: 504 });
}
