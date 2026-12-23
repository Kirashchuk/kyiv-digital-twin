// Як гра виглядає на карті: нові будівлі тим самим шаром, що й місто (ростуть поверхами, поки будуються), крани,
// знаки послуг, посаджені дерева; парки, двори й стежки — заливкою і лініями підкладки, тож лежать на рельєфі.
import type { Layer } from '@deck.gl/core';
import { IconLayer } from '@deck.gl/layers';
import type * as maplibregl from 'maplibre-gl';
import { heightFor, WIN } from '../appearance';
import { BuildingLayer } from '../building-layer';
import { plantedTrees, type Tree } from '../trees';
import { whereOf, type Game, type Project } from './core';
import { toLL, toXY } from './frame';
import { pin } from './icons';
import { toolOf } from './rules';
import { area, boxOf, centroid, inset, inside } from './shapes';
import type { XY } from './world';

type RGB = [number, number, number];
const WALLS: RGB[] = [[214, 196, 170], [226, 220, 208], [186, 142, 116], [204, 208, 204], [222, 206, 178], [168, 158, 146], [232, 226, 214], [196, 176, 158]];
const ROOFS: RGB[] = [[126, 124, 120], [146, 142, 134], [112, 116, 118]];
const CONCRETE: RGB = [182, 178, 170];
const LOOK: Record<string, { wall: RGB; roof: RGB; win: number }> = {
  kindergarten: { wall: [236, 190, 104], roof: [150, 116, 84], win: WIN.institution }, school: { wall: [226, 178, 142], roof: [140, 128, 118], win: WIN.institution },
  clinic: { wall: [226, 234, 234], roof: [132, 150, 152], win: WIN.institution }, shelter: { wall: [164, 166, 158], roof: [128, 146, 110], win: WIN.none },
  water: { wall: [150, 184, 196], roof: [92, 128, 142], win: WIN.none }, grocery: { wall: [214, 216, 210], roof: [140, 142, 140], win: WIN.retail },
  metro: { wall: [200, 208, 212], roof: [96, 112, 122], win: WIN.retail },
};
const rnd = (a: number, b: number) => { const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453; return s - Math.floor(s); };

export interface Item { ring: XY[]; h: number; top: number; wall: RGB; roof: RGB; style: [number, number, number, number]; project: number; home: number }

/** Скільки проєкту вже збудовано, 0…1. */
export const progressOf = (p: Project, now: number) => (p.done ? 1 : Math.min(0.98, Math.max(0.04, (now - p.at) / Math.max(1, p.ready - p.at))));

/** Квартал будується чергами: кожен наступний будинок починають трохи пізніше. */
const stage = (k: number, i: number, n: number) => (k >= 1 || n < 2 ? k : Math.min(0.98, Math.max(0.02, k * 1.5 - (i / (n - 1)) * 0.5)));

/** Будівлі гри; paint — колір аналізу для житлових (за номером у World) або null. */
export function itemsOf(game: Game, now: number, paint: ((home: number) => RGB | null) | null): Item[] {
  const out: Item[] = [];
  for (const p of game.projects) {
    const s = p.spec, k = progressOf(p, now);
    const add = (ring: XY[], floors: number, look: { wall: RGB; roof: RGB; win: number }, home: number, done = k) => {
      const top = heightFor(floors), c = paint ? (home >= 0 ? paint(home) : null) ?? [226, 222, 213] as RGB : null, seed = Math.floor(rnd(ring[0][0], ring[0][1]) * 255);
      out.push({ ring, top, h: Math.max(1.2, top * done), wall: c ?? (p.done ? look.wall : CONCRETE), roof: c ?? (p.done ? look.roof : CONCRETE), style: [p.done && !c ? look.win : 0, seed, (seed * 7) % 255, 0], project: p.id, home });
    };
    if (s.k === 'home') s.blocks.forEach((b, i) => {
      const r = Math.floor(rnd(b.ring[0][0] + 3, b.ring[0][1]) * 97) + (s.blocks.length > 1 ? p.id : 0);
      add(b.ring, b.floors, { wall: WALLS[r % WALLS.length], roof: ROOFS[r % ROOFS.length], win: b.floors <= 3 ? WIN.house : b.floors >= 16 ? WIN.tower : WIN.modern }, p.homes[i]?.i ?? -1, stage(k, i, s.blocks.length));
    });
    if (s.k === 'service' && toolOf(s.tool).size) add(s.ring, s.floors, LOOK[s.tool] ?? LOOK.clinic, -1);
  }
  return out;
}

