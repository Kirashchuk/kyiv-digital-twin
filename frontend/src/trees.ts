// 3D-дерева в лісах, парках, скверах і на кладовищах — з відкритих даних підкладки (OpenStreetMap через
// OpenMapTiles/OpenFreeMap: landcover wood/grass, park, landuse cemetery). Окремих дерев у цих тайлах немає,
// тож дерева розсіюються детерміновано: світова сітка з кроком за типом зелені, точка в клітинці — за хешем,
// лишаються ті, що всередині полігону. Та сама клітинка завжди дає те саме дерево, тож під час руху карти
// ліс не «перемішується». Показуються з масштабу 14,5 у радіусі ~2 км від центру виду.
import { SimpleMeshLayer } from '@deck.gl/mesh-layers';
import type * as maplibregl from 'maplibre-gl';

type Tree = { p: [number, number, number]; s: number; h: number; c: [number, number, number]; con: boolean };

const KX = Math.cos((50.45 * Math.PI) / 180) * 111320;
const KY = 110540;
const ORIGIN = [30, 50];
const MAX_TREES = 45000;
const MIN_ZOOM = 14.5;

/** Крок сітки, м, і частка хвойних — за типом зелені. */
const KINDS = {
  wood: { cell: 11, conifer: 0.35 },
  park: { cell: 15, conifer: 0.12 },
  cemetery: { cell: 14, conifer: 0.25 },
  grass: { cell: 40, conifer: 0.1 },
} as const;
type Kind = keyof typeof KINDS;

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

const GREENS: [number, number, number][] = [[86, 128, 62], [74, 116, 58], [98, 138, 70], [66, 104, 54], [110, 142, 74], [80, 120, 70]];
const CONIFER: [number, number, number][] = [[52, 88, 58], [46, 80, 52], [60, 96, 62]];

// ------------------------------------------------------------------ сітки дерев
/** Ікосфера (1 поділ) з легким «шумом» вершин — округла крона; плюс шестигранний стовбур. */
function broadleafMesh() {
  const t = (1 + Math.sqrt(5)) / 2;
  let v: number[][] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const mid = new Map<string, number>();
  const m = (a: number, b: number) => {
    const key = a < b ? `${a}_${b}` : `${b}_${a}`;
    if (!mid.has(key)) { v.push(v[a].map((x, i) => (x + v[b][i]) / 2)); mid.set(key, v.length - 1); }
    return mid.get(key)!;
  };
  f = f.flatMap(([a, b, c]) => { const ab = m(a, b), bc = m(b, c), ca = m(c, a); return [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]]; });
  v = v.map((p, i) => { const l = Math.hypot(...p); const k = (0.9 + 0.2 * hash2(i, 7, 3)) / l; return p.map((x) => x * k); });
  // крона: центр на висоті 0.62, радіус 0.42 (у частках висоти дерева); стовбур — до 0.35
  const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [];
  for (const p of v) {
    pos.push(p[0] * 0.42, p[1] * 0.42, 0.62 + p[2] * 0.38);
    const l = Math.hypot(...p); nor.push(p[0] / l, p[1] / l, p[2] / l);
    col.push(1, 1, 1);
  }
  for (const tri of f) idx.push(...tri);
  addTrunk(pos, nor, col, idx, 0.045, 0.32);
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

const BROADLEAF = broadleafMesh();
const CONIFER_MESH = coniferMesh();

// ------------------------------------------------------------------ розсіювання
let trees: Tree[] = [];
let layersCache: Tree[][] = [];
let version = 0;

