// Service worker di Belluzzi Agenda: rende l'app installabile e utilizzabile offline.
// Cambia il numero di versione se aggiorni i file in public/tesseract.
const PREFIX = 'belluzzi-agenda-'
const CACHE = `${PREFIX}v1`

// Al primo avvio salva la pagina e i file JS/CSS che carica.
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    const response = await fetch('./', { cache: 'no-cache' })
    const html = await response.clone().text()
    const assets = [...html.matchAll(/(?:src|href)="([^"]*assets\/[^"]+)"/g)].map((m) => m[1])
    await cache.put('./', response)
    await cache.addAll(assets)
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)

  // Google Login, Calendar e le altre richieste esterne passano direttamente dalla rete.
  if (request.method !== 'GET' || url.origin !== self.location.origin) return

  // I file con hash (assets/) e l'OCR non cambiano: prima la cache.
  const cacheFirst = url.pathname.includes('/assets/') || url.pathname.includes('/tesseract/')

  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    if (cacheFirst) {
      const cached = await cache.match(request, { ignoreVary: true })
      if (cached) return cached
    }
    try {
      const response = await fetch(request)
      if (response.status === 200) event.waitUntil(cache.put(request, response.clone()))
      return response
    } catch (error) {
      // Offline: usa la copia salvata.
      const cached = await cache.match(request, { ignoreVary: true }) ?? (request.mode === 'navigate' ? await cache.match('./') : undefined)
      if (cached) return cached
      throw error
    }
  })())
})
