/* الصفحة بتفتح من غير نت بعد أول مرة. طلبات الشيت (POST) ما بتعدّي هنا. */
const V = 'gate-v3';
const SHELL = ['./', 'index.html', 'app.js', 'gate.css', 'dash.html', 'dash.js'];
const JSQR = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(V);
    await c.addAll(SHELL);
    try { await c.add(new Request(JSQR, { mode: 'cors', credentials: 'omit' })); } catch (x) { }   // قارئ الـQR للآيفون
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== V) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (req.url === JSQR) {
    e.respondWith(caches.match(req).then(r => r || fetch(req).then(res => { const cp = res.clone(); caches.open(V).then(c => c.put(req, cp)); return res; })));
    return;
  }
  if (url.origin !== self.location.origin) return;
  // الشبكة أولاً (عشان التحديثات)، ولو النت بطيء أو مقطوع: النسخة المحفوظة
  e.respondWith((async () => {
    const cached = await caches.match(req, { ignoreSearch: true });
    try {
      const net = fetch(req).then(res => { if (res.ok) { const cp = res.clone(); caches.open(V).then(c => c.put(req, cp)); } return res; });
      if (!cached) return await net;
      return await Promise.race([net, new Promise((_, bad) => setTimeout(() => bad(new Error('slow')), 2500))]);
    } catch (x) {
      return cached || Response.error();
    }
  })());
});
