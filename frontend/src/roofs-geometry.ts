// Геометрія дахів для 3D-будівель (без залежностей; виконується у веб-воркері, roofs-worker.ts).
//
// Усі розрахунки — у локальних метрах будівлі (x — схід, y — північ). Два способи:
//  1. «Прямий скелет» (straight skeleton) — вальмовий дах над будь-яким контуром, і з внутрішніми дворами: усі схили
//     однакової крутизни, коник і ребра там, де зустрічаються фронти, що рухаються від стін усередину.
//     Тут він рахується симуляцією фронту: вершини рухаються з такою швидкістю, щоб кожна стіна відступала на 1 м
//     за 1 м «часу»; між подіями (ребро стягнулось у точку; увігнута вершина вдарилася в протилежну стіну) кожна стіна
//     замітає плаский чотирикутник свого схилу з висотою z = час × tg(нахилу).
//  2. Дахи над орієнтованим мінімальним прямокутником сліду (двоскатні, напіввальмові, мансардні, ламані,
//     односхилі, склепінчасті, пірамідальні) — мінімум кількох площин; область кожної площини обрізається
//     контуром будівлі, а там, де дах над стіною вищий за карниз (фронтони, обрізані краї), додаються вертикальні стінки.
// Куполи й «цибулини» — окремі тіла обертання над колом тієї ж площі, що й слід.

export type Pt = [number, number];

/** Коди форм дахів (синхронно з backend/tools/build_appearance.py → ROOF_SHAPES). */
export const ROOF_SHAPES = ['flat', 'gabled', 'hipped', 'pyramidal', 'dome', 'onion', 'skillion', 'mansard', 'round',
  'half_hipped', 'gambrel', 'saltbox'] as const;
export const SHAPE: Record<string, number> = Object.fromEntries(ROOF_SHAPES.map((s, i) => [s, i]));

/** Результат для однієї будівлі: вершини граней (z — над карнизом), нормалі, ознака стіни (фронтон), трикутники. */
export interface RoofMesh {
  pos: number[];     // x, y, z (м)
  nrm: number[];     // nx, ny, nz
  wall: number[];    // 1 — вертикальна стінка (колір фасаду), 0 — схил (колір даху)
  idx: number[];     // трикутники: по три індекси вершин (вершини спільні в межах грані)
  height: number;    // висота коника над карнизом, м
}

const EPS = 1e-7;
const SKEL_MAX_SPEED = 1e5;  // вершина гострого клина рухається швидко, але скінченно

// ------------------------------------------------------------------ дрібна геометрія
export function signedArea(r: Pt[]): number {
  let s = 0;
  for (let i = 0, n = r.length; i < n; i++) { const a = r[i], b = r[(i + 1) % n]; s += a[0] * b[1] - b[0] * a[1]; }
  return s / 2;
}

/** Прибирає повтори, майже колінеарні вершини (< ~3°) і «шпильки»; кільце без замикальної точки. */
export function cleanRing(ring: Pt[], minEdge = 0.25): Pt[] {
  let r = ring.slice();
  if (r.length > 1 && Math.hypot(r[0][0] - r[r.length - 1][0], r[0][1] - r[r.length - 1][1]) < 1e-9) r.pop();
  for (let pass = 0; pass < 4; pass++) {
    const out: Pt[] = [];
    for (const p of r) if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) >= minEdge) out.push(p);
    while (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < minEdge) out.pop();
    r = out;
    if (r.length < 3) return r;
    let changed = false;
    const keep: Pt[] = [];
    for (let i = 0, n = r.length; i < n; i++) {
      const a = keep.length ? keep[keep.length - 1] : r[(i + n - 1) % n], b = r[i], c = r[(i + 1) % n];
      const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
      const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
      if (lu < EPS || lv < EPS) { changed = true; continue; }
      const sin = (ux * vy - uy * vx) / (lu * lv), cos = (ux * vx + uy * vy) / (lu * lv);
      if (Math.abs(sin) < 0.05 && cos > 0) { changed = true; continue; }   // майже пряма лінія
      if (cos < -0.995) { changed = true; continue; }                     // шпилька
      keep.push(b);
    }
    r = keep;
    if (!changed || r.length < 3) break;
  }
  return r;
}

