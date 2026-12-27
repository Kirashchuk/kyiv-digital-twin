// Базова карта: MapLibre GL JS (власний стиль на векторних тайлах OpenFreeMap — basemap.ts, рельєф, сценарій підтоплення).
import * as maplibregl from 'maplibre-gl';
import type { StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// Воркер MapLibre 6 — окремий модуль; явна адреса потрібна для продакшн-збірки Vite.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

maplibregl.setWorkerUrl(workerUrl);
// Тайли вулиць лежать одним архівом PMTiles; бібліотека вантажиться з першим таким тайлом, а не на старті.
let archives: Promise<InstanceType<typeof import('pmtiles').Protocol>> | null = null;
maplibregl.addProtocol('pmtiles', async (params, abort) => {
  archives ??= import('pmtiles').then(({ Protocol }) => new Protocol());
  return (await archives).tile(params, abort);
});
import { pixelRatio, quality } from './quality';
import { state, terrainExaggeration } from './state';
import { applyLook, buildStyle } from './basemap';
import { daylight, sunTimestamp } from './sun';
import { sceneOn } from './render/mode';

/** Реалістичний вигляд — поки карта не показує аналіз: на ньому кольори будинків означають дані. */
export const currentLook = () => (state.realistic && !state.paint ? 'realistic' as const : 'analytic' as const);

export const KYIV_CENTER: [number, number] = [30.5234, 50.4501];
// Перевірка доступності векторних тайлів OpenFreeMap (TileJSON); стиль — власний (basemap.ts).
const TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
// Відкриті тайли висот (Mapzen Terrarium на AWS Open Data); у фазі 2 — власна ЦМР Києва з лідарних/картографічних даних.
const DEM_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

const OFFLINE_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#e9e7e1' } }],
};

let bindings: ReturnType<typeof buildStyle>['bindings'] = [];

async function loadStyle(): Promise<StyleSpecification | string> {
  try {
    const r = await fetch(TILEJSON_URL, { signal: AbortSignal.timeout(6000) });
    if (r.ok) {
      const built = buildStyle(currentLook(), daylight(sunTimestamp(state.sunMinutes)).sky, sceneOn());
      bindings = built.bindings;
      return built.style;
    }
  } catch { /* підкладка недоступна — працюємо офлайн */ }
  return OFFLINE_STYLE;
}

export async function createMap(): Promise<maplibregl.Map> {
  const map = new maplibregl.Map({
    container: 'map',
    style: await loadStyle(),
    // перший кадр — Старий Київ зблизька: одразу видно, що це місто з будинків, а не схема
    center: [30.5165, 50.4525],
    zoom: 15.2,
    pitch: 57,
    bearing: -20,
    maxPitch: 80,
    pixelRatio: pixelRatio(quality().mapDpr),
    hash: true,
    attributionControl: { compact: true },
  });
  // deck.gl 9.4 (MapboxOverlay) з рельєфом читає висоту центру камери з map.transform.elevation — API MapLibre ≤5.
  // У MapLibre 6 властивості transform немає: без цієї прокладки кожен кадр з увімкненим рельєфом падав з помилкою,
  // і 3D-шари deck.gl переставали рухатися разом з картою.
  if (!('transform' in map)) {
    Object.defineProperty(map, 'transform', {
      get: () => ({ elevation: map.getCenterElevation(), height: map.getCanvas().clientHeight }),
    });
  }
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
  await new Promise<void>((res) => map.once('load', () => res()));

  map.addSource('dem', {
    type: 'raster-dem', tiles: [DEM_TILES], encoding: 'terrarium', tileSize: 256, maxzoom: 14,
    attribution: 'Висоти: Mapzen Terrarium / AWS Open Data',
  });
  return map;
}

export function setTerrain(map: maplibregl.Map, on: boolean) {
  const cur = map.getTerrain();
  const exaggeration = terrainExaggeration();
  if (on && cur?.exaggeration !== exaggeration) map.setTerrain({ source: 'dem', exaggeration });
  else if (!on && cur) map.setTerrain(null);
  if (on && !map.getLayer('hillshade')) {
    map.addLayer({ id: 'hillshade', type: 'hillshade', source: 'dem',
      // слабко й сірим: крок рельєфу 30 м, і сильніша відмивка малює на берегах темні сходинки
      paint: { 'hillshade-exaggeration': 0.16, 'hillshade-shadow-color': '#64748b' } }, map.getLayer('path') ? 'path' : undefined);
  } else if (!on && map.getLayer('hillshade')) {
    map.removeLayer('hillshade');
  }
}

/**
 * Сценарій підтоплення: усе, що нижче заданої абсолютної позначки (м), фарбується синім.
 * Це візуалізація «ванни» без гідродинаміки — для першого наближення зон ризику.
 */
export function setFlood(map: maplibregl.Map, level: number | null) {
  if (level === null) {
    if (map.getLayer('flood')) map.removeLayer('flood');
    return;
  }
  const ramp: any = ['interpolate', ['linear'], ['elevation'],
    -100, 'rgba(37,99,235,0.6)', level, 'rgba(37,99,235,0.6)', level + 0.2, 'rgba(0,0,0,0)', 9000, 'rgba(0,0,0,0)'];
  if (!map.getLayer('flood')) {
    map.addLayer({ id: 'flood', type: 'color-relief', source: 'dem', paint: { 'color-relief-color': ramp, 'color-relief-opacity': 1 } } as any);
  } else {
    map.setPaintProperty('flood', 'color-relief-color', ramp);
  }
}

export function viewBbox(map: maplibregl.Map): number[] {
  const b = map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v) => +v.toFixed(5));
}

/**
 * Плоскі контури будівель підкладки (шар source-layer «building» з z12) лежать під 3D-будівлями і невидимі,
 * але малюються щокадру: ховаємо їх, поки ввімкнено 3D-будівлі.
 */
let flatBuildingsShown: boolean | null = null;
function syncFlatBuildings(map: maplibregl.Map) {
  const show = !state.enabled.has('buildings');
  if (show === flatBuildingsShown) return;
  flatBuildingsShown = show;
  for (const l of map.getStyle()?.layers ?? []) {
    if ((l as any)['source-layer'] === 'building' && l.type === 'fill') map.setLayoutProperty(l.id, 'visibility', show ? 'visible' : 'none');
  }
  // назви місцевостей над 3D-будинками малює labels.ts
  if (map.getLayer('label-place')) map.setLayoutProperty('label-place', 'visibility', show ? 'visible' : 'none');
}

export function syncMapState(map: maplibregl.Map) {
  setTerrain(map, state.terrain);
  setFlood(map, state.floodLevel);
  syncFlatBuildings(map);
  // день/ніч підкладки й неба — за висотою сонця у вибраний час; аналітичний вигляд — темна палітра
  if (bindings.length) applyLook(map, bindings, currentLook(), daylight(sunTimestamp(state.sunMinutes)).sky, sceneOn());
}
