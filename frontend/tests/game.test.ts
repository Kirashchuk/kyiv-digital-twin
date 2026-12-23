// Гра: геометрія, місто, що змінюється, і хід партії — на справжніх даних Києва, без браузера.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folk, capacityOf, Game, priceOf, takeOf, type Old, type Spec } from '../src/game/core.ts';
import { INCOME, MISSIONS, TOOLS, toolOf } from '../src/game/rules.ts';
import { area, centroid, footprint, inside, inset, LAYOUTS, layOut, overlaps } from '../src/game/shapes.ts';
import { World, type XY } from '../src/game/world.ts';
import { kyiv } from './kyiv.ts';
import { makeNet } from './net.ts';

const { city, src, at } = kyiv();
const world = new World(src);
const names = Object.keys(city.districts), districtNo = (n: string | null) => (n ? names.indexOf(n) + 1 : 0);
const mission = (id: string) => MISSIONS.find((m) => m.id === id)!;
const game = (id: string) => new Game(world, mission(id), districtNo(mission(id).district));
const near = (a: number, b: number, e: number, m = '') => assert.ok(Math.abs(a - b) <= e, `${m} ${a} проти ${b}`);
const square = (x: number, y: number, s: number): XY[] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const service = (tool: string, p: XY): Spec => ({ k: 'service', tool, ring: footprint(toolOf(tool), p, 0), at: p, floors: 1, clears: [], green: 0 });
const lived = () => { let o = 0; world.each((i) => { if (!o && world.people[i] > 200) o = i; }); return o; };
const oldAt = (oid: number): Old => ({ oid, p: [world.x[oid], world.y[oid]], area: 800, floors: 9, people: world.people[oid], serves: [] });

test('контури: площа, центр, відступ', () => {
  const s = square(100, 200, 50);
  assert.equal(area(s), 2500);
  assert.deepEqual(centroid(s), [125, 225]);
  assert.equal(Math.round(area(inset(s, 10)!)), 900);
  assert.equal(inset(s, 30), null);
  for (const t of TOOLS.filter((x) => x.size)) { const f = footprint(t, [1000, 1000], 0.7), c = centroid(f); near(c[0], 1000, 0.01); near(c[1], 1000, 0.01); }
});

test('квартал: усі будинки в ділянці й не перетинаються', () => {
  const plots: XY[][] = [square(0, 0, 90), square(0, 0, 260), [[0, 0], [180, 20], [210, 140], [60, 170]], [[0, 0], [200, 0], [200, 60], [80, 60], [80, 180], [0, 180]]];
  for (const p of plots) for (const l of LAYOUTS) {
    const b = layOut(p, l.id, l.floors[1]);
    assert.ok(b.length, `${l.id}: порожньо`);
    for (const r of b) for (const q of r) assert.ok(inside(q, p), `${l.id}: будинок вийшов за межі`);
    b.forEach((r, i) => b.slice(i + 1).forEach((q) => assert.ok(!overlaps(shrink(r), shrink(q)), `${l.id}: перетин`)));
    assert.ok(b.reduce((a, r) => a + Math.abs(area(r)), 0) < 0.62 * area(p), `${l.id}: забудовано забагато`);
  }
});
const shrink = (r: XY[]) => { const c = centroid(r); return r.map(([x, y]): XY => [c[0] + (x - c[0]) * 0.98, c[1] + (y - c[1]) * 0.98]); };

test('на старті показники гри — це показники двійника', () => {
  world.reset();
  const k = world.kpi(0);
  assert.equal(k.people, city.population);
  for (const s of city.services) near(k.within[s.id], s.within, 0.0006, s.id);
  for (const [i, n] of names.entries()) {
    const d = world.kpi(i + 1);
    for (const s of city.services) near(d.within[s.id], s.districts[n].within, 0.0006, `${n}, ${s.id}`);
  }
  assert.equal(k.places.school.have, k.places.school.need);
});

test('відкрити й закрити заклад — місто як було', () => {
  world.reset();
  const p = at(30.5, 50.5), before = world.dist.kindergarten.slice(), promised = world.gain('kindergarten', [p]).into, w0 = world.kpi(0);
  world.open('kindergarten', [p], 150);
  const w1 = world.kpi(0);
  assert.ok(promised > 500);
  near((w1.within.kindergarten - w0.within.kindergarten) * w0.people, promised, 2, 'обіцяне підказкою');
  assert.equal(w1.places.kindergarten.have - w0.places.kindergarten.have, 150);
  world.close('kindergarten', [p]);
  world.each((o) => assert.ok(Math.abs(world.dist.kindergarten[o] - before[o]) <= 1));     // 10 м — крок округлення
});

