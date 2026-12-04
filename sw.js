// Service Worker - خردة لايت: الشبكة أولاً مع الرجوع للكاش عند انقطاع الإنترنت
const CACHE_NAME = 'khordalite-v1';
const FILES = ['./', './index.html', './app.js', './app.css', './manifest.json', './icon-192.png', './icon-512.png', './favicon.png',
  './vendor/alpine.min.js', './vendor/xlsx.full.min.js', './vendor/cairo/cairo.css', './vendor/fontawesome/css/all.min.css'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE_NAME).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.location.origin)) return;
  e.respondWith(
    fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(CACHE_NAME).then(c => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