function scatter(map: maplibregl.Map): Tree[] {
  if (map.getZoom() < MIN_ZOOM || !map.getSource('openmaptiles')) return [];
  const c = map.getCenter();
  const radius = Math.min(2600, 1800 * 2 ** (16 - map.getZoom()));
  const cx = (c.lng - ORIGIN[0]) * KX, cy = (c.lat - ORIGIN[1]) * KY;
  const groups: [Kind, any[]][] = [
    ['wood', map.querySourceFeatures('openmaptiles', { sourceLayer: 'landcover', filter: ['==', ['get', 'class'], 'wood'] })],
    ['park', [
      ...map.querySourceFeatures('openmaptiles', { sourceLayer: 'park' }),
      ...map.querySourceFeatures('openmaptiles', { sourceLayer: 'landcover', filter: ['all', ['==', ['get', 'class'], 'grass'], ['in', ['get', 'subclass'], ['literal', ['park', 'garden', 'village_green', 'recreation_ground']]]] }),
    ]],
    ['cemetery', map.querySourceFeatures('openmaptiles', { sourceLayer: 'landuse', filter: ['==', ['get', 'class'], 'cemetery'] })],
    ['grass', map.querySourceFeatures('openmaptiles', { sourceLayer: 'landcover', filter: ['all', ['==', ['get', 'class'], 'grass'], ['!', ['in', ['get', 'subclass'], ['literal', ['park', 'garden', 'village_green', 'recreation_ground', 'golf_course', 'allotments']]]]] })],
  ];
  const seen = new Set<string>();
  const out: Tree[] = [];
  const onTerrain = !!map.getTerrain(); // з рельєфом — дерево на поверхні землі (висота вже з перебільшенням)
  for (const [kind, feats] of groups) {
    const { cell, conifer } = KINDS[kind];
    const k = Object.keys(KINDS).indexOf(kind);
    for (const f of feats) {
      const g = f.geometry;
      const polys: number[][][][] = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      for (const rings of polys) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const [lng, lat] of rings[0]) {
          const x = (lng - ORIGIN[0]) * KX, y = (lat - ORIGIN[1]) * KY;
          x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        }
        x0 = Math.max(x0, cx - radius); x1 = Math.min(x1, cx + radius);
        y0 = Math.max(y0, cy - radius); y1 = Math.min(y1, cy + radius);
        if (x0 > x1 || y0 > y1) continue;
        for (let iy = Math.floor(y0 / cell); iy <= Math.floor(y1 / cell); iy++) {
          for (let ix = Math.floor(x0 / cell); ix <= Math.floor(x1 / cell); ix++) {
            const key = `${k}:${ix}:${iy}`;
            if (seen.has(key)) continue;
            const r1 = hash2(ix, iy, k), r2 = hash2(iy, ix, k + 11);
            const x = (ix + 0.1 + 0.8 * r1) * cell, y = (iy + 0.1 + 0.8 * r2) * cell;
            if ((x - cx) ** 2 + (y - cy) ** 2 > radius * radius) continue;
            const lng = ORIGIN[0] + x / KX, lat = ORIGIN[1] + y / KY;
            if (!inPolygon(lng, lat, rings)) continue;
            seen.add(key);
            const r3 = hash2(ix + 7, iy - 3, k + 5);
            const con = r3 < conifer;
            const h = con ? 13 + 10 * r1 : 8 + 9 * r2;
            const pal = con ? CONIFER : GREENS;
            out.push({ p: [lng, lat, onTerrain ? map.queryTerrainElevation([lng, lat]) ?? 0 : 0], h, s: con ? h * 0.75 : h * (0.7 + 0.25 * r3), c: pal[Math.floor(r1 * 997) % pal.length], con });
          }
        }
      }
    }
  }
  if (out.length > MAX_TREES) {
    out.sort((a, b) => ((a.p[0] - c.lng) * KX) ** 2 + ((a.p[1] - c.lat) * KY) ** 2 - (((b.p[0] - c.lng) * KX) ** 2 + ((b.p[1] - c.lat) * KY) ** 2));
    out.length = MAX_TREES;
  }
  return out;
}

/** Перераховує дерева після руху карти (з затримкою) і просить перемалювати шари. */
export function initTrees(map: maplibregl.Map, rerender: () => void) {
  let timer = 0;
  const update = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      const next = scatter(map);
      if (!next.length && !trees.length) return;
      trees = next;
      version++;
      layersCache = [];
      rerender();
    }, 250);
  };
  map.on('moveend', update);
  map.on('sourcedata', (e: any) => { if ((e.sourceId === 'openmaptiles' || (e.sourceId === 'dem' && map.getTerrain())) && e.isSourceLoaded && e.tile) update(); });
  map.on('terrain', update);
  update();
}

export function treeCount() { return trees.length; }

/** Шари дерев (листяні й хвойні); ті самі об'єкти, доки дерева не перераховано, — без повторного завантаження в GPU. */
const TREE_PROPS = {
  sizeScale: 1, pickable: false, getPosition: (d: Tree) => d.p, getColor: (d: Tree) => d.c,
  getScale: (d: Tree) => [d.s, d.s, d.h], material: { ambient: 0.45, diffuse: 0.7, shininess: 4, specularColor: [20, 24, 20] },
};

export function treeLayers(): any[] {
  if (!trees.length) return [];
  // Дані кешуються, а шари створюються щоразу: deck.gl не дозволяє повторно додати вже знятий екземпляр
  // шару (після вимкнення реалістичного режиму чи сценарію покриття), тоді як новий опис з тими самими
  // даними нічого не перераховує.
  if (!layersCache.length) layersCache = [trees.filter((t) => !t.con), trees.filter((t) => t.con)];
  return [
    new SimpleMeshLayer({ ...TREE_PROPS, id: `trees-broadleaf-${version}`, data: layersCache[0], mesh: BROADLEAF as any } as any),
    new SimpleMeshLayer({ ...TREE_PROPS, id: `trees-conifer-${version}`, data: layersCache[1], mesh: CONIFER_MESH as any } as any),
  ];
}
