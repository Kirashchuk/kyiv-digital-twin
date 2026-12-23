// 3D-дерева там, де їх видно зі супутника: клас зелені Sentinel-2 (ground.ts) для кожного пікселя ≈ 12 м, зокрема
// у дворах, на бульварах і схилах, а не лише в позначених в OSM парках. Самих стовбурів на знімку 10 м не видно, тож
// точне місце, розмір і порода — правдоподібні, а не виміряні. Дерева не ростуть на будинках, дорогах і воді (маска з
// контурів будівель і доріг підкладки). Показуються з масштабу 14,5 у радіусі до 2,4 км від центру виду.
import { SimpleMeshLayer } from '@deck.gl/mesh-layers';
import type * as maplibregl from 'maplibre-gl';
import { ensureGreen, greenAt } from './ground';
import { quality } from './quality';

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

// ------------------------------------------------------------------ сітки дерев
const ICO: { v: number[][]; f: number[][] } = (() => {
  const t = (1 + Math.sqrt(5)) / 2, l = Math.hypot(1, t);
  return {
    v: [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((p) => p.map((x) => x / l)),
    f: [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
      [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]],
  };
})();

/** Кулясті «жмути» листя: [x, y, z, радіус, стиснення по висоті] у частках висоти дерева. */
type Blob = [number, number, number, number, number];
const CROWN: Blob[] = [[0, 0, 0.66, 0.36, 0.9], [0.2, 0.08, 0.52, 0.26, 0.85], [-0.17, 0.15, 0.5, 0.27, 0.85], [-0.02, -0.21, 0.55, 0.26, 0.9]];
const CROWN_FAR: Blob[] = [[0, 0, 0.6, 0.42, 0.95]];

/**
 * Крона з кількох неоднакових жмутів листя (одна куля виглядала «льодяником»), знизу темніша — як у власній тіні;
 * нормалі — від центру крони, тож жмути освітлюються як одне дерево. Стовбур — лише в ближніх.
 */
function broadleafMesh(blobs: Blob[], trunk: boolean) {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [];
  blobs.forEach(([bx, by, bz, r, sq], b) => {
    const base = pos.length / 3;
    ICO.v.forEach((p, i) => {
      const k = r * (0.86 + 0.28 * hash2(i, b, 3));
      const x = bx + p[0] * k, y = by + p[1] * k, z = bz + p[2] * k * sq;
      pos.push(x, y, z);
      const n = [x * 0.6 + p[0] * 0.4, y * 0.6 + p[1] * 0.4, (z - 0.42) * 0.8 + p[2] * 0.4], l = Math.hypot(...n) || 1;
      nor.push(n[0] / l, n[1] / l, n[2] / l);
      const v = 0.56 + 0.5 * Math.min(1, Math.max(0, (z - 0.25) / 0.7)) + 0.08 * (hash2(i, b, 9) - 0.5);
      col.push(v, v, v * 0.94);
    });
    for (const [a, c, d] of ICO.f) idx.push(base + a, base + c, base + d);
  });
  if (trunk) addTrunk(pos, nor, col, idx, 0.028, 0.32);
  return mesh(pos, nor, col, idx);
}

/** Ялина/сосна: два конуси й стовбур. */
function coniferMesh() {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [];
  const cone = (z0: number, z1: number, r: number) => {
    const base = pos.length / 3;
    const seg = 8;
    pos.push(0, 0, z1); nor.push(0, 0, 1); col.push(1, 1, 1);
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      pos.push(Math.cos(a) * r, Math.sin(a) * r, z0);
      const nz = r / (z1 - z0);
      const l = Math.hypot(1, nz);
      nor.push(Math.cos(a) / l, Math.sin(a) / l, nz / l);
      col.push(1, 1, 1);
    }
    for (let i = 0; i < seg; i++) idx.push(base, base + 1 + i, base + 1 + ((i + 1) % seg));
  };
  cone(0.18, 0.72, 0.26);
  cone(0.45, 1.0, 0.19);
  addTrunk(pos, nor, col, idx, 0.04, 0.22);
  return mesh(pos, nor, col, idx);
}

