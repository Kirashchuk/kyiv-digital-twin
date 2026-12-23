// Геометрія забудови: контури об'єктів, розстановка кварталу всередині обведеної ділянки, перевірка перетинів.
// Усе в метрах місцевої площини, контури — без повтору першої точки.
import type { Tool } from './rules.ts';
import type { XY } from './world.ts';

/** Площа зі знаком: додатна, якщо обхід проти годинникової стрілки. */
export function area(r: XY[]) { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return s / 2; }
export function centroid(r: XY[]): XY {
  const a = area(r);
  if (Math.abs(a) < 1e-6) return [r.reduce((s, p) => s + p[0], 0) / r.length, r.reduce((s, p) => s + p[1], 0) / r.length];
  const [ox, oy] = r[0];                         // відлік від вершини: числа менші, точність більша
  let x = 0, y = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const ax = r[j][0] - ox, ay = r[j][1] - oy, bx = r[i][0] - ox, by = r[i][1] - oy, k = ax * by - bx * ay;
    x += (ax + bx) * k; y += (ay + by) * k;
  }
  return [ox + x / (6 * a), oy + y / (6 * a)];
}
export function inside(p: XY, r: XY[]) {
  let v = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if ((r[i][1] > p[1]) !== (r[j][1] > p[1]) && p[0] < ((r[j][0] - r[i][0]) * (p[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) v = !v;
  }
  return v;
}
export function crosses(a: XY, b: XY, c: XY, d: XY) {
  const o = (p: XY, q: XY, r: XY) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const p1 = o(a, b, c), p2 = o(a, b, d), p3 = o(c, d, a), p4 = o(c, d, b);
  return p1 > 0 !== p2 > 0 && p3 > 0 !== p4 > 0 && Math.abs(p1 - p2) > 1e-9 && Math.abs(p3 - p4) > 1e-9;
}
export const boxOf = (r: XY[]): [number, number, number, number] => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of r) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [x0, y0, x1, y1];
};
export function overlaps(a: XY[], b: XY[]) {
  const p = boxOf(a), q = boxOf(b);
  if (p[0] > q[2] || q[0] > p[2] || p[1] > q[3] || q[1] > p[3]) return false;
  for (let i = 0, j = a.length - 1; i < a.length; j = i++) for (let k = 0, l = b.length - 1; k < b.length; l = k++) if (crosses(a[j], a[i], b[l], b[k])) return true;
  return inside(a[0], b) || inside(b[0], a);
}
export const lineHits = (line: XY[], ring: XY[]) => line.some((p, i) => (i ? ring.some((q, k) => crosses(line[i - 1], p, q, ring[(k + 1) % ring.length])) : inside(p, ring)));
/** Чи самоперетинається контур, який обвела людина. */
export function tangled(r: XY[]) {
  const n = r.length;
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) if ((j + 1) % n !== i && crosses(r[i], r[(i + 1) % n], r[j], r[(j + 1) % n])) return true;
  return false;
}
const ccw = (r: XY[]) => (area(r) < 0 ? [...r].reverse() : r);

// ------------------------------------------------------------------ окремі об'єкти
const rect = (w: number, d: number): XY[] => [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];
function outline(shape: Tool['shape'], w: number, d: number): XY[] {
  if (shape === 'l') return [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d * 2.2], [w / 2 - d, d * 2.2], [w / 2 - d, d / 2], [-w / 2, d / 2]];
  if (shape === 'u') { const t = Math.min(14, d * 0.36); return [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [w / 2 - t, d / 2], [w / 2 - t, -d / 2 + t], [-w / 2 + t, -d / 2 + t], [-w / 2 + t, d / 2], [-w / 2, d / 2]]; }
  if (shape === 'tower') { const c = w * 0.16, h = w / 2; return [[-h + c, -h], [h - c, -h], [h, -h + c], [h, h - c], [h - c, h], [-h + c, h], [-h, h - c], [-h, -h + c]]; }
  return rect(w, d);
}
/** Контур об'єкта з центром у точці, повернутий на кут (радіани проти годинникової стрілки від сходу). */
export function footprint(t: Tool, at: XY, angle: number): XY[] {
  const [w, d] = t.size ?? [6, 6], c = Math.cos(angle), s = Math.sin(angle), r = outline(t.shape, w, d), m = centroid(r);
  return r.map(([x, y]) => [at[0] + (x - m[0]) * c - (y - m[1]) * s, at[1] + (x - m[0]) * s + (y - m[1]) * c]);
}

// ------------------------------------------------------------------ квартал
export type Layout = 'perimeter' | 'rows' | 'towers' | 'houses';
export const LAYOUTS: { id: Layout; title: string; floors: [number, number, number] }[] = [   // найменше, типово, найбільше
  { id: 'perimeter', title: 'По периметру', floors: [4, 6, 12] }, { id: 'rows', title: 'Рядами', floors: [4, 9, 16] },
  { id: 'towers', title: 'Вежі', floors: [14, 22, 30] }, { id: 'houses', title: 'Садиби', floors: [1, 2, 3] },
];

