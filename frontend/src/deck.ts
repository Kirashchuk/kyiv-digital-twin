// Аналітичні шари deck.gl поверх MapLibre: семантичні 3D-будівлі, тіні від сонця, точки, лінії, сітки.
import { MapboxOverlay } from '@deck.gl/mapbox';
import { AmbientLight, DirectionalLight, LightingEffect, _SunLight as SunLight, type Layer, type PickingInfo } from '@deck.gl/core';
import { GeoJsonLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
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
import { state, terrainExaggeration } from './state';
import { BuildingLayer } from './building-layer';
import { groundFor, heightFor, loadAppearance, lookFor } from './appearance';
import { roofsFor, type TileRoofs } from './roofs';
import { daylight, sunTimestamp } from './sun';

export { sunTimestamp };
import { treeLayers } from './trees';

export { initTrees } from './trees';

type RGBA = [number, number, number, number];

type RGB3 = [number, number, number];
const mix3 = (a: RGB3, b: RGB3, t: number): RGB3 => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as RGB3;

const hex = (h: string, a = 255): RGBA => {
  const n = parseInt(h.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
};
const METRO: Record<string, RGBA> = {
  'Святошинсько-Броварська': hex('#e11d48'),
  'Оболонсько-Теремківська': hex('#2563eb'),
  'Сирецько-Печерська': hex('#16a34a'),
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

const FLOOR_PALETTE: RGBA[] = [[100, 116, 139, 220], [148, 163, 184, 225], [56, 189, 248, 230], [251, 191, 36, 235]];
const floorClass = (f: number) => (f >= 20 ? 3 : f >= 12 ? 2 : f >= 6 ? 1 : 0);

/**
 * Бінарні полігони MVT (+ скатні дахи з воркера, roofs.ts) → дані SolidPolygonLayer: висота й колір — масиви
 * на вершину (простий цикл по типізованих масивах), трикутники сліду — з воркера MVT, індекс вибору — глобальний
 * id будівлі. Кольори — у двох варіантах: реалістичний (фасад і дах за класом будівлі з ГІС Києва, appearance.ts)
 * та аналітичний (за поверховістю); тип вікон і «зерно» будівлі — для шейдера фасаду (building-layer.ts).
 * Дах — окремі трикутники в тому самому шарі: вершини з висотою над карнизом (z) і власною нормаллю
 * (getRoofNormal), «висота» вершини = карниз будівлі, стіни для них не будуються (instanceVertexValid = 0).
 */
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
  const ground = new Float32Array(n);  // рельєф: основа стін, м (ground.bin)
  const lift = new Float32Array(n);    // на скільки центр будівлі вищий за основу, м
  const pos = new Float64Array(n * 3); // lon, lat, z (дахи — висота над карнизом; частини будівель — нижня позначка)
  const src = new Uint32Array(n);      // вершина сліду, чиї властивості має вершина (для дахів — перша вершина полігона)
  const low = new Float32Array(n);     // нижня позначка частини будівлі, м (0 — від землі)
  let lastOid = -1;
  let look = lookFor(0, 1);
  let gr = groundFor(0);
  for (let i = 0; i < n0; i++) {
    const f = (floors && floors[i]) || 1;
    elevation[i] = heightFor(f, h ? h[i] : 0);
    const c = FLOOR_PALETTE[floorClass(f)];
    const k = i * 4;
    color[k] = c[0]; color[k + 1] = c[1]; color[k + 2] = c[2]; color[k + 3] = c[3];
    const oid = oids ? oids[i] : 0;
    if (oid !== lastOid) { look = lookFor(oid, f); gr = groundFor(oid); lastOid = oid; }
    if (gr) { ground[i] = gr[0]; lift[i] = gr[1]; }
    wall[k] = look.wall[0]; wall[k + 1] = look.wall[1]; wall[k + 2] = look.wall[2]; wall[k + 3] = 255;
    roof[k] = look.roof[0]; roof[k + 1] = look.roof[1]; roof[k + 2] = look.roof[2]; roof[k + 3] = 255;
    if (wc && wc[i] > 0) { const c = wc[i] - 1; wall[k] = c >> 16; wall[k + 1] = (c >> 8) & 255; wall[k + 2] = c & 255; }
    if (rc && rc[i] > 0) { const c = rc[i] - 1; roof[k] = c >> 16; roof[k + 1] = (c >> 8) & 255; roof[k + 2] = c & 255; }
    style[k] = look.win; style[k + 1] = look.seed;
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
        src[i] = v0; elevation[i] = elevation[v0]; ground[i] = ground[v0]; lift[i] = lift[v0]; rowIndexes[i] = gids[v0];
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
  return { analytic: withColor(color), realistic: withColor(wall), ground, lift, low, pos, src, byteLength: n * 64 };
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
    const { ground, lift, low, pos: src } = tile.solid;
    const n = src.length / 3;
    const pos = new Float64Array(src);
    const elev = new Float32Array(n);
    const base = tile.solid.analytic.attributes.getElevation.value;
    for (let i = 0; i < n; i++) {
      if (low[i] > 0) {
        // частина будівлі над землею (галерея, бані): піднімається разом з верхом будівлі
        pos[i * 3 + 2] += (ground[i] + lift[i]) * exaggeration;
        elev[i] = base[i];
      } else {
        pos[i * 3 + 2] += ground[i] * exaggeration;
        elev[i] = base[i] + lift[i] * exaggeration;
      }
    }
    t = { getPolygon: { size: 3, value: pos }, getElevation: { size: 1, value: elev } };
    cache.clear();
    cache.set(key, t);
  }
  return { ...data, attributes: { ...data.attributes, ...t } };
}

const COVERED: RGBA = [34, 197, 94, 215];
const UNCOVERED: RGBA = [239, 68, 68, 240];
const SMALL: RGBA = [71, 85, 105, 150];

/**
 * Сценарій «покриття укриттями» для всього міста: колір за відстанню до найближчого укриття (`sd`, м,
 * пораховано під час збирання тайлів). Масив кольорів рахується раз на тайл і радіус.
 */
function coverageData(tile: any, radius: number) {
  if (tile._cov?.radius === radius) return tile._cov.data;
  const sd = tile.binary.polygons.numericProps.sd?.value;
  const src: Uint32Array = tile.solid.src;
  const n = src.length;
  const color = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const c = sd == null ? SMALL : sd[src[i]] > radius ? UNCOVERED : COVERED;
    color[i * 4] = c[0]; color[i * 4 + 1] = c[1]; color[i * 4 + 2] = c[2]; color[i * 4 + 3] = c[3];
  }
  const data = { ...tile.solid.analytic, attributes: { ...tile.solid.analytic.attributes, getFillColor: { size: 4, value: color, normalized: true } } };
  tile._cov = { radius, data };
  return data;
}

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
 * інакше — з пам'яті браузера (`kdt.aa`), а за замовчуванням увімкнено на звичайних екранах (на екранах
 * зі щільністю пікселів ≥ 2 краї й так гладкі) і вимикається саме, якщо під час руху карти тримається < 40 FPS.
 */
