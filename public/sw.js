/* Coto PoC v2 service worker: cache only the static app shell.
   /api/*, analytics/Sentry and all non-GET requests are strictly network-only. */
const CACHE = 'coto-v2-shell-v1';
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/favicon-192.png', '/favicon-32.png', '/favicon.ico'];
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return; // network-only
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // GA4/Sentry/other origins: network-only
  if (url.pathname.startsWith('/api/')) return; // auth/SQLite data: never cached
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
