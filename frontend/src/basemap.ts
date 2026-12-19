// Підкладка двійника: власний стиль MapLibre на відкритих векторних тайлах OpenFreeMap (дані OpenStreetMap,
// схема OpenMapTiles). Реалістичний вигляд: дороги справжньої ширини в метрах з тротуарами, розміткою
// (крайові лінії, осьова, смуги), мости, трамвайні й залізничні колії, вода, газони, ліси, пішохідні зони;
// кольори плавно змінюються від дня до ночі за висотою сонця. Аналітичний вигляд — темна стримана палітра,
// на якій краще читаються дані.
import type * as maplibregl from 'maplibre-gl';
import type { StyleSpecification } from 'maplibre-gl';

export type Look = 'realistic' | 'analytic';

const KEYS = [
  'ground', 'residential', 'industrial', 'park', 'grass', 'wood', 'cemetery', 'pitch', 'sand', 'wetland', 'water', 'waterLine',
  'paving', 'sidewalk', 'asphalt', 'asphaltMinor', 'service', 'path', 'bridge', 'marking', 'markingYellow', 'rail', 'railTie',
  'tram', 'runway', 'building', 'label', 'labelHalo', 'labelWater', 'boundary', 'sky', 'horizon', 'fog',
] as const;
type Key = (typeof KEYS)[number];
type Palette = Record<Key, string>;

const DAY: Palette = {
  ground: '#dfdcd4', residential: '#e2ded6', industrial: '#d6d4cf', park: '#b3cd93', grass: '#bfd6a0', wood: '#8db275',
  cemetery: '#bfd0aa', pitch: '#94c27e', sand: '#e9ddb6', wetland: '#b7cfb6', water: '#6f9fc4', waterLine: '#6f9fc4',
  paving: '#d9d1c4', sidewalk: '#cbc7bf', asphalt: '#5f6368', asphaltMinor: '#74777b', service: '#85878a', path: '#d6ccbc',
  bridge: '#8d8f92', marking: '#f4f4f0', markingYellow: '#f2d45c', rail: '#7d7a76', railTie: '#5b534b', tram: '#6c6a67',
  runway: '#9a9b9d', building: '#cdc6bb', label: '#33373d', labelHalo: '#ffffff', labelWater: '#2f5f8a', boundary: '#8b8fa0',
  sky: '#8fbde6', horizon: '#dbe8f2', fog: '#e3ebf2',
};
const NIGHT: Palette = {
  ground: '#1b2029', residential: '#1d222c', industrial: '#1a1e26', park: '#1d2b22', grass: '#202f25', wood: '#16251b',
  cemetery: '#1e2a22', pitch: '#1f3324', sand: '#2b2a25', wetland: '#1c2a25', water: '#0d1a2a', waterLine: '#0d1a2a',
  paving: '#2a2b2e', sidewalk: '#2c2e33', asphalt: '#2b2d31', asphaltMinor: '#2f3135', service: '#323438', path: '#2c2b2a',
  bridge: '#3a3c40', marking: '#9a9a90', markingYellow: '#a58f3e', rail: '#34322f', railTie: '#26221e', tram: '#3a3835',
  runway: '#333538', building: '#272c36', label: '#c9d1dc', labelHalo: '#0d1118', labelWater: '#6f93b8', boundary: '#4b5263',
  sky: '#0a1222', horizon: '#1f2a3d', fog: '#141b28',
};
const ANALYTIC: Palette = {
  ground: '#0b1220', residential: '#0d1524', industrial: '#0c1321', park: '#0f1f1c', grass: '#0f1e1c', wood: '#0d1c19',
  cemetery: '#0f1d1c', pitch: '#10211d', sand: '#1a1d22', wetland: '#0f1d1f', water: '#0b2036', waterLine: '#0b2036',
  paving: '#152033', sidewalk: '#131c2c', asphalt: '#1e293b', asphaltMinor: '#1a2434', service: '#172131', path: '#1a2333',
  bridge: '#243247', marking: '#1e293b', markingYellow: '#1e293b', rail: '#273349', railTie: '#1b2536', tram: '#22304a',
  runway: '#1e293b', building: '#1c2638', label: '#94a3b8', labelHalo: '#0b1220', labelWater: '#4a6c90', boundary: '#334155',
  sky: '#0b1220', horizon: '#14203a', fog: '#0b1220',
};

