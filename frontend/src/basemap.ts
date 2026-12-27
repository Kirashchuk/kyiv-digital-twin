// Підкладка двійника: власний стиль MapLibre на відкритих векторних тайлах OpenFreeMap (дані OpenStreetMap,
// схема OpenMapTiles). Реалістичний вигляд: колір землі — зі знімків Sentinel-2 (tiles/ground, tools/build_satellite.py:
// без будинків, їх місце заповнено кольором двору), поверх — вулиці, мости, трамвайні й залізничні колії, вода. Здалеку
// вулиці — лінії OpenFreeMap, від масштабу 15 — справжні контури: проїжджа частина з перехрестями, тротуари, переходи,
// розмітка (tiles/streets.pmtiles, tools/build_streets.py); кольори плавно змінюються від дня до ночі за висотою сонця.
// Аналітичний вигляд — світла приглушена палітра, на якій читаються дані.
import type * as maplibregl from 'maplibre-gl';
import type { StyleSpecification } from 'maplibre-gl';

export type Look = 'realistic' | 'analytic';

const KEYS = [
  'ground', 'residential', 'industrial', 'park', 'grass', 'wood', 'cemetery', 'pitch', 'sand', 'wetland', 'water', 'waterLine',
  'paving', 'sidewalk', 'asphalt', 'asphaltMinor', 'service', 'path', 'bridge', 'marking', 'rail', 'railTie',
  'kerb', 'cycle', 'steps', 'parapet',
  'tram', 'runway', 'building', 'label', 'labelHalo', 'labelWater', 'boundary', 'sky', 'horizon', 'fog',
] as const;
type Key = (typeof KEYS)[number];
type Palette = Record<Key, string>;

const DAY: Palette = {
  ground: '#c9c4b6', residential: '#cbc6b9', industrial: '#c4c0b5', park: '#93a672', grass: '#a3b082', wood: '#76895c',
  cemetery: '#9aa883', pitch: '#8fae76', sand: '#d9cda6', wetland: '#93a583', water: '#5f7f8e', waterLine: '#6b8894',
  paving: '#c4bdae', sidewalk: '#b9b3a6', asphalt: '#83827e', asphaltMinor: '#8c8a84', service: '#9c988e', path: '#bcb3a0',
  bridge: '#a19d95', marking: '#eeece4', rail: '#77726b', railTie: '#5e564d', tram: '#6f6b65',
  kerb: '#d3cec1', cycle: '#a8867a', steps: '#a49d90', parapet: '#c9c5bb',
  runway: '#a3a19b', building: '#bdb6a9', label: '#2b2f31', labelHalo: '#f7f4ec', labelWater: '#24485a', boundary: '#7d7f86',
  sky: '#8fb4d3', horizon: '#dfe6e8', fog: '#dde1dd',
};
const NIGHT: Palette = {
  ground: '#1f2227', residential: '#202328', industrial: '#1d2024', park: '#1c241d', grass: '#20281f', wood: '#161d17',
  cemetery: '#1d241e', pitch: '#223022', sand: '#2b2a25', wetland: '#1c2622', water: '#0f1821', waterLine: '#111c26',
  paving: '#2c2c2c', sidewalk: '#2d2d2e', asphalt: '#34332f', asphaltMinor: '#33322f', service: '#2f2f2e', path: '#2c2b2a',
  bridge: '#3d3b37', marking: '#8b887c', rail: '#34322f', railTie: '#26221e', tram: '#3a3835',
  kerb: '#45443f', cycle: '#3a2f2c', steps: '#292826', parapet: '#4d4a45',
  runway: '#333538', building: '#2a2c30', label: '#d3d3cb', labelHalo: '#14161a', labelWater: '#7d97a8', boundary: '#4b4f58',
  sky: '#10151f', horizon: '#2a2d33', fog: '#1b1e23',
};
// Аналітичний вигляд — світла приглушена карта: читаються кольори даних, а не підкладка
const ANALYTIC: Palette = {
  ground: '#eceae4', residential: '#eceae4', industrial: '#e6e4de', park: '#dbe3d0', grass: '#e0e6d6', wood: '#d3ddc8',
  cemetery: '#dde3d4', pitch: '#d7e0cc', sand: '#ebe5d3', wetland: '#d9e2d6', water: '#bccdd6', waterLine: '#bccdd6',
  paving: '#e2dfd7', sidewalk: '#f3f1ec', asphalt: '#fbfaf7', asphaltMinor: '#f7f5f1', service: '#f3f1ec', path: '#e2ddd2',
  bridge: '#d5d2ca', marking: '#fbfaf7', rail: '#c9c5bc', railTie: '#d8d5cd', tram: '#d0ccc3',
  kerb: '#d9d5cb', cycle: '#ead9cf', steps: '#e2ddd2', parapet: '#bdb9ae',
  runway: '#dcdad4', building: '#d9d5cc', label: '#4a4f50', labelHalo: '#f6f4ef', labelWater: '#557585', boundary: '#a5a59f',
  sky: '#dfe6e8', horizon: '#eef0ee', fog: '#eceae4',
};