function addTrunk(pos: number[], nor: number[], col: number[], idx: number[], r: number, h: number) {
  const base = pos.length / 3;
  const seg = 6;
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    pos.push(c * r, s * r, 0, c * r, s * r, h);
    nor.push(c, s, 0, c, s, 0);
    // колір вершин множиться на колір екземпляра (зелений) — стовбур виходить темно-коричневим
    col.push(0.75, 0.55, 0.45, 0.75, 0.55, 0.45);
  }
  for (let i = 0; i < seg; i++) {
    const a = base + i * 2, b = base + ((i + 1) % seg) * 2;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
}

const mesh = (pos: number[], nor: number[], col: number[], idx: number[]) => ({
  attributes: {
    POSITION: { value: new Float32Array(pos), size: 3 },
    NORMAL: { value: new Float32Array(nor), size: 3 },
    COLOR_0: { value: new Float32Array(col), size: 3 },
  },
  indices: { value: new Uint16Array(idx), size: 1 },
});

const BROADLEAF = broadleafMesh(CROWN, true);
const BROADLEAF_FAR = broadleafMesh(CROWN_FAR, false);
const CONIFER_MESH = coniferMesh();

// ------------------------------------------------------------------ де не можна садити
/** Маска забудови й доріг довкола центру: крок 3–4 м, 1 — зайнято. Малюється на полотні з контурів тайлів будівель. */
export interface Footprints { pos: Float64Array; rings: ArrayLike<number>; count: number }
const ROAD_W: Record<string, number> = { motorway: 28, trunk: 25, primary: 20, secondary: 15, tertiary: 12, minor: 8, service: 5, rail: 6, transit: 5 };

function buildMask(map: maplibregl.Map, cx: number, cy: number, radius: number, footprints: Footprints[]) {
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
  for (const f of map.querySourceFeatures('openmaptiles', { sourceLayer: 'transportation' })) {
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
function scatter(map: maplibregl.Map, footprints: Footprints[]): Tree[] {
  if (map.getZoom() < MIN_ZOOM || !map.getSource('openmaptiles')) return [];
  const c = map.getCenter();
  const radius = viewRadius(map.getZoom());
  const cx = (c.lng - ORIGIN[0]) * KX, cy = (c.lat - ORIGIN[1]) * KY;
  const blocked = buildMask(map, cx, cy, radius, footprints);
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
    const next = scatter(map, footprints());
    if (!next.length && !trees.length) return;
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

/** Шари дерев (листяні й хвойні); ті самі об'єкти, доки дерева не перераховано, — без повторного завантаження в GPU. */
const TREE_PROPS = {
  sizeScale: 1, pickable: false, getPosition: (d: Tree) => d.p, getColor: (d: Tree) => d.c,
  getScale: (d: Tree) => [d.s, d.s, d.h], material: { ambient: 0.55, diffuse: 0.62, shininess: 2, specularColor: [8, 10, 8] },
};

/** Дерева, посаджені у грі: ті самі сітки крон, що й у міста. */
export const plantedTrees = (data: Tree[]): any => new SimpleMeshLayer({ ...TREE_PROPS, id: 'trees-game', data, mesh: BROADLEAF as any } as any);

export function treeLayers(): any[] {
  if (!trees.length) return [];
  // Дані кешуються, а шари створюються щоразу: deck.gl не дозволяє повторно додати вже знятий екземпляр
  // шару (після вимкнення реалістичного режиму чи аналізу), тоді як новий опис з тими самими
  // даними нічого не перераховує.
  if (!layersCache.length) layersCache = [trees.filter((t) => !t.con && !t.far), trees.filter((t) => !t.con && t.far), trees.filter((t) => t.con)];
  return ([['near', BROADLEAF], ['far', BROADLEAF_FAR], ['conifer', CONIFER_MESH]] as const).map(([id, m], i) =>
    new SimpleMeshLayer({ ...TREE_PROPS, id: `trees-${id}-${version}`, data: layersCache[i], mesh: m as any } as any));
}
