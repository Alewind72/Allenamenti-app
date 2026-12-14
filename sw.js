/* Service worker: rende l'app disponibile offline.
 * Le chiamate all'API di intervals.icu non vengono mai messe in cache. */
const CACHE = 'allenamenti-v5';
const ASSETS = [
  './',
  './index.html',
  './css/style.css',
  './js/api.js',
  './js/charts.js',
  './js/workout.js',
  './js/plan.js',
  './js/plan-ui.js',
  './js/confronto.js',
  './js/app.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return; // API: sempre rete

  // Rete prima (per ricevere gli aggiornamenti), cache se offline.
  event.respondWith(
    // no-cache: chiede sempre a GitHub se il file è cambiato, così dopo un aggiornamento
    // non restano in memoria file vecchi mescolati a quelli nuovi
    (req.mode === 'navigate' ? fetch(req.url, { cache: 'no-cache' }) : fetch(req, { cache: 'no-cache' }))
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('./index.html')))
  );
});
