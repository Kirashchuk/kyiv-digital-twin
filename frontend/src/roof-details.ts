// Деталі пласких дахів: парапет по контуру, надбудови сходових кліток і ліфтів, вентиляційні шахти.
// Розташування — типове для забудови (надбудова на секцію завдовжки ≈ 22 м), а не виміряне: на знімках із
// відкритих джерел таких деталей не видно. Без них великі будинки виглядали гладкими коробками.
// Координати — метри від вершини контуру, z — над верхом стін. Рахується у воркері (roofs-worker.ts).
import { cleanRing, orientedRect, signedArea, type Pt } from './roofs-geometry';

/** Код «форми» плаского даху з деталями в завданні воркера (решта кодів — ROOF_SHAPES). */
export const FLAT_DETAILS = 255;

export interface DetailMesh { pos: number[]; nrm: number[]; kind: number[]; idx: number[] }

const inRing = (x: number, y: number, r: Pt[]) => {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** Вид вершини для шейдера (building-layer.ts): 2 — вертикальна стінка, 3 — пласка деталь зверху. */
const WALL = 2, TOP = 3;

export function flatDetails(rings: Pt[][], floors: number, seed: number): DetailMesh | null {
  const outer = cleanRing(rings[0] ?? []);
  if (outer.length < 3) return null;
  if (signedArea(outer) < 0) outer.reverse();          // проти годинникової: внутрішній бік — ліворуч
  const area = signedArea(outer);
  if (area < 150) return null;
  const m: DetailMesh = { pos: [], nrm: [], kind: [], idx: [] };
  const quad = (p: number[][], n: number[], kind: number) => {
    const b = m.pos.length / 3;
    for (const v of p) { m.pos.push(v[0], v[1], v[2]); m.nrm.push(n[0], n[1], n[2]); m.kind.push(kind); }
    m.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  };
  const box = (cx: number, cy: number, ux: number, uy: number, a: number, b: number, h: number) => {
    const c = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as Pt[]).map(([s, t]) => [cx + s * a * ux - t * b * uy, cy + s * a * uy + t * b * ux]);
    for (let i = 0; i < 4; i++) {
      const p = c[i], q = c[(i + 1) % 4], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      quad([[p[0], p[1], 0], [q[0], q[1], 0], [q[0], q[1], h], [p[0], p[1], h]], [(q[1] - p[1]) / l, -(q[0] - p[0]) / l, 0], WALL);
    }
    quad(c.map((p) => [p[0], p[1], h]), [0, 0, 1], TOP);
  };

  // парапет: зовнішня стінка, верх і внутрішня стінка; у дуже складних контурів пропускаємо
  const n = outer.length;
  const ph = floors >= 6 ? 0.9 : 0.55, pw = 0.4;
  if (n <= 60) {
    const inner: Pt[] = outer.map((p, i) => {
      const a = outer[(i + n - 1) % n], b = outer[(i + 1) % n];
      const l1 = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1, l2 = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
      const n1 = [-(p[1] - a[1]) / l1, (p[0] - a[0]) / l1], n2 = [-(b[1] - p[1]) / l2, (b[0] - p[0]) / l2];
      const k = pw / Math.max(0.4, 1 + n1[0] * n2[0] + n1[1] * n2[1]);
      return [p[0] + (n1[0] + n2[0]) * k, p[1] + (n1[1] + n2[1]) * k];
    });
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, p = outer[i], q = outer[j], a = inner[i], b = inner[j];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const nx = (q[1] - p[1]) / l, ny = -(q[0] - p[0]) / l;
      quad([[p[0], p[1], 0], [q[0], q[1], 0], [q[0], q[1], ph], [p[0], p[1], ph]], [nx, ny, 0], WALL);
      quad([[p[0], p[1], ph], [q[0], q[1], ph], [b[0], b[1], ph], [a[0], a[1], ph]], [0, 0, 1], TOP);
      quad([[a[0], a[1], ph], [b[0], b[1], ph], [b[0], b[1], 0], [a[0], a[1], 0]], [-nx, -ny, 0], WALL);
    }
  }

  // надбудови вздовж довшої осі: вихід на дах і машинне відділення ліфта (від 6 поверхів), нижчі — лише шахти
  const f = orientedRect(outer);
  const holes = rings.slice(1);
  const fits = (x: number, y: number, a: number, b: number) => ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as Pt[]).every(([s, t]) => {
    const px = x + s * a * f.ux - t * b * f.uy, py = y + s * a * f.uy + t * b * f.ux;
    return inRing(px, py, outer) && !holes.some((h) => inRing(px, py, h));
  });
  let r = (seed * 2654435761) >>> 0;
  const rnd = () => { r = (Math.imul(r, 1664525) + 1013904223) >>> 0; return r / 4294967296; };
  const sections = Math.min(12, Math.max(1, Math.round(f.L / 22)));
  for (let i = 0; i < sections; i++) {
    const u = ((i + 0.5) / sections - 0.5) * f.L;
    const place = (du: number, dv: number, a: number, b: number, h: number) => {
      const x = f.cx + (u + du) * f.ux - dv * f.uy, y = f.cy + (u + du) * f.uy + dv * f.ux;
      if (fits(x, y, a + 0.6, b + 0.6)) box(x, y, f.ux, f.uy, a, b, h);
    };
    if (floors >= 6) place(0, (rnd() - 0.5) * f.W * 0.2, 2.6 + rnd() * 0.8, Math.min(f.W * 0.24, 2.2 + rnd()), 2.6);
    for (const s of [-1, 1]) place(s * (6 + rnd() * 2), (rnd() - 0.5) * f.W * 0.3, 0.6 + rnd() * 0.5, 0.45, 1.1 + rnd() * 0.5);
    if (floors < 6 && rnd() < 0.5) place(0, 0, 1.0, 0.9, 1.6);
  }
  return m.pos.length ? m : null;
}
