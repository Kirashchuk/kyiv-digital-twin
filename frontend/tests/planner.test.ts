// Обчислення планувальника: node --test (Node 22 сам прибирає типи).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { greedy, Reach, type Demand } from '../src/planner-core.ts';
import { makeGrid, makeNet } from './net.ts';

const demand = (rows: [number, number, number, number][]): Demand => ({
  n: rows.length, oid: Int32Array.from(rows.map((_, i) => i + 1)),
  x: Float64Array.from(rows.map((r) => r[0])), y: Float64Array.from(rows.map((r) => r[1])),
  w: Float64Array.from(rows.map((r) => r[2])), r: Float64Array.from(rows.map((r) => r[3])),
});

/** Одна пряма вулиця на 10 км: відстань пішки дорівнює прямій. */
const street = makeNet([[0, 0], [10000, 0]], [[0, 1]]);
const ready = async (net: ReturnType<typeof makeNet>, d: Demand) => { const r = new Reach(net, d); await r.prepare(); return r; };

/** Детермінований генератор: випадкове місто однакове в кожному запуску. */
const rng = (s: number) => () => ((s = (s * 16807) % 2147483647) / 2147483647);

test('норма своя для кожного будинку: висотка потребує об’єкта ближче', async () => {
  const r = await ready(street, demand([[0, 0, 100, 300], [10, 0, 7, 500]]));
  assert.deepEqual(r.from(400, 0), { gain: 7, covered: [1] });
  assert.equal(r.from(250, 0).gain, 107);
});

test('уже охоплених не рахуємо вдруге', async () => {
  const r = await ready(street, demand([[0, 0, 100, 300], [50, 0, 50, 300]]));
  assert.equal(r.from(0, 0, Uint8Array.from([1, 0])).gain, 50);
});

test('за колією — поза нормою, хоч по прямій поруч', async () => {
  const net = makeNet([[0, 0], [1000, 0], [1000, 100], [0, 100]], [[0, 1], [1, 2], [2, 3]]);
  const r = await ready(net, demand([[100, 0, 40, 300], [100, 100, 60, 300]]));
  assert.deepEqual(r.from(120, 0).covered, [0]);
});

test('перша точка йде туди, де людей більше; друга — в інше місце', async () => {
  const r = await ready(street, demand([[0, 0, 900, 300], [100, 0, 100, 300], [5000, 0, 400, 300], [9000, 0, 10, 300]]));
  assert.deepEqual((await greedy(r, 2))!.map((p) => p.gain), [1000, 400]);
});

test('заборонені місця (річка, ліс) не пропонуються', async () => {
  const s = await greedy(await ready(street, demand([[0, 0, 100, 300]])), 1, (x) => x > 100);
  assert.equal(s!.length, 1);
  assert.ok(s![0].x > 100);
});

test('внесок точок дорівнює охопленим мешканцям, і перша не гірша за повний перебір', async () => {
  const rnd = rng(42);
  const d = demand(Array.from({ length: 400 }, () => [rnd() * 6000, rnd() * 6000, Math.round(rnd() * 300), rnd() > 0.5 ? 300 : 500]));
  const r = await ready(makeGrid(41, 150), d);
  const s = (await greedy(r, 5))!;
  const seen = new Set(s.flatMap((p) => p.covered));
  assert.equal(seen.size, s.reduce((n, p) => n + p.covered.length, 0));      // без повторів
  assert.equal(s.reduce((n, p) => n + p.gain, 0), [...seen].reduce((n, i) => n + d.w[i], 0));
  let best = 0;
  for (let x = 0; x <= 6000; x += 100) for (let y = 0; y <= 6000; y += 100) best = Math.max(best, r.from(x, y).gain);
  assert.ok(s[0].gain >= best * 0.95, `${s[0].gain} проти ${best}`);
  assert.ok(s.every((p, i) => !i || p.gain <= s[i - 1].gain));
});

test('немає попиту — немає точок', async () => { assert.deepEqual(await greedy(await ready(street, demand([])), 5), []); });
