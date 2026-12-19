// HTTPS-проксі живих даних для статичної версії двійника (GitHub Pages): Cloudflare Worker, безкоштовний план.
//
// * GET /vehicles — положення транспорту: фід міста (GTFS-RT, лише HTTP на IP-адресі, тож браузер не може
//   взяти його з HTTPS-сторінки) → компактний JSON з CORS. Кеш у пам'яті ізолята 8 с: скільки б не було
//   відвідувачів, до фіду міста — не частіше одного запиту на 8 с з кожного ізолята.
// * GET /alert — стан повітряної тривоги в Києві (alerts.in.ua, IoT-ендпойнт), якщо задано секрет
//   ALERTS_IN_UA_TOKEN; токен лишається на сервері, у браузер не потрапляє. Кеш 30 с (ліміт джерела ~10 запитів/хв).
// * GET /health — стан і налаштування (без секретів).
import { decodeFeed, kindOf } from './gtfsrt.js';

const VEHICLES_TTL_MS = 8_000;
const STALE_MAX_MS = 120_000;
const ALERT_TTL_MS = 30_000;
const FIELDS = ['id', 'route', 'kind', 'lon', 'lat', 'bearing', 'speed', 'ts', 'label'];

let vehiclesCache = null; // { at, promise } — спільний запит для одночасних звернень
let lastGood = null;      // { at, body } — віддаємо, якщо фід тимчасово не відповідає
let alertCache = null;

const round = (v, k) => (Number.isFinite(v) ? Math.round(v * k) / k : null);

function corsHeaders(env, request) {
  const origin = request.headers.get('Origin');
  const allowed = String(env.ALLOWED_ORIGINS ?? '*').split(',').map((s) => s.trim()).filter(Boolean);
  const h = { 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
  if (allowed.includes('*')) h['Access-Control-Allow-Origin'] = '*';
  else if (origin && allowed.includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}

function json(body, status, env, request, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders(env, request), ...extra },
  });
}

async function loadVehicles(env) {
  const r = await fetch(env.FEED_URL, { signal: AbortSignal.timeout(8_000), headers: { Accept: 'application/x-protobuf, */*' } });
  if (!r.ok) throw new Error(`фід міста: HTTP ${r.status}`);
  const feed = decodeFeed(new Uint8Array(await r.arrayBuffer()));
  if (!feed.vehicles.length) throw new Error('фід міста не містить положень транспорту');
  return {
    source: 'Портал даних Києва, vehiclePosition (GTFS-RT)',
    feed_timestamp: feed.timestamp,
    fetched_at: new Date().toISOString(),
    count: feed.vehicles.length,
    fields: FIELDS,
    vehicles: feed.vehicles.map((v) => [v.id ?? null, v.route ?? null, kindOf(v.route, v.id), round(v.lon, 1e5), round(v.lat, 1e5),
      round(v.bearing, 1), round(v.speed, 10), v.ts ?? null, v.label ?? null]),
  };
}

async function vehicles(env, request) {
  const now = Date.now();
  if (!vehiclesCache || now - vehiclesCache.at > VEHICLES_TTL_MS) {
    vehiclesCache = { at: now, promise: loadVehicles(env) };
  }
  try {
    const body = await vehiclesCache.promise;
    lastGood = { at: vehiclesCache.at, body };
    return json(body, 200, env, request, { 'Cache-Control': 'public, max-age=5' });
  } catch (e) {
    vehiclesCache = null; // наступний запит спробує знову
    if (lastGood && now - lastGood.at < STALE_MAX_MS) {
      return json({ ...lastGood.body, stale: true, error: String(e?.message ?? e) }, 200, env, request, { 'Cache-Control': 'no-store' });
    }
    return json({ error: String(e?.message ?? e) }, 502, env, request, { 'Cache-Control': 'no-store' });
  }
}

async function loadAlert(env) {
  const uid = env.ALERTS_UID || '31'; // 31 — м. Київ у довіднику alerts.in.ua
  const r = await fetch(`https://api.alerts.in.ua/v1/iot/active_air_raid_alerts/${encodeURIComponent(uid)}.json`, {
    headers: { Authorization: `Bearer ${env.ALERTS_IN_UA_TOKEN}` }, signal: AbortSignal.timeout(8_000),
  });
  if (!r.ok) throw new Error(`alerts.in.ua: HTTP ${r.status}`);
  const status = String(await r.json()); // "A" — тривога, "P" — у частині області, "N" — немає
  return { configured: true, region: 'м. Київ', uid, status, active: status === 'A', partial: status === 'P', source: 'alerts.in.ua',
    fetched_at: new Date().toISOString() };
}

async function alert(env, request) {
  // без токена — 200 з configured: false (сайт показує заглушку; 4xx/5xx засмічували б консоль браузера)
  if (!env.ALERTS_IN_UA_TOKEN) return json({ configured: false, error: 'ALERTS_IN_UA_TOKEN не налаштовано' }, 200, env, request);
  const now = Date.now();
  if (!alertCache || now - alertCache.at > ALERT_TTL_MS) alertCache = { at: now, promise: loadAlert(env) };
  try {
    return json(await alertCache.promise, 200, env, request, { 'Cache-Control': 'public, max-age=15' });
  } catch (e) {
    alertCache = null;
    return json({ error: String(e?.message ?? e) }, 502, env, request, { 'Cache-Control': 'no-store' });
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(env, request) });
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405, env, request);
    if (pathname === '/vehicles') return vehicles(env, request);
    if (pathname === '/alert') return alert(env, request);
    if (pathname === '/' || pathname === '/health') {
      return json({ ok: true, endpoints: ['/vehicles', '/alert'], feed: env.FEED_URL, alert_configured: !!env.ALERTS_IN_UA_TOKEN },
        200, env, request);
    }
    return json({ error: 'not found' }, 404, env, request);
  },
};

/** Для тестів: скинути кеш між сценаріями. */
export function _resetCache() { vehiclesCache = null; lastGood = null; alertCache = null; }