/** Опукла оболонка (монотонний ланцюг Ендрю). */
function hull(pts: Pt[]): Pt[] {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: Pt[] = [], up: Pt[] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

export interface Frame { cx: number; cy: number; ux: number; uy: number; L: number; W: number; area: number }

/** Орієнтований мінімальний прямокутник: центр, вісь уздовж довшої сторони, довжина L ≥ ширина W. */
export function orientedRect(ring: Pt[]): Frame {
  const h = hull(ring);
  let best: Frame = { cx: 0, cy: 0, ux: 1, uy: 0, L: 0, W: 0, area: Infinity };
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < EPS) continue;
    const ux = (b[0] - a[0]) / l, uy = (b[1] - a[1]) / l;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of h) {
      const u = p[0] * ux + p[1] * uy, v = -p[0] * uy + p[1] * ux;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (area < best.area) {
      const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
      const cx = cu * ux - cv * uy, cy = cu * uy + cv * ux;
      const du = u1 - u0, dv = v1 - v0;
      best = du >= dv ? { cx, cy, ux, uy, L: du, W: dv, area } : { cx, cy, ux: -uy, uy: ux, L: dv, W: du, area };
    }
  }
  return best;
}

/** Тріангуляція простого багатокутника відсіканням «вух» (дрібні грані дахів, до кількох десятків вершин). */
export function triangulate(poly: Pt[]): number[] | null {
  const n = poly.length;
  if (n < 3) return null;
  const idx = Array.from({ length: n }, (_, i) => i);
  if (signedArea(poly) < 0) idx.reverse();
  const out: number[] = [];
  const cross = (a: Pt, b: Pt, c: Pt) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p: Pt, a: Pt, b: Pt, c: Pt) => cross(a, b, p) > -EPS && cross(b, c, p) > -EPS && cross(c, a, p) > -EPS;
  let guard = 0;
  while (idx.length > 3 && guard++ < 4 * n * n) {
    let cut = false;
    for (let i = 0; i < idx.length; i++) {
      const ia = idx[(i + idx.length - 1) % idx.length], ib = idx[i], ic = idx[(i + 1) % idx.length];
      const a = poly[ia], b = poly[ib], c = poly[ic];
      const cr = cross(a, b, c);
      if (cr < -EPS) continue;
      if (cr <= EPS) { idx.splice(i, 1); cut = true; break; }  // вироджена вершина
      let ok = true;
      for (const j of idx) {
        if (j === ia || j === ib || j === ic) continue;
        const p = poly[j];
        if ((p[0] === a[0] && p[1] === a[1]) || (p[0] === b[0] && p[1] === b[1]) || (p[0] === c[0] && p[1] === c[1])) continue;
        if (inside(p, a, b, c)) { ok = false; break; }
      }
      if (!ok) continue;
      out.push(ia, ib, ic);
      idx.splice(i, 1);
      cut = true;
      break;
    }
    if (!cut) return null;
  }
  if (idx.length === 3) out.push(idx[0], idx[1], idx[2]);
  return out;
}