const mixHex = (a: string, b: string, t: number) => {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (s: number) => Math.round(((pa >> s) & 255) * (1 - t) + ((pb >> s) & 255) * t);
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`;
};

export function palette(look: Look, sky: number): Palette {
  if (look === 'analytic') return ANALYTIC;
  const out = {} as Palette;
  for (const k of KEYS) out[k] = mixHex(NIGHT[k], DAY[k], sky);
  return out;
}

// ------------------------------------------------------------------ ширини в метрах
/** Пікселів на метр на широті Києва (тайли 512 px): 2^z / 49 866. */
const px = (m: number, z: number) => (m * 2 ** z) / 49866;
/** Ширина лінії в метрах (не менша за minPx на дрібних масштабах). */
const meters = (m: number, minPx = 0.5): any =>
  ['interpolate', ['exponential', 2], ['zoom'], 10, minPx, 13, Math.max(minPx, px(m, 13)), 22, px(m, 22)];
const offset = (m: number): any => ['interpolate', ['exponential', 2], ['zoom'], 13, px(m, 13), 22, px(m, 22)];
/** Те саме для одно- (w1) і двосторонніх (w) доріг: вираз «zoom» у MapLibre дозволений лише на верхньому рівні. */
const metersByWay = (w1: number, w: number, minPx = 0.5): any => {
  const ow = ['==', ['get', 'oneway'], 1];
  return ['interpolate', ['exponential', 2], ['zoom'],
    10, minPx,
    13, ['case', ow, Math.max(minPx, px(w1, 13)), Math.max(minPx, px(w, 13))],
    22, ['case', ow, px(w1, 22), px(w, 22)]];
};

/** Ширина за класом об'єкта: { клас: метри }, решта — other. */
const metersByClass = (byClass: Record<string, number>, other: number, minPx = 0.5): any => {
  const at = (z: number, f: (m: number) => number) => ['match', ['get', 'class'], ...Object.entries(byClass).flatMap(([c, m]) => [c, f(m)]), f(other)];
  return ['interpolate', ['exponential', 2], ['zoom'], 10, minPx, 13, at(13, (m) => Math.max(minPx, px(m, 13))), 22, at(22, (m) => px(m, 22))];
};

const F = {
  line: ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false] as any,
  notBrunnel: ['!', ['match', ['get', 'brunnel'], ['bridge', 'tunnel'], true, false]] as any,
  bridge: ['==', ['get', 'brunnel'], 'bridge'] as any,
  oneway: ['==', ['get', 'oneway'], 1] as any,
  twoway: ['!=', ['get', 'oneway'], 1] as any,
  cls: (...c: string[]) => ['match', ['get', 'class'], c, true, false] as any,
};

/** Ширина проїжджої частини, м: дво- й односторонні (окремі проїзні частини проспектів). */
const ROADS: { id: string; classes: string[]; w: number; w1: number; minPx: number; color: Key; z: number }[] = [
  { id: 'motorway', classes: ['motorway'], w: 26, w1: 13, minPx: 1.6, color: 'asphalt', z: 6 },
  { id: 'trunk', classes: ['trunk'], w: 22, w1: 11.5, minPx: 1.4, color: 'asphalt', z: 8 },
  { id: 'primary', classes: ['primary'], w: 17, w1: 9, minPx: 1.2, color: 'asphalt', z: 9 },
  { id: 'secondary', classes: ['secondary'], w: 13, w1: 7.5, minPx: 1, color: 'asphalt', z: 10 },
  { id: 'tertiary', classes: ['tertiary'], w: 10, w1: 6.5, minPx: 0.8, color: 'asphalt', z: 11 },
  { id: 'minor', classes: ['minor', 'busway'], w: 7, w1: 4.5, minPx: 0.5, color: 'asphaltMinor', z: 13 },
  { id: 'service', classes: ['service', 'track', 'raceway'], w: 4.5, w1: 4, minPx: 0.4, color: 'service', z: 14 },
];

type Binding = [layer: string, prop: string, key: Key];

/** Стиль і перелік «шар → властивість → ключ палітри» для перемикання дня, ночі й аналітичного вигляду. */
export function buildStyle(look: Look, sky: number): { style: StyleSpecification; bindings: Binding[] } {
  const P = palette(look, sky);
  const bindings: Binding[] = [];
  const layers: any[] = [];
  const add = (l: any, colors: Record<string, Key>) => {
    l.paint = l.paint ?? {};
    for (const [prop, key] of Object.entries(colors)) { l.paint[prop] = P[key]; bindings.push([l.id, prop, key]); }
    layers.push(l);
  };
  const S = { source: 'openmaptiles' };
  const fill = (id: string, sourceLayer: string, filter: any, key: Key, extra: any = {}) =>
    add({ id, type: 'fill', ...S, 'source-layer': sourceLayer, filter, ...extra }, { 'fill-color': key });

  add({ id: 'background', type: 'background' }, { 'background-color': 'ground' });
  fill('landuse-residential', 'landuse', F.cls('residential', 'suburb', 'quarter', 'neighbourhood'), 'residential');
  fill('landuse-industrial', 'landuse', F.cls('industrial', 'commercial', 'retail', 'railway', 'garages'), 'industrial');
  fill('landcover-grass', 'landcover', F.cls('grass', 'farmland'), 'grass');
  fill('park', 'park', ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false], 'park');
  fill('landcover-wood', 'landcover', F.cls('wood'), 'wood');
  fill('landcover-wetland', 'landcover', F.cls('wetland'), 'wetland');
  fill('landcover-sand', 'landcover', F.cls('sand'), 'sand');
  fill('landuse-cemetery', 'landuse', F.cls('cemetery'), 'cemetery');
  fill('landuse-pitch', 'landuse', F.cls('pitch', 'playground', 'stadium'), 'pitch');
  fill('landuse-track', 'landuse', F.cls('track'), 'sand', { paint: { 'fill-opacity': 0.8 } });
  add({ id: 'waterway', type: 'line', ...S, 'source-layer': 'waterway', filter: ['!=', ['get', 'brunnel'], 'tunnel'],
    paint: { 'line-width': metersByClass({ river: 18, canal: 10 }, 4) } }, { 'line-color': 'waterLine' });
  fill('water', 'water', ['!=', ['get', 'brunnel'], 'tunnel'], 'water');
  add({ id: 'aeroway-runway', type: 'line', ...S, 'source-layer': 'aeroway', filter: ['all', F.line, F.cls('runway', 'taxiway')],
    paint: { 'line-width': metersByClass({ runway: 45 }, 18) } }, { 'line-color': 'runway' });
  // пішохідні площі й зони
  fill('road-area', 'transportation', ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false], 'paving');

  // --- дороги: тротуар (обвідка) → асфальт → розмітка; мости — поверх із темнішою обвідкою
  const roadLayers = (prefix: string, base: any, casingKey: Key) => {
    for (const r of ROADS) {
      const filter = ['all', F.line, base, F.cls(...r.classes)];
      const width = metersByWay(r.w1, r.w, r.minPx);
      const casingW = metersByWay(r.w1 + 4, r.w + 5, r.minPx + 0.6);
      add({ id: `${prefix}${r.id}-casing`, type: 'line', ...S, 'source-layer': 'transportation', filter, minzoom: Math.max(r.z, 12),
        layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': casingW } }, { 'line-color': casingKey });
      add({ id: `${prefix}${r.id}`, type: 'line', ...S, 'source-layer': 'transportation', filter, minzoom: r.z,
        layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': width } }, { 'line-color': r.color });
    }
  };
  // пішохідні доріжки й велодоріжки
  add({ id: 'path', type: 'line', ...S, 'source-layer': 'transportation', minzoom: 14.5,
    filter: ['all', F.line, F.notBrunnel, F.cls('path', 'pedestrian')], layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-width': meters(2.5, 0.6) } }, { 'line-color': 'path' });
  roadLayers('road-', F.notBrunnel, 'sidewalk');
  // Вуличне освітлення вночі: теплий розмитий ореол уздовж вулиць (прозорість — за темрявою, applyLook)
  layers.push({ id: 'streetlight-glow', type: 'line', ...S, 'source-layer': 'transportation', minzoom: 12,
    filter: ['all', F.line, ['!=', ['get', 'brunnel'], 'tunnel'], F.cls('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor')],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ffb25e', 'line-width': metersByWay(14, 30, 3), 'line-blur': metersByWay(10, 22, 3), 'line-opacity': glowOpacity(look, sky) } });

  // Розмітка: з масштабу 15,5 (раніше лінії тонші за піксель). Ширина лінії розмітки 0,15 м, але не менше 0,8 px.
  const mark = (id: string, classes: string[], extra: any, color: Key = 'marking', minzoom = 15.5) => add({
    id, type: 'line', ...S, 'source-layer': 'transportation', minzoom,
    filter: ['all', F.line, ['!=', ['get', 'brunnel'], 'tunnel'], F.cls(...classes), ...(extra.filter ?? [])],
    layout: { 'line-join': 'round' },
    paint: { 'line-width': meters(0.15, 0.8), ...(extra.paint ?? {}) },
  }, { 'line-color': color });
  // крайові лінії (суцільні): line-gap-width = ширина проїжджої частини без узбіччя
  for (const r of ROADS.slice(0, 4)) {
    mark(`mark-edge-${r.id}`, r.classes, { paint: { 'line-gap-width': metersByWay(r.w1 - 0.8, r.w - 0.8, 0) } });
  }
  // осьова: подвійна суцільна на магістралях, переривчаста на вулицях; лише для двосторонніх доріг
  mark('mark-center-double', ['trunk', 'primary', 'motorway'], { filter: [F.twoway], paint: { 'line-gap-width': meters(0.25, 1.2) } });
  mark('mark-center-dashed', ['secondary', 'tertiary'], { filter: [F.twoway], paint: { 'line-dasharray': [20, 40] } });
  mark('mark-center-minor', ['minor'], { filter: [F.twoway], paint: { 'line-dasharray': [10, 30] } }, 'marking', 17);
  // смуги руху (переривчасті 3 м / 9 м): двосторонні — по 2–3 смуги в кожен бік, односторонні — за шириною
  const lane = (id: string, classes: string[], oneway: boolean, m: number) =>
    mark(id, classes, { filter: [oneway ? F.oneway : F.twoway], paint: { 'line-offset': offset(m), 'line-dasharray': [20, 60] } }, 'marking', 16);
  for (const s of [1, -1]) {
    lane(`mark-lane-trunk-${s}a`, ['trunk', 'motorway'], false, 3.6 * s);
    lane(`mark-lane-trunk-${s}b`, ['trunk', 'motorway'], false, 7.2 * s);
    lane(`mark-lane-primary-${s}`, ['primary'], false, 4.2 * s);
    lane(`mark-lane-1trunk-${s}`, ['trunk', 'motorway'], true, 1.9 * s);
  }
  lane('mark-lane-1primary', ['primary', 'secondary'], true, 0);

  // трамвайні й залізничні колії: дві рейки (line-gap-width) і шпали (короткі штрихи)
  add({ id: 'rail-ties', type: 'line', ...S, 'source-layer': 'transportation', minzoom: 15,
    filter: ['all', F.line, F.notBrunnel, F.cls('rail')], paint: { 'line-width': meters(2.6, 1), 'line-dasharray': [0.25, 0.5] } }, { 'line-color': 'railTie' });
  add({ id: 'rail', type: 'line', ...S, 'source-layer': 'transportation', minzoom: 11,
    filter: ['all', F.line, F.notBrunnel, F.cls('rail')], paint: { 'line-width': meters(0.12, 0.6), 'line-gap-width': meters(1.5, 0.8) } }, { 'line-color': 'rail' });
  add({ id: 'tram', type: 'line', ...S, 'source-layer': 'transportation', minzoom: 13,
    filter: ['all', F.line, F.notBrunnel, F.cls('transit'), ['!=', ['get', 'subclass'], 'subway']],
    paint: { 'line-width': meters(0.1, 0.5), 'line-gap-width': meters(1.5, 0.6) } }, { 'line-color': 'tram' });

  roadLayers('bridge-', F.bridge, 'bridge');
  add({ id: 'bridge-rail', type: 'line', ...S, 'source-layer': 'transportation', minzoom: 12,
    filter: ['all', F.line, F.bridge, F.cls('rail', 'transit')], paint: { 'line-width': meters(0.15, 0.6), 'line-gap-width': meters(1.5, 0.8) } }, { 'line-color': 'rail' });

  // плоскі контури будівель — лише коли шар 3D-будівель вимкнено (map.ts, syncFlatBuildings)
  fill('building-flat', 'building', ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false], 'building',
    { minzoom: 13, layout: { visibility: 'none' } });
  add({ id: 'boundary', type: 'line', ...S, 'source-layer': 'boundary', filter: ['all', ['>=', ['get', 'admin_level'], 4], ['<=', ['get', 'admin_level'], 6]],
    paint: { 'line-width': 1, 'line-dasharray': [3, 2], 'line-opacity': 0.6 } }, { 'line-color': 'boundary' });

  // --- підписи українською, де є
  const name: any = ['coalesce', ['get', 'name:uk'], ['get', 'name']];
  for (const [id, placement, types] of [['label-water', 'point', ['Point', 'MultiPoint']], ['label-water-line', 'line', ['LineString', 'MultiLineString']]] as const) {
    add({ id, type: 'symbol', ...S, 'source-layer': 'water_name', filter: ['match', ['geometry-type'], types as any, true, false],
      layout: { 'text-field': name, 'text-font': ['Noto Sans Italic'], 'text-size': 13, 'symbol-placement': placement },
      paint: { 'text-halo-width': 1.2 } }, { 'text-color': 'labelWater', 'text-halo-color': 'labelHalo' });
  }
  add({ id: 'label-road', type: 'symbol', ...S, 'source-layer': 'transportation_name', minzoom: 14,
    filter: F.cls('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor'),
    layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-rotation-alignment': 'map',
      'text-size': ['interpolate', ['linear'], ['zoom'], 14, 10, 18, 14] },
    paint: { 'text-halo-width': 1.4 } }, { 'text-color': 'label', 'text-halo-color': 'labelHalo' });
  add({ id: 'label-place', type: 'symbol', ...S, 'source-layer': 'place', minzoom: 10, maxzoom: 16,
    filter: F.cls('suburb', 'quarter', 'neighbourhood', 'town', 'village'),
    layout: { 'text-field': name, 'text-font': ['Noto Sans Bold'], 'text-transform': 'uppercase', 'text-letter-spacing': 0.08,
      'text-size': ['interpolate', ['linear'], ['zoom'], 10, 10, 15, 13], 'text-max-width': 8 },
    paint: { 'text-halo-width': 1.5 } }, { 'text-color': 'label', 'text-halo-color': 'labelHalo' });

  const style: StyleSpecification = {
    version: 8,
    name: 'Київ — реалістичний',
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet',
        attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> Дані © <a href="https://www.openstreetmap.org/copyright" target="_blank">учасники OpenStreetMap</a>' },
    },
    sky: skySpec(P, look),
    layers,
  };
  return { style, bindings };
}

const glowOpacity = (look: Look, sky: number) => (look === 'analytic' ? 0 : Math.round((1 - sky) * 0.3 * 100) / 100);

function skySpec(P: Palette, look: Look): any {
  return {
    'sky-color': P.sky, 'horizon-color': P.horizon, 'fog-color': P.fog,
    'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': look === 'analytic' ? 0.9 : 0.75,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 10, 1, 12, 0],
  };
}

let current: { look: Look; sky: number } | null = null;

/** Перефарбувати підкладку й небо: день ↔ ніч (за висотою сонця) або аналітичний вигляд. */
export function applyLook(map: maplibregl.Map, bindings: Binding[], look: Look, sky: number) {
  const s = look === 'analytic' ? 0 : Math.round(sky * 20) / 20;
  if (current && current.look === look && current.sky === s) return;
  current = { look, sky: s };
  const P = palette(look, s);
  for (const [layer, prop, key] of bindings) if (map.getLayer(layer)) map.setPaintProperty(layer, prop as any, P[key]);
  map.setSky(skySpec(P, look));
  if (map.getLayer('streetlight-glow')) map.setPaintProperty('streetlight-glow', 'line-opacity', glowOpacity(look, s));
}