/** Контур, зсунутий усередину на d метрів; ребра, що вироджуються, зникають. null — усередині нічого не лишилося. */
export function inset(ring: XY[], d: number): XY[] | null {
  let r = ccw(ring);
  for (let guard = 0; guard < ring.length; guard++) {
    const n = r.length;
    if (n < 3) return null;
    const lines = r.map((p, i) => {
      const q = r[(i + 1) % n], L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, ux = (q[0] - p[0]) / L, uy = (q[1] - p[1]) / L;
      return { x: p[0] - uy * d, y: p[1] + ux * d, ux, uy };
    });
    const out = lines.map((b, i): XY => {
      const a = lines[(i + n - 1) % n], det = a.ux * b.uy - a.uy * b.ux;
      if (Math.abs(det) < 1e-3) return [b.x, b.y];
      const t = ((b.x - a.x) * b.uy - (b.y - a.y) * b.ux) / det;
      return [a.x + a.ux * t, a.y + a.uy * t];
    });
    const bad = lines.findIndex((l, i) => { const p = out[i], q = out[(i + 1) % n]; return (q[0] - p[0]) * l.ux + (q[1] - p[1]) * l.uy <= 0.5; });
    if (bad < 0) return area(out) > 1 && !tangled(out) ? out : null;
    // ребро зникло: сусідні зустрінуться самі — прибираємо його коротший кінець
    r = r.filter((_, i) => i !== bad);
  }
  return null;
}

/** Частина контуру з одного боку від прямої (точка o, нормаль n): лишається бік, куди показує нормаль. */
function half(r: XY[], o: XY, n: XY): XY[] {
  const out: XY[] = [], side = (p: XY) => (p[0] - o[0]) * n[0] + (p[1] - o[1]) * n[1];
  r.forEach((p, i) => {
    const q = r[(i + 1) % r.length], a = side(p), b = side(q);
    if (a >= 0) out.push(p);
    if (a >= 0 !== b >= 0) { const t = a / (a - b); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  });
  return out;
}
/** Напрямок найдовшої сторони. */
export function axisOf(r: XY[]): number {
  let best = 0, a = 0;
  r.forEach((p, i) => { const q = r[(i + 1) % r.length], L = Math.hypot(q[0] - p[0], q[1] - p[1]); if (L > best) { best = L; a = Math.atan2(q[1] - p[1], q[0] - p[0]); } });
  return a;
}
const STREET = 16;                 // проїзд між частинами великої ділянки, м
const MAX_BLOCK = 15_000;          // більшу ділянку (м²) ділимо проїздами
function split(r: XY[]): XY[][] {
  if (Math.abs(area(r)) <= MAX_BLOCK || r.length < 3) return [r];
  const ax = axisOf(r), u: XY = [Math.cos(ax), Math.sin(ax)], v: XY = [-u[1], u[0]];
  const span = (d: XY) => { const t = r.map((p) => p[0] * d[0] + p[1] * d[1]); return [Math.min(...t), Math.max(...t)]; };
  const [u0, u1] = span(u), [v0, v1] = span(v), d = u1 - u0 >= v1 - v0 ? u : v, m = d === u ? (u0 + u1) / 2 : (v0 + v1) / 2;
  const at = (k: number): XY => [d[0] * k, d[1] * k];
  return [half(r, at(m + STREET / 2), d), half(r, at(m - STREET / 2), [-d[0], -d[1]])].filter((p) => p.length > 2 && Math.abs(area(p)) > 400).flatMap(split);
}

/** Сітка однакових будинків, повернута вздовж найдовшої сторони, лише там, де весь контур у ділянці. */
function lattice(r: XY[], w: number, d: number, gapX: number, gapY: number, shape: Tool['shape']): XY[][] {
  const ax = axisOf(r), c = Math.cos(ax), s = Math.sin(ax), loc = r.map(([x, y]): XY => [x * c + y * s, -x * s + y * c]), [x0, y0, x1, y1] = boxOf(loc);
  const stepX = w + gapX, stepY = d + gapY, nx = Math.max(1, Math.floor((x1 - x0 + gapX) / stepX)), ny = Math.max(1, Math.floor((y1 - y0 + gapY) / stepY));
  const ox = (x0 + x1) / 2 - ((nx - 1) * stepX) / 2, oy = (y0 + y1) / 2 - ((ny - 1) * stepY) / 2, out: XY[][] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const p = outline(shape, w, d).map(([x, y]): XY => [ox + i * stepX + x, oy + j * stepY + y]);
    if (p.every((q) => inside(q, loc))) out.push(p.map(([x, y]) => [x * c - y * s, x * s + y * c]));
  }
  return out;
}

/** Будинки кварталу: контури всередині ділянки. Відступ від межі — тротуар і зелень. */
export function layOut(ring: XY[], kind: Layout, floors: number): XY[][] {
  const height = floors * 3;
  return split(ccw(ring)).flatMap((part): XY[][] => {
    if (kind === 'houses') { const r = inset(part, 4); return r ? lattice(r, 11, 9, 13, 16, 'bar') : []; }
    if (kind === 'towers') { const r = inset(part, 8); return r ? lattice(r, 25, 25, Math.max(28, height * 0.55), Math.max(28, height * 0.55), 'tower') : []; }
    const rows = () => { const r = inset(part, 6); if (!r) return []; const long = lattice(r, 56, 13, 14, Math.max(18, height * 1.1), 'bar'); return long.length ? long : lattice(r, 28, 13, 12, Math.max(18, height * 1.1), 'bar'); };
    if (kind === 'rows') return rows();
    const outer = inset(part, 5), inner = inset(part, 19);
    if (!outer || !inner || inner.length !== outer.length || area(inner) < 500) return rows();
    return outer.flatMap((p, i) => {
      const n = outer.length, q = outer[(i + 1) % n], a = inner[i], b = inner[(i + 1) % n], L = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const parts = Math.max(1, Math.round(L / 60)), gap = 3.5 / L;             // проїзди у двір між секціями
      return Array.from({ length: parts }, (_, k): XY[] => {
        const t0 = k / parts + (k ? gap : 0), t1 = (k + 1) / parts - (k + 1 < parts ? gap : 0);
        const on = (u: XY, v: XY, t: number): XY => [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t];
        return [on(p, q, t0), on(p, q, t1), on(a, b, t1), on(a, b, t0)];
      });
    });
  });
}
