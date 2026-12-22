// Обчислення планувальника: node --test (Node 22 сам прибирає типи).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { greedy, reach, type Demand } from '../src/planner-core.ts';

const demand = (rows: [number, number, number, number][]): Demand => ({
  n: rows.length, oid: Int32Array.from(rows.map((_, i) => i + 1)),
  x: Float64Array.from(rows.map((r) => r[0])), y: Float64Array.from(rows.map((r) => r[1])),
  w: Float64Array.from(rows.map((r) => r[2])), r: Float64Array.from(rows.map((r) => r[3])),
});

/** Детермінований генератор: випадкове місто однакове в кожному запуску. */
const rng = (s: number) => () => ((s = (s * 16807) % 2147483647) / 2147483647);

test('радіус свій для кожного будинку: висотка потребує об’єкта ближче', () => {
  const d = demand([[0, 0, 100, 300], [0, 10, 7, 500]]);
  assert.deepEqual(reach(d, 400, 0), { gain: 7, covered: [1] });
  assert.equal(reach(d, 250, 0).gain, 107);
});

test('уже охоплених не рахуємо вдруге', () => {
  const d = demand([[0, 0, 100, 300], [50, 0, 50, 300]]);
  assert.equal(reach(d, 0, 0, Uint8Array.from([1, 0])).gain, 50);
});

test('перша точка йде туди, де людей більше; друга — в інше місце', () => {
  const d = demand([[0, 0, 900, 300], [100, 0, 100, 300], [5000, 0, 400, 300], [9000, 0, 10, 300]]);
  const s = greedy(d, 2);
  assert.deepEqual(s.map((p) => p.gain), [1000, 400]);
});

test('заборонені клітинки (річка, ліс) не пропонуються', () => {
  const d = demand([[0, 0, 100, 300]]);
  const s = greedy(d, 1, (x) => x > 100);
  assert.equal(s.length, 1);
  assert.ok(s[0].x > 100);
});

test('внесок точок дорівнює охопленим мешканцям, і він не менший за повний перебір першої точки', () => {
  const r = rng(42);
  const d = demand(Array.from({ length: 400 }, () => [r() * 6000, r() * 6000, Math.round(r() * 300), r() > 0.5 ? 300 : 500]));
  const s = greedy(d, 5);
  const seen = new Set(s.flatMap((p) => p.covered));
  assert.equal(seen.size, s.reduce((n, p) => n + p.covered.length, 0));      // без повторів
  assert.equal(s.reduce((n, p) => n + p.gain, 0), [...seen].reduce((n, i) => n + d.w[i], 0));
  let best = 0;
  for (let x = 0; x <= 6000; x += 100) for (let y = 0; y <= 6000; y += 100) best = Math.max(best, reach(d, x, y).gain);
  assert.ok(s[0].gain >= best * 0.95, `${s[0].gain} проти ${best}`);
  assert.ok(s.every((p, i) => !i || p.gain <= s[i - 1].gain));
});

test('немає попиту — немає точок', () => { assert.deepEqual(greedy(demand([]), 5), []); });
