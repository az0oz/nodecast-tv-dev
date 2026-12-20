/*
 * Minimal service worker: makes the app installable and shows an offline page.
 * It never caches API responses or streams (auth, live data), so nothing goes stale.
 */
const OFFLINE_HTML = '<!doctype html><meta name="viewport" content="width=device-width"><title>Offline</title>'
    + '<body style="background:#0a0a0f;color:#f1f1f5;font-family:sans-serif;display:grid;place-items:center;height:100vh">'
    + '<div style="text-align:center"><h1>You are offline</h1><p>nodecast-tv needs a connection to your server.</p></div>';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
    if (event.request.mode !== 'navigate') return; // let the browser handle everything else
    event.respondWith(fetch(event.request).catch(() =>
        new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
