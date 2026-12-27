// Підписи місцевостей над 3D-будівлями: підписи підкладки MapLibre лежать під полотном deck.gl, і будинки їх
// перекривають. Ті самі назви (шар place векторної підкладки) малює TextLayer; ближчі до центру важливіші, накладені
// приховуються. Назви вулиць у повній сцені (render/) — так само поверх картинки: на землі вони читалися б як фарба.
import { TextLayer } from '@deck.gl/layers';
import type * as maplibregl from 'maplibre-gl';

interface Label { name: string; pos: [number, number]; rank: number }
const RANK: Record<string, number> = { city: 0, town: 1, suburb: 2, village: 3, quarter: 4, neighbourhood: 5, hamlet: 6 };
const FONT = '"Golos Text", "Segoe UI", system-ui, sans-serif';
const SOURCE = 'openmaptiles';                     // векторна підкладка (basemap.ts)
let data: Label[] = [];
let key = '';
let streets: { name: string; pos: [number, number]; big: boolean }[] = [];
const STREET_RANK: Record<string, number> = { motorway: 0, trunk: 0, primary: 0, secondary: 1, tertiary: 2, minor: 3, pedestrian: 3 };

/** Оновити список після руху карти. Повертає true, якщо підписи змінилися. */
export function refreshLabels(map: maplibregl.Map): boolean {
  if (!map.getSource(SOURCE)) return false;
  const zoom = map.getZoom(), named = refreshStreets(map, zoom);
  const seen = new Map<string, Label>();
  for (const f of map.querySourceFeatures(SOURCE, { sourceLayer: 'place' })) {
    const p: any = f.properties;
    const name = p['name:uk'] ?? p.name;
    const cls = RANK[p.class];
    if (!name || cls == null || f.geometry.type !== 'Point') continue;
    if ((cls > 4 && zoom < 13) || (cls === 0 && zoom >= 13)) continue;
    if (!seen.has(name)) seen.set(name, { name, pos: f.geometry.coordinates as [number, number], rank: cls * 100 + (p.rank ?? 50) });
  }
  const placed: { x: number; y: number; w: number }[] = [];
  const { clientWidth: W, clientHeight: H } = map.getContainer();
  const next = [...seen.values()].sort((a, b) => a.rank - b.rank).filter((l) => {
    const { x, y } = map.project(l.pos);
    const w = l.name.length * 4.6 + 14;
    if (x < -60 || y < 70 || x > W + 60 || y > H) return false;
    if (placed.some((q) => Math.abs(q.x - x) < q.w + w && Math.abs(q.y - y) < 34)) return false;
    placed.push({ x, y, w });
    return placed.length <= 26;
  });
  const k = next.map((l) => l.name).sort().join('|');
  if (k === key) return named;
  key = k; data = next;
  return true;
}

/** Назви вулиць у виді: середина кожного відрізка, важливіші вулиці й ближчі до глядача — першими. */
function refreshStreets(map: maplibregl.Map, zoom: number): boolean {
  const found: { name: string; pos: [number, number]; rank: number; x: number; y: number }[] = [];
  const { clientWidth: W, clientHeight: H } = map.getContainer();
  if (zoom >= 14.8) for (const f of map.querySourceFeatures(SOURCE, { sourceLayer: 'transportation_name' })) {
    const p: any = f.properties, rank = STREET_RANK[p.class], name = p['name:uk'] ?? p.name, g = f.geometry;
    if (!name || rank == null || rank > (zoom >= 16.4 ? 3 : 2)) continue;
    for (const line of g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []) {
      const pos = line[line.length >> 1] as [number, number], { x, y } = map.project(pos);
      if (x > 60 && x < W - 60 && y > H * 0.24 && y < H - 40) found.push({ name, pos, rank: rank * 1000 + Math.hypot(x - W / 2, y - H * 0.62), x, y });
    }
  }
  const placed: typeof found = [];
  for (const l of found.sort((a, b) => a.rank - b.rank)) {
    if (placed.length >= 16) break;
    const w = l.name.length * 3.6 + 12;
    if (placed.some((q) => (q.name === l.name ? Math.hypot(q.x - l.x, q.y - l.y) < 520 : Math.abs(q.x - l.x) < w + q.name.length * 3.6 + 12 && Math.abs(q.y - l.y) < 34))) continue;
    placed.push(l);
  }
  const same = placed.length === streets.length && placed.every((l, i) => l.name === streets[i].name && l.pos[0] === streets[i].pos[0]);
  if (!same) streets = placed.map((l) => ({ name: l.name, pos: l.pos, big: l.rank < 1000 }));
  return !same;
}

/** Підписи точок аналізу, що не накладаються: ближчі в списку важливіші, решта чекає наближення. */
export function declutter<T extends { p: number[]; label: string; big?: boolean }>(map: maplibregl.Map, pts: T[]): T[] {
  const placed: { x: number; y: number; w: number }[] = [];
  return pts.filter((d) => {
    if (!d.label || d.big) return !!d.label;
    const { x, y } = map.project(d.p as [number, number]);
    const w = d.label.length * 3.8 + 8;
    if (placed.some((q) => Math.abs(q.x - x) < q.w + w && Math.abs(q.y - y) < 24)) return false;
    placed.push({ x, y, w });
    return true;
  });
}

export function labelLayer(dark: boolean, ground: (lon: number, lat: number) => number, groundKey: number) {
  return new TextLayer<Label>({
    id: 'labels', data, pickable: false,
    getPosition: (d) => [...d.pos, 40 + ground(...d.pos)],
    getText: (d) => d.name,
    getSize: (d) => (d.rank < 200 ? 19 : d.rank < 400 ? 15 : 13),
    getColor: dark ? [240, 236, 224, 255] : [38, 46, 43, 255],
    outlineWidth: 5, outlineColor: dark ? [18, 24, 34, 235] : [252, 251, 247, 235],
    fontFamily: FONT, fontWeight: 600, characterSet: 'auto', fontSettings: { sdf: true, fontSize: 48, buffer: 8, radius: 14 },
    parameters: { depthCompare: 'always', depthWriteEnabled: false } as any,
    updateTriggers: { getColor: [dark], getPosition: [groundKey] },
  });
}

export function streetLayer() {
  return new TextLayer<(typeof streets)[number]>({
    id: 'street-names', data: streets, pickable: false,
    getPosition: (d) => [d.pos[0], d.pos[1], 3], getText: (d) => d.name, getSize: (d) => (d.big ? 13 : 12),
    getColor: [255, 255, 255, 240], outlineWidth: 4, outlineColor: [22, 26, 30, 190],
    fontFamily: FONT, fontWeight: 600, characterSet: 'auto', fontSettings: { sdf: true, fontSize: 48, buffer: 8, radius: 14 },
    parameters: { depthCompare: 'always', depthWriteEnabled: false } as any,
  });
}
