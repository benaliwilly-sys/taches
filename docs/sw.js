// Service worker minimal : rend l'appli installable. Les notifications push seront ajoutées ici.
self.addEventListener("install", e => self.skipWaiting());
self.addEventListener("activate", e => self.clients.claim());
self.addEventListener("fetch", () => {});
