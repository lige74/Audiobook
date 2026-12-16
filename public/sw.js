/* 离线外壳缓存：界面本身可离线打开；音频数据在 IndexedDB 中，无需经过 SW */
const CACHE = 'audiobook-shell-v26';
const ASSETS = [
  '/',
  '/index.html',
  '/css/app.css',
  '/css/app.css?v=26',
  '/js/app.js',
  '/js/reading.js',
  '/js/backup.js',
  '/js/app.js?v=26',
  '/js/api.js',
  '/js/store.js',
  '/js/parser.js',
  '/js/player.js',
  '/js/generator.js',
  '/js/export.js',
  '/js/model.js',
  '/js/zip.js',
  '/manifest.webmanifest',
  '/icon.svg',
];

self.addEventListener('install', event => {
  // Install the complete shell atomically. Existing tabs keep their current version.
  event.waitUntil(caches.open(CACHE).then(cache =>
    cache.addAll(ASSETS.map(path => new Request(path, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('audiobook-shell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Serve a coherent version of HTML, styles and modules, never API responses.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (!ASSETS.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return await cache.match(url.pathname) || fetch(event.request);
  })());
});
