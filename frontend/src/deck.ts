// Аналітичні шари deck.gl поверх MapLibre: семантичні 3D-будівлі, тіні від сонця, точки, лінії, сітки.
import { MapboxOverlay } from '@deck.gl/mapbox';
import { AmbientLight, DirectionalLight, _SunLight as SunLight, type Layer, type PickingInfo } from '@deck.gl/core';
import { GeoJsonLayer, PathLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
import { TileLayer, _Tileset2D as Tileset2D } from '@deck.gl/geo-layers';
import { load, parse } from '@loaders.gl/core';
import { PMTiles } from 'pmtiles';
import { binaryToGeojson } from '@loaders.gl/gis';
import { MVTLoader } from '@loaders.gl/mvt';
// Воркер розбору MVT — власний файл збірки, а не CDN: працює і офлайн, і на GitHub Pages.
import mvtWorkerUrl from '@loaders.gl/mvt/mvt-worker.js?url';
import type * as maplibregl from 'maplibre-gl';
import type { LayerMeta } from './api';
import { routeLayers, routeTooltip } from './routes-layers';
import { vehicleLayer, vehicleTooltip } from './vehicles';
import { lowerQuality, pixelRatio, quality, qualityLevel } from './quality';
import { emit, state, terrainExaggeration } from './state';
import { BuildingLayer } from './building-layer';
import { motion, ShadowLightingEffect } from './shadows';
import { appearance, groundFor, heightFor, loadAppearance, loadGround, lookFor, ochre, pigment, WIN } from './appearance';
import { roofsFor, type TileRoofs } from './roofs';
import { DOTS_BELOW, dotLayer, dotsReady, dotTooltip, prepareDots } from './dots';
import { declutter, labelLayer, refreshLabels } from './labels';
import { currentLook, KYIV_CENTER } from './map';
import { hazeFor } from './basemap';
import { daylight, sunTimestamp } from './sun';

export { sunTimestamp };
import { refreshTrees, treeLayers, type Footprints } from './trees';
import { hook } from './game/hook';

export { initTrees } from './trees';

type RGBA = [number, number, number, number];

type RGB3 = [number, number, number];
const mix3 = (a: RGB3, b: RGB3, t: number): RGB3 => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as RGB3;

const hex = (h: string, a = 255): RGBA => {
  const n = parseInt(h.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
};
const METRO: Record<string, RGBA> = {
  'Святошинсько-Броварська': hex('#c2314f'),
  'Оболонсько-Теремківська': hex('#2f64b5'),
  'Сирецько-Печерська': hex('#2f8a4c'),
};
const LEASE: Record<string, RGBA> = {
  'Вільно': hex('#22c55e'), 'Виставлена на аукціон': hex('#f59e0b'), 'Укладений договір': hex('#64748b'),
};

function aqiColor(v: number): RGBA {
  // Європейський індекс якості повітря (EAQI): 0–20 добре … >100 дуже погано
  const stops: [number, string][] = [[20, '#50f0e6'], [40, '#50ccaa'], [60, '#f0e641'], [80, '#ff5050'], [100, '#960032'], [1e9, '#7d2181']];
  return hex(stops.find(([s]) => v <= s)![1], 120);
}
/** Межі Києва (WGS84): тайли будівель поза ними не запитуються. */
const KYIV_EXTENT = [30.2394, 50.213, 30.8257, 50.5908];
const congestion = (c: number): RGBA => (c > 0.7 ? hex('#ef4444') : c > 0.4 ? hex('#f59e0b') : hex('#22c55e'));

const FLOOR_PALETTE: RGBA[] = [[222, 217, 206, 255], [205, 190, 160, 255], [178, 146, 104, 255], [139, 96, 62, 255]];
const floorClass = (f: number) => (f >= 20 ? 3 : f >= 12 ? 2 : f >= 6 ? 1 : 0);

/**
 * Бінарні полігони MVT (+ скатні дахи з воркера, roofs.ts) → дані SolidPolygonLayer: висота й колір — масиви
 * на вершину (простий цикл по типізованих масивах), трикутники сліду — з воркера MVT, індекс вибору — глобальний
 * id будівлі. Кольори — у двох варіантах: реалістичний (фасад і дах за класом будівлі з ГІС Києва, appearance.ts)
 * та аналітичний (за поверховістю); тип вікон і «зерно» будівлі — для шейдера фасаду (building-layer.ts).
 * Дах — окремі трикутники в тому самому шарі: вершини з висотою над карнизом (z) і власною нормаллю
 * (getRoofNormal), «висота» вершини = карниз будівлі, стіни для них не будуються (instanceVertexValid = 0).
 */
/** Колір частини будівлі з OSM (0xRRGGBB + 1) → фарба (pigment); кольорів небагато, тож результат запам'ятовується. */
const partColors = new Map<number, RGB3>();
function partColor(code: number): RGB3 {
  let c = partColors.get(code);
  if (!c) { const v = code - 1; partColors.set(code, c = pigment([v >> 16, (v >> 8) & 255, v & 255])); }
  return c;
}

function toSolidPolygons(bin: any, roofs: TileRoofs | null) {
  const pg = bin?.polygons;
  if (!pg || pg.polygonIndices.value.length < 2) return null;
  const size = pg.positions.size;
  const xy = pg.positions.value;
  const n0 = xy.length / size;
  const nr = roofs ? roofs.positions.length / 3 : 0;
  const n = n0 + nr;
  const floors = pg.numericProps.floors?.value;
  const h = pg.numericProps.h?.value;
  const oids = pg.numericProps.objectid?.value;
  // частини будівель OSM (LoD2): нижня позначка, м, і власні кольори стін і даху (0xRRGGBB + 1)
  const mh = pg.numericProps.mh?.value, wc = pg.numericProps.wc?.value, rc = pg.numericProps.rc?.value;
  const gids = pg.globalFeatureIds.value;
  const elevation = new Float32Array(n);
  const color = new Uint8Array(n * 4);
  const wall = new Uint8Array(n * 4);
  const roof = new Uint8Array(n * 4);
  const style = new Uint8Array(n * 4);
  const pos = new Float64Array(n * 3); // lon, lat, z (дахи — висота над карнизом; частини будівель — нижня позначка)
  const src = new Uint32Array(n);      // вершина сліду, чиї властивості має вершина (для дахів — перша вершина полігона)
  const low = new Float32Array(n);     // нижня позначка частини будівлі, м (0 — від землі)
  let lastOid = -1;
  let look = lookFor(0, 1);
  for (let i = 0; i < n0; i++) {
    const f = (floors && floors[i]) || 1;
    elevation[i] = heightFor(f, h ? h[i] : 0);
    const c = FLOOR_PALETTE[floorClass(f)];
    const k = i * 4;
    color[k] = c[0]; color[k + 1] = c[1]; color[k + 2] = c[2]; color[k + 3] = c[3];
    const oid = oids ? oids[i] : 0;
    if (oid !== lastOid) { look = lookFor(oid, f); lastOid = oid; }
    wall[k] = look.wall[0]; wall[k + 1] = look.wall[1]; wall[k + 2] = look.wall[2]; wall[k + 3] = 255;
    roof[k] = look.roof[0]; roof[k + 1] = look.roof[1]; roof[k + 2] = look.roof[2]; roof[k + 3] = 255;
    if (wc && wc[i] > 0) { const c = partColor(wc[i]); wall[k] = c[0]; wall[k + 1] = c[1]; wall[k + 2] = c[2]; }
    if (rc && rc[i] > 0) { const p = partColor(rc[i]), c = look.win === WIN.religious ? p : ochre(p); roof[k] = c[0]; roof[k + 1] = c[1]; roof[k + 2] = c[2]; }
    style[k] = look.win; style[k + 1] = look.seed; style[k + 2] = look.shops;
    pos[i * 3] = xy[i * size]; pos[i * 3 + 1] = xy[i * size + 1];
    src[i] = i;
    if (mh) low[i] = mh[i];
  }
  const rowIndexes = new Uint32Array(n);
  rowIndexes.set(gids);
  const vertexValid = new Uint16Array(n);
  vertexValid.fill(1, 0, n0);
  for (const idx of pg.primitivePolygonIndices.value) if (idx > 0) vertexValid[idx - 1] = 0;
  let normals: Uint8Array | null = null;
  if (roofs && nr) {
    normals = new Uint8Array(n * 4);
    normals.set(roofs.normals, n0 * 4);
    const starts = pg.polygonIndices.value;
    for (let j = 0; j < roofs.polygons.length; j++) {
      const r0 = roofs.starts[j], r1 = roofs.starts[j + 1];
      if (r1 <= r0) continue;
      const v0 = starts[roofs.polygons[j]], v1 = starts[roofs.polygons[j] + 1];
      // виміряна висота OSM — до верху даху: карниз нижчий на висоту даху (але не нижче низу частини будівлі)
      const hv = h ? h[v0] : 0;
      if (hv > 0) {
        const eave = Math.max(hv - roofs.heights[j], low[v0] > 0 ? low[v0] : Math.min(hv, 2.5));
        for (let v = v0; v < v1; v++) elevation[v] = eave;
      }
      for (let r = r0; r < r1; r++) {
        const i = n0 + r;
        src[i] = v0; elevation[i] = elevation[v0]; rowIndexes[i] = gids[v0];
        for (let c = 0; c < 4; c++) {
          color[i * 4 + c] = color[v0 * 4 + c]; wall[i * 4 + c] = wall[v0 * 4 + c];
          roof[i * 4 + c] = roof[v0 * 4 + c]; style[i * 4 + c] = style[v0 * 4 + c];
        }
        pos[i * 3] = roofs.positions[r * 3]; pos[i * 3 + 1] = roofs.positions[r * 3 + 1]; pos[i * 3 + 2] = roofs.positions[r * 3 + 2];
      }
    }
  }
  // частина будівлі над землею: призма від нижньої позначки (z вершин) до верху; вершини дахів лишаються
  // з висотою карниза від землі (їхній z — висота над карнизом)
  if (mh) {
    for (let i = 0; i < n0; i++) {
      if (low[i] > 0) { pos[i * 3 + 2] = low[i]; elevation[i] = Math.max(elevation[i] - low[i], 0); }
    }
  }
  // трикутники: слід (з воркера MVT) + дахи (з воркера дахів); вершини дахів — один додатковий «полігон»
  const P = pg.polygonIndices.value.length - 1;
  let indices: Uint32Array | undefined;
  let startIndices = pg.polygonIndices.value;
  if (roofs && nr) {
    const tri = pg.triangles?.value ?? [];
    const ri = roofs.indices;
    indices = new Uint32Array(tri.length + ri.length);
    indices.set(tri);
    for (let r = 0; r < ri.length; r++) indices[tri.length + r] = n0 + ri[r];
    startIndices = new Uint32Array(P + 2);
    startIndices.set(pg.polygonIndices.value);
    startIndices[P + 1] = n;
  } else if (pg.triangles) {
    indices = pg.triangles.value;
  }
  const base = {
    length: nr ? P + 1 : P,
    startIndices,
    attributes: {
      getPolygon: { size: 3, value: pos },
      ...(indices ? { indices } : {}),
      instanceVertexValid: { size: 1, value: vertexValid },
      rowIndexes: { size: 1, type: 'uint32', value: rowIndexes },
      getElevation: { size: 1, value: elevation },
      getRoofColor: { size: 4, value: roof, normalized: true },
      getBuildingStyle: { size: 4, value: style, normalized: true },
      ...(normals ? { getRoofNormal: { size: 4, value: normals, normalized: true } } : {}),
    } as Record<string, any>,
  };
  const withColor = (value: Uint8Array) => ({ ...base, attributes: { ...base.attributes, getFillColor: { size: 4, value, normalized: true } } });
  const floorsColor = { size: 4, value: color, normalized: true };
  return { analytic: { ...base, attributes: { ...base.attributes, getFillColor: floorsColor, getRoofColor: floorsColor } }, realistic: withColor(wall), low, pos, src,
    outline: nr ? { vertices: n0 - 1, indices: pg.triangles?.value.length ?? 0 } : null, byteLength: n * 56 };
}

/**
 * Будівлі на рельєфі (коли ввімкнено «Рельєф»): основа стін — на найнижчій точці землі під контуром,
 * стіни подовжено на підйом центру, щоб дах лишався на своїй висоті. Множник — той самий, що в рельєфу карти.
 * Масиви рахуються раз на тайл, варіант кольорів і множник.
 */
function onTerrain(tile: any, data: any, exaggeration: number) {
  if (!exaggeration) return data;
  const cache = (tile._terr ??= new Map<any, any>());
  const key = `${exaggeration}`;
  let t = cache.get(key);
  if (!t) {
    const { low, pos: src, src: owner } = tile.solid;
    const oids = tile.binary.polygons.numericProps.objectid?.value;
    const n = src.length / 3;
    const pos = new Float64Array(src);
    const elev = new Float32Array(n);
    const base = tile.solid.analytic.attributes.getElevation.value;
    let last = -1, ground = 0, lift = 0;                  // основа стін і на скільки центр будівлі вищий за неї, м
    for (let i = 0; i < n; i++) {
      const oid = oids ? oids[owner[i]] : 0;
      if (oid !== last) { [ground, lift] = groundFor(oid) ?? [0, 0]; last = oid; }
      if (low[i] > 0) {
        // частина будівлі над землею (галерея, бані): піднімається разом з верхом будівлі
        pos[i * 3 + 2] += (ground + lift) * exaggeration;
        elev[i] = base[i];
      } else {
        pos[i * 3 + 2] += ground * exaggeration;
        elev[i] = base[i] + lift * exaggeration;
      }
    }
    t = { getPolygon: { size: 3, value: pos }, getElevation: { size: 1, value: elev } };
    cache.clear();
    cache.set(key, t);
  }
  return { ...data, attributes: { ...data.attributes, ...t } };
}

/** Будівлі без значення в аналізі (гаражі, склади, офіси): нейтральний фон, щоб читалися пофарбовані житлові. */
const UNPAINTED: RGB3 = [226, 222, 213];

/**
 * Аналіз на карті (state.paint): колір кожної будівлі за objectid — стіни й дах одного кольору. Масив рахується
 * раз на тайл і ключ аналізу; геометрія й решта масивів — спільні зі звичайним виглядом.
 */
function paintedData(tile: any, paint: NonNullable<typeof state.paint>) {
  if (tile._paint?.key === paint.key) return tile._paint.data;
  const oids = tile.binary.polygons.numericProps.objectid?.value;
  const src: Uint32Array = tile.solid.src;
  const n = src.length;
  const color = new Uint8Array(n * 4);
  let last = -1, c: RGB3 = UNPAINTED;
  for (let i = 0; i < n; i++) {
    const oid = oids ? oids[src[i]] : 0;
    if (oid !== last) { c = paint.color(oid) ?? UNPAINTED; last = oid; }
    color[i * 4] = c[0]; color[i * 4 + 1] = c[1]; color[i * 4 + 2] = c[2]; color[i * 4 + 3] = 255;
  }
  const value = { size: 4, value: color, normalized: true };
  const base = tile.solid.realistic;
  const data = { ...base, attributes: { ...base.attributes, getFillColor: value, getRoofColor: value } };
  tile._paint = { key: paint.key, data };
  return data;
}

const edited = (tile: any, data: any) => (hook.view ? hook.view.edit(tile, data) : data);

/** Тайли з бінарними даними: вибір повертає індекс, тож відновлюємо GeoJSON-об'єкт для підказки й картки. */
class BinaryTileLayer extends TileLayer<any> {
  static layerName = 'BinaryTileLayer';
  getPickingInfo(params: any) {
    const info: any = super.getPickingInfo(params);
    const data = params.sourceLayer?.props?.binary ?? params.sourceLayer?.props?.data;
    if (!info.object && info.index >= 0 && data?.polygons) {
      info.object = binaryToGeojson(data, { globalFeatureId: info.index });
    }
    return info;
  }
}

/**
 * Скасування запитів під час руху карти. deck.gl скасовує завантаження тайла, що вийшов з виду, лише коли
 * одночасних запитів понад maxRequests (6); у решті випадків тайл довантажується і розбирається даремно —
 * наприклад, під час перельоту до адреси з масштабу 12 на 16,5 або швидкого прокручування. Тут кожне оновлення
 * виду скасовує всі завантаження тайлів, яких немає ні серед вибраних, ні серед показаних (заглушки для
 * вибраних, що ще вантажаться, лишаються). Скасування доходить до мережі: PMTiles передає signal у fetch,
 * а Service Worker — у свій запит.
 */
class ViewTileset extends Tileset2D {}
(ViewTileset.prototype as any)._pruneRequests = function pruneRequests(this: any) {
  for (const tile of this._cache.values()) {
    if (tile.isLoading && !tile.isSelected && !tile.isVisible) tile.abort();
  }
};

/**
 * Згладжування країв (MSAA) — найдорожча частина кадру на вбудованій відеокарті: deck.gl малює у власне
 * полотно вчетверо більше пікселів. Режими: `?aa=1` / `?aa=0` в адресі — примусово (для вимірювань);
 * інакше — з пам'яті браузера (`kdt.aa`), а за замовчуванням увімкнено на звичайних екранах (на щільних
 * краї й так гладкі) і вимикається саме, якщо під час руху карти тримається < 40 FPS.
 */
const AA_KEY = 'kdt.aa';
const aaForced = new URLSearchParams(location.search).get('aa');
function initialAntialias() {
  if (aaForced === '0' || aaForced === '1') return aaForced === '1';
  return localStorage.getItem(AA_KEY) !== 'off' && window.devicePixelRatio < 1.5 && qualityLevel() === 2;
}

export class DeckController {
  overlay: MapboxOverlay;
  antialias = initialAntialias();
  private tick = 0;
  private effects: ShadowLightingEffect[] = [];

  constructor(private map: maplibregl.Map, onPick: (layerId: string, info: PickingInfo) => void) {
    this.overlay = this.createOverlay();
    if (aaForced == null) this.watchFrameRate();
    // Поки карта рухається, 3D малюється з меншою щільністю пікселів: око цього не помічає, а кадр дешевший у рази.
    // Різкість повертається, щойно рух скінчився.
    let still = 0;
    map.on('movestart', () => { window.clearTimeout(still); motion.on = true; this.setPixels(true); });
    map.on('moveend', () => {
      window.clearTimeout(still);
      still = window.setTimeout(() => { motion.on = false; this.setPixels(false); (this.overlay as any)._deck?.redraw('still'); }, 120);
    });
    map.on('zoom', () => { if (state.paint && this.wasDots !== map.getZoom() < DOTS_BELOW) this.render(); });
    map.on('idle', () => {
      if (state.terrain) this.groundRev++;               // довантажилися тайли висот: точки стають на землю
      const moved = state.terrain || !!state.overlay && declutter(map, state.overlay.points).map((l) => l.label).join() !== this.labelKey;
      if (refreshLabels(map) || moved) this.render();
    });
    // Власна обробка кліку; з тінями вибір теж працює (див. ShadowLightingEffect).
    map.on('click', (e: maplibregl.MapMouseEvent) => {
      if (state.pickMode) { const fn = state.pickMode; state.pickMode = null; fn(e.lngLat.lng, e.lngLat.lat); return; }
      if (hook.view?.place(e.lngLat.lng, e.lngLat.lat)) return;
      const hits = this.overlay.pickMultipleObjects({ x: e.point.x, y: e.point.y, radius: 3, depth: 6 }).filter((h) => h.layer?.id !== 'servicepoints');
      const row = hits.find((h) => h.layer?.id === 'tablerows');
      if (row) { window.dispatchEvent(new CustomEvent('kdt:row', { detail: row.object })); return; }
      if (hook.view && hits[0]?.layer?.id !== 'dots') { hook.view.pick(hits); return; }
      if (hits[0]?.layer?.id === 'dots') { map.flyTo({ center: e.lngLat, zoom: 14.3, pitch: 45, duration: 1200 }); return; }
      // пріоритет: конкретні об'єкти над районами; точка (зупинка, укриття) — над ділянкою мережі маршрутів
      const specific = hits.filter((h) => h.layer && !h.layer.id.startsWith('districts') && h.layer.id !== 'ground');
      let info = specific[0] ?? hits[0];
      if (info?.layer?.id === 'routes') info = specific.find((h) => h.layer!.id !== 'routes' && !h.layer!.id.startsWith('buildings')) ?? info;
      if (info?.object && info.layer) onPick(info.layer.id.split('-')[0], info);
    });
  }

  private createOverlay() {
    const overlay = new MapboxOverlay({
      // Тінь відкидають лише будівлі й дерева: пласкі шари в карті тіней зайві, а площина «землі» її затирала
      layerFilter: ({ layer, renderPass }: any) => renderPass !== 'shadow' || /^(buildings|trees)/.test(layer.id) && (quality().farTreeShadows || !layer.id.startsWith('trees-far')),
      useDevicePixels: this.pixels,
      interleaved: false, layers: [], getTooltip: (info: PickingInfo) => this.tooltip(info),
      // Без preserveDrawingBuffer браузер не копіює буфер кадру після кожного кадру (deck.gl вмикає його за
      // замовчуванням; знімки екрана працюють і без нього).
      deviceProps: { webgl: { preserveDrawingBuffer: false, antialias: this.antialias } },
    } as any);
    this.map.addControl(overlay as any);
    return overlay;
  }

  /**
   * Частота кадрів під час руху карти (обертання, панорамування, переліт), що почався з уже завантаженими
   * тайлами будівель: два відрізки руху по ≥ 1,5 с поспіль нижче порога — вимикаємо спершу згладжування (< 40 FPS),
   * далі знижуємо рівень графіки (< 28 FPS, quality.ts): менше дерев і пікселів, а на останньому кроці — без тіней.
   * Кнопка «Тіні» вмикає їх знову.
   */
  private watchFrameRate() {
    const map = this.map;
    let frames = 0, t0 = 0, slow = 0, settled = false;
    const buildingsLoaded = () => (this.overlay as any)._deck?.layerManager?.getLayers().find((l: any) => l.id === 'buildings')?.isLoaded !== false;
    const onRender = () => { frames++; };
    const onStart = () => { frames = 0; t0 = performance.now(); settled = buildingsLoaded(); map.on('render', onRender); };
    const onEnd = () => {
      map.off('render', onRender);
      const dt = (performance.now() - t0) / 1000;
      if (dt < 1.5 || !settled || document.hidden || navigator.webdriver) return;
      const fps = frames / dt;
      slow = fps < (this.antialias ? 40 : 28) ? slow + 1 : 0;
      if (slow < 2) return;
      slow = 0;
      if (this.antialias) {
        localStorage.setItem(AA_KEY, 'off');
        console.info(`Згладжування вимкнено: ${Math.round(fps)} FPS під час руху карти`);
        this.setAntialias(false);
      } else if (lowerQuality()) {
        console.info(`Графіку полегшено: ${Math.round(fps)} FPS під час руху карти`);
        this.applyQuality();
      } else if (state.shadows) {
        localStorage.setItem('kdt.shadows', 'off');
        state.shadows = false;
        emit();
      }
    };
    map.on('movestart', onStart);
    map.on('moveend', onEnd);
  }

  private pixels = pixelRatio(quality().dpr);
  private setPixels(moving: boolean) {
    const p = pixelRatio(moving ? quality().moveDpr : quality().dpr);
    if (p === this.pixels) return;
    this.pixels = p;
    this.overlay.setProps({ useDevicePixels: p } as any);
  }
  private applyQuality() {
    if (!quality().shadows) state.shadows = false;
    this.map.setPixelRatio(pixelRatio(quality().mapDpr));
    this.setPixels(false);
    refreshTrees();
    emit();
  }

  /** Контури будівель показаних тайлів — щоб дерева не росли крізь будинки (trees.ts). */
  footprints(): Footprints[] {
    return [...this.tiles().map((t: any) => {
      const pg = t.binary.polygons;
      return { pos: t.solid.pos, rings: pg.primitivePolygonIndices.value, count: pg.positions.value.length / pg.positions.size };
    }), ...(hook.view?.footprints() ?? [])];
  }
  /** Вміст показаних тайлів будівель. */
  tiles(minZ = 0): any[] {
    const layer: any = (this.overlay as any)._deck?.layerManager?.getLayers().find((l: any) => l.id === 'buildings');
    return (layer?.state?.tileset?.selectedTiles ?? []).filter((t: any) => t.content?.solid && t.index.z >= minZ).map((t: any) => t.content);
  }

  /** Новий контекст WebGL з іншим згладжуванням (тайли беруться з кешу Service Worker і PMTiles, без мережі). */
  setAntialias(on: boolean) {
    if (on === this.antialias) return;
    this.antialias = on;
    this.map.removeControl(this.overlay as any);
    this.overlay = this.createOverlay();
    this.render();
  }

  private tooltip(info: PickingInfo) {
    const own = hook.view?.tooltip(info);
    if (own !== undefined) return own ? { text: own } : null;
    if (info.layer?.id === 'dots' && info.object) return { text: dotTooltip(info.object as any) };
    if (info.layer?.id === 'servicepoints' && info.index >= 0) { const n = state.paint?.points?.name(info.index); return n ? { text: n } : null; }
    if (info.layer?.id === 'tablerows') { const n = info.object != null && state.rows?.name(info.object as number); return n ? { text: n } : null; }
    const p: any = (info.object as any)?.properties ?? info.object;
    const id = info.layer?.id.split('-')[0];
    if (!p || id === 'overlay' || id === 'labels' || id === 'ground') return null;
    if (id === 'routes') { const t = routeTooltip(info.layer!.id, info.object); return t ? { text: t } : null; }
    if (id === 'vehicles') return { text: `${vehicleTooltip(p)}${p._synthetic ? '\n(синтетичні дані)' : ''}` };
    const title = p.name ?? p.name_po ?? p.address ?? p.addr ?? p.title ?? p.label ?? p.segment ?? p.queue ?? '';
    const extra = id === 'buildings' ? `${p.floors ?? '?'} пов.${p.src === 'est' ? ' (оцінка)' : p.src === 'osm' ? ' (за OSM)' : ''}`
      : id === 'air_quality' ? `EAQI ${p.european_aqi ?? '—'} · PM2.5 ${p.pm2_5 ?? '—'}`
      : id === 'traffic' ? `завантаженість ${Math.round((p.congestion ?? 0) * 100)}%`
      : id === 'proposals' ? `${p.status} · голосів ${p.votes}` : '';
    return { text: `${title}${extra ? `\n${extra}` : ''}${p._synthetic ? '\n(синтетичні дані)' : ''}` };
  }

  private lighting() {
    // Сила сонця — за справжньою висотою сонця над Києвом у вибраний час і день (sun.ts); у сутінках і вночі
    // лишається розсіяне світло міста. Аналітичний вигляд освітлено однаково завжди: колір будинку означає дані.
    if (currentLook() === 'analytic') {
      const lights: Record<string, any> = {
        ambient: new AmbientLight({ color: [255, 255, 255], intensity: 0.86 }),
        key: new DirectionalLight({ color: [255, 252, 244], intensity: 0.5, direction: [-1.2, 1.6, -2.6] }),
      };
      return new ShadowLightingEffect(lights);
    }
    const dl = daylight(sunTimestamp(state.sunMinutes));
    const day = dl.sun;
    // Низьке сонце (зимовий день, ранок, вечір) — тепле; удень — майже біле. Небо підсвічує тіні холоднішим світлом.
    const warm = Math.min(1, Math.max(0, (dl.elevation - 2) / 26));
    const sun = new SunLight({ timestamp: sunTimestamp(state.sunMinutes), color: mix3([255, 170, 108], [255, 244, 226], warm),
      intensity: (1.12 + 0.2 * (1 - warm)) * day, _shadow: state.shadows && day > 0.1 });
    // SunLight рахує напрямок лише під час малювання шарів, тобто вже після карти тіней: перший кадр після кожної зміни
    // мав тіні від сонця «в зеніті». Рахуємо одразу.
    (sun as any).getProjectedLight({ layer: { context: { viewport: { latitude: KYIV_CENTER[1], longitude: KYIV_CENTER[0] } } } });
    const ambient = new AmbientLight({ color: mix3([150, 160, 190], mix3([214, 214, 224], [224, 230, 238], warm), dl.sky), intensity: 0.2 + 0.72 * dl.sky });
    // Вночі — розсіяне «міське» світло згори-збоку, щоб стіни лишалися розрізненими (тіней не дає).
    // У шейдер передаються лише ті джерела, що світять: кожне зайве — це обчислення на кожен піксель стін.
    const dark = 1 - dl.sky;
    const night = new DirectionalLight({ color: [186, 178, 170], intensity: 0.5 * dark, direction: [-1, -2, -3] });
    const lights: Record<string, any> = { ambient };
    if (day > 0.1 || state.shadows) lights.sun = sun;
    if (dark > 0.01) lights.night = night;
    return new ShadowLightingEffect(lights);
  }

  render() {
    const cat = state.catalog;
    if (!cat) return;
    const layers: Layer[] = [];
    // «земля» для відкидання тіней — лише коли тіні ввімкнено: інакше це зайвий прохід на весь екран у кожному кадрі
    const realistic = currentLook() === 'realistic';
    if (state.shadows && realistic) {
      layers.push(new SolidPolygonLayer({
        id: 'ground', data: [[[30.15, 50.15], [30.95, 50.15], [30.95, 50.65], [30.15, 50.65]]],
        getPolygon: (d: any) => d, getFillColor: [0, 0, 0, 0], shadowEnabled: true, pickable: false,
      } as any));
    }

    // Площинні й лінійні шари — під точковими: інакше лінії маршрутів на тій самій висоті перекривають
    // зупинки, укриття тощо і при наведенні, і при кліку.
    const below = (m: LayerMeta) => ['polygon', 'extrusion', 'line', 'routes'].includes(m.style?.kind);
    const dots = this.dotsShown();
    if (dots) layers.push(dotLayer());
    for (const meta of [...cat.layers.filter(below), ...cat.layers.filter((m) => !below(m))]) {
      if (!state.enabled.has(meta.id) || (dots && meta.id === 'buildings')) continue;
      const l = this.layerFor(meta);
      if (l) layers.push(...(Array.isArray(l) ? l : [l]));
    }
    if (realistic && state.enabled.has('buildings')) layers.push(...treeLayers());
    if (hook.view) layers.push(...hook.view.layers({ ...this.facade(), realistic }));
    if (state.paint?.points && !dots) {
      const pt = state.paint.points;
      layers.push(new ScatterplotLayer({ id: 'servicepoints', data: { length: pt.n }, pickable: true, billboard: true, radiusUnits: 'pixels', getRadius: 4.5,
        getPosition: (_: any, { index }: any) => [pt.lon[index], pt.lat[index], this.ground(pt.lon[index], pt.lat[index])], getFillColor: [28, 35, 33, 255], stroked: true, getLineColor: [255, 255, 255, 255],
        lineWidthUnits: 'pixels', getLineWidth: 1.5, parameters: { depthCompare: 'always', depthWriteEnabled: false } as any, updateTriggers: { getPosition: [state.paint.key, this.groundRev, state.terrain] } }));
    }
    if (state.rows) layers.push(this.tableRows(state.rows));
    layers.push(...this.overlayLayers());
    // підписи місцевостей: під ними мають лишатися читабельні будинки, тож на великому наближенні їх немає
    if (state.enabled.has('buildings') && this.map.getZoom() < 16.2) {
      layers.push(labelLayer(realistic && daylight(sunTimestamp(state.sunMinutes)).sky < 0.45, this.ground, state.terrain ? this.groundRev : -1));
    }
    this.effects = [this.lighting()];
    this.overlay.setProps({ layers, effects: this.effects as any[] });
  }

  /** Висота землі в точці, м (0 без рельєфу): інакше точки й лінії аналізу лишалися б на рівні моря, під містом. */
  private groundRev = 0;
  ground = (lon: number, lat: number) => (state.terrain ? this.map.queryTerrainElevation([lon, lat]) ?? 0 : 0);

  private wasDots = false;
  private labelKey = '';
  /** Аналіз на масштабі міста — кружками кварталів (dots.ts); дані для них довантажуються, коли знадобляться. */
  private dotsShown() {
    const on = !!state.paint && this.map.getZoom() < DOTS_BELOW;
    document.body.classList.toggle('far', on);
    this.wasDots = on;
    if (on && !dotsReady()) { void prepareDots().then(() => this.render()); return false; }
    return on;
  }

  /** Рядки відкритої таблиці: на масштабі міста точки менші, вибрана — більша й темна. */
  private tableRows(r: NonNullable<typeof state.rows>): Layer {
    const gk = state.terrain ? this.groundRev : -1;
    return new ScatterplotLayer<number>({ id: 'tablerows', data: r.at, pickable: true, billboard: true, radiusUnits: 'meters', getRadius: (i) => (i === r.hot ? 40 : 22), radiusMinPixels: 3.2, radiusMaxPixels: 9,
      getPosition: (i) => [r.lon[i]!, r.lat[i]!, this.ground(r.lon[i]!, r.lat[i]!)], getFillColor: (i) => (i === r.hot ? [28, 35, 33] : r.color(i)), stroked: true, getLineColor: [255, 255, 255, 255],
      lineWidthUnits: 'pixels', getLineWidth: (i) => (i === r.hot ? 2.5 : 1), parameters: { depthCompare: 'always', depthWriteEnabled: false } as any,
      updateTriggers: { getPosition: [r.key, gk], getFillColor: [r.key, r.hot], getRadius: [r.key, r.hot], getLineWidth: [r.key, r.hot] } });
  }

  /** Лінії, точки й кола аналізу (паспорт будинку, планувальник) — завжди поверх будинків. */
  private overlayLayers(): Layer[] {
    const o = state.overlay;
    if (!o) return [];
    const top = { depthCompare: 'always', depthWriteEnabled: false } as any;
    const gk = state.terrain ? this.groundRev : -1, up = (p: number[]): any => (state.terrain ? [p[0], p[1], this.ground(p[0], p[1])] : p);
    const updateTriggers = { getPosition: [o.key, gk], getFillColor: [o.key], getRadius: [o.key], getColor: [o.key] };
    const labels = declutter(this.map, o.points);
    this.labelKey = labels.map((l) => l.label).join();
    const out: Layer[] = [];
    if (o.lines.length) {
      const line = { data: o.lines, getPath: (d: any) => (state.terrain ? d.path.map(up) : d.path), widthUnits: 'pixels' as const, capRounded: true, jointRounded: true, parameters: top, updateTriggers: { getPath: [o.key, gk], getColor: [o.key], getWidth: [o.key] } };
      out.push(new PathLayer({ ...line, id: 'overlay-halo', getColor: [255, 255, 255, 220], getWidth: (d: any) => (d.thin ? 0 : 6) }),
        new PathLayer({ ...line, id: 'overlay-lines', getColor: (d: any) => d.color, getWidth: (d: any) => (d.thin ? 2 : 3) }));
    }
    out.push(new ScatterplotLayer({ id: 'overlay-points', data: o.points, billboard: true, radiusUnits: 'pixels', getPosition: (d: any) => up(d.p), getRadius: (d: any) => d.r,
      getFillColor: (d: any) => d.color, stroked: true, getLineColor: [255, 255, 255, 255], lineWidthUnits: 'pixels', getLineWidth: (d: any) => (d.r > 4 ? 2 : 1), parameters: top, updateTriggers }));
    if (labels.length) {
      out.push(new TextLayer({ id: 'overlay-labels', data: labels, getPosition: (d: any) => up(d.p), getText: (d: any) => d.label, getSize: 13,
        getColor: (d: any) => (d.big ? [255, 255, 255, 255] : [28, 35, 33, 255]), getPixelOffset: (d: any) => (d.big ? [0, 1] : [0, -16]), background: true,
        getBackgroundColor: (d: any) => (d.big ? [0, 0, 0, 0] : [251, 250, 247, 235]), backgroundPadding: [6, 3], fontFamily: '"Golos Text", "Segoe UI", system-ui, sans-serif', fontWeight: 600, characterSet: 'auto',
        parameters: top, updateTriggers: { ...updateTriggers, getText: [o.key, this.labelKey], getBackgroundColor: [o.key], getPixelOffset: [o.key] } }));
    }
    return out;
  }

  private layerFor(meta: LayerMeta): Layer | Layer[] | null {
    const s = meta.style ?? {};
    if (meta.id === 'buildings') return this.buildingsLayer(meta);
    if (s.kind === 'routes') return routeLayers();
    const res = state.results.get(meta.id);
    if (!res?.data || s.kind === 'status' || s.kind === 'attribute' || s.kind === 'catalog') return null;
    const data = res.data;
    const common = { id: meta.id, data, pickable: true, updateTriggers: { getFillColor: [res.fetched_at] } };

    switch (s.kind) {
      case 'polygon':
        // межі районів — лінією; заливка майже прозора, лише щоб район можна було вибрати кліком
        return new GeoJsonLayer(meta.id === 'districts'
          ? { ...common, filled: true, stroked: true, getFillColor: [0, 0, 0, 2], getLineColor: [70, 80, 76, 230], lineWidthMinPixels: 2, parameters: { depthWriteEnabled: false } as any }
          : { ...common, filled: true, stroked: true, getFillColor: hex(s.color, Math.round((s.opacity ?? 0.2) * 255)), getLineColor: hex(s.color, 200), lineWidthMinPixels: 1.2 });
      case 'line':
        return new GeoJsonLayer({ ...common, getLineColor: (f: any) => meta.id === 'traffic'
          ? congestion(f.properties.congestion) : METRO[f.properties.num_route ?? f.properties.line] ?? hex('#66706b'),
        lineWidthMinPixels: s.width ?? 2, lineCapRounded: true, lineJointRounded: true });
      case 'point':
        // Одразу ScatterplotLayer з об'єктами (а не GeoJsonLayer з вкладеним шаром точок): на кадр — один шар
        // замість двох, а вибір так само повертає GeoJSON-об'єкт для картки.
        return new ScatterplotLayer({ ...common, data: data.features, radiusUnits: 'pixels', billboard: true,
          parameters: { depthCompare: 'always', depthWriteEnabled: false } as any, // знаки карти — поверх будинків, а не наполовину в землі
          getPosition: (f: any) => { const c = f.geometry.coordinates; return state.terrain ? [c[0], c[1], this.ground(c[0], c[1])] : c; },
          getRadius: (f: any) => (meta.id === 'proposals' ? 6 + Math.min(10, f.properties.votes ?? 0) : s.radius ?? 4),
          getFillColor: (f: any) => (meta.id === 'property_lease' ? LEASE[f.properties.status_object] ?? hex('#e2e8f0') : hex(s.color ?? '#e2e8f0')),
          getLineColor: [255, 255, 255, 255], lineWidthUnits: 'pixels', getLineWidth: 1.5, stroked: true,
          updateTriggers: { getFillColor: [res.fetched_at], getRadius: [res.fetched_at], getPosition: [state.terrain ? this.groundRev : -1] } });
      case 'vehicles':
        return vehicleLayer(meta, res);
      case 'grid':
        return [
          new ScatterplotLayer({ ...common, data: data.features, radiusUnits: 'meters', getRadius: 3800,
            getPosition: (f: any) => f.geometry.coordinates, getFillColor: (f: any) => aqiColor(f.properties.european_aqi ?? 0) }),
          new TextLayer({ id: `${meta.id}-labels`, data: data.features, getPosition: (f: any) => f.geometry.coordinates,
            getText: (f: any) => String(f.properties.european_aqi ?? ''), getColor: [28, 35, 33, 255], getSize: 14, fontWeight: 600,
            background: true, getBackgroundColor: [251, 250, 247, 220], backgroundPadding: [5, 2], fontFamily: '"Golos Text", system-ui, sans-serif' }),
        ];
      default:
        return null;
    }
  }

  /**
   * Усі 211 тис. будівель — готові векторні тайли (MVT, z12–15, tools/build_buildings.py).
   * Кожна будівля лежить цілою в тайлі свого центроїда, тож тайли не обрізаються (на відміну від MVTLayer
   * з ClipExtension), а розбір у воркері одразу дає бінарні дані в WGS84: висота в метрах, вибір — у градусах.
   * Тайл 512 px: на загальному виді міста це ~20 файлів, у центрі на z14 — ~12. Атрибути картки — на вимогу.
   */
  private pmtiles: PMTiles | null = null;

  /** Світло й матеріал фасадів: спільні для міста й нових будівель гри. */
  private facade() {
    // Матові поверхні: стіна в тіні ≈ 0,65 власного кольору (світло неба), на сонці ≈ 1,0–1,1, без відблисків пластику
    const material = { ambient: 0.75, diffuse: 0.62, shininess: 4, specularColor: [10, 10, 10] };
    const look = currentLook(), sky = daylight(sunTimestamp(state.sunMinutes));
    return { material, night: look === 'realistic' ? Math.round(sky.night * 20) / 20 : 0, haze: hazeFor(look, look === 'realistic' ? Math.round(sky.sky * 20) / 20 : 1) };
  }

  private buildingsLayer(meta: LayerMeta) {
    const vt = meta.vector_tiles ?? { url: 'tiles/buildings.pmtiles', format: 'pmtiles', tile_size: 1024, minzoom: 11, maxzoom: 14 };
    const look = currentLook();
    const { night, haze, material } = this.facade();
    if (state.terrain && !appearance?.ground) void loadGround().then((ok) => { if (ok) this.render(); });
    const terrainX = state.terrain && appearance?.ground ? terrainExaggeration() : 0;
    const url = `${import.meta.env.BASE_URL}${vt.url}`;
    const mvt = (index: any) => ({
      mvt: { shape: 'binary', coordinates: 'wgs84', tileIndex: index, layers: ['buildings'], workerUrl: mvtWorkerUrl },
    });
    // PMTiles: один архів, тайли — запитами діапазонів; gzip усередині розпаковує браузер.
    if (vt.format === 'pmtiles') this.pmtiles ??= new PMTiles(new URL(url, location.href).href);
    const archive = vt.format === 'pmtiles' ? this.pmtiles : null;
    return new BinaryTileLayer({
      id: 'buildings',
      data: url,
      minZoom: vt.minzoom,
      maxZoom: vt.maxzoom,
      extent: KYIV_EXTENT,
      tileSize: vt.tile_size ?? 512,
      maxCacheByteSize: quality().cacheMB * 1024 * 1024,
      TilesetClass: ViewTileset,
      // Під час перельоту чи прокручування нові тайли з'являються щокадру: запити стартують, лише коли вид
      // на 100 мс зупинився, тож проміжні масштаби не вантажаться взагалі.
      debounceTime: 100,
      pickable: true,
      autoHighlight: true,
      highlightColor: [255, 205, 84, 150],
      getTileData: async ({ url: tileUrl, index, signal }: any) => {
        await loadAppearance(); // класи будівель для кольорів і вікон (один файл на все місто, кешується)
        let bin: any = null;
        if (archive) {
          const r = await archive.getZxy(index.z, index.x, index.y, signal);
          if (signal?.aborted) return null; // тайл уже поза видом — не розбирати даремно у воркері
          bin = r?.data ? await parse(r.data, MVTLoader, mvt(index) as any) : null;
        } else if (tileUrl) {
          bin = await load(tileUrl, MVTLoader, { ...mvt(index), fetch: { signal } } as any);
        }
        if (!bin || signal?.aborted) return null;
        // скатні дахи детальних тайлів — у воркері (roofs.ts); тайл показується вже з ними
        const roofs = await roofsFor(bin, index.z, signal);
        // підготовка до малювання йде на головному потоці (мс на тайл) — для скасованого тайла її пропускаємо
        if (signal?.aborted) return null;
        const solid = toSolidPolygons(bin, roofs);
        // byteLength потрібен кешу тайлів (maxCacheByteSize); без нього deck.gl на кожен тайл пише помилку
        // в консоль разом з усіма даними тайла — це гальмує і тримає пам'ять.
        return { binary: bin, solid, byteLength: (bin.byteLength ?? 0) + (solid?.byteLength ?? 0) };
      },
      onTileError: () => { /* тайл поза знімком — пропускаємо */ },
      // Одразу SolidPolygonLayer з готовими масивами (висота, колір, трикутники з воркера) замість GeoJsonLayer:
      // без виклику JS-функцій на кожну будівлю і без зайвого проміжного шару на кожен тайл.
      updateTriggers: { renderSubLayers: [state.paint?.key, look, night, haze[0], terrainX, hook.view?.key] },
      onViewportLoad: refreshTrees,
      renderSubLayers: (props: any) => (props.data?.solid ? new BuildingLayer({
        ...props,
        id: `${props.id}-solid`,
        data: edited(props.data, onTerrain(props.data, state.paint ? paintedData(props.data, state.paint)
          : look === 'realistic' ? props.data.solid.realistic : props.data.solid.analytic, terrainX)),
        binary: props.data.binary,
        _normalize: false,
        // Порядок обходу кілець, з яким нормалі стін дивляться назовні: перевірено за сонцем — освітлені південні
        // стіни вдень (з 'CCW' світилися північні, а звернені до сонця були темні)
        _windingOrder: 'CW',
        extruded: true, filled: true, wireframe: false,
        material,
        realism: 1,
        outline: props.data.solid.outline,
        roofShadows: quality().roofShadows,
        night,
        haze,
      } as any) : null),
    } as any);
  }

  /** Періодичне оновлення шарів реального часу. */
  startRefresh(load: (id: string) => Promise<void>) {
    window.setInterval(async () => {
      this.tick += 5;
      for (const m of state.catalog?.layers ?? []) {
        if (m.refresh_s && state.enabled.has(m.id) && this.tick % m.refresh_s < 5) await load(m.id);
      }
    }, 5000);
  }
}
