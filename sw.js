// Service Worker: hält die App-Dateien offline bereit. Musik und Google-Anfragen laufen direkt übers Netz.
const VERSION = 'mp-shell-v16';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'id3.js', 'config.js', 'output.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((k) => k.startsWith('mp-shell-') && k !== VERSION).map((k) => caches.delete(k))
  )).then(() => self.clients.claim()));
});
// Netz zuerst (damit Updates sofort ankommen), Cache als Rückfall
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
