const CACHE_NAME = 'cuidavet-shell-v1.4.1';
const APP_SHELL = [
  '/',
  '/index.html',
  '/app.html',
  '/app.js',
  '/offline_sync.js',
  '/manifest.json',
  '/logo-icon.png',
  '/logo-full.png',
  '/logo.jpg',
  '/favicon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Las llamadas a la API siempre van directo a red (IndexedDB maneja el modo offline de datos)
  if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
    return;
  }

  // Navegación HTML y archivos estáticos: network-first con fallback inmediato a caché offline
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match('/app.html')))
  );
});
