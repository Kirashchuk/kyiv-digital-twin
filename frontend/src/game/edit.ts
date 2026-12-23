// Правки наявного міста: які будівлі стоять у показаних тайлах і як тайл виглядає після знесення чи надбудови.
import { boxOf } from './shapes';
import { toXY } from './frame';
import type { XY } from './world';

/** Контур будівлі з тайла (для частин будівель — кожна частина окремо). */
export interface Plot { oid: number; ring: XY[]; floors: number; box: [number, number, number, number] }

/** Будівлі тайла; рахуються раз, коли гра вперше зачепила цей тайл. */
export function plotsOf(content: any): Plot[] {
  if (content._plots) return content._plots;
  const pg = content.binary.polygons, xy = pg.positions.value, size = pg.positions.size, starts = pg.polygonIndices.value, rings = pg.primitivePolygonIndices.value;
  const oids = pg.numericProps.objectid?.value, floors = pg.numericProps.floors?.value, out: Plot[] = [];
  for (let j = 0, r = 0; j + 1 < starts.length; j++) {
    while (rings[r] < starts[j]) r++;
    const v0 = starts[j], v1 = rings[r + 1] ?? starts[j + 1], ring: XY[] = [];
    for (let v = v0; v < v1; v++) ring.push(toXY(xy[v * size], xy[v * size + 1]));
    const [a, b] = [ring[0], ring[ring.length - 1]];
    if (ring.length > 3 && Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01) ring.pop();
    if (ring.length > 2) out.push({ oid: oids ? oids[v0] : 0, ring, floors: (floors && floors[v0]) || 1, box: boxOf(ring) });
  }
  return (content._plots = out);
}

const oidsOf = (content: any): Set<number> => (content._oids ??= new Set(content.binary.polygons.numericProps.objectid?.value ?? []));

/**
 * Копія масивів тайла зі змінами. Знесена будівля стискається в точку без висоти: кількість вершин лишається, тож трикутники,
 * дахи й номери для вибору не перебудовуються. Тайли без змін повертаються як були.
 */
export function editTile(content: any, data: any, gone: ReadonlySet<number>, lift: ReadonlyMap<number, number>): any {
  if (!gone.size && !lift.size) return data;
  const oids = oidsOf(content), mine: string[] = [];
  for (const o of gone) if (oids.has(o)) mine.push(`${o}`);
  for (const [o, h] of lift) if (oids.has(o)) mine.push(`${o}+${h}`);
  if (!mine.length) return data;
  const at = data.attributes, key = mine.join(), c = content._edit;
  if (c?.key === key && c.pos === at.getPolygon && c.color === at.getFillColor && c.elev === at.getElevation) return c.data;
  const pos = new Float64Array(at.getPolygon.value), elev = new Float32Array(at.getElevation.value);
  const oid = content.binary.polygons.numericProps.objectid.value, src: Uint32Array = content.solid.src, low: Float32Array = content.solid.low;
  const first = new Map<number, number>();
  for (let i = 0; i < src.length; i++) {
    const o = oid[src[i]];
    if (gone.has(o)) {
      let f = first.get(o);
      if (f === undefined) first.set(o, f = i);
      pos[i * 3] = pos[f * 3]; pos[i * 3 + 1] = pos[f * 3 + 1]; pos[i * 3 + 2] = -5; elev[i] = 0;
    } else if (lift.has(o)) { if (low[i] > 0) pos[i * 3 + 2] += lift.get(o)!; else elev[i] += lift.get(o)!; }
  }
  const next = { ...data, attributes: { ...at, getPolygon: { ...at.getPolygon, value: pos }, getElevation: { ...at.getElevation, value: elev } } };
  content._edit = { key, pos: at.getPolygon, color: at.getFillColor, elev: at.getElevation, data: next };
  return next;
}
