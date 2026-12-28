// Черговість вкладень: бюджет, два правила, вага напрямів, стійкість і готовий файл access/invest.json.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { basements, investCsv, middle, queue, robustness, totals, usual, type Choice, type Invest, type World } from '../src/invest-core.ts';
import type { Population } from '../src/population-core.ts';

const read = (f: string) => JSON.parse(readFileSync(new URL(`../public/access/${f}`, import.meta.url), 'utf-8'));
const real: Invest = read('invest.json'), pop: Population = read('population.json'), city = read('city.json');
const sites = (gain: number[], district = gain.map(() => 1)) => ({ lon: gain.map(() => 30.5), lat: gain.map(() => 50.4), gain, district, oid: gain.map((_, i) => i + 1) });
const kind = (id: string, cost: number, gain: number[], more = {}) => ({ id, one: id, about: '', per: 'object' as const, cost: [cost, cost] as [number, number], sources: [], beyond: 1e6, sites: sites(gain), ...more });
const tiny: Invest = { ...real, districts: ['А', 'Б'], kinds: [kind('dear', 100, [1000, 500]), kind('cheap', 10, [300, 200, 50]), kind('place', 1, [40, 30], { per: 'person', capacity: 25 })] };
const flat: World = { price: [100, 10, 1], need: [1, 1, 1], tilt: [1, 1, 1] };
const ask = (c: Partial<Choice>): Choice => ({ budget: 200, district: 0, rule: 'people', weight: {}, ...c });
const ids = (c: Partial<Choice>, w = flat) => queue(tiny, w, ask(c)).map((x) => `${tiny.kinds[x.k].id}${x.i}`);

test('найбільше людей на гривню: від кращого до гіршого, що не вміщається, пропускається', () => {
  assert.deepEqual(ids({ budget: 1000 }), ['cheap0', 'cheap1', 'dear0', 'dear1', 'cheap2', 'place0', 'place1']);      // 30, 20, 10, 5, 5, 1, 1 на гривню; за рівності більше місце раніше
  assert.deepEqual(ids({ budget: 50 }), ['cheap0', 'cheap1', 'cheap2']);
  assert.deepEqual(ids({ budget: 5 }), []);
  const safe = queue(real, usual(real, pop), ask({ budget: 1e9, weight: { shelter: 5 } })).filter((x) => real.kinds[x.k].id === 'shelter');
  assert.equal(safe[0].i, 0, 'рівні за користю на гривню: спершу найбільше укриття');
  for (const rule of ['people', 'fair'] as const) for (const budget of [0, 60, 145, 333]) assert.ok(queue(tiny, flat, ask({ budget, rule })).reduce((a, x) => a + x.cost, 0) <= budget);
});

test('вага, потреба до 2034 року й район міняють чергу', () => {
  assert.equal(ids({ budget: 1000, weight: { place: 100 } })[0], 'place0');
  assert.ok(!ids({ budget: 1000, weight: { cheap: 0 } }).some((x) => x.startsWith('cheap')));
  assert.equal(ids({ budget: 1000 }, { ...flat, need: [4, 1, 1] })[0], 'dear0');
  const two: Invest = { ...tiny, kinds: [kind('a', 10, [300, 200], { sites: sites([300, 200], [1, 2]) })] };
  assert.deepEqual(queue(two, { price: [10], need: [1], tilt: [1] }, ask({ district: 2 })).map((x) => x.i), [1]);
});

test('порівну: гроші отримує напрям, який поки має найменше', () => {
  const got = queue(tiny, flat, ask({ budget: 130, rule: 'fair' }));
  assert.deepEqual(got.map((x) => `${tiny.kinds[x.k].id}${x.i}`), ['cheap0', 'dear0', 'cheap1', 'cheap2']);       // на місця в укритті вже не лишається
  assert.deepEqual(totals(tiny, got).map((r) => [r.count, r.cost, r.gain]), [[1, 100, 1000], [3, 30, 550], [0, 0, 0]]);
});

test('середня ціна й підвали', () => {
  assert.equal(middle([10, 1000]), 100);
  assert.equal(basements(tiny.kinds[2], 40), 2);
  assert.equal(basements(tiny.kinds[0], 40), 0);
});

test('стійкість: повторювана, від 0 до 1, без розкиду дорівнює самій черзі', () => {
  const c = ask({ budget: 5e8 }), a = robustness(real, pop, c, 30), b = robustness(real, pop, c, 30), q = queue(real, usual(real, pop), c);
  assert.ok(q.every((x) => a(x) === b(x) && a(x) >= 0 && a(x) <= 1));
  assert.ok(q.some((x) => a(x) === 1) && q.some((x) => a(x) < 1));
});

test('готовий файл: місця в межах міста, користь спадає й не більша за потребу, у кожної ціни є джерело', () => {
  assert.deepEqual(real.districts, Object.keys(city.districts));
  assert.equal(real.kinds.length, 9);
  const [w, s, e, n] = city.bbox;
  for (const k of real.kinds) {
    const x = k.sites, m = x.gain.length;
    assert.ok(m > 0 && m <= real.max_sites, k.id);
    for (const v of [x.lon, x.lat, x.district, x.oid, ...(k.land ? [x.land!] : [])]) assert.equal(v.length, m, k.id);
    assert.ok(x.lon.every((v) => v > w && v < e) && x.lat.every((v) => v > s && v < n), k.id);
    assert.ok(x.district.every((v) => v >= 1 && v <= 10), k.id);
    assert.ok(x.gain.at(-1)! >= real.min_gain && x.gain.reduce((a, b) => a + b, 0) <= k.beyond, k.id);
    assert.ok(x.gain.every((v, i) => !i || v <= x.gain[i - 1]), `${k.id}: користь спадає`);
    assert.ok(k.cost[0] > 0 && k.cost[0] < k.cost[1] && k.sources.length && k.sources.every(([t, u]) => t && u.startsWith('https://')), k.id);
    assert.equal(k.beyond, city.services.find((v: any) => v.id === k.id).beyond_residents, `${k.id}: перерахувати tools/build_invest.ts`);
  }
});

test('таблиця: рядок на місце, 10 стовпців', () => {
  const q = queue(real, usual(real, pop), ask({ budget: 1e8 })), rows = investCsv(real, q, () => 1, (id) => id).split('\r\n');
  assert.equal(rows.length, q.length + 1);
  assert.ok(rows.every((r) => r.split(';').length === 10));
});