// ------------------------------------------------------------------ вихідна сітка
class MeshBuilder {
  pos: number[] = [];
  nrm: number[] = [];
  wall: number[] = [];
  idx: number[] = [];
  /** Плаский багатокутник у 3D (вершини в порядку обходу): тріангуляція в площині xy, нормаль догори. */
  face(pts3: [number, number, number][], isWall = false): boolean {
    if (pts3.length < 3) return false;
    let tri: number[] | null;
    let nx = 0, ny = 0, nz = 0;
    // нормаль Ньюелла — стійка й для неопуклих граней
    for (let i = 0; i < pts3.length; i++) {
      const a = pts3[i], b = pts3[(i + 1) % pts3.length];
      nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) return false;
    nx /= l; ny /= l; nz /= l;
    if (isWall) {
      // вертикальна грань: тріангулюємо в її площині (вздовж стіни × висота)
      const a = pts3[0];
      let ex = 0, ey = 0;
      for (const p of pts3) { const dx = p[0] - a[0], dy = p[1] - a[1]; if (Math.hypot(dx, dy) > Math.hypot(ex, ey)) { ex = dx; ey = dy; } }
      const le = Math.hypot(ex, ey) || 1;
      tri = triangulate(pts3.map((p) => [((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / le, p[2]] as Pt));
      // зовнішня нормаль стінки — горизонтальна
      const lh = Math.hypot(nx, ny) || 1;
      nx /= lh; ny /= lh; nz = 0;
    } else {
      if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
      tri = triangulate(pts3.map((p) => [p[0], p[1]] as Pt));
    }
    if (!tri) return false;
    const base = this.pos.length / 3;
    for (const p of pts3) {
      this.pos.push(p[0], p[1], p[2]);
      this.nrm.push(nx, ny, nz);
      this.wall.push(isWall ? 1 : 0);
    }
    for (const i of tri) this.idx.push(base + i);
    return true;
  }
  mesh(height: number): RoofMesh { return { pos: this.pos, nrm: this.nrm, wall: this.wall, idx: this.idx, height }; }
}

// ------------------------------------------------------------------ прямий скелет (вальмовий дах)
interface SV {
  x: number; y: number; t: number;       // положення в момент t
  wx: number; wy: number;                // швидкість
  ein: number; eout: number;             // вхідне й вихідне ребро (індекс вихідної стіни)
  prev: SV; next: SV; alive: boolean; ring: number;
  // початок поточного чотирикутника ребра (this → next): момент і обидва кінці
  ts: number; sax: number; say: number; sbx: number; sby: number;
}

interface SE { nx: number; ny: number; ux: number; uy: number; c: number }

/**
 * Вальмовий дах над контуром з дворами (кільця: зовнішнє проти годинникової, двори — за годинниковою стрілкою).
 * Повертає чотирикутники схилів як списки точок [x, y, d], де d — відстань до стіни (м), або null, якщо симуляція
 * не зійшлася (тоді дах лишається пласким).
 */
export function skeletonFaces(rings: Pt[][], cuts: number[] = []): { faces: [number, number, number][][]; maxD: number } | null {
  const edges: SE[] = [];
  const verts: SV[] = [];
  rings.forEach((ring, ri) => {
    const n = ring.length;
    const first = edges.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const ux = (b[0] - a[0]) / l, uy = (b[1] - a[1]) / l;
      const nx = -uy, ny = ux;                        // ліва нормаль = всередину (інтер'єр ліворуч)
      edges.push({ nx, ny, ux, uy, c: nx * a[0] + ny * a[1] });
    }
    const vs: SV[] = ring.map((p, i) => ({
      x: p[0], y: p[1], t: 0, wx: 0, wy: 0, ein: first + (i + n - 1) % n, eout: first + i,
      prev: null as any, next: null as any, alive: true, ring: ri, ts: 0, sax: 0, say: 0, sbx: 0, sby: 0,
    }));
    vs.forEach((v, i) => { v.prev = vs[(i + n - 1) % n]; v.next = vs[(i + 1) % n]; });
    verts.push(...vs);
  });
  const faces: [number, number, number][][] = [];
  const posAt = (v: SV, t: number): Pt => [v.x + v.wx * (t - v.t), v.y + v.wy * (t - v.t)];
  const velocity = (v: SV): boolean => {
    const e1 = edges[v.ein], e2 = edges[v.eout];
    const d = 1 + e1.nx * e2.nx + e1.ny * e2.ny;
    if (d < 1e-12) return false;                        // протилежні паралельні стіни — фронт зник
    v.wx = (e1.nx + e2.nx) / d; v.wy = (e1.ny + e2.ny) / d;
    return Math.hypot(v.wx, v.wy) < SKEL_MAX_SPEED;
  };
  const startEdge = (v: SV, t: number) => {
    const a = posAt(v, t), b = posAt(v.next, t);
    v.ts = t; v.sax = a[0]; v.say = a[1]; v.sbx = b[0]; v.sby = b[1];
  };
  const emitEdge = (v: SV, t: number) => {
    if (t - v.ts < 1e-9) return;
    const e = edges[v.eout];
    const a = posAt(v, t), b = posAt(v.next, t);
    const d = (x: number, y: number) => Math.max(0, e.nx * x + e.ny * y - e.c);
    const q: [number, number, number][] = [[v.sax, v.say, d(v.sax, v.say)], [v.sbx, v.sby, d(v.sbx, v.sby)], [b[0], b[1], d(b[0], b[1])], [a[0], a[1], d(a[0], a[1])]];
    // прибираємо збіжні вершини (трикутник на кінці вальми)
    const out: [number, number, number][] = [];
    for (const p of q) if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > 1e-6) out.push(p);
    if (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 1e-6) out.pop();
    if (out.length >= 3) faces.push(out);
    // повторний виклик у той самий момент нічого не додасть
    v.ts = t; v.sax = a[0]; v.say = a[1]; v.sbx = b[0]; v.sby = b[1];
  };
  for (const v of verts) if (!velocity(v)) return null;
  for (const v of verts) startEdge(v, 0);
  let t = 0;
  let maxD = 0;
  const cutQueue = cuts.slice().sort((a, b) => a - b);
  const alive = () => verts.filter((v) => v.alive);
  const limit = 6 * verts.length + 40;
  const lavSize = (v: SV) => { let k = 0, u = v; do { k++; u = u.next; } while (u !== v && k < 10_000); return k; };
  const killLav = (v: SV, tt: number) => {
    let u = v, k = 0;
    do { emitEdge(u, tt); u.alive = false; u = u.next; } while (u !== v && k++ < 10_000);
  };
  /**
   * Вершина з протилежними паралельними стінами (дві стіни зійшлися «лоб у лоб» — часто в прямокутних контурах).
   * Коротша з двох стін, що перекрилися, зникає: її дальній кінець переходить на довшу стіну. Повертає нову вершину
   * (для перевірки її швидкості) або null, якщо фронт зник.
   */
  const fixVertex = (w: SV, tt: number): SV | null => {
    for (let guard = 0; guard < 64; guard++) {
      if (!w.alive) return null;
      if (lavSize(w) < 3) { killLav(w, tt); return null; }
      if (velocity(w)) return w;
      if (lavSize(w) <= 3) { killLav(w, tt); return null; }
      const p = w.prev, q = w.next;
      emitEdge(p.prev, tt); emitEdge(p, tt); emitEdge(w, tt); emitEdge(q, tt);
      const P = posAt(p, tt), Wp = posAt(w, tt), Q = posAt(q, tt);
      const lp = Math.hypot(Wp[0] - P[0], Wp[1] - P[1]), lq = Math.hypot(Q[0] - Wp[0], Q[1] - Wp[1]);
      w.alive = false;
      let nv: SV;
      if (lq <= lp) {
        q.alive = false;
        nv = { ...q, x: Q[0], y: Q[1], t: tt, ein: w.ein, prev: p, next: q.next, alive: true };
      } else {
        p.alive = false;
        nv = { ...p, x: P[0], y: P[1], t: tt, eout: w.eout, prev: p.prev, next: q, alive: true };
      }
      nv.prev.next = nv; nv.next.prev = nv;
      verts.push(nv);
      startEdge(nv.prev, tt); startEdge(nv, tt);
      w = nv;
    }
    return null;
  };
  for (let iter = 0; iter < limit; iter++) {
    const live = alive();
    if (!live.length) break;
    // найближча подія
    let best = Infinity, kind = 0, A: SV | null = null, B: SV | null = null;
    for (const v of live) {
      // ребро v → v.next стягується
      const e = edges[v.eout];
      const p = posAt(v, t), q = posAt(v.next, t);
      const len = (q[0] - p[0]) * e.ux + (q[1] - p[1]) * e.uy;
      const shrink = (v.wx - v.next.wx) * e.ux + (v.wy - v.next.wy) * e.uy;
      if (shrink > 1e-9) {
        const dt = Math.max(0, len) / shrink;
        if (t + dt < best - 1e-9) { best = t + dt; kind = 1; A = v; B = null; }
      }
      // увігнута вершина v вдаряється в стіну u → u.next
      const e1 = edges[v.ein];
      const turn = e1.ux * e.uy - e1.uy * e.ux;
      if (turn < -1e-9) {
        for (const u of live) {
          if (u === v || u.next === v || u === v.prev) continue;
          const f = edges[u.eout];
          const wn = v.wx * f.nx + v.wy * f.ny;
          if (wn >= 1 - 1e-9) continue;
          const dt = (f.c + t - (f.nx * p[0] + f.ny * p[1])) / (wn - 1);
          if (dt < -1e-9) continue;
          const tt = t + Math.max(0, dt);
          if (tt >= best - 1e-9) continue;
          const hp = posAt(v, tt), ca = posAt(u, tt), cb = posAt(u.next, tt);
          const s0 = ca[0] * f.ux + ca[1] * f.uy, s1 = cb[0] * f.ux + cb[1] * f.uy, s = hp[0] * f.ux + hp[1] * f.uy;
          if (s >= Math.min(s0, s1) - 1e-7 && s <= Math.max(s0, s1) + 1e-7) { best = tt; kind = 2; A = v; B = u; }
        }
      }
    }
    // примусовий зріз (зміна нахилу мансардного даху): усі ребра закінчують чотирикутник
    if (cutQueue.length && cutQueue[0] < best) {
      const tc = cutQueue.shift()!;
      if (tc > t) { for (const v of live) { emitEdge(v, tc); } t = tc; for (const v of live) startEdge(v, t); }
      continue;
    }
    if (!A || !isFinite(best)) {
      for (const v of live) if (v.alive) killLav(v, t);
      break;
    }
    t = best;
    maxD = Math.max(maxD, t);
    if (kind === 1) {
      const a = A, b = A.next;
      // завершуємо ребра навколо a → b
      emitEdge(a.prev, t); emitEdge(a, t); emitEdge(b, t);
      if (lavSize(a) <= 3) { killLav(a, t); continue; }
      const p = posAt(a, t);
      const m: SV = { ...a, x: p[0], y: p[1], t, ein: a.ein, eout: b.eout, prev: a.prev, next: b.next, alive: true };
      a.alive = false; b.alive = false;
      m.prev.next = m; m.next.prev = m;
      verts.push(m);
      startEdge(m.prev, t); startEdge(m, t);
      fixVertex(m, t);
    } else {
      const v = A, u = B!;
      emitEdge(v.prev, t); emitEdge(v, t); emitEdge(u, t);
      const p = posAt(v, t);
      const sameLav = (() => { let w = v.next, k = 0; while (w !== v && k++ < 10_000) { if (w === u) return true; w = w.next; } return false; })();
      // дві нові вершини в точці удару: v1 = (стіна v.ein → стіна u.eout), v2 = (стіна u.eout → стіна v.eout)
      const v1: SV = { ...v, x: p[0], y: p[1], t, ein: v.ein, eout: u.eout, prev: v.prev, next: u.next, alive: true };
      const v2: SV = { ...v, x: p[0], y: p[1], t, ein: u.eout, eout: v.eout, prev: u, next: v.next, alive: true };
      v.alive = false;
      v1.prev.next = v1; v1.next.prev = v1;
      v2.prev.next = v2; v2.next.prev = v2;
      verts.push(v1, v2);
      void sameLav; // і розщеплення одного фронту, і злиття двору з зовнішнім фронтом зводяться до тих самих зв'язків
      startEdge(v1.prev, t); startEdge(v1, t); startEdge(v2.prev, t); startEdge(v2, t);
      fixVertex(v1, t);
      fixVertex(v2, t);
    }
  }
  if (verts.some((v) => v.alive)) return null;
  return { faces, maxD };
}

