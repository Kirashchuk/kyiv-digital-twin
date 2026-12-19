// Базова карта: MapLibre GL JS (власний стиль на векторних тайлах OpenFreeMap — basemap.ts, рельєф, сценарій підтоплення).
import * as maplibregl from 'maplibre-gl';
import type { StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// Воркер MapLibre 6 — окремий модуль; явна адреса потрібна для продакшн-збірки Vite.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

maplibregl.setWorkerUrl(workerUrl);
import { state, terrainExaggeration } from './state';
import { applyLook, buildStyle } from './basemap';
import { daylight, sunTimestamp } from './sun';

export const KYIV_CENTER: [number, number] = [30.5234, 50.4501];
// Перевірка доступності векторних тайлів OpenFreeMap (TileJSON); стиль — власний (basemap.ts).
const TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
// Відкриті тайли висот (Mapzen Terrarium на AWS Open Data); у фазі 2 — власна ЦМР Києва з лідарних/картографічних даних.
const DEM_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

const OFFLINE_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#0b1220' } }],
};

let bindings: ReturnType<typeof buildStyle>['bindings'] = [];

async function loadStyle(): Promise<StyleSpecification | string> {
  try {
    const r = await fetch(TILEJSON_URL, { signal: AbortSignal.timeout(6000) });
    if (r.ok) {
      const built = buildStyle(state.realistic ? 'realistic' : 'analytic', daylight(sunTimestamp(state.sunMinutes)).sky);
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
    center: KYIV_CENTER,
    zoom: 12.3,
    pitch: 55,
    bearing: -18,
    maxPitch: 80,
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
      paint: { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': '#020617' } }, map.getLayer('path') ? 'path' : undefined);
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
}

export function syncMapState(map: maplibregl.Map) {
  setTerrain(map, state.terrain);
  setFlood(map, state.floodLevel);
  syncFlatBuildings(map);
  // день/ніч підкладки й неба — за висотою сонця у вибраний час; аналітичний вигляд — темна палітра
  if (bindings.length) applyLook(map, bindings, state.realistic ? 'realistic' : 'analytic', daylight(sunTimestamp(state.sunMinutes)).sky);
}