const parks = new Map<string, Tree[]>();
/** Дерева парку: нерівна сітка всередині контуру, кожне завжди на тому самому місці. */
function treesOf(ring: XY[], step: number, keep: number): Tree[] {
  const key = `${ring[0]}${ring.length}${step}`;
  let t = parks.get(key);
  if (t) return t;
  t = [];
  const [x0, y0, x1, y1] = boxOf(ring), core = inset(ring, 3) ?? ring;
  for (let i = Math.floor(x0 / step); i <= x1 / step; i++) for (let j = Math.floor(y0 / step); j <= y1 / step; j++) {
    const a = rnd(i, j), b = rnd(j + 5, i), p: XY = [(i + 0.1 + 0.8 * a) * step, (j + 0.1 + 0.8 * b) * step];
    if (rnd(i + 9, j - 4) > keep || !inside(p, core) || t.length > 1500) continue;
    const h = 6 + 6 * b, k = 0.9 + 0.2 * a;
    t.push({ p: [...toLL(p), 0], h, s: h * (0.62 + 0.2 * a), c: [96 * k, 124 * k, 70 * k].map(Math.round) as RGB, con: false, far: false });
  }
  parks.set(key, t);
  return t;
}
/** Двір садка чи школи довкола будівлі. */
export const yardOf = (ring: XY[], m: number) => inset(ring, -m);
const YARD: Record<string, number> = { kindergarten: 14, school: 22, clinic: 6 };

