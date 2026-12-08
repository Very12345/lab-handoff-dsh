const cachePrefix = 'lab-handoff-shell:' + self.registration.scope + ':';
const cacheName = cachePrefix + 'v4';
const paths = [
  './index.html', './styles.css', './app.js', './pwa.js', './manifest.webmanifest',
  './icons.js', './app-192.png', './app-512.png', './sample.js', './sample-evidence.js',
  '../core/handoff-core.js', '../cloud/handoff-cloud.js', '../cloud/handoff-qr.js'
].map(path => new URL(path, self.location.href).href);
const index = paths[0];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(paths)));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(cachePrefix) && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  const page = event.request.mode === 'navigate' &&
    (url.pathname === new URL(index).pathname || url.pathname === new URL(self.registration.scope).pathname);
  if (url.origin !== self.location.origin || (!page && !paths.includes(url.href))) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    try {
      const response = await fetch(event.request);
      if (response.ok) await cache.put(page ? index : url.href, response.clone());
      return response;
    } catch (error) {
      const cached = await cache.match(page ? index : url.href);
      if (cached) return cached;
      throw error;
    }
  })());
});