// ------------------------------------------------------------------ дахи над прямокутником (мінімум площин)
/** Площина z = a + b·u + c·v у системі прямокутника (u — уздовж довшої сторони, v — поперек, від центру). */
type Plane = [number, number, number];

/** Обрізає опуклий або неопуклий багатокутник півплощиною k0 + k1·u + k2·v ≥ 0 (Сазерленд — Ходжмен). */
function clipHalf(poly: Pt[], k0: number, k1: number, k2: number): Pt[] {
  const out: Pt[] = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    const fa = k0 + k1 * a[0] + k2 * a[1], fb = k0 + k1 * b[0] + k2 * b[1];
    if (fa >= 0) out.push(a);
    if ((fa >= 0) !== (fb >= 0)) { const s = fa / (fa - fb); out.push([a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s]); }
  }
  return out;
}

const evalMin = (planes: Plane[], u: number, v: number) => planes.reduce((m, p) => Math.min(m, p[0] + p[1] * u + p[2] * v), Infinity);

function planesFor(shape: number, L: number, W: number, tanP: number): Plane[] {
  const hw = W / 2, hl = L / 2;
  const side = (k: number, off = 0): Plane[] => [[off + k * hw, 0, k], [off + k * hw, 0, -k]];  // від довгих стін до коника
  switch (ROOF_SHAPES[shape]) {
    case 'gabled': return side(tanP);
    case 'skillion': return [[tanP * hw, 0, tanP]];                                             // підйом від v = −W/2
    case 'saltbox': { const r = hw * 0.35; const H = tanP * (hw + r); return [[H * hw / (hw + r), 0, H / (hw + r)], [H * hw / (hw - r), 0, -H / (hw - r)]]; }
    case 'half_hipped': {
      const H = tanP * hw, hk = H * 0.6;                                                        // вальма лише на верхніх 40 %
      const te = Math.tan(Math.atan(tanP) * 1.25);
      return [...side(tanP), [hk + te * hl, te, 0], [hk + te * hl, -te, 0]];
    }
    case 'gambrel': {
      const ts = Math.tan(65 * Math.PI / 180), tg = Math.tan(25 * Math.PI / 180), d1 = hw * 0.4;
      const z1 = ts * d1;
      return [...side(ts), ...side(tg, z1 - tg * d1)];
    }
    case 'mansard': {
      const ts = Math.tan(70 * Math.PI / 180), tg = Math.tan(15 * Math.PI / 180), d1 = Math.min(hw * 0.35, 2.5);
      const z1 = ts * d1, off = z1 - tg * d1;
      return [...side(ts), ...side(tg, off), [ts * hl, ts, 0], [ts * hl, -ts, 0], [off + tg * hl, tg, 0], [off + tg * hl, -tg, 0]];
    }
    case 'round': {
      // склепіння: дотичні площини до дуги заввишки 0,45·W
      const H = W * 0.45, R = (hw * hw + H * H) / (2 * H), k = 6;
      const out: Plane[] = [];
      for (let i = 0; i <= k; i++) {
        const ang = -Math.asin(hw / R) + (2 * Math.asin(hw / R) * i) / k;           // кут від вертикалі
        const vv = R * Math.sin(ang), zz = R * Math.cos(ang) - (R - H);
        const slope = -Math.tan(ang);                                                 // dz/dv
        out.push([zz - slope * vv, 0, slope]);
      }
      return out;
    }
    case 'pyramidal': { const H = tanP * hw; return [[H, 0, H / hw], [H, 0, -H / hw], [H, H / hl, 0], [H, -H / hl, 0]]; }
    case 'hipped': default: return [...side(tanP), [tanP * hl, tanP, 0], [tanP * hl, -tanP, 0]];
  }
}