test('закриття наявної школи: шлях довшає, а місць меншає', () => {
  world.reset();
  const q = at(30.62, 50.45), p: XY = [...world.points.school].sort((a, b) => Math.hypot(a[0] - q[0], a[1] - q[1]) - Math.hypot(b[0] - q[0], b[1] - q[1]))[0], before = world.dist.school.slice();
  world.close('school', [p]);
  let worse = 0;
  world.each((o) => { assert.ok(world.dist.school[o] >= before[o]); if (world.dist.school[o] > before[o]) worse++; });
  assert.ok(worse > 0);
  assert.equal(world.extraPlaces.school[0].n, -world.typicalPlaces('school'));
});

test('стежка через перешкоду скорочує шлях, а нікому не довшає', () => {
  const net = makeNet([[0, 0], [1000, 0], [1000, 100], [0, 100]], [[0, 1], [1, 2], [2, 3]]);
  const { net: next, joined } = net.withLines([[[100, 0], [100, 100]]]);
  assert.ok(joined >= 2);
  const go = (n: typeof net, a: XY, b: XY) => { const s = n.snap(...a); n.explore(s, 5000); return n.between(s, n.snap(...b)); };
  assert.equal(Math.round(go(net, [100, 0], [100, 100])), 1900);
  assert.equal(Math.round(go(next, [100, 0], [100, 100])), 100);
  assert.equal(Math.round(go(next, [100, 0], [400, 0])), 300);                 // стара вулиця лишилася вулицею
  // хрест на перетині двох стежок і вулиці
  const both = next.withLines([[[50, 50], [150, 50]]]).net;
  assert.equal(Math.round(go(both, [150, 50], [100, 100])), 100);

  world.reset();
  const before = Object.fromEntries(Object.entries(world.dist).map(([k, v]) => [k, v.slice()]));
  assert.ok(world.connect([[at(30.59, 50.505), at(30.596, 50.509)]]) > 0);
  let better = 0;
  world.each((o) => { for (const k in before) { assert.ok(world.dist[k][o] <= before[k][o]); if (world.dist[k][o] < before[k][o]) better++; } });
  assert.ok(better > 0);
  world.reset();
  assert.equal(world.net, src.net);
});

test('новий будинок: відстані, як у сусіда; мешканці, місця й щільність зростають', () => {
  world.reset();
  const o = 100000, k0 = world.kpi(0), i = world.addHome(world.x[o] + 6, world.y[o], 9, 0);
  assert.equal(world.level[i] & 63, world.level[o] & 63);
  for (const s of city.services) near(world.dist[s.id][i], world.dist[s.id][o], 12, s.id);
  const d0 = world.densityAt(world.x[i], world.y[i]);
  world.settle(i, 1000);
  near(world.densityAt(world.x[i], world.y[i]) - d0, 40, 0.01);                 // 1000 людей на 25 га
  const k1 = world.kpi(0);
  assert.equal(k1.people - k0.people, 1000);
  assert.equal(k1.places.school.need - k0.places.school.need, 135);
  assert.equal(k1.places.school.have, k0.places.school.have);
});

test('хід гри: гроші, строки, заселення', () => {
  const g = game('gardens'), m0 = g.money, p: XY = at(30.5515, 50.4125);
  const a = g.begin(service('kindergarten', p));
  assert.equal(g.money, m0 - 284);
  assert.equal(a.done, false);
  for (let i = 0; i < 18; i++) g.tick();
  assert.equal(a.done, true);
  near(g.money, m0 - 284 + 18 * g.start.people * INCOME, 5);
  const home: Spec = { k: 'home', tool: 'house9', blocks: [{ ring: square(p[0] + 60, p[1], 30), floors: 9 }], clears: [], green: 0 };
  assert.equal(priceOf(home).cost, 0);
  const b = g.begin(home), people = g.now.people;
  for (let i = 0; i < 20 + 40; i++) g.tick();
  assert.equal(b.homes[0].now, capacityOf({ ring: square(p[0] + 60, p[1], 30), floors: 9 }));
  near(g.now.people - people, b.homes[0].cap, 0.5);
});

