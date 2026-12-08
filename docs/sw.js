// Service worker : toujours la dernière version en ligne, et l'appli marche hors connexion.
const C = "taches-v5";
self.addEventListener("install", e => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== C) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith((async () => {
    try {
      const r = await fetch(e.request, { cache: "no-store" });
      if (r.ok) (await caches.open(C)).put(e.request, r.clone());
      return r;
    } catch (_) {
      return (await caches.match(e.request, { ignoreSearch: true })) || (await caches.match("./index.html")) || Response.error();
    }
  })());
});
