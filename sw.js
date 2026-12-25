// Garde l'application sur le téléphone : elle s'ouvre même sans réseau (traces gardées consultables).
const V = 'boucle-a9dfacbf8c', F = ['./', 'app.css', 'app.js', 'engine.js', 'gravel.brf', 'trail.brf', 'maplibre-gl.js', 'maplibre-gl.css', 'archivo-latin-wght-normal.woff2', 'barlow-condensed-latin-600-normal.woff2', 'manifest.webmanifest', 'icone-180.png', 'icone-192.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(F.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('boucle-') && x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(V).then(async c => (await c.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true })) || fetch(e.request)));
});
