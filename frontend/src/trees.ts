// 3D-дерева там, де їх видно зі супутника: клас зелені Sentinel-2 (ground.ts) для кожного пікселя ≈ 12 м, зокрема
// у дворах, на бульварах і схилах, а не лише в позначених в OSM парках. Самих стовбурів на знімку 10 м не видно, тож
// точне місце, розмір і порода — правдоподібні, а не виміряні. Дерева не ростуть на будинках, дорогах і воді (маска з
// контурів будівель і доріг підкладки). Показуються з масштабу 14,5 у радіусі до 2,4 км від центру виду.
import type * as maplibregl from 'maplibre-gl';
import { ensureGreen, greenAt } from './ground';
import { decorLayers, placeDecor } from './decor';
import { quality } from './quality';
import { TreeLayer, type TreeShape } from './render/tree-layer';

export type Tree = { p: [number, number, number]; s: number; h: number; c: [number, number, number]; con: boolean; far: boolean };

const KX = Math.cos((50.45 * Math.PI) / 180) * 111320;
const KY = 110540;
const ORIGIN = [30, 50];
const MIN_ZOOM = 14.5;
const CELL = 9;                  // крок сітки, м
/** Частка клітинок з деревом за класом зелені: немає, трава, окремі дерева, густі крони. */
const DENSITY = [0, 0.05, 0.6, 0.92];
const NEAR_M = 650;              // ближче — детальніша крона

