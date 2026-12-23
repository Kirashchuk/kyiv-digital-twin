// Підписи місцевостей над 3D-будівлями: підписи підкладки MapLibre лежать під полотном deck.gl, і будинки їх
// перекривають. Ті самі назви (шар place векторної підкладки) малює TextLayer; ближчі до центру важливіші, накладені
// приховуються.
import { TextLayer } from '@deck.gl/layers';
import type * as maplibregl from 'maplibre-gl';

interface Label { name: string; pos: [number, number]; rank: number }
const RANK: Record<string, number> = { city: 0, town: 1, suburb: 2, village: 3, quarter: 4, neighbourhood: 5, hamlet: 6 };
const FONT = '"Golos Text", "Segoe UI", system-ui, sans-serif';
const SOURCE = 'openmaptiles';                     // векторна підкладка (basemap.ts)
let data: Label[] = [];
let key = '';

/** Оновити список після руху карти. Повертає true, якщо підписи змінилися. */
export function refreshLabels(map: maplibregl.Map): boolean {
  if (!map.getSource(SOURCE)) return false;
  const zoom = map.getZoom();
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
  if (k === key) return false;
  key = k; data = next;
  return true;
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
