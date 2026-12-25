/* Pattanabhumi Biology — Minimal Service Worker
 * Keeps PWA lifecycle clean without intercepting network requests,
 * so version.json and portal assets always load fresh from network.
 */
self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});
