// つながっているときは必ず最新版を使い、オフラインのときだけ保存した版を使う。
const CACHE = 'serifu-partner-2';
const ASSETS = ['./', './styles.css', './app.js', './parser.mjs', './check.mjs', './speech.mjs', './pdf-reader.mjs', './pdf-layout.mjs', './pdf-range.mjs', './pdf-store.mjs', './report.mjs', './transcript.mjs', './vendor/pdf.min.mjs', './vendor/pdf.worker.min.mjs', './manifest.webmanifest', './icon.svg'];
self.addEventListener('install', event => event.waitUntil(
  caches.open(CACHE).then(cache => cache.addAll(ASSETS.map(url => new Request(url, { cache: 'reload' })))).then(() => self.skipWaiting())
));
self.addEventListener('activate', event => event.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(event.request, { cache: 'no-cache' });
      if (response.ok) cache.put(event.request, response.clone());
      return response;
    } catch (error) {
      const cached = await cache.match(event.request, { ignoreSearch: true });
      if (cached) return cached;
      throw error;
    }
  })());
});
