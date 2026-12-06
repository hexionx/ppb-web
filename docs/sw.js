/* Pattanabhumi Biology — Minimal Pass-Through Service Worker
 * Enables PWA installability (beforeinstallprompt) without aggressive caching
 * so version.json and portal assets always load fresh from network.
 */
self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', function () {
  // Pass-through: always use default browser network fetch (no stale cache).
});
