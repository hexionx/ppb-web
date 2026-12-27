/* Pattanabhumi Biology — Minimal Service Worker
 * Keeps PWA lifecycle clean without intercepting network requests,
 * purges any legacy caches on activation, and keeps portal assets fresh.
 */
self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    (typeof caches !== 'undefined' && caches && typeof caches.keys === 'function'
      ? caches.keys().then(function (keys) {
          return Promise.all(keys.map(function (k) { return caches.delete(k); }));
        }).catch(function () {})
      : Promise.resolve()
    ).then(function () {
      return self.clients.claim();
    })
  );
});
