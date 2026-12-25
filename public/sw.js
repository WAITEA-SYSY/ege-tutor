// Минимальный service worker: кэшируем оболочку, чтобы приложение
// открывалось с домашнего экрана телефона даже при плохой сети.
// API (/api/*) НИКОГДА не кэшируем — там живые ответы моделей.

const CACHE = 'ege-tutor-v17';
const SHELL = [
  '/',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/vendor/katex/dist/katex.min.css',
  '/vendor/katex/dist/katex.min.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/')) return;   // живые данные — только сеть

  // HTML — сеть в приоритете, кэш как запасной вариант
  if (e.request.mode === 'navigate' || url.pathname === '/') {
    e.respondWith(
      fetch(e.request)
        .then((r) => {
          const copy = r.clone();
          caches.open(CACHE).then((c) => c.put('/', copy)).catch(() => {});
          return r;
        })
        .catch(() => caches.match('/'))
    );
    return;
  }

  // статика — кэш в приоритете
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => {
      if (r.ok && (url.pathname.startsWith('/vendor/') || /\.(css|js|png|svg|woff2?)$/.test(url.pathname))) {
        const copy = r.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
      }
      return r;
    }).catch(() => hit))
  );
});