export interface View { game: Game; now: number; paint: ((home: number) => RGB | null) | null; ground: (lon: number, lat: number) => number; selected: number }
export function gameLayers(v: View, look: { night: number; haze: number[]; material: unknown; realistic: boolean }): Layer[] {
  const { game, now, ground } = v, items = itemsOf(game, now, v.paint), out: any[] = [];
  const z = (p: XY) => { const l = toLL(p); return ground(l[0], l[1]); };
  const base = (r: XY[]) => Math.min(...r.map(z));
  const poly = (r: XY[], h: number) => [...r, r[0]].map((p) => [...toLL(p), h]);
  const shared = { extruded: true, filled: true, material: look.material, realism: 1, night: look.night, haze: look.haze, roofShadows: true, outline: null };
  if (items.length) {
    out.push(new BuildingLayer({ ...shared, id: 'buildings-game', data: items, pickable: true, autoHighlight: true, highlightColor: [255, 205, 84, 150],
      getPolygon: (d: Item) => poly(d.ring, base(d.ring)), getElevation: (d: Item) => d.h, getFillColor: (d: Item) => d.wall, getRoofColor: (d: Item) => [...d.roof, 255], getBuildingStyle: (d: Item) => d.style }));
    // надбудови на дахах: ліфтова й вентиляція, щоб дах не був порожньою площиною
    const caps = items.filter((d) => d.top > 14 && d.h >= d.top && Math.abs(area(d.ring)) > 200).map((d) => {
      const c = centroid(d.ring), a = Math.atan2(d.ring[1][1] - d.ring[0][1], d.ring[1][0] - d.ring[0][0]), r = [[-3.2, -2.2], [3.2, -2.2], [3.2, 2.2], [-3.2, 2.2]].map(([x, y]): XY => [c[0] + x * Math.cos(a) - y * Math.sin(a), c[1] + x * Math.sin(a) + y * Math.cos(a)]);
      return { d, r: inside(c, d.ring) ? r : null };
    }).filter((q) => q.r);
    if (caps.length) out.push(new BuildingLayer({ ...shared, id: 'buildings-game-caps', data: caps, pickable: false, getPolygon: (q: any) => poly(q.r, base(q.d.ring) + q.d.h), getElevation: 2.6,
      getFillColor: (q: any) => q.d.roof, getRoofColor: (q: any) => [...q.d.roof, 255], getBuildingStyle: [0, 0, 0, 0] }));
  }
  // крани над будівництвом: щогла, стріла, противага й трос — тонкі бруски, тож кидають тінь разом із будинками
  const cranes: { ring: XY[]; z: number; h: number }[] = [];
  for (const p of game.projects) {
    if (p.done) continue;
    const s = p.spec, floors = s.k === 'home' ? s.blocks[0].floors : s.k === 'service' && toolOf(s.tool).size ? s.floors : s.k === 'raise' ? s.floors : 0;
    if (!floors) continue;
    const k = progressOf(p, now), at: XY[] = s.k === 'home' ? s.blocks.filter((_, i, all) => i % 3 === 0 && stage(k, i, all.length) > 0.02 && stage(k, i, all.length) < 0.98).map((b) => b.ring[0]) : [s.k === 'service' ? s.ring[0] : whereOf(s)];
    at.forEach(([px, py], i) => {
      const top = heightFor(floors) + 14, g = z([px, py]), a = p.id * 1.7 + i * 2.3 + now * 0.55, cos = Math.cos(a), sin = Math.sin(a);
      const bar = (x0: number, x1: number, w: number, from: number, to: number) => cranes.push({ z: g + from, h: to - from, ring: [[x0, -w], [x1, -w], [x1, w], [x0, w]].map(([x, y]): XY => [px + x * cos - y * sin, py + x * sin + y * cos]) });
      bar(-0.8, 0.8, 0.8, 0, top); bar(-11, 34, 0.7, top - 2, top - 0.6); bar(-11, -7, 1.3, top - 4.5, top - 2); bar(23.8, 24.2, 0.2, top - 10, top - 2);
    });
  }
  if (cranes.length) out.push(new BuildingLayer({ ...shared, id: 'buildings-game-cranes', data: cranes, pickable: false, getPolygon: (c: any) => poly(c.ring, c.z), getElevation: (c: any) => c.h,
    getFillColor: [232, 150, 24], getRoofColor: [240, 164, 40, 255], getBuildingStyle: [0, 0, 0, 0] }));
  if (look.realistic) {
    const trees = game.projects.flatMap((p) => (p.done && p.spec.k === 'park' ? treesOf(p.spec.ring, 9, 0.62)
      : p.done && p.spec.k === 'service' && YARD[p.spec.tool] ? treesOf(yardOf(p.spec.ring, YARD[p.spec.tool]) ?? p.spec.ring, 8, 0.4).filter((t) => !inside(toXY(t.p[0], t.p[1]), yardOf((p.spec as any).ring, 3) ?? [])) : []));
    if (trees.length) out.push(plantedTrees(trees.map((t) => ({ ...t, p: [t.p[0], t.p[1], ground(t.p[0], t.p[1])] }))));
  }
  const marks = game.projects.flatMap((p) => {
    const s = p.spec, id = s.k === 'service' || s.k === 'convert' ? s.tool : s.k === 'park' ? 'park' : null;
    if (!id) return [];
    const w = whereOf(s), h = s.k === 'service' && toolOf(s.tool).size ? heightFor(s.floors) * progressOf(p, now) + 4 : s.k === 'convert' ? heightFor(s.old.floors) + 4 : 3;
    return [{ p, id, pos: [...toLL(w), z(w) + h] }];
  });
  if (marks.length) out.push(new IconLayer({ id: 'game-pins', data: marks, pickable: true, billboard: true, getPosition: (d: any) => d.pos, sizeUnits: 'pixels', getSize: (d: any) => (d.p.id === v.selected ? 50 : 38),
    getIcon: (d: any) => pin(d.id, d.p.done ? '#1d5c4b' : '#8a8f8a'), parameters: { depthCompare: 'always', depthWriteEnabled: false } as any, updateTriggers: { getSize: v.selected } }));
  return out;
}

