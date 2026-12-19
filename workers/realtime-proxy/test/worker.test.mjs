// cd workers/realtime-proxy && npm test — розбір GTFS-RT і відповіді Worker без мережі (fetch підмінено).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { decodeFeed } from '../src/gtfsrt.js';
import worker, { _resetCache } from '../src/index.js';

const fixture = readFileSync(new URL('./fixture.pb', import.meta.url));
const env = {
  FEED_URL: 'http://193.23.225.214:732/api/realtime',
  ALLOWED_ORIGINS: 'https://kirashchuk.github.io,http://localhost:5173',
};
const req = (path, origin = 'https://kirashchuk.github.io') => new Request(`https://kdt-realtime.example.workers.dev${path}`, { headers: { Origin: origin } });

test('decodeFeed: положення, маршрути, підписи; сутність без координат пропущено', () => {
  const f = decodeFeed(new Uint8Array(fixture));
  assert.equal(f.timestamp, 1797660000);
  assert.equal(f.vehicles.length, 3);
  const [a, b, c] = f.vehicles;
  assert.equal(a.route, '1003'); assert.equal(a.id, '11000'); assert.equal(a.label, '5506');
  assert.ok(Math.abs(a.lat - 50.4501) < 1e-5 && Math.abs(a.lon - 30.5234) < 1e-5);
  assert.equal(a.bearing, 90); assert.ok(Math.abs(a.speed - 8.5) < 1e-6); assert.equal(a.ts, 1797659990);
  assert.equal(b.route, '2016'); assert.ok(Math.abs(b.bearing - 271.5) < 1e-4);
  assert.equal(c.bearing, undefined); assert.equal(c.label, undefined);
});

test('/vehicles: компактний JSON з CORS для дозволеного сайту, кеш між запитами', async () => {
  _resetCache();
  let calls = 0;
  globalThis.fetch = async (url) => { calls++; assert.equal(url, env.FEED_URL); return new Response(fixture); };
  const r = await worker.fetch(req('/vehicles'), env);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), 'https://kirashchuk.github.io');
  const j = await r.json();
  assert.equal(j.count, 3);
  assert.deepEqual(j.fields, ['id', 'route', 'kind', 'lon', 'lat', 'bearing', 'speed', 'ts', 'label']);
  assert.deepEqual(j.vehicles.map((v) => v[2]), ['tram', 'trolleybus', 'bus']);
  assert.deepEqual(j.vehicles[0].slice(3, 5), [30.5234, 50.4501]);
  await worker.fetch(req('/vehicles'), env);
  assert.equal(calls, 1, 'другий запит у межах 8 с — з кешу');
  const other = await worker.fetch(req('/vehicles', 'https://evil.example'), env);
  assert.equal(other.headers.get('Access-Control-Allow-Origin'), null);
});

test('/vehicles: збій фіду — останні дані з позначкою stale, без них — 502', async () => {
  _resetCache();
  globalThis.fetch = async () => new Response('down', { status: 503 });
  assert.equal((await worker.fetch(req('/vehicles'), env)).status, 502);
  _resetCache();
  globalThis.fetch = async () => new Response(fixture);
  await worker.fetch(req('/vehicles'), env);
  const realNow = Date.now;
  Date.now = () => realNow() + 10_000; // кеш застарів
  globalThis.fetch = async () => { throw new Error('timeout'); };
  const r = await worker.fetch(req('/vehicles'), env);
  Date.now = realNow;
  const j = await r.json();
  assert.equal(r.status, 200); assert.equal(j.stale, true); assert.equal(j.count, 3);
});

test('/alert: без токена configured: false, з токеном — статус Києва, токен у заголовку', async () => {
  _resetCache();
  const none = await worker.fetch(req('/alert'), env);
  assert.equal(none.status, 200); assert.equal((await none.json()).configured, false);
  let auth = null;
  globalThis.fetch = async (url, init) => { auth = init.headers.Authorization; assert.match(url, /active_air_raid_alerts\/31\.json$/); return Response.json('A'); };
  const r = await worker.fetch(req('/alert'), { ...env, ALERTS_IN_UA_TOKEN: 'secret' });
  const j = await r.json();
  assert.equal(auth, 'Bearer secret');
  assert.deepEqual([j.status, j.active, j.region], ['A', true, 'м. Київ']);
  assert.ok(!JSON.stringify(j).includes('secret'));
});
