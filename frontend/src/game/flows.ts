// Пішохідні потоки: скільки людей щодня йде кожною вулицею, стежкою й двором до найближчих послуг. Люди йдуть від дому
// найкоротшим шляхом мережі; скільки разів на день і куди — припущення TRIPS. Транспорт і поїздки на роботу не враховано.
import { TRIPS } from './rules';
import type { World, XY } from './world';

export interface Street { a: XY; b: XY; n: number }
export interface Walker { path: XY[]; at: number[]; len: number; t0: number; svc: string }
export interface Flows { key: string; streets: Street[]; max: number; walkers: Walker[]; trips: number }

const RADIUS = 1300;           // довкола центру виду, м
const FAR = 1800;              // далі пішки по щоденні послуги не ходять — сідають у транспорт
const WALKERS = 420;

export function flowsAround(world: World, c: XY, key: string): Flows {
  const { net } = world, load = new Map<number, number>(), homes: { i: number; w: number }[] = [];
  let people = 0;
  world.near(c[0], c[1], RADIUS, (i) => { if (world.people[i] > 0) { homes.push({ i, w: world.people[i] }); people += world.people[i]; } });
  const walkers: Walker[] = [];
  let trips = 0, seed = 1;
  const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const all = Object.values(TRIPS).reduce((a, b) => a + b, 0);
  for (const [svc, share] of Object.entries(TRIPS)) {
    const pts = (world.points[svc] ?? []).filter((p) => Math.abs(p[0] - c[0]) < RADIUS + FAR && Math.abs(p[1] - c[1]) < RADIUS + FAR);
    if (!pts.length || !homes.length) continue;
    const order: number[] = [], add = new Map<number, number>();
    net.exploreAll(pts.map((p) => net.snap(p[0], p[1])), FAR, (v) => order.push(v));
    const end = (i: number) => {
      const p = world.placeOf(i), a = net.a[p.e], b = net.b[p.e], L = net.len[p.e];
      const da = net.at(a) + p.t * L, db = net.at(b) + (1 - p.t) * L;
      return Math.min(da, db) < FAR ? { p, v: da <= db ? a : b } : null;
    };
    for (const h of homes) {
      const e = end(h.i);
      if (!e) continue;
      add.set(e.v, (add.get(e.v) ?? 0) + h.w * share); trips += h.w * share;
    }
    // від найдальших вузлів до послуг: кожен передає свій потік далі тим відрізком, яким прийшов пошук
    for (let k = order.length - 1; k >= 0; k--) {
      const v = order[k], n = add.get(v);
      if (!n) continue;
      add.delete(v);                                     // вузол міг трапитися в черзі двічі
      const e = net.cameBy(v);
      if (e < 0) continue;
      load.set(e, (load.get(e) ?? 0) + n);
      const u = net.a[e] === v ? net.b[e] : net.a[e];
      add.set(u, (add.get(u) ?? 0) + n);
    }
    // окремі перехожі — вибірка мешканців, пропорційна потокам
    const want = Math.round((WALKERS * share) / all);
    for (let k = 0; k < want; k++) {
      let r = rnd() * people, h = homes[0];
      for (const q of homes) { r -= q.w; if (r <= 0) { h = q; break; } }
      const e = end(h.i);
      if (!e) continue;
      const path: XY[] = [[world.x[h.i], world.y[h.i]]];
      const { p } = e;
      path.push([net.x[net.a[p.e]] + p.t * (net.x[net.b[p.e]] - net.x[net.a[p.e]]), net.y[net.a[p.e]] + p.t * (net.y[net.b[p.e]] - net.y[net.a[p.e]])]);
      for (let v = e.v, guard = 0; guard < 600; guard++) { path.push([net.x[v], net.y[v]]); const f = net.cameBy(v); if (f < 0) break; v = net.a[f] === v ? net.b[f] : net.a[f]; }
      const at = [0];
      for (let i = 1; i < path.length; i++) at.push(at[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
      const len = at[at.length - 1];
      if (len > 40) walkers.push({ path, at, len, t0: rnd() * len * 2, svc });
    }
  }
  const streets = [...load].filter(([, n]) => n >= 25).sort((a, b) => b[1] - a[1]).slice(0, 2600)
    .map(([e, n]) => ({ a: [net.x[net.a[e]], net.y[net.a[e]]] as XY, b: [net.x[net.b[e]], net.y[net.b[e]]] as XY, n }));
  return { key, streets, max: streets[0]?.n ?? 1, walkers, trips };
}
/** Де зараз перехожий: іде туди й повертається. s — пройдено метрів від початку відліку. */
export function walkerAt(w: Walker, s: number): XY {
  let d = (s + w.t0) % (2 * w.len);
  if (d > w.len) d = 2 * w.len - d;
  let lo = 0, hi = w.at.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (w.at[m] <= d) lo = m; else hi = m; }
  const t = (d - w.at[lo]) / Math.max(1e-6, w.at[hi] - w.at[lo]);
  return [w.path[lo][0] + t * (w.path[hi][0] - w.path[lo][0]), w.path[lo][1] + t * (w.path[hi][1] - w.path[lo][1])];
}
