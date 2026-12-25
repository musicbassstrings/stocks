// Service worker: lets the game open from the home screen and updates itself.
// Bump CACHE when this file changes.
const CACHE = 'sg-v3';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'stocks.js', 'config.js', 'fundamentals.json', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(FILES.map(f => fetch(f, { cache: 'no-cache' }).then(r => r.ok && c.put(f, r)).catch(() => { })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  // Only remove this app's old caches: the Flashcards app shares this web address and its caches start with "ff-".
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('sg-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Our own files: network first (skipping the browser cache), falling back to the saved copy offline.
// Everything else (the game server, TradingView) goes straight to the network.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Page loads can't be copied with new options, so fetch them by URL.
  const fresh = e.request.mode === 'navigate'
    ? fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' })
    : fetch(e.request, { cache: 'no-cache' });
  e.respondWith(
    fresh.then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html')))
  );
});
