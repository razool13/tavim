// Service worker: makes the app installable and usable offline.
// Bump VERSION whenever app files change so phones pick up the update.
const VERSION = 'v5';
const APP_CACHE = 'notes-app-' + VERSION;
const RUNTIME_CACHE = 'notes-runtime';          // instrument sounds for playback
const APP_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './lib/abcjs-basic-min.js',
  './song.js',
  './lib/abcjs-audio.css',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP_CACHE).then(c => c.addAll(APP_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('notes-app-') && k !== APP_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // App page: network first (to get updates), fall back to cache when offline.
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).then(res => {
        const copy = res.clone();
        caches.open(APP_CACHE).then(c => c.put('./index.html', copy));
        return res;
      }).catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Own files: cache first. The neural model (lib/nn, ~3 MB) is only needed in
  // full-song mode, so it is cached on first use rather than at install.
  if (url.origin === self.location.origin) {
    e.respondWith(caches.match(req, {ignoreSearch: true}).then(hit => hit || fetch(req).then(res => {
      if (res.ok && url.pathname.includes('/lib/nn/')) { const copy = res.clone(); caches.open(APP_CACHE).then(c => c.put(req, copy)); }
      return res;
    })));
    return;
  }

  // Instrument sound samples used by the player: cache after first use.
  if (url.hostname === 'paulrosen.github.io') {
    e.respondWith(
      caches.open(RUNTIME_CACHE).then(c => c.match(req).then(hit => hit || fetch(req).then(res => {
        if (res.ok) c.put(req, res.clone());
        return res;
      })))
    );
  }
});
