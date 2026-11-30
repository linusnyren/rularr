// Rularr service worker – kör bara över HTTPS (krav från webbläsarna).
// Skalet hämtas nätverk-först (så uppdateringar syns direkt), affischer cachas.
const SHELL = 'rularr-shell-v5';
const IMAGES = 'mh-img-v1';
const SHELL_FILES = ['/', '/style.css', '/i18n.js', '/i18n-en.js', '/app.js', '/details.js', '/admin.js', '/icon.svg', '/icon-192.png', '/apple-touch-icon.png', '/manifest.webmanifest'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => ![SHELL, IMAGES].includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // video, API och inloggning går alltid direkt till servern
  if (/^\/(api|jf\/videos|jf\/Videos|jf\/Sessions)/.test(url.pathname) || req.headers.has('range')) return;

  if (/^\/jf\/Items\/[^/]+\/Images\//.test(url.pathname)) {
    e.respondWith(caches.open(IMAGES).then(async c => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) {
        c.put(req, res.clone());
        trim(c, 600);
      }
      return res;
    }));
    return;
  }
  if (url.pathname.startsWith('/jf/')) return;

  // skalet: nätverk först, cache om servern inte nås
  e.respondWith(fetch(req).then(res => {
    if (res.ok) caches.open(SHELL).then(c => c.put(req.mode === 'navigate' ? '/' : req, res.clone()));
    return res;
  }).catch(() => caches.match(req.mode === 'navigate' ? '/' : req)));
});

async function trim(cache, max) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}