// ------------------------------------------------------------------ земля: парки, двори, стежки
const empty = { type: 'FeatureCollection' as const, features: [] as any[] };
/** Трава й стежки темнішають разом із містом: sky — світло неба, 0…1. */
let tone = '';
export function tint(map: maplibregl.Map, sky: number) {
  const mix = (a: RGB, b: RGB) => `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * Math.round(sky * 10) / 10)).join()})`, green = mix([44, 56, 42], [183, 205, 151]);
  if (green === tone || !map.getLayer('game-green')) return;
  tone = green;
  map.setPaintProperty('game-green', 'fill-color', green);
  map.setPaintProperty('game-path', 'line-color', ['match', ['get', 'k'], 'bridge', mix([112, 112, 116], [255, 255, 255]), mix([96, 88, 74], [236, 220, 184])]);
}
export function syncGround(map: maplibregl.Map, game: Game | null) {
  if (!map.getSource('game')) {
    if (!game?.projects.length) return;
    map.addSource('game', { type: 'geojson', data: empty });
    const layers = map.getStyle().layers, below = layers.find((l: any) => l.source === 'streets' || l['source-layer'] === 'transportation')?.id, above = layers.find((l) => l.type === 'symbol')?.id;
    map.addLayer({ id: 'game-green', type: 'fill', source: 'game', filter: ['==', ['get', 'k'], 'green'], paint: { 'fill-color': '#b7cd97', 'fill-opacity': ['case', ['get', 'done'], 1, 0.45] } }, below);
    map.addLayer({ id: 'game-green-edge', type: 'line', source: 'game', filter: ['all', ['==', ['get', 'k'], 'green'], ['!', ['get', 'done']]], paint: { 'line-color': '#7d9a62', 'line-width': 1.5, 'line-dasharray': [3, 2] } }, below);
    const width = (m: number): any => ['interpolate', ['exponential', 2], ['zoom'], 13, 1.2, 20, m * 11];
    map.addLayer({ id: 'game-path-case', type: 'line', source: 'game', filter: ['in', ['get', 'k'], ['literal', ['path', 'bridge']]], layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['match', ['get', 'k'], 'bridge', '#5f6a66', '#a58a5a'], 'line-width': width(6) } }, above);
    map.addLayer({ id: 'game-path', type: 'line', source: 'game', filter: ['in', ['get', 'k'], ['literal', ['path', 'bridge']]], layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['match', ['get', 'k'], 'bridge', '#ffffff', '#ecdcb8'], 'line-width': width(4) } }, above);
  }
  const features = (game?.projects ?? []).flatMap((p): any[] => {
    const s = p.spec, f = (k: string, geometry: any) => ({ type: 'Feature', properties: { k, done: p.done }, geometry }), ring = (r: XY[]) => ({ type: 'Polygon', coordinates: [[...r, r[0]].map(toLL)] });
    if (s.k === 'park') return [f('green', ring(s.ring))];
    if (s.k === 'service' && YARD[s.tool]) { const y = yardOf(s.ring, YARD[s.tool]); return y ? [f('green', ring(y))] : []; }
    if (s.k === 'path') return [f('path', { type: 'LineString', coordinates: s.line.map(toLL) }), ...(s.over ?? []).map((q) => f('bridge', { type: 'LineString', coordinates: q.map(toLL) }))];
    if (s.k === 'home') return s.blocks.flatMap((b) => { const y = yardOf(b.ring, 9); return y ? [f('green', ring(y))] : []; });
    return [];
  });
  (map.getSource('game') as maplibregl.GeoJSONSource).setData({ type: 'FeatureCollection', features });
}
