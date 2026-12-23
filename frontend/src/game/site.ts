// Що є на землі довкола виду: вулиці, колії й вода з підкладки. Від них залежить, де можна будувати, куди повернути
// будинок і де стежка стає містком.
import type * as maplibregl from 'maplibre-gl';
import { toXY } from './frame';
import { boxOf, crosses, inside } from './shapes';
import { sampleLine, type XY } from './world';

/** Половина ширини, м. Проїзди у дворах будівництву не заважають. */
const HALF: Record<string, number> = { motorway: 14, trunk: 12, primary: 10, secondary: 8, tertiary: 6.5, minor: 4.5, rail: 4, transit: 3 };
const BIG = new Set(['motorway', 'trunk', 'primary', 'rail', 'transit']);      // стежка тут іде містком
interface Road { a: XY; b: XY; half: number; cls: string }
const CELL = 100;

export class Site {
  private cells = new Map<number, Road[]>();
  private water: { rings: XY[][]; box: [number, number, number, number] }[] = [];

  constructor(map: maplibregl.Map) {
    const seen = new Set<string>();
    for (const f of map.querySourceFeatures('openmaptiles', { sourceLayer: 'transportation' })) {
      const cls = f.properties.class as string, half = HALF[cls], g = f.geometry;
      if (!half || f.properties.brunnel === 'tunnel') continue;
      for (const l of g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []) {
        const p = l.map((c) => toXY(c[0], c[1]));
        for (let i = 1; i < p.length; i++) {
          const k = `${p[i - 1].map(Math.round)}|${p[i].map(Math.round)}`;
          if (seen.has(k)) continue;
          seen.add(k);
          this.add({ a: p[i - 1], b: p[i], half, cls });
        }
      }
    }
    for (const f of map.querySourceFeatures('openmaptiles', { sourceLayer: 'water' })) {
      const g = f.geometry;
      for (const rings of g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []) {
        const r = rings.map((q) => q.map((c) => toXY(c[0], c[1])));
        this.water.push({ rings: r, box: boxOf(r[0]) });
      }
    }
  }
  private add(r: Road) {
    const x0 = Math.floor(Math.min(r.a[0], r.b[0]) / CELL), x1 = Math.floor(Math.max(r.a[0], r.b[0]) / CELL), y0 = Math.floor(Math.min(r.a[1], r.b[1]) / CELL), y1 = Math.floor(Math.max(r.a[1], r.b[1]) / CELL);
    if ((x1 - x0) * (y1 - y0) > 400) return;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const k = y * 1e4 + x, q = this.cells.get(k); if (q) q.push(r); else this.cells.set(k, [r]); }
  }
  private around(x0: number, y0: number, x1: number, y1: number) {
    const out = new Set<Road>();
    for (let y = Math.floor(y0 / CELL); y <= Math.floor(y1 / CELL); y++) for (let x = Math.floor(x0 / CELL); x <= Math.floor(x1 / CELL); x++) for (const r of this.cells.get(y * 1e4 + x) ?? []) out.add(r);
    return out;
  }

  /** Найближча вулиця: відстань до осі, найближча точка на ній і напрямок. */
  nearRoad(p: XY, r: number, big = false): { d: number; at: XY; angle: number; half: number; cls: string } | null {
    let best: ReturnType<Site['nearRoad']> = null;
    for (const s of this.around(p[0] - r, p[1] - r, p[0] + r, p[1] + r)) {
      if (big && !BIG.has(s.cls)) continue;
      const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1], t = Math.min(1, Math.max(0, ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dy) / Math.max(dx * dx + dy * dy, 1e-9)));
      const at: XY = [s.a[0] + t * dx, s.a[1] + t * dy], d = Math.hypot(p[0] - at[0], p[1] - at[1]);
      if (d <= r && (!best || d < best.d)) best = { d, at, angle: Math.atan2(dy, dx), half: s.half, cls: s.cls };
    }
    return best;
  }
  onWater(p: XY) { return this.water.some((w) => p[0] >= w.box[0] && p[0] <= w.box[2] && p[1] >= w.box[1] && p[1] <= w.box[3] && inside(p, w.rings[0]) && !w.rings.slice(1).some((h) => inside(p, h))); }

  /** Що заважає будувати в цьому контурі. big — лише великі вулиці й колії (для парку, крізь який може йти проїзд). */
  blocks(ring: XY[], big = false): 'вода' | 'вулиця' | null {
    const edge = sampleLine([...ring, ring[0]], 12), box = boxOf(ring), m = big ? 0 : 1.5;
    if (edge.some((p) => this.onWater(p)) || this.onWater([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2])) return 'вода';
    for (const r of this.around(box[0] - 15, box[1] - 15, box[2] + 15, box[3] + 15)) {
      if (big && !BIG.has(r.cls) && r.cls !== 'secondary') continue;
      if (inside(r.a, ring) || inside(r.b, ring) || ring.some((p, i) => crosses(p, ring[(i + 1) % ring.length], r.a, r.b))) return 'вулиця';
      if (m && edge.some((p) => toSegment(p, r.a, r.b) < r.half + m)) return 'вулиця';
    }
    return null;
  }

  /** Скільки метрів лінії йде над водою, колією чи великою вулицею — там потрібен місток. */
  bridge(line: XY[]): { m: number; parts: [XY, XY][] } {
    const pts = sampleLine(line, 5), parts: [XY, XY][] = [];
    let m = 0, from: XY | null = null, last: XY = pts[0];
    for (const p of pts) {
      const over = this.onWater(p) || (this.nearRoad(p, 15, true)?.d ?? 99) < (this.nearRoad(p, 15, true)?.half ?? 0);
      if (over && !from) from = last;
      if (!over && from) { parts.push([from, p]); m += Math.hypot(p[0] - from[0], p[1] - from[1]); from = null; }
      last = p;
    }
    if (from) { parts.push([from, last]); m += Math.hypot(last[0] - from[0], last[1] - from[1]); }
    return { m: Math.round(m), parts };
  }
}
export function toSegment(p: XY, a: XY, b: XY) {
  const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / Math.max(dx * dx + dy * dy, 1e-9)));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