/**
 * Дах — мінімум площин над прямокутником кадру, обрізаний контуром (у локальних координатах кадру).
 * walls — кільця, уздовж яких дах над карнизом піднімається (фронтони, обрізані краї) і потрібні стінки.
 */
function planesRoof(m: MeshBuilder, frame: Frame, footprint: Pt[], planes: Plane[]): number {
  const toUV = (p: Pt): Pt => {
    const dx = p[0] - frame.cx, dy = p[1] - frame.cy;
    return [dx * frame.ux + dy * frame.uy, -dx * frame.uy + dy * frame.ux];
  };
  const toXY = (u: number, v: number): Pt => [frame.cx + u * frame.ux - v * frame.uy, frame.cy + u * frame.uy + v * frame.ux];
  const fp = footprint.map(toUV);
  let maxZ = 0;
  for (let i = 0; i < planes.length; i++) {
    let reg = fp;
    for (let j = 0; j < planes.length && reg.length >= 3; j++) {
      if (j === i) continue;
      // f_j − f_i ≥ 0: тут площина i нижча, тож саме вона — поверхня даху
      reg = clipHalf(reg, planes[j][0] - planes[i][0], planes[j][1] - planes[i][1], planes[j][2] - planes[i][2]);
    }
    if (reg.length < 3 || Math.abs(signedArea(reg)) < 0.01) continue;
    const pl = planes[i];
    const pts = reg.map(([u, v]) => { const z = Math.max(0, pl[0] + pl[1] * u + pl[2] * v); maxZ = Math.max(maxZ, z); const q = toXY(u, v); return [q[0], q[1], z] as [number, number, number]; });
    m.face(pts);
  }
  // вертикальні стінки там, де дах над контуром вищий за карниз
  for (let i = 0; i < fp.length; i++) {
    const a = fp[i], b = fp[(i + 1) % fp.length];
    const ss = [0, 1];
    for (let p = 0; p < planes.length; p++) {
      for (let q = p + 1; q < planes.length; q++) {
        const fa = (planes[p][0] - planes[q][0]) + (planes[p][1] - planes[q][1]) * a[0] + (planes[p][2] - planes[q][2]) * a[1];
        const fb = (planes[p][0] - planes[q][0]) + (planes[p][1] - planes[q][1]) * b[0] + (planes[p][2] - planes[q][2]) * b[1];
        if ((fa > 0) !== (fb > 0) && Math.abs(fa - fb) > 1e-12) ss.push(fa / (fa - fb));
      }
    }
    ss.sort((x, y) => x - y);
    for (let k = 0; k + 1 < ss.length; k++) {
      const s0 = ss[k], s1 = ss[k + 1];
      if (s1 - s0 < 1e-6) continue;
      const u0 = a[0] + (b[0] - a[0]) * s0, v0 = a[1] + (b[1] - a[1]) * s0;
      const u1 = a[0] + (b[0] - a[0]) * s1, v1 = a[1] + (b[1] - a[1]) * s1;
      const z0 = Math.max(0, evalMin(planes, u0, v0)), z1 = Math.max(0, evalMin(planes, u1, v1));
      if (z0 < 0.05 && z1 < 0.05) continue;
      const p0 = toXY(u0, v0), p1 = toXY(u1, v1);
      const quad: [number, number, number][] = [[p0[0], p0[1], 0], [p1[0], p1[1], 0]];
      if (z1 >= 0.05) quad.push([p1[0], p1[1], z1]);
      if (z0 >= 0.05) quad.push([p0[0], p0[1], z0]);
      m.face(quad, true);
    }
  }
  return maxZ;
}