test('знесення: переселення дороге, довіра падає, а за малої довіри зносити не дають', () => {
  const g = game('factory');
  let o = 0;
  world.each((i) => { if (!o && (world.level[i] & 63) === g.district && world.people[i] > 300) o = i; });
  const s: Spec = { k: 'clear', clears: [oldAt(o)] }, t = g.trust;
  assert.ok(priceOf(s).cost > 250);
  g.begin(s);
  assert.ok(g.trust < t && g.gone.has(o) && world.people[o] === 0 && g.waiting > 300);
  g.trust = 10; g.money = 1000;
  assert.match(g.refusal({ k: 'raise', old: oldAt(o), floors: 12 })!, /не довіряє/);
});

test('послуга в наявній будівлі: дешевше за нову, а з житлового будинку їде лише перший поверх', () => {
  const g = game('free'), o = lived(), old = { ...oldAt(o), floors: 9 }, take = takeOf('clinic', old), s: Spec = { k: 'convert', tool: 'clinic', old, take };
  assert.ok(take > 0 && take <= Math.ceil(old.people / 9));
  assert.equal(takeOf('shelter', old), 0);
  assert.ok(priceOf({ ...s, take: 0 }).cost < toolOf('clinic').cost);
  g.begin(s);
  assert.equal(world.people[o], old.people - take);
  assert.equal(world.dist.clinic[o], 0);
  assert.ok(!g.gone.has(o));
});

test('аптека без людей поруч не відкриється', () => {
  assert.match(game('free').refusal(service('pharmacy', [50, 50]))!, /Бізнес/);
});

test('скасування й збереження відтворюють те саме місто', () => {
  const g = game('free'), p = at(30.5165, 50.4525), q0 = g.now;
  const kg = g.begin(service('kindergarten', p));
  g.begin({ k: 'path', line: [at(30.514, 50.451), at(30.519, 50.4535)], bridge: 0 });
  g.begin({ k: 'park', ring: square(p[0] - 400, p[1], 150), clears: [], green: 9000 });
  g.begin({ k: 'home', tool: 'quarter', blocks: layOut(square(p[0] + 200, p[1], 120), 'perimeter', 6).map((ring) => ({ ring, floors: 6 })), clears: [oldAt(100000)], green: 0 });
  assert.ok(g.now.people > q0.people && g.now.within.park > q0.within.park);
  for (let i = 0; i < 5; i++) g.tick();
  const saved = JSON.parse(JSON.stringify(g.save())), full = g.now;
  const again = game('free'); again.load(saved);
  near(again.now.quality, full.quality, 1e-6); assert.equal(again.now.people, full.people); assert.deepEqual(again.now.within, full.within);
  assert.equal(again.month, 5);
  again.cancel(again.projects[0].id);
  assert.ok(again.now.within.kindergarten < full.within.kindergarten);
  for (const x of [...again.projects]) again.cancel(x.id);
  assert.deepEqual(again.now, q0);
  assert.ok(kg.into > 0);
});

test('місії прохідні: бот ставить заклад там, де він потрібен найбільше', () => {
  for (const id of ['gardens', 'metro']) {
    const g = game(id), goal = g.mission.goals[0] as { svc: string }, t = toolOf(goal.svc);
    let homes: number[] = [];
    world.each((i) => { if ((world.level[i] & 63) === g.district && i % 11 === 0) homes.push(i); });
    while (g.won === null && g.month < g.mission.months!) {
      if (g.money >= t.cost && g.month + t.months < g.mission.months!) {
        const best = homes.map((i) => [world.gain(goal.svc, [[world.x[i] + 30, world.y[i]]], g.district).into, i]).sort((a, b) => b[0] - a[0])[0], p: XY = [world.x[best[1]] + 30, world.y[best[1]]];
        g.begin(service(t.id, p));
        homes = homes.filter((i) => Math.hypot(world.x[i] - p[0], world.y[i] - p[1]) > (t.id === 'metro' ? 900 : 350));
      } else g.tick();
    }
    assert.ok(g.won !== null && g.stars() >= 2, `${id}: ${JSON.stringify(g.goals())}`);
  }
});

test('числівники узгоджено з іменником', () => {
  assert.deepEqual([1, 2, 5, 11, 4231].map((v) => folk(v).replace(/\s/g, ' ')), ['1 мешканець', '2 мешканці', '5 мешканців', '11 мешканців', '4 231 мешканець']);
});