// Фарба землі для повної сцени (render/): власні кольори матеріалів без світла — сонце, тіні, вода й ніч рахуються
// шейдером, який упізнає матеріал за цими кольорами (screen-layers.ts): вода — синя, асфальт — темний і без кольору.
const NATURAL: Palette = {
  ground: '#88857a', residential: '#88857a', industrial: '#827f77', park: '#5f7040', grass: '#687846', wood: '#47572f',
  cemetery: '#5d6c42', pitch: '#4f7a3c', sand: '#c2ad80', wetland: '#5c6b42', water: '#1f3d4a', waterLine: '#1f3d4a',
  paving: '#8e8a83', sidewalk: '#87847f', asphalt: '#4b4a48', asphaltMinor: '#52504e', service: '#5b5956', path: '#8f8778',
  bridge: '#6c6b69', marking: '#d4d2cc', rail: '#69645e', railTie: '#4a443e', tram: '#77746f',
  kerb: '#a09d98', cycle: '#6a5048', steps: '#8b8781', parapet: '#9a9894',
  runway: '#666664', building: '#77746e', label: '#2b2f31', labelHalo: '#f7f4ec', labelWater: '#24485a', boundary: '#7d7f86',
  sky: '#8fb4d3', horizon: '#dfe6e8', fog: '#dde1dd',
};

