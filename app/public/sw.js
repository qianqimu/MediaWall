/* MediaWall 离线缓存 Service Worker：缓存静态资源与已播放媒体，断网时续播 */
const CACHE = 'mw-media-v1';
self.addEventListener('install', e => { self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('mw-media-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (req.headers.has('range')) return; // Range 视频请求直连网络，避免破坏 206 拖动
  const url = new URL(req.url);
  // 只缓存同源的静态资源与上传媒体，不缓存 API 与 SSE
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;
  const isMedia = url.pathname.startsWith('/uploads/') || url.pathname.startsWith('/assets/') || url.pathname.startsWith('/public/');
  if (!isMedia) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(req);
    if (hit) return hit;
    try {
      const r = await fetch(req);
      if (r && r.ok && r.status === 200) c.put(req, r.clone()).catch(() => {});
      return r;
    } catch (err) { return hit || new Response('', { status: 503 }); }
  })());
});
