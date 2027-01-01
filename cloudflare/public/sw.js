// Lets the app open without a connection. Always tries the network first, so
// nobody sees an old price while online. Saved copies are only the fallback.
const CACHE = 'naijafares-v2'
const SHELL = ['/', '/app.js', '/map.js', '/map-data.js', '/styles.css', '/icon.svg', '/manifest.webmanifest', '/fonts/familjen-latin.woff2', '/fonts/familjen-naira.woff2', '/api/routes', '/api/updates']

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())))
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())))

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== location.origin) return
  e.respondWith(answer(e.request, url))
})

async function answer(request, url) {
  const cache = await caches.open(CACHE)
  const key = request.mode === 'navigate' ? '/' : request
  try {
    const res = await fetch(request)
    if (res.ok) await cache.put(key, res.clone())
    return res
  } catch (err) {
    const saved = await cache.match(key)
    if (!saved) throw err
    if (!url.pathname.startsWith('/api/')) return saved
    const headers = new Headers(saved.headers)
    headers.set('X-Saved-Copy', '1')
    return new Response(saved.body, { status: saved.status, headers })
  }
}
