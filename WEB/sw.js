/* Arsegramm service worker (v8.0.0). Scope: ./ (repository subfolder safe). */
const CACHE = 'fungram-pwa-v8.0.0';
const PRECACHE = [
  "./",
  "./index.html",
  "./app.css",
  "./monogram-inspired.css",
  "./app.js",
  "./app/config.js",
  "./manifest.json",
  "./favicon.ico",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./storage/icons/app-icon.svg",
  "./storage/icons/apple-touch-icon.png",
  "./storage/icons/arsegramm-192.png",
  "./storage/icons/arsegramm-256.png",
  "./storage/icons/arsegramm-48.png",
  "./storage/icons/arsegramm-512.png",
  "./storage/icons/arsegramm-72.png",
  "./storage/icons/arsegramm-96.png",
  "./storage/icons/arsegramm-app.svg",
  "./storage/icons/arsegramm-logo.png",
  "./storage/icons/fungram-logo.svg",
  "./storage/icons/arsegramm.ico",
  "./storage/icons/arsegramm.svg",
  "./storage/icons/default-avatar.svg",
  "./storage/icons/favicon-32.png"
];
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return; // backend API/WS calls go straight to the network
  if (!url.pathname.startsWith(new URL(self.registration.scope).pathname)) return; // only our Pages subfolder
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); return res; }).catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html'))));
    return;
  }
  if (url.pathname.endsWith('/app/config.js') || url.pathname.endsWith('/sw.js')) {
    event.respondWith(fetch(req).catch(() => caches.match(req)));
    return;
  }
  event.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => { if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res; })));
});