const mixHex = (a: string, b: string, t: number) => {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (s: number) => Math.round(((pa >> s) & 255) * (1 - t) + ((pb >> s) & 255) * t);
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`;
};

export function palette(look: Look, sky: number, natural = false): Palette {
  if (look === 'analytic') return ANALYTIC;
  if (natural) return NATURAL;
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

/** Вид полігона в tiles/streets.pmtiles (властивість k) — див. tools/build_streets.py. */
const K = { street: 0, service: 1, parking: 2, walk: 3, cycle: 4, dirt: 5, steps: 6, deck: 7, parapet: 8, shadow: 9 };
const streetColor = (P: Palette): any => ['match', ['get', 'k'],
  K.street, P.asphalt, K.service, P.asphaltMinor, K.parking, P.service, K.cycle, P.cycle, K.dirt, P.path, K.steps, P.steps, K.deck, P.bridge, P.sidewalk];
/** Масштаб, від якого замість ліній підкладки — справжні контури вулиць, і розмітка. */
const STREETS_Z = 15, MARKS_Z = 16;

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

/** Прозорість площинних шарів OSM над знімком землі: знімок дає справжній колір, контур — чіткий край. */
const OVER_PHOTO: Record<string, any> = {
  'landuse-residential': 0, 'landuse-industrial': 0, 'landcover-grass': 0.12, park: 0.12,
  'landcover-wood': ['interpolate', ['linear'], ['zoom'], 12, 0.1, 16, 0.35], 'landcover-wetland': 0.1, 'landcover-sand': 0.25,
  'landuse-cemetery': 0.12, 'landuse-pitch': 0.6, water: ['interpolate', ['linear'], ['zoom'], 11, 0.45, 15, 0.8],
};
/** Те саме для повної сцени: межі газонів, гаїв і води мають бути чіткими. */
const NATURAL_OVER: Record<string, any> = {
  'landuse-residential': 0, 'landuse-industrial': 0, 'landcover-grass': 0.55, park: 0.4, 'landcover-wood': 0.6, 'landcover-wetland': 0.4,
  'landcover-sand': 0.6, 'landuse-cemetery': 0.4, 'landuse-pitch': 0.9, water: 1,
};
const over = (look: Look, natural: boolean, id: string) => (look !== 'realistic' ? 1 : (natural ? NATURAL_OVER : OVER_PHOTO)[id]);
/** Знімок уночі: темний і майже без кольору. */
const groundPaint = (sky: number, natural = false) => (natural ? { 'raster-brightness-max': 0.92, 'raster-brightness-min': 0, 'raster-saturation': 0.12,
  'raster-opacity': ['interpolate', ['linear'], ['zoom'], 13.5, 1, 16.5, 0.85] as any, 'raster-contrast': 0 } : {
  'raster-brightness-max': Math.round((0.17 + 0.83 * sky) * 100) / 100,
  'raster-brightness-min': Math.round(0.1 * sky * 100) / 100,
  'raster-saturation': Math.round((0.28 * sky - 0.45 * (1 - sky)) * 100) / 100,
  // зблизька піксель 12 м — уже пляма: знімок поступається рівному кольору ґрунту
  'raster-opacity': ['interpolate', ['linear'], ['zoom'], 13.5, 0.95, 16.5, 0.78] as any,
  'raster-contrast': -0.08,
});

type Tint = Key | ((P: Palette) => any);
type Binding = [layer: string, prop: string, key: Tint];
const tint = (P: Palette, t: Tint) => (typeof t === 'function' ? t(P) : P[t]);

const BOUNDS: [number, number, number, number] = [30.2394, 50.213, 30.8257, 50.5908];
/** Архів PMTiles поруч із сайтом: протокол pmtiles:// (map.ts) бере з нього окремі тайли запитами діапазонів. */
const pmtilesUrl = (name: string) => `pmtiles://${new URL(`${import.meta.env.BASE_URL}tiles/${name}.pmtiles`, location.href).href}/{z}/{x}/{y}`;

/** Стиль і перелік «шар → властивість → ключ палітри» для перемикання дня, ночі й аналітичного вигляду. */
export function buildStyle(look: Look, sky: number, natural = false): { style: StyleSpecification; bindings: Binding[] } {
  const P = palette(look, sky, natural);
  const bindings: Binding[] = [];
  const layers: any[] = [];
  const add = (l: any, colors: Record<string, Tint>) => {
    l.paint = l.paint ?? {};
    for (const [prop, key] of Object.entries(colors)) { l.paint[prop] = tint(P, key); bindings.push([l.id, prop, key]); }
    layers.push(l);
  };
  const S = { source: 'openmaptiles' };
  const fill = (id: string, sourceLayer: string, filter: any, key: Key, extra: any = {}) => {
    add({ id, type: 'fill', ...S, 'source-layer': sourceLayer, filter, ...extra }, { 'fill-color': key });
    if (id in OVER_PHOTO) layers[layers.length - 1].paint['fill-opacity'] = over(look, natural, id);
  };

  add({ id: 'background', type: 'background' }, { 'background-color': 'ground' });
  layers.push({ id: 'ground-photo', type: 'raster', source: 'ground', layout: { visibility: look === 'realistic' ? 'visible' : 'none' },
    paint: { 'raster-fade-duration': 200, 'raster-resampling': 'linear', ...groundPaint(sky, natural) } });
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
  add({ id: 'waterway', type: 'line', ...S, 'source-layer': 'waterway', // річки мають власний полігон води: осьова лінія поверх Дніпра зайва
    filter: ['all', ['!=', ['get', 'brunnel'], 'tunnel'], ['!=', ['get', 'class'], 'river']], paint: { 'line-width': metersByClass({ canal: 10 }, 4) } }, { 'line-color': 'waterLine' });
  fill('water', 'water', ['!=', ['get', 'brunnel'], 'tunnel'], 'water');
  add({ id: 'aeroway-runway', type: 'line', ...S, 'source-layer': 'aeroway', filter: ['all', F.line, F.cls('runway', 'taxiway')],
    paint: { 'line-width': metersByClass({ runway: 45 }, 18) } }, { 'line-color': 'runway' });
  // пішохідні площі й зони
  fill('road-area', 'transportation', ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false], 'paving');

  // --- дороги здалеку: тротуар (обвідка) → асфальт; мости — поверх із темнішою обвідкою. Зблизька поступаються контурам
  const far = { maxzoom: STREETS_Z + 0.6 };
  const fade = ['interpolate', ['linear'], ['zoom'], STREETS_Z + 0.1, 1, STREETS_Z + 0.6, 0];
  const roadLayers = (prefix: string, base: any, casingKey: Key) => {
    for (const r of ROADS) {
      const filter = ['all', F.line, base, F.cls(...r.classes)];
      const width = metersByWay(r.w1, r.w, r.minPx);
      // тротуари — уздовж вулиць; у дворових проїздів лише вузький бордюр
      const walk = r.id === 'service' ? 0.8 : r.id === 'minor' ? 3.4 : 5;
      const casingW = metersByWay(r.w1 + walk * 0.8, r.w + walk, r.minPx + (r.id === 'service' ? 0.2 : 0.6));
      add({ id: `${prefix}${r.id}-casing`, type: 'line', ...S, 'source-layer': 'transportation', filter, minzoom: Math.max(r.z, 12), ...far,
        layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': casingW, 'line-opacity': fade } }, { 'line-color': casingKey });
      add({ id: `${prefix}${r.id}`, type: 'line', ...S, 'source-layer': 'transportation', filter, minzoom: r.z, ...far,
        layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': width, 'line-opacity': fade } }, { 'line-color': r.color });
    }
  };
  // пішохідні доріжки й велодоріжки
  add({ id: 'path', type: 'line', ...S, 'source-layer': 'transportation', minzoom: 14.5, ...far,
    filter: ['all', F.line, F.notBrunnel, F.cls('path', 'pedestrian')], layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-width': meters(1.9, 0.5), 'line-opacity': ['interpolate', ['linear'], ['zoom'], 14.5, 0.35, STREETS_Z + 0.1, 0.5, STREETS_Z + 0.6, 0] } }, { 'line-color': 'path' });
  roadLayers('road-', F.notBrunnel, 'sidewalk');
  // --- вулиці зблизька: готові контури (порядок усередині тайла: паркінги → доріжки → проїзди → вулиці)
  const streets = (id: string, bridge: 0 | 1) => {
    const at = (...k: number[]) => ['all', ['==', ['get', 'b'], bridge], ['match', ['get', 'k'], k, true, false]] as any;
    const on = ['==', ['get', 'b'], bridge] as any;
    add({ id: `${id}-area`, type: 'fill', source: 'streets', 'source-layer': 'street', minzoom: STREETS_Z,
      filter: ['all', on, ['<=', ['get', 'k'], K.deck]],
      paint: { 'fill-opacity': ['interpolate', ['linear'], ['zoom'], STREETS_Z, 0, STREETS_Z + 0.25, 1] } }, { 'fill-color': streetColor });
    // край проїжджої частини: на землі — бордюр, на мості — огорожа
    if (!bridge) {
      add({ id: `${id}-kerb`, type: 'line', source: 'streets', 'source-layer': 'street', minzoom: MARKS_Z, filter: at(K.street, K.service),
        paint: { 'line-width': meters(0.24, 0.4), 'line-opacity': ['interpolate', ['linear'], ['zoom'], MARKS_Z, 0.2, 17.5, 0.9] } }, { 'line-color': 'kerb' });
    } else {
      add({ id: `${id}-parapet`, type: 'line', source: 'streets', 'source-layer': 'street', minzoom: STREETS_Z, filter: at(K.parapet),
        paint: { 'line-width': meters(0.4, 0.8) } }, { 'line-color': 'parapet' });
    }
    // розмітка: ширина лінії 0,15 м, стоп-лінії — 0,4 м, але не тонше за 0,7 px; зебра — окремі смуги
    add({ id: `${id}-mark`, type: 'line', source: 'street-marks', 'source-layer': 'mark', minzoom: MARKS_Z, filter: on,
      paint: { 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 16, ['match', ['get', 'k'], 1, 1, 0.7],
        18, ['match', ['get', 'k'], 1, px(0.4, 18), 0.9], 22, ['match', ['get', 'k'], 1, px(0.4, 22), px(0.15, 22)]],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], MARKS_Z, 0.45, 17, 0.9] } }, { 'line-color': 'marking' });
    add({ id: `${id}-zebra`, type: 'fill', source: 'street-marks', 'source-layer': 'zebra', minzoom: MARKS_Z, filter: on,
      paint: { 'fill-opacity': ['interpolate', ['linear'], ['zoom'], MARKS_Z, 0.6, 17, 0.92] } }, { 'fill-color': 'marking' });
  };
  streets('street', 0);
  // Вуличне освітлення вночі: теплий розмитий ореол уздовж вулиць (прозорість — за темрявою, applyLook)
  // Здалеку — розмиті лінії, зблизька — рівне тепле світло на проїжджій частині: лінії на перехрестях накладалися плямами
  layers.push({ id: 'streetlight-area', type: 'fill', source: 'streets', 'source-layer': 'street', minzoom: STREETS_Z,
    filter: ['all', ['==', ['get', 'k'], K.street], ['==', ['get', 'b'], 0]], paint: { 'fill-color': '#ffb25e', 'fill-antialias': false, 'fill-opacity': glowOpacity(look, natural ? 1 : sky).near } });
  layers.push({ id: 'streetlight-glow', type: 'line', ...S, 'source-layer': 'transportation', minzoom: 12, ...far,
    filter: ['all', F.line, ['!=', ['get', 'brunnel'], 'tunnel'], F.cls('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor')],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ffb25e', 'line-width': metersByWay(14, 30, 3), 'line-blur': metersByWay(10, 22, 3), 'line-opacity': glowOpacity(look, natural ? 1 : sky).far } });

  // трамвайні й залізничні колії: дві рейки (line-gap-width) і шпали (короткі штрихи)
  add({ id: 'rail-ties', type: 'line', ...S, 'source-layer': 'transportation', minzoom: 15,
    filter: ['all', F.line, F.notBrunnel, F.cls('rail')], paint: { 'line-width': meters(2.6, 1), 'line-dasharray': [0.25, 0.5] } }, { 'line-color': 'railTie' });
  add({ id: 'rail', type: 'line', ...S, 'source-layer': 'transportation', minzoom: 11,
    filter: ['all', F.line, F.notBrunnel, F.cls('rail')], paint: { 'line-width': meters(0.12, 0.6), 'line-gap-width': meters(1.5, 0.8) } }, { 'line-color': 'rail' });
  add({ id: 'tram', type: 'line', ...S, 'source-layer': 'transportation', minzoom: 13,
    filter: ['all', F.line, F.notBrunnel, F.cls('transit'), ['!=', ['get', 'subclass'], 'subway']],
    paint: { 'line-width': meters(0.1, 0.5), 'line-gap-width': meters(1.5, 0.6) } }, { 'line-color': 'tram' });

  roadLayers('bridge-', F.bridge, 'bridge');
  layers.push({ id: 'street-bridge-shadow', type: 'fill', source: 'streets', 'source-layer': 'street', minzoom: STREETS_Z,
    filter: ['==', ['get', 'k'], K.shadow],
    paint: { 'fill-color': '#1d2126', 'fill-antialias': false, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], STREETS_Z, 0, 15.5, 0.28] } });
  streets('street-bridge', 1);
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

  if (natural) for (const l of layers) if (l.id in SCENE_LABELS) l.layout.visibility = 'none';
  const style: StyleSpecification = {
    version: 8,
    name: 'Київ — реалістичний',
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      ground: { type: 'raster', tiles: [new URL(`${import.meta.env.BASE_URL}tiles/ground/{z}/{x}/{y}.webp`, location.href).href.replace(/%7B/g, '{').replace(/%7D/g, '}')],
        tileSize: 256, minzoom: 10, maxzoom: 13, bounds: BOUNDS,
        attribution: 'Знімки: Copernicus Sentinel-2, 2026' },
      streets: { type: 'vector', tiles: [pmtilesUrl('streets')], minzoom: 13, maxzoom: 15, bounds: BOUNDS,
        attribution: '<a href="https://overturemaps.org" target="_blank">Overture Maps</a>' },
      'street-marks': { type: 'vector', tiles: [pmtilesUrl('street-marks')], minzoom: 16, maxzoom: 16, bounds: BOUNDS },
      openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet',
        attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> Дані © <a href="https://www.openstreetmap.org/copyright" target="_blank">учасники OpenStreetMap</a>' },
    },
    sky: skySpec(P, look, natural),
    layers,
  };
  return { style, bindings };
}

const glowOpacity = (look: Look, sky: number): { far: any; near: any } => {
  const dark = look === 'analytic' ? 0 : Math.round((1 - sky) * 100) / 100;
  return { far: ['interpolate', ['linear'], ['zoom'], STREETS_Z, 0.34 * dark, STREETS_Z + 0.6, 0], near: ['interpolate', ['linear'], ['zoom'], STREETS_Z, 0, STREETS_Z + 0.5, 0.17 * dark] };
};

/** У повній сцені підписи підкладки сховано: інакше вони лягали б на землю як фарба. Назви вулиць малює labels.ts. */
const SCENE_LABELS: Record<string, 1> = { 'label-road': 1, 'label-water': 1, 'label-water-line': 1 };

function skySpec(P: Palette, look: Look, natural = false): any {
  // у повній сцені небо й серпанок свої: туман підкладки лише змінив би колір землі
  if (natural) return { 'sky-color': P.ground, 'horizon-color': P.ground, 'fog-color': P.ground, 'fog-ground-blend': 1, 'horizon-fog-blend': 1, 'atmosphere-blend': 0 };
  return {
    'sky-color': P.sky, 'horizon-color': P.horizon, 'fog-color': P.fog,
    'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': look === 'analytic' ? 0.9 : 0.75,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 10, 1, 12, 0],
  };
}

let current: { look: Look; sky: number; natural: boolean } | null = null;

/** Колір і сила серпанку для 3D-будівель на обрії — той самий, що в туману підкладки. */
export function hazeFor(look: Look, sky: number): [number, number, number, number] {
  const n = parseInt(palette(look, sky).fog.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, look === 'analytic' ? 0.35 : 0.62];
}

/** Перефарбувати підкладку й небо: день ↔ ніч (за висотою сонця) або аналітичний вигляд. */
export function applyLook(map: maplibregl.Map, bindings: Binding[], look: Look, sky: number, natural = false) {
  const s = look === 'analytic' || natural ? 1 : Math.round(sky * 20) / 20;
  if (current && current.look === look && current.sky === s && current.natural === natural) return;
  current = { look, sky: s, natural };
  const P = palette(look, s, natural);
  for (const [layer, prop, key] of bindings) if (map.getLayer(layer)) map.setPaintProperty(layer, prop as any, tint(P, key));
  map.setSky(skySpec(P, look, natural));
  for (const id in SCENE_LABELS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', natural ? 'none' : 'visible');
  if (map.getLayer('ground-photo')) {
    map.setLayoutProperty('ground-photo', 'visibility', look === 'realistic' ? 'visible' : 'none');
    for (const [prop, v] of Object.entries(groundPaint(s, natural))) map.setPaintProperty('ground-photo', prop as any, v);
    for (const id in OVER_PHOTO) if (map.getLayer(id)) map.setPaintProperty(id, 'fill-opacity', over(look, natural, id));
  }
  const glow = glowOpacity(look, s);
  if (map.getLayer('streetlight-glow')) map.setPaintProperty('streetlight-glow', 'line-opacity', glow.far);
  if (map.getLayer('streetlight-area')) map.setPaintProperty('streetlight-area', 'fill-opacity', glow.near);
}
