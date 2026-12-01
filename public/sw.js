// Rularr service worker – only runs over HTTPS (a browser requirement).
// The shell is fetched network-first (so updates show up immediately), posters are cached.
const SHELL = 'rularr-shell-v12';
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
  // video, API and sign-in always go straight to the server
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

  // the shell: network first, cache if the server can't be reached
  e.respondWith(fetch(req).then(res => {
    if (res.ok) caches.open(SHELL).then(c => c.put(req.mode === 'navigate' ? '/' : req, res.clone()));
    return res;
  }).catch(() => caches.match(req.mode === 'navigate' ? '/' : req)));
});

async function trim(cache, max) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}