function hash2(x: number, y: number, k: number) {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(k, 0x9e3779b9);
  h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function inRing(x: number, y: number, ring: number[][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inPolygon = (x: number, y: number, rings: number[][][]) => inRing(x, y, rings[0]) && !rings.slice(1).some((r) => inRing(x, y, r));

const GREENS: [number, number, number][] = [[92, 112, 66], [82, 104, 62], [102, 120, 72], [76, 96, 58], [112, 124, 76], [88, 108, 70]];
const CONIFER: [number, number, number][] = [[66, 86, 62], [58, 78, 56], [74, 92, 64]];

// ------------------------------------------------------------------ де не можна садити
/** Маска забудови й доріг довкола центру: крок 3–4 м, 1 — зайнято. Малюється на полотні з контурів тайлів будівель. */
export interface Footprints { pos: Float64Array; rings: ArrayLike<number>; count: number }
const ROAD_W: Record<string, number> = { motorway: 28, trunk: 25, primary: 20, secondary: 15, tertiary: 12, minor: 8, service: 5, rail: 6, transit: 5 };

function buildMask(map: maplibregl.Map, streets: any[], cx: number, cy: number, radius: number, footprints: Footprints[]) {
  const MASK_M = radius > 1300 ? 4 : 3;
  const n = Math.ceil((2 * radius) / MASK_M);
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  const X = (lng: number) => ((lng - ORIGIN[0]) * KX - cx + radius) / MASK_M;
  const Y = (lat: number) => ((lat - ORIGIN[1]) * KY - cy + radius) / MASK_M;
  g.fillStyle = g.strokeStyle = '#fff';
  g.lineJoin = g.lineCap = 'round';
  g.lineWidth = 4 / MASK_M;                       // відступ крони від стіни ≈ 2 м
  g.beginPath();
  for (const f of footprints) {
    for (let r = 0; r + 1 < f.rings.length && f.rings[r + 1] <= f.count; r++) {
      const v0 = f.rings[r], v1 = f.rings[r + 1];
      const x0 = X(f.pos[v0 * 3]), y0 = Y(f.pos[v0 * 3 + 1]);
      if (x0 < -40 || y0 < -40 || x0 > n + 40 || y0 > n + 40) continue;
      g.moveTo(x0, y0);
      for (let v = v0 + 1; v < v1; v++) g.lineTo(X(f.pos[v * 3]), Y(f.pos[v * 3 + 1]));
    }
  }
  g.fill(); g.stroke();                          // контури дір у тайлах ідуть у зворотному напрямку — двори лишаються вільними
  const roads = new Map<number, number[][][]>();
  for (const f of streets) {
    const w = ROAD_W[f.properties.class as string];
    if (!w || f.properties.brunnel === 'tunnel') continue;
    const t = f.geometry;
    const lines = t.type === 'LineString' ? [t.coordinates] : t.type === 'MultiLineString' ? t.coordinates : [];
    const width = f.properties.oneway === 1 ? w * 0.6 : w;
    (roads.get(width) ?? roads.set(width, []).get(width)!).push(...lines);
  }
  for (const [w, lines] of roads) {
    g.lineWidth = (w + 2) / MASK_M;
    g.beginPath();
    for (const l of lines) l.forEach(([lng, lat], i) => (i ? g.lineTo(X(lng), Y(lat)) : g.moveTo(X(lng), Y(lat))));
    g.stroke();
  }
  g.fillStyle = '#fff';
  for (const f of map.querySourceFeatures('openmaptiles', { sourceLayer: 'water' })) {
    const t = f.geometry;
    const polys = t.type === 'Polygon' ? [t.coordinates] : t.type === 'MultiPolygon' ? t.coordinates : [];
    g.beginPath();
    for (const rings of polys) for (const ring of rings) ring.forEach(([lng, lat], i) => (i ? g.lineTo(X(lng), Y(lat)) : g.moveTo(X(lng), Y(lat))));
    g.fill('evenodd');
  }
  const px = g.getImageData(0, 0, n, n).data;
  return (x: number, y: number) => {
    const ix = Math.floor((x - cx + radius) / MASK_M), iy = Math.floor((y - cy + radius) / MASK_M);
    return ix < 0 || iy < 0 || ix >= n || iy >= n || px[(iy * n + ix) * 4 + 3] > 90;
  };
}

// ------------------------------------------------------------------ розсіювання
let trees: Tree[] = [];
let layersCache: Tree[][] = [];
let version = 0;

const viewRadius = (zoom: number) => Math.min(quality().treeRadius, 1700 * 2 ** (16 - zoom));

/**
 * Дерева за виміряною зеленню: світова сітка з кроком 9 м; у клітинці з густими кронами дерево є майже завжди,
 * з окремими деревами — трохи частіше ніж у кожній другій. Клітинка завжди дає те саме дерево.
 */
function scatter(map: maplibregl.Map, streets: any[], footprints: Footprints[]): Tree[] {
  if (map.getZoom() < MIN_ZOOM || !map.getSource('openmaptiles')) return [];
  const c = map.getCenter();
  const radius = viewRadius(map.getZoom());
  const cx = (c.lng - ORIGIN[0]) * KX, cy = (c.lat - ORIGIN[1]) * KY;
  const blocked = buildMask(map, streets, cx, cy, radius, footprints);
  // хвойні — лише там, де OSM позначає ліс: у Києві це переважно соснові масиви на околицях
  const woods: { rings: number[][][]; box: number[] }[] = [];
  for (const f of map.querySourceFeatures('openmaptiles', { sourceLayer: 'landcover', filter: ['==', ['get', 'class'], 'wood'] })) {
    const g = f.geometry;
    for (const rings of g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []) {
      const xs = rings[0].map((p) => p[0]), ys = rings[0].map((p) => p[1]);
      woods.push({ rings, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
    }
  }
  const inWood = (x: number, y: number) => woods.some((w) => x >= w.box[0] && x <= w.box[2] && y >= w.box[1] && y <= w.box[3] && inPolygon(x, y, w.rings));
  const out: Tree[] = [];
  const onTerrain = !!map.getTerrain(); // з рельєфом — дерево на поверхні землі (висота вже з перебільшенням)
  const near2 = NEAR_M * NEAR_M;
  for (let iy = Math.floor((cy - radius) / CELL); iy <= (cy + radius) / CELL; iy++) {
    for (let ix = Math.floor((cx - radius) / CELL); ix <= (cx + radius) / CELL; ix++) {
      const r1 = hash2(ix, iy, 1), r2 = hash2(iy, ix, 12);
      const x = (ix + 0.08 + 0.84 * r1) * CELL, y = (iy + 0.08 + 0.84 * r2) * CELL;
      const d2 = (x - cx) ** 2 + (y - cy) ** 2;
      if (d2 > radius * radius) continue;
      const lng = ORIGIN[0] + x / KX, lat = ORIGIN[1] + y / KY;
      const g = greenAt(lng, lat);
      if (!g) continue;
      const r3 = hash2(ix + 7, iy - 3, 6);
      if (r3 > DENSITY[g] || blocked(x, y)) continue;
      const r4 = hash2(ix - 5, iy + 9, 3);
      const con = r4 < 0.6 && g === 3 && inWood(lng, lat);
      const h = con ? 15 + 9 * r1 : g === 3 ? 10 + 9 * r2 : 6 + 7 * r2;
      const pal = con ? CONIFER : GREENS;
      const k = 0.88 + 0.24 * hash2(ix, iy, 21);      // дерева різні за тоном, інакше ліс виглядає візерунком
      const col = pal[Math.floor(r1 * 997) % pal.length].map((v) => Math.min(255, Math.round(v * k))) as [number, number, number];
      out.push({ p: [lng, lat, onTerrain ? map.queryTerrainElevation([lng, lat]) ?? 0 : 0], h, s: con ? h * 0.55 : h * (0.62 + 0.28 * r4), c: col, con, far: d2 > near2 });
    }
  }
  const most = quality().trees;
  if (out.length > most) {
    const d = (t: Tree) => ((t.p[0] - c.lng) * KX) ** 2 + ((t.p[1] - c.lat) * KY) ** 2;
    out.sort((a, b) => d(a) - d(b));
    out.length = most;
  }
  return out;
}

let schedule: () => void = () => {};
/** Перерахувати дерева (з'явилися нові тайли будівель тощо). */
export const refreshTrees = () => schedule();

/** Перераховує дерева після руху карти (з затримкою) і просить перемалювати шари. */
export function initTrees(map: maplibregl.Map, footprints: () => Footprints[], rerender: () => void) {
  let timer = 0;
  // Перерахунок коштує десятки мілісекунд (на телефоні — сотні), тож після обертання чи короткого зсуву, коли нових
  // тайлів немає, лишаються ті самі дерева.
  let source = 0, last: { source: number; lng: number; lat: number; radius: number } | null = null;
  const same = () => {
    if (!last || last.source !== source) return false;
    const c = map.getCenter(), radius = map.getZoom() < MIN_ZOOM ? 0 : viewRadius(map.getZoom());
    if (!radius || !last.radius) return radius === last.radius;
    return Math.hypot((c.lng - last.lng) * KX, (c.lat - last.lat) * KY) < Math.min(radius * 0.15, 200) && Math.abs(radius / last.radius - 1) < 0.25;
  };
  const update = async () => {
    if (same()) return;
    if (map.getZoom() >= MIN_ZOOM) { const c = map.getCenter(); await ensureGreen(c.lng, c.lat, viewRadius(map.getZoom())); }
    if (map.isMoving()) return;                        // новий рух: дерева перерахує наступний moveend
    const c = map.getCenter();
    last = { source, lng: c.lng, lat: c.lat, radius: map.getZoom() < MIN_ZOOM ? 0 : viewRadius(map.getZoom()) };
    const streets = last.radius && map.getSource('openmaptiles') ? map.querySourceFeatures('openmaptiles', { sourceLayer: 'transportation' }) : [];
    const next = scatter(map, streets, footprints());
    if (!next.length && !trees.length && !streets.length) return;
    placeDecor(streets, c.lng, c.lat, Math.min(last.radius, 1700), (lon, lat) => (map.getTerrain() ? map.queryTerrainElevation([lon, lat]) ?? 0 : 0));
    trees = next;
    version++;
    layersCache = [];
    rerender();
  };
  const later = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void update(), 250); };
  schedule = () => { source++; later(); };
  map.on('moveend', later);
  map.on('sourcedata', (e: any) => { if ((e.sourceId === 'openmaptiles' || (e.sourceId === 'dem' && map.getTerrain())) && e.isSourceLoaded && e.tile) schedule(); });
  map.on('terrain', schedule);
  schedule();
}

export function treeCount() { return trees.length; }

/** Дерева, посаджені у грі: ті самі крони, що й у міста. */
export const plantedTrees = (data: Tree[]): any => new TreeLayer({ id: 'trees-game', data, shape: 'near' });

/** Шари дерев (листяні й хвойні), авто й ліхтарів; ті самі об'єкти, доки дерева не перераховано, — без повторного завантаження в GPU. */
export function treeLayers(): any[] {
  if (!trees.length) return decorLayers();
  // Дані кешуються, а шари створюються щоразу: deck.gl не дозволяє повторно додати вже знятий екземпляр
  // шару (після вимкнення реалістичного режиму чи аналізу), тоді як новий опис з тими самими
  // даними нічого не перераховує.
  if (!layersCache.length) layersCache = [trees.filter((t) => !t.con && !t.far), trees.filter((t) => !t.con && t.far), trees.filter((t) => t.con)];
  return [...(['near', 'far', 'conifer'] as TreeShape[]).map((shape, i) =>
    new TreeLayer({ id: `trees-${shape}-${version}`, data: layersCache[i], shape, castShadow: shape !== 'far' || quality().farTreeShadows })), ...decorLayers()];
}
