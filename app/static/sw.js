// Couchwand service worker: opens instantly from the home screen and shows an
// offline page when the server can't be reached. Only active over HTTPS (or localhost).
const CACHE = "couchwand-v10";
const SHELL = ["/", "/static/app.css", "/static/icon.svg", "/static/offline.html", "/manifest.webmanifest",
  "/static/js/apps.js", "/static/js/connection.js", "/static/js/controls.js", "/static/js/dom.js", "/static/js/keyboard.js", "/static/js/keys.js", "/static/js/main.js", "/static/js/more.js", "/static/js/nowplaying.js", "/static/js/scenes.js", "/static/js/setup.js", "/static/js/sheets.js", "/static/js/store.js", "/static/js/theme.js", "/static/js/touchpad.js"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/ws" || url.pathname === "/share") return;

  if (e.request.mode === "navigate") {
    // Network first so the login page and updates work; fall back to cache, then offline page.
    e.respondWith(fetch(e.request).then((resp) => {
      if (resp.ok) caches.open(CACHE).then((c) => c.put("/", resp.clone()));
      return resp;
    }).catch(async () => (await caches.match("/")) || caches.match("/static/offline.html")));
    return;
  }
  if (url.pathname.startsWith("/static/") || url.pathname === "/manifest.webmanifest") {
    // Cache first, refresh in the background.
    e.respondWith(caches.match(e.request).then((hit) => {
      const net = fetch(e.request).then((resp) => {
        if (resp.ok) caches.open(CACHE).then((c) => c.put(e.request, resp.clone()));
        return resp;
      }).catch(() => hit);
      return hit || net;
    }));
  }
});
