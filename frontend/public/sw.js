// Service Worker цифрового двійника: повторні відкриття без повторного завантаження.
//
// * *.pmtiles (будівлі, вулиці) — запити діапазонів (Range) кешуються окремо за діапазоном. PMTiles у Chrome на
//   Windows навмисно вимикає HTTP-кеш браузера (cache: 'no-store'), тож без цього кешу тайли щоразу
//   вантажилися б заново. Кеш скидається, коли змінюється знімок будівель чи вулиць (параметр t).
// * збірка застосунку (/assets/*, з хешем у назві), дані доступності (access/*), колір землі, зелень і колонки
//   *.kdt — спершу кеш: вони змінюються лише разом зі збіркою, а кеш застосунку має її номер;
// * сторінка — спершу мережа (до 3 с), тож нова версія сайту видна з першого відкриття; без мережі — з кешу;
// * каталог і знімки (static-data, snapshots — маршрути й точкові шари, meta.json, вигляд і рельєф
//   будівель tiles/buildings/*.bin|json) — кеш одразу, оновлення у фоні.
// Зовнішні джерела (ГІС Києва, Open-Meteo, підкладка) не кешуються — вони живі.
const params = new URL(self.location.href).searchParams;
const APP = `kdt-app-${params.get('v') || 'dev'}`;
const TILES = `kdt-tiles-${params.get('t') || 'dev'}`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== APP && key !== TILES) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('.pmtiles')) { event.respondWith(rangeCached(req)); return; }
  if (url.pathname.includes('/assets/') || url.pathname.includes('/access/') || /\/tiles\/(green|ground)\//.test(url.pathname) || url.pathname.endsWith('.kdt')) { event.respondWith(cacheFirst(req)); return; }
  if (url.pathname.includes('/static-data/') || url.pathname.includes('/snapshots/') || url.pathname.endsWith('meta.json')
      || (url.pathname.includes('/tiles/buildings/') && /\.(bin|json)$/.test(url.pathname))) {
    event.respondWith(staleWhileRevalidate(req, event));
    return;
  }
  if (req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html')) event.respondWith(pageFresh(req, event));
});

async function rangeCached(req) {
  const range = req.headers.get('range');
  if (!range) return fetch(req);
  const cache = await caches.open(TILES);
  const key = `${req.url.split('?')[0]}?range=${encodeURIComponent(range)}`;
  const hit = await cache.match(key);
  if (hit) return new Response(await hit.arrayBuffer(), { status: 206, headers: hit.headers });
  // signal сторінки: тайл, що вийшов з виду під час руху карти, скасовується і в мережі, а не лише на сторінці
  const resp = await fetch(req.url, { headers: { range }, cache: 'no-store', signal: req.signal });
  if (resp.status === 206) {
    const body = await resp.clone().arrayBuffer();
    const headers = new Headers({ 'content-length': String(body.byteLength) });
    for (const h of ['content-range', 'content-type', 'etag', 'last-modified']) {
      const v = resp.headers.get(h);
      if (v) headers.set(h, v);
    }
    await cache.put(key, new Response(body, { status: 200, headers }));
  }
  return resp;
}

async function cacheFirst(req) {
  const cache = await caches.open(APP);
  const hit = await cache.match(req);
  if (hit) return hit;
  const resp = await fetch(req);
  if (resp.ok) await cache.put(req, resp.clone());
  return resp;
}

/** Сторінка: свіжа, якщо мережа відповіла за 3 с, інакше з кешу (а свіжа збережеться на наступний раз). */
async function pageFresh(req, event) {
  const cache = await caches.open(APP), key = req.url.split(/[?#]/)[0];
  const update = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(async (resp) => {
    if (resp.ok) await cache.put(key, resp.clone());
    return resp;
  });
  event.waitUntil(update.catch(() => {}));
  const late = new Promise((done) => { setTimeout(done, 3000); });
  const resp = await Promise.race([update.catch(() => null), late]);
  return resp ?? (await cache.match(key)) ?? update;
}

async function staleWhileRevalidate(req, event) {
  const cache = await caches.open(APP);
  const hit = await cache.match(req);
  const update = fetch(req).then(async (resp) => {
    if (resp.ok) await cache.put(req, resp.clone());
    return resp;
  }).catch(() => hit);
  if (hit) { event.waitUntil(update); return hit; }
  return update;
}
