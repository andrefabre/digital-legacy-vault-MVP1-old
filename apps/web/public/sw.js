/*
 * App-shell service worker. It caches only the app's own code and static files so the vault can be
 * opened without a connection. It never touches /api/: vault data stays under the app's explicit,
 * opt-in offline copy (ciphertext only), which sign-out clears.
 */
// Replaced with a build id at build time, so every deploy installs a new worker and drops old bundles.
const CACHE = 'dlv-shell-__BUILD_ID__'

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/'])).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  const url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return

  if (req.mode === 'navigate') {
    // Network first so deploys show up straight away; the cached shell when offline.
    event.respondWith(
      fetch(req)
        .then((res) => {
          // Only the SPA's own HTML becomes the offline shell.
          if (res.ok && (res.headers.get('content-type') ?? '').startsWith('text/html')) {
            const copy = res.clone()
            caches.open(CACHE).then((c) => c.put('/', copy))
          }
          return res
        })
        .catch(() => caches.match('/')),
    )
    return
  }

  // Static files: serve from cache, refresh in the background.
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(req)
      const fresh = fetch(req)
        .then((res) => {
          if (res.ok) cache.put(req, res.clone())
          return res
        })
        .catch(() => cached)
      return cached ?? fresh
    }),
  )
})