// ------------------------------------------------------------------ куполи
/** tower — баня не на весь дах, а на барабані: [радіус бані, з якої висоти починається барабан, висота верху барабана]. */
function domeRoof(m: MeshBuilder, ring: Pt[], onion: boolean, tower?: [number, number, number]): number {
  const A = Math.abs(signedArea(ring));
  let cx = 0, cy = 0;
  for (const p of ring) { cx += p[0]; cy += p[1]; }
  cx /= ring.length; cy /= ring.length;
  const r = tower?.[0] ?? Math.sqrt(A / Math.PI);
  const seg = 16;
  let rings = onion ? 8 : 5;
  // профіль: (радіус, висота) від основи до верхівки
  const prof: Pt[] = [];
  for (let i = 0; i <= rings; i++) {
    const s = i / rings;
    if (onion) {
      // «цибулина»: розширення до 1,15 r на третині висоти, звуження до шпиля на 2,1 r
      const rr = r * (s < 0.35 ? 1 + 0.15 * Math.sin((s / 0.35) * Math.PI / 2) : 1.15 * Math.cos(((s - 0.35) / 0.65) * Math.PI / 2) ** 1.4);
      prof.push([Math.max(rr, 0), s * 2.1 * r]);
    } else {
      const ang = s * Math.PI / 2;
      prof.push([r * Math.cos(ang), r * 0.9 * Math.sin(ang)]);
    }
  }
  if (tower) {
    for (const q of prof) q[1] += tower[2];
    prof.unshift([r * 0.98, tower[1]], [r * 0.86, tower[2]]);     // легкий конус: прямовисна стінка не має площі в плані
    rings += 2;
  }
  for (let i = 0; i < rings; i++) {
    const [r0, z0] = prof[i], [r1, z1] = prof[i + 1];
    for (let k = 0; k < seg; k++) {
      const a0 = (k / seg) * 2 * Math.PI, a1 = ((k + 1) / seg) * 2 * Math.PI;
      const p = (rr: number, a: number, z: number): [number, number, number] => [cx + rr * Math.cos(a), cy + rr * Math.sin(a), z];
      const q = r1 > 1e-3 ? [p(r0, a0, z0), p(r0, a1, z0), p(r1, a1, z1), p(r1, a0, z1)] : [p(r0, a0, z0), p(r0, a1, z0), p(0, 0, z1)];
      // нормаль — від осі (гладке тіло обертання: наближено за серединою сегмента)
      const before = m.pos.length;
      if (!m.face(q)) continue;
      const am = (a0 + a1) / 2, dz = z1 - z0, dr = r0 - r1;
      const l = Math.hypot(dz, dr) || 1;
      for (let j = before / 3; j < m.pos.length / 3; j++) {
        m.nrm[j * 3] = Math.cos(am) * dz / l; m.nrm[j * 3 + 1] = Math.sin(am) * dz / l; m.nrm[j * 3 + 2] = dr / l;
      }
    }
  }
  return prof[rings][1];
}

