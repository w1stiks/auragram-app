const CACHE_NAME = 'auragram-cdn-v1';
const STATIC_RE = /\.(js|mjs|css|webp|png|jpg|jpeg|svg|ico|woff2?|wasm|tgs|mp3|webmanifest)(\?.*)?$/i;

self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.endsWith('/endpoint.json') || url.pathname.includes('/api/')) {
    e.respondWith(fetch(req, { cache: 'no-store' }).catch(() => caches.match(req)));
    return;
  }

  if (STATIC_RE.test(url.pathname)) {
    e.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req).then((hit) => {
          if (hit) return hit;
          return fetch(req).then((resp) => {
            if (resp && resp.status === 200) cache.put(req, resp.clone());
            return resp;
          });
        })
      )
    );
    return;
  }

  e.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      fetch(req).then((resp) => {
        if (resp && resp.status === 200) cache.put(req, resp.clone());
        return resp;
      }).catch(() => cache.match(req))
    )
  );
});
