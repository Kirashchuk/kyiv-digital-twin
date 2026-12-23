// Пішохідна мережа в браузері: шлях на простих прикладах і збіг із відстанями, які порахував backend/tools/walk.py.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { WalkNet } from '../src/walk-core.ts';
import { makeNet } from './net.ts';

const ACCESS = new URL('../public/access/', import.meta.url);
const kdt = (f: string) => { const b = gunzipSync(readFileSync(new URL(f, ACCESS))); return new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };

const walk = (net: WalkNet, a: [number, number], b: [number, number]) => { const s = net.snap(...a); net.explore(s, 5000); return net.between(s, net.snap(...b)); };

test('обхід перешкоди: поруч по прямій — далеко пішки', () => {
  // дві паралельні вулиці за 100 м одна від одної, з'єднані лише в кінці: між ними колія
  const net = makeNet([[0, 0], [1000, 0], [1000, 100], [0, 100]], [[0, 1], [1, 2], [2, 3]]);
  assert.equal(Math.round(walk(net, [100, 0], [100, 100])), 900 + 100 + 900);
  assert.equal(Math.round(walk(net, [100, 0], [400, 0])), 300);                 // на одному відрізку — уздовж нього
  assert.equal(Math.round(walk(net, [100, 10], [130, 0])), 32);                 // до 40 м — навпростець
});

test('до великої вулиці прив’язуємося, лише коли іншої поруч немає', () => {
  const net = makeNet([[0, 0], [500, 0], [500, 60], [0, 60]], [[0, 1, true], [1, 2], [2, 3]]);
  assert.equal(net.snap(200, 20).d, 40);
  assert.equal(net.snap(200, 5).d, 5);
});

test('лінія шляху починається й закінчується в точках, а її довжина — це відстань', () => {
  const net = makeNet([[0, 0], [1000, 0], [1000, 100], [0, 100]], [[0, 1], [1, 2], [2, 3]]);
  const s = net.snap(100, -10), p = net.snap(300, 130);
  net.explore(s, 5000);
  const line = net.path(s, p);
  assert.deepEqual([line[0], line.at(-1)], [[100, -10], [300, 130]]);
  const L = line.slice(1).reduce((a, q, i) => a + Math.hypot(q[0] - line[i][0], q[1] - line[i][1]), 0);
  assert.ok(Math.abs(L - net.between(s, p)) < 0.01);
});

test('відстані збігаються з файлами access/*.kdt', () => {
  const city = JSON.parse(readFileSync(new URL('city.json', ACCESS), 'utf-8'));
  const services = JSON.parse(readFileSync(new URL('services.json', ACCESS), 'utf-8'));
  const net = new WalkNet(kdt('walk.kdt')), base = kdt('base.kdt'), n: number = city.objectids;
  const u16 = new Uint16Array(base.buffer, 0, 3 * n);
  const KX = Math.cos((50.45 * Math.PI) / 180) * 111320, KY = 110540, [w, s, e, north] = city.bbox;
  assert.deepEqual([net.n, net.m], [city.walk.nodes, city.walk.edges]);
  for (const id of ['shelter', 'water', 'pharmacy']) {
    const d = kdt(`${id}.kdt`), pts = services[id];
    let a = 0, b = 0;
    const places = pts.x.map((v: number, i: number) => { a += v; b += pts.y[i]; return net.snap((a / 1e5 - w) * KX, (b / 1e5 - s) * KY); });
    let checked = 0, close = 0;
    for (let o = 7; o < n; o += 1009) {
      if (!u16[2 * n + o] || d[o] >= 250) continue;
      const from = net.snap((u16[o] / 65535) * (e - w) * KX, (u16[n + o] / 65535) * (north - s) * KY);
      net.explore(from, 2700);
      let best = Infinity;
      for (const p of places) if (Math.hypot(p.x - from.x, p.y - from.y) < 2600) best = Math.min(best, net.between(from, p));
      checked++;
      if (Math.abs(best - d[o] * 10) <= 10) close++;
    }
    assert.ok(checked > 50 && close / checked >= 0.97, `${id}: збіг ${close} із ${checked}`);
  }
});