function joinMeshes(a: RoofMesh, b: RoofMesh): RoofMesh {
  const n = a.pos.length / 3;
  return { pos: [...a.pos, ...b.pos], nrm: [...a.nrm, ...b.nrm], wall: [...a.wall, ...b.wall], idx: [...a.idx, ...b.idx.map((i) => i + n)],
    height: Math.max(a.height, b.height) };
}

// ------------------------------------------------------------------ головна функція
export interface RoofOptions { shape: number; maxHeight?: number }

/** Типовий нахил схилів: садибні будинки крутіші, великі будівлі — пологіші. */
function pitchFor(shape: number, area: number): number {
  const name = ROOF_SHAPES[shape];
  const small = area < 250, mid = area < 1500;
  const deg = name === 'gabled' || name === 'half_hipped' || name === 'saltbox' ? (small ? 38 : mid ? 30 : 22)
    : name === 'skillion' ? (small ? 15 : 8)
    : name === 'pyramidal' ? (small ? 35 : 28)
    : (small ? 32 : mid ? 26 : 20);
  return Math.tan(deg * Math.PI / 180);
}

/**
 * Дах однієї будівлі. rings — кільця сліду в метрах (перше — зовнішнє); результат — трикутники над карнизом.
 * null — дах не побудовано (пласка покрівля).
 */
