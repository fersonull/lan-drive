// Service worker modeled on libreprint: zero precache failure risk, never serves stale UI,
// makes the app installable as a PWA, and renders a clean offline screen when unreachable.

const OFFLINE_HTML = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>LAN Drive — Offline</title>
<style>
  body { margin: 0; box-sizing: border-box; min-height: 100vh; display: grid; place-content: center; gap: 12px; padding: 24px; text-align: center; font: 15px 'Instrument Sans', system-ui, sans-serif; }
  h1 { margin: 0; font-size: 20px; }
  p { margin: 0; opacity: 0.7; }
  button { justify-self: center; min-height: 44px; padding: 0 24px; border: 0; border-radius: 999px; font: inherit; font-weight: 600; background: CanvasText; color: Canvas; cursor: pointer; }
</style>
<h1>No internet connection</h1>
<p>Check your Wi-Fi or mobile data, then try again.</p>
<button onclick="location.reload()">Reload</button>
</html>`;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(
    fetch(event.request).catch(
      () =>
        new Response(OFFLINE_HTML, {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
    ),
  );
});