const AA_KEY = 'kdt.aa';
const aaForced = new URLSearchParams(location.search).get('aa');
function initialAntialias() {
  if (aaForced === '0' || aaForced === '1') return aaForced === '1';
  return localStorage.getItem(AA_KEY) !== 'off' && window.devicePixelRatio < 2;
}

/**
 * Освітлення, з яким вибір об'єктів працює і з тінями. У deck.gl 9.4 тіні додають до кожного шару модуль `shadow`
 * з текстурами карт тіней, але прохід вибору (picking) бере shader-параметри лише з ефектів із `useInPicking`.
 * LightingEffect його не має, тож у проході вибору текстури модуля лишалися порожніми, і luma.gl мовчки пропускав
 * малювання кожного шару: клік і підказка не знаходили нічого. Тут ефект бере участь у виборі (шари отримують
 * ті самі текстури, колір однаково замінюється кольором вибору), але карти тіней у проході вибору не
 * перемальовуються — інакше кожне наведення миші малювало б місто ще раз з боку сонця.
 */
class ShadowLightingEffect extends LightingEffect {
  useInPicking = true;
  preRender(opts: any) {
    if (opts?.isPicking) return;
    return super.preRender(opts);
  }
}

export class DeckController {
  overlay: MapboxOverlay;
  antialias = initialAntialias();
  private tick = 0;
  private effects: LightingEffect[] = [];

