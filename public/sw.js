const CACHE_NAME = 'cc-kanban-v3';
const PRECACHE_URLS = ['/', '/style.css', '/project-match.js', '/link-url.js', '/context-window.js', '/group-tree.js', '/text-match.js', '/tab-order.js', '/rail.js', '/inbox.js', '/app.js'];

let cachePromise = null;
function getCache() {
  if (!cachePromise) cachePromise = caches.open(CACHE_NAME);
  return cachePromise;
}

function cacheResponse(key, response) {
  if (response.ok) {
    const clone = response.clone();
    getCache().then(cache => cache.put(key, clone));
  }
  return response;
}

// The server sends the same page for every session link (/?session=…), so all of them share one copy.
function cacheKey(request, url) {
  return url.pathname === '/' || url.pathname === '/index.html' ? '/' : request;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    getCache()
      .then(cache => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  cachePromise = null;
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Never cache API calls or SSE streams
  if (url.pathname.startsWith('/api')) return;

  // Network-first for same-origin, fallback to cache
  if (url.origin === self.location.origin) {
    const key = cacheKey(event.request, url);
    event.respondWith(
      fetch(event.request)
        .then(r => cacheResponse(key, r))
        // respondWith(undefined) throws, so a miss while the server is down must still be a Response.
        .catch(() => caches.match(key).then(cached => cached || Response.error()))
    );
    return;
  }

  // CDN resources: cache-first
  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;
      return fetch(event.request).then(r => cacheResponse(event.request, r));
    })
  );
});