export function buildRoof(rings: Pt[][], opt: RoofOptions): RoofMesh | null {
  const shape = opt.shape;
  if (!shape) return null;
  const outer = cleanRing(rings[0] ?? []);
  if (outer.length < 3) return null;
  if (signedArea(outer) < 0) outer.reverse();
  const area = signedArea(outer);
  if (area < 12) return null;
  const holes = rings.slice(1).map((r) => cleanRing(r)).filter((r) => r.length >= 3 && Math.abs(signedArea(r)) > 4)
    .map((r) => (signedArea(r) > 0 ? r.reverse() : r));
  const maxH = opt.maxHeight ?? 8;
  const m = new MeshBuilder();
  const name = ROOF_SHAPES[shape];
  if (name === 'dome' || name === 'onion') {
    // Позначка «баня» на храмі стосується верху, а не всього даху: понад 80 м² — скатний дах і баня на барабані посередині
    if (name === 'onion' && area > 80) {
      const body = buildRoof(rings, { ...opt, shape: SHAPE.hipped });
      const base = body?.height ?? 0, r = Math.min(4.2, Math.max(1.8, 0.16 * Math.sqrt(area)));
      const h = domeRoof(m, outer, true, [r, base * 0.4, base + r * 1.1]);
      return body ? joinMeshes(body, m.mesh(h)) : m.mesh(h);
    }
    const h = domeRoof(m, outer, name === 'onion');
    return m.pos.length ? m.mesh(h) : null;
  }
  const frame = orientedRect(outer);
  const rect = area / Math.max(frame.area, 1e-9);
  let tanP = pitchFor(shape, area);
  const useRect = name !== 'hipped' && name !== 'pyramidal' && !holes.length && rect >= 0.65;
  if (useRect || ((name === 'hipped' || name === 'pyramidal') && !holes.length && rect >= 0.92)) {
    // обмеження висоти: широкі будівлі отримують пологіший дах
    const natural = tanP * frame.W / 2 * (name === 'gambrel' || name === 'mansard' ? 1.6 : 1);
    if (natural > maxH) tanP *= maxH / natural;
    const fp = rect >= 0.92 ? null : outer;
    const corners: Pt[] = fp ?? [[-frame.L / 2, -frame.W / 2], [frame.L / 2, -frame.W / 2], [frame.L / 2, frame.W / 2], [-frame.L / 2, frame.W / 2]]
      .map(([u, v]) => [frame.cx + u * frame.ux - v * frame.uy, frame.cy + u * frame.uy + v * frame.ux] as Pt);
    const h = planesRoof(m, frame, corners, planesFor(shape, frame.L, frame.W, tanP));
    if (m.pos.length) return m.mesh(h);
    m.pos = []; m.nrm = []; m.wall = []; m.idx = [];
  }
  // вальмовий (і все, що не вмістилося в прямокутник) — прямий скелет. Прямокутні контури дають одночасні
  // («вироджені») події, тож вершини зсуваються на 1–2 см (детерміновано) — події розходяться в часі, а дах
  // лишається тим самим. Перевірка: сума площ граней ≈ площа сліду; інакше — ще спроба з іншим зсувом.
  const net = area - holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0);
  let seed = 0x2545f491 ^ Math.round(area * 100);
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296 - 0.5; };
  for (let attempt = 0; attempt < 3; attempt++) {
    const j = 0.02 * (attempt + 1);
    const jit = (r: Pt[]) => r.map((p) => [p[0] + rnd() * j, p[1] + rnd() * j] as Pt);
    const sk = skeletonFaces([jit(outer), ...holes.map(jit)]);
    if (!sk || !sk.faces.length) continue;
    let fa = 0;
    for (const f of sk.faces) fa += Math.abs(signedArea(f.map((p) => [p[0], p[1]] as Pt)));
    if (Math.abs(fa - net) > 0.03 * net + 0.5) continue;
    if (sk.maxD * tanP > maxH) tanP = maxH / sk.maxD;
    for (const f of sk.faces) m.face(f.map((p) => [p[0], p[1], p[2] * tanP] as [number, number, number]));
    return m.pos.length ? m.mesh(sk.maxD * tanP) : null;
  }
  return null;
}