  constructor(private map: maplibregl.Map, onPick: (layerId: string, info: PickingInfo) => void) {
    this.overlay = this.createOverlay();
    if (this.antialias && aaForced == null) this.watchFrameRate();
    // Власна обробка кліку; з тінями вибір теж працює (див. ShadowLightingEffect).
    map.on('click', (e: maplibregl.MapMouseEvent) => {
      if (state.pickMode) { const fn = state.pickMode; state.pickMode = null; fn(e.lngLat.lng, e.lngLat.lat); return; }
      const hits = this.overlay.pickMultipleObjects({ x: e.point.x, y: e.point.y, radius: 3, depth: 6 });
      // пріоритет: конкретні об'єкти над районами; точка (зупинка, укриття) — над ділянкою мережі маршрутів
      const specific = hits.filter((h) => h.layer && !h.layer.id.startsWith('districts') && h.layer.id !== 'ground');
      let info = specific[0] ?? hits[0];
      if (info?.layer?.id === 'routes') info = specific.find((h) => h.layer!.id !== 'routes' && !h.layer!.id.startsWith('buildings')) ?? info;
      if (info?.object && info.layer) onPick(info.layer.id.split('-')[0], info);
    });
  }

  private createOverlay() {
    const overlay = new MapboxOverlay({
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
   * тайлами будівель: два відрізки руху по ≥ 1,5 с поспіль нижче 40 FPS — вимикаємо згладжування
   * і запам'ятовуємо це для браузера.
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
      if (dt < 1.5 || !settled || document.hidden) return;
      const fps = frames / dt;
      slow = fps < 40 ? slow + 1 : 0;
      if (slow < 2) return;
      map.off('movestart', onStart); map.off('moveend', onEnd);
      localStorage.setItem(AA_KEY, 'off');
      console.info(`Згладжування вимкнено: ${Math.round(fps)} FPS під час руху карти`);
      this.setAntialias(false);
    };
    map.on('movestart', onStart);
    map.on('moveend', onEnd);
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
    const p: any = (info.object as any)?.properties ?? info.object;
    if (!p) return null;
    const id = info.layer?.id.split('-')[0];
    if (id === 'routes') { const t = routeTooltip(info.layer!.id, info.object); return t ? { text: t } : null; }
    if (id === 'vehicles') return { text: `${vehicleTooltip(p)}${p._synthetic ? '\n(синтетичні дані)' : ''}` };
    const title = p.name ?? p.name_po ?? p.address ?? p.addr ?? p.title ?? p.label ?? p.segment ?? p.queue ?? '';
    const extra = id === 'buildings' ? `${p.floors ?? '?'} пов.${p.src === 'est' ? ' (оцінка)' : p.src === 'osm' ? ' (за OSM)' : ''}${(p.shelter_distance_m ?? p.sd) != null ? ` · до укриття ${Math.round(p.shelter_distance_m ?? p.sd)} м` : ''}`
      : id === 'air_quality' ? `EAQI ${p.european_aqi ?? '—'} · PM2.5 ${p.pm2_5 ?? '—'}`
      : id === 'traffic' ? `завантаженість ${Math.round((p.congestion ?? 0) * 100)}%`
      : id === 'proposals' ? `${p.status} · голосів ${p.votes}` : '';
    return { text: `${title}${extra ? `\n${extra}` : ''}${p._synthetic ? '\n(синтетичні дані)' : ''}` };
  }

  private lighting() {
    // Сила сонця — за справжньою висотою сонця над Києвом у вибраний час (sun.ts); у сутінках і вночі
    // лишається розсіяне світло міста.
    const dl = daylight(sunTimestamp(state.sunMinutes));
    const day = dl.sun;
    const R = state.realistic;
    // Низьке сонце (зимовий день, ранок, вечір) — тепле; удень — майже біле
    const warm = Math.min(1, Math.max(0, (dl.elevation - 2) / 23));
    const sunColor: RGB3 = R ? mix3([255, 178, 120], [255, 240, 218], warm) : [255, 236, 200];
    const sun = new SunLight({ timestamp: sunTimestamp(state.sunMinutes), color: sunColor, intensity: (R ? 0.8 : 1.15) * day, _shadow: state.shadows && day > 0.1 });
    // Реалістичний вигляд: розсіяне світло неба йде за освітленістю неба (dl.sky), а не за силою прямого сонця.
    // Інакше взимку вже о 15:00 (сонце на 3–4° над обрієм) стіни в тіні ставали темно-сірими, хоча небо ще світле
    // і підкладка денна; нейтральний колір неба лишає справжні кольори фасадів, синюватий — лише вночі.
    const ambient = R
      ? new AmbientLight({ color: mix3([150, 168, 210], [228, 227, 226], dl.sky), intensity: 0.2 + 0.7 * dl.sky })
      : new AmbientLight({ color: day > 0.5 ? [205, 214, 232] : [170, 190, 230], intensity: 0.45 + 0.25 * (1 - day) });
    // Вночі — розсіяне «міське» світло згори-збоку, щоб стіни лишалися розрізненими (тіней не дає).
    // У шейдер передаються лише ті джерела, що світять: кожне зайве — це обчислення на кожен піксель стін.
    const dark = R ? 1 - dl.sky : 1 - day;
    const night = new DirectionalLight({ color: [150, 170, 220], intensity: (R ? 0.55 : 1.2) * dark, direction: [-1, -2, -3] });
    const lights: Record<string, any> = { ambient };
    if (day > 0.1 || state.shadows) lights.sun = sun;
    if (dark > 0.01) lights.night = night;
    const effect = new ShadowLightingEffect(lights);
    (effect as any).shadowColor = [0.01, 0.02, 0.09, 0.6]; // компоненти в діапазоні 0..1
    return effect;
  }

  render() {
    const cat = state.catalog;
    if (!cat) return;
    const layers: Layer[] = [];
    // «земля» для відкидання тіней — лише коли тіні ввімкнено: інакше це зайвий прохід на весь екран у кожному кадрі
    if (state.shadows) {
      layers.push(new SolidPolygonLayer({
        id: 'ground', data: [[[30.15, 50.15], [30.95, 50.15], [30.95, 50.65], [30.15, 50.65]]],
        getPolygon: (d: any) => d, getFillColor: [0, 0, 0, 0], shadowEnabled: true, pickable: false,
      } as any));
    }

    // Площинні й лінійні шари — під точковими: інакше лінії маршрутів на тій самій висоті перекривають
    // зупинки, укриття тощо і при наведенні, і при кліку.
    const below = (m: LayerMeta) => ['polygon', 'extrusion', 'line', 'routes'].includes(m.style?.kind);
    for (const meta of [...cat.layers.filter(below), ...cat.layers.filter((m) => !below(m))]) {
      if (!state.enabled.has(meta.id)) continue;
      const l = this.layerFor(meta);
      if (l) layers.push(...(Array.isArray(l) ? l : [l]));
    }
    if (state.realistic && state.enabled.has('buildings')) layers.push(...treeLayers());
    if (state.coverage) {
      layers.push(new GeoJsonLayer({
        id: 'coverage', data: state.coverage.data, extruded: true, pickable: true,
        getElevation: (f: any) => (parseFloat(f.properties.floors) || 1) * 3,
        getFillColor: (f: any) => (f.properties.covered ? [34, 197, 94, 210] : [239, 68, 68, 235]),
      }));
    }
    this.effects = [this.lighting()];
    this.overlay.setProps({ layers, effects: this.effects });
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
        return new GeoJsonLayer({ ...common, filled: true, stroked: true, getFillColor: hex(s.color, Math.round((s.opacity ?? 0.2) * 255)),
          getLineColor: hex(s.color, 200), lineWidthMinPixels: 1.2 });
      case 'line':
        return new GeoJsonLayer({ ...common, getLineColor: (f: any) => meta.id === 'traffic'
          ? congestion(f.properties.congestion) : METRO[f.properties.num_route ?? f.properties.line] ?? hex('#e2e8f0'),
        lineWidthMinPixels: s.width ?? 2, lineCapRounded: true, lineJointRounded: true });
      case 'point':
        // Одразу ScatterplotLayer з об'єктами (а не GeoJsonLayer з вкладеним шаром точок): на кадр — один шар
        // замість двох, а вибір так само повертає GeoJSON-об'єкт для картки.
        return new ScatterplotLayer({ ...common, data: data.features, radiusUnits: 'pixels',
          getPosition: (f: any) => f.geometry.coordinates,
          getRadius: (f: any) => (meta.id === 'proposals' ? 6 + Math.min(10, f.properties.votes ?? 0) : s.radius ?? 4),
          getFillColor: (f: any) => (meta.id === 'property_lease' ? LEASE[f.properties.status_object] ?? hex('#e2e8f0') : hex(s.color ?? '#e2e8f0')),
          getLineColor: [2, 6, 23, 220], lineWidthUnits: 'pixels', lineWidthMinPixels: 1, stroked: true,
          updateTriggers: { getFillColor: [res.fetched_at], getRadius: [res.fetched_at] } });
      case 'vehicles':
        return vehicleLayer(meta, res);
      case 'grid':
        return [
          new ScatterplotLayer({ ...common, data: data.features, radiusUnits: 'meters', getRadius: 3800,
            getPosition: (f: any) => f.geometry.coordinates, getFillColor: (f: any) => aqiColor(f.properties.european_aqi ?? 0) }),
          new TextLayer({ id: `${meta.id}-labels`, data: data.features, getPosition: (f: any) => f.geometry.coordinates,
            getText: (f: any) => String(f.properties.european_aqi ?? ''), getColor: [255, 255, 255, 230], getSize: 13 }),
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

  private buildingsLayer(meta: LayerMeta) {
    const vt = meta.vector_tiles ?? { url: 'tiles/buildings.pmtiles', format: 'pmtiles', tile_size: 1024, minzoom: 11, maxzoom: 14 };
    const material = { ambient: 0.35, diffuse: 0.6, shininess: 24, specularColor: [60, 64, 70] };
    // Реалістичний вигляд: стіна в тіні вдень ≈ 0,65 власного кольору (світло неба), на сонці ≈ 1,0–1,1;
    // при ambient 0.5 тінь «з'їдала» половину кольору, і фасади в сутінках ставали однаково темно-сірими.
    const materialReal = { ambient: 0.75, diffuse: 0.6, shininess: 12, specularColor: [40, 42, 46] };
    // Реалістичний вигляд (вікна, кольори фасадів і дахів) — не в сценарії покриття, де колір — це результат аналізу
    const realism = state.realistic && state.coverageRadius == null ? 1 : 0;
    const night = Math.round(daylight(sunTimestamp(state.sunMinutes)).night * 20) / 20;
    const terrainX = state.terrain ? terrainExaggeration() : 0;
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
      maxCacheByteSize: 96 * 1024 * 1024,
      TilesetClass: ViewTileset,
      // Під час перельоту чи прокручування нові тайли з'являються щокадру: запити стартують, лише коли вид
      // на 100 мс зупинився, тож проміжні масштаби не вантажаться взагалі.
      debounceTime: 100,
      pickable: true,
      autoHighlight: true,
      highlightColor: [56, 189, 248, 200],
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
      updateTriggers: { renderSubLayers: [state.coverageRadius, state.realistic, night, terrainX] },
      renderSubLayers: (props: any) => (props.data?.solid ? new BuildingLayer({
        ...props,
        id: `${props.id}-solid`,
        data: onTerrain(props.data, state.coverageRadius != null ? coverageData(props.data, state.coverageRadius)
          : state.realistic ? props.data.solid.realistic : props.data.solid.analytic, terrainX),
        binary: props.data.binary,
        _normalize: false,
        // Порядок обходу кілець, з яким нормалі стін дивляться назовні: перевірено за сонцем — освітлені південні
        // стіни вдень (з 'CCW' світилися північні, а звернені до сонця були темні)
        _windingOrder: 'CW',
        extruded: true, filled: true, wireframe: false,
        material: realism ? materialReal : material,
        realism,
        night,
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
