// Аналітичні шари deck.gl поверх MapLibre: семантичні 3D-будівлі, тіні від сонця, точки, лінії, сітки.
import { MapboxOverlay } from '@deck.gl/mapbox';
import { AmbientLight, DirectionalLight, LightingEffect, _SunLight as SunLight, type Layer, type PickingInfo } from '@deck.gl/core';
import { GeoJsonLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
import { TileLayer } from '@deck.gl/geo-layers';
import { load, parse } from '@loaders.gl/core';
import { PMTiles } from 'pmtiles';
import { binaryToGeojson } from '@loaders.gl/gis';
import { MVTLoader } from '@loaders.gl/mvt';
// Воркер розбору MVT — власний файл збірки, а не CDN: працює і офлайн, і на GitHub Pages.
import mvtWorkerUrl from '@loaders.gl/mvt/mvt-worker.js?url';
import type * as maplibregl from 'maplibre-gl';
import type { LayerMeta } from './api';
import { state, toast } from './state';

type RGBA = [number, number, number, number];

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
const VEHICLE: Record<string, RGBA> = { tram: hex('#f97316'), trolleybus: hex('#06b6d4'), bus: hex('#a3e635'), other: hex('#e2e8f0') };

function aqiColor(v: number): RGBA {
  // Європейський індекс якості повітря (EAQI): 0–20 добре … >100 дуже погано
  const stops: [number, string][] = [[20, '#50f0e6'], [40, '#50ccaa'], [60, '#f0e641'], [80, '#ff5050'], [100, '#960032'], [1e9, '#7d2181']];
  return hex(stops.find(([s]) => v <= s)![1], 120);
}
function floorsColor(f: number): RGBA {
  if (f >= 20) return [251, 191, 36, 235];
  if (f >= 12) return [56, 189, 248, 230];
  if (f >= 6) return [148, 163, 184, 225];
  return [100, 116, 139, 220];
}
/** Межі Києва (WGS84): тайли будівель поза ними не запитуються. */
const KYIV_EXTENT = [30.2394, 50.213, 30.8257, 50.5908];
const congestion = (c: number): RGBA => (c > 0.7 ? hex('#ef4444') : c > 0.4 ? hex('#f59e0b') : hex('#22c55e'));

function kyivOffsetMinutes(d: Date): number {
  const s = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Kyiv', timeZoneName: 'shortOffset' })
    .formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+2';
  const m = s.match(/GMT([+-]\d+)(?::(\d+))?/);
  return m ? +m[1] * 60 + Math.sign(+m[1]) * +(m[2] ?? 0) : 120;
}
export function sunTimestamp(minutes: number): number {
  const now = new Date();
  const midnightUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return midnightUtc + (minutes - kyivOffsetMinutes(now)) * 60_000;
}

/** Тайли з бінарними даними: вибір повертає індекс, тож відновлюємо GeoJSON-об'єкт для підказки й картки. */
class BinaryTileLayer extends TileLayer<any> {
  static layerName = 'BinaryTileLayer';
  getPickingInfo(params: any) {
    const info: any = super.getPickingInfo(params);
    const data = params.sourceLayer?.props?.data;
    if (!info.object && info.index >= 0 && data?.polygons) {
      info.object = binaryToGeojson(data, { globalFeatureId: info.index });
    }
    return info;
  }
}

export class DeckController {
  overlay: MapboxOverlay;
  private tick = 0;
  private effects: LightingEffect[] = [];

  constructor(map: maplibregl.Map, onPick: (layerId: string, info: PickingInfo) => void) {
    this.overlay = new MapboxOverlay({ interleaved: false, layers: [], getTooltip: (info) => this.tooltip(info) });
    map.addControl(this.overlay as any);
    // Власна обробка кліку. Обмеження deck.gl 9.4: з тінями (_SunLight._shadow) picking не повертає об'єктів,
    // тому режим тіней — окремий перемикач, а вибір об'єктів працює, коли тіні вимкнено.
    map.on('click', (e: maplibregl.MapMouseEvent) => {
      if (state.pickMode) { const fn = state.pickMode; state.pickMode = null; fn(e.lngLat.lng, e.lngLat.lat); return; }
      if (state.shadows) { toast('Вимкніть «Тіні», щоб вибирати об’єкти'); return; }
      const hits = this.overlay.pickMultipleObjects({ x: e.point.x, y: e.point.y, radius: 3, depth: 6 });
      // пріоритет: конкретні об'єкти над районами
      const info = hits.find((h) => h.layer && !h.layer.id.startsWith('districts') && h.layer.id !== 'ground') ?? hits[0];
      if (info?.object && info.layer) onPick(info.layer.id.split('-')[0], info);
    });
  }

  private tooltip(info: PickingInfo) {
    const p: any = (info.object as any)?.properties ?? info.object;
    if (!p) return null;
    const id = info.layer?.id.split('-')[0];
    const title = p.name ?? p.name_po ?? p.address ?? p.addr ?? p.title ?? p.label ?? p.segment ?? p.queue ?? '';
    const extra = id === 'buildings' ? `${p.floors ?? '?'} пов.${p.src === 'est' ? ' (оцінка)' : p.src === 'osm' ? ' (за OSM)' : ''}${p.shelter_distance_m != null ? ` · до укриття ${Math.round(p.shelter_distance_m)} м` : ''}`
      : id === 'air_quality' ? `EAQI ${p.european_aqi ?? '—'} · PM2.5 ${p.pm2_5 ?? '—'}`
      : id === 'traffic' ? `завантаженість ${Math.round((p.congestion ?? 0) * 100)}%`
      : id === 'proposals' ? `${p.status} · голосів ${p.votes}` : '';
    return { text: `${title}${extra ? `\n${extra}` : ''}${p._synthetic ? '\n(синтетичні дані)' : ''}` };
  }

  private lighting() {
    // Вночі (приблизно) сонце не світить — лишається розсіяне світло міста.
    const h = state.sunMinutes / 60;
    const day = h > 7 && h < 16.5 ? 1 : h > 6 && h < 18 ? 0.5 : 0.05;
    const sun = new SunLight({ timestamp: sunTimestamp(state.sunMinutes), color: [255, 236, 200], intensity: 1.1 * day, _shadow: state.shadows && day > 0.1 });
    const ambient = new AmbientLight({ color: [170, 190, 230], intensity: 0.45 + 0.25 * (1 - day) });
    // Вночі — розсіяне «міське» світло згори-збоку, щоб стіни лишалися розрізненими (тіней не дає).
    const night = new DirectionalLight({ color: [150, 170, 220], intensity: 1.4 * (1 - day), direction: [-1, -2, -3] });
    const effect = new LightingEffect({ ambient, sun, night });
    (effect as any).shadowColor = [0.01, 0.02, 0.09, 0.6]; // компоненти в діапазоні 0..1
    return effect;
  }

  render() {
    const cat = state.catalog;
    if (!cat) return;
    const layers: Layer[] = [];
    // «земля» для відкидання тіней
    layers.push(new SolidPolygonLayer({
      id: 'ground', data: [[[30.15, 50.15], [30.95, 50.15], [30.95, 50.65], [30.15, 50.65]]],
      getPolygon: (d: any) => d, getFillColor: [0, 0, 0, 0], shadowEnabled: true, pickable: false,
    } as any));

    for (const meta of cat.layers) {
      if (!state.enabled.has(meta.id)) continue;
      const l = this.layerFor(meta);
      if (l) layers.push(...(Array.isArray(l) ? l : [l]));
    }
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
        return new GeoJsonLayer({ ...common, pointType: 'circle', pointRadiusUnits: 'pixels',
          getPointRadius: (f: any) => (meta.id === 'proposals' ? 6 + Math.min(10, f.properties.votes ?? 0) : s.radius ?? 4),
          getFillColor: (f: any) => (meta.id === 'property_lease' ? LEASE[f.properties.status_object] ?? hex('#e2e8f0') : hex(s.color ?? '#e2e8f0')),
          getLineColor: [2, 6, 23, 220], lineWidthMinPixels: 1, stroked: true });
      case 'vehicles':
        return new ScatterplotLayer({ ...common, data: data.features, radiusUnits: 'pixels', getRadius: 3.5,
          getPosition: (f: any) => f.geometry.coordinates, getFillColor: (f: any) => VEHICLE[f.properties.kind] ?? VEHICLE.other,
          transitions: { getPosition: 1500 } });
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
    const vt = meta.vector_tiles ?? { url: 'tiles/buildings.pmtiles', format: 'pmtiles', minzoom: 12, maxzoom: 15 };
    const mpf = meta.style.meters_per_floor ?? 3;
    const material = { ambient: 0.35, diffuse: 0.6, shininess: 24, specularColor: [60, 64, 70] };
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
      tileSize: 512,
      maxCacheByteSize: 96 * 1024 * 1024,
      pickable: true,
      autoHighlight: true,
      highlightColor: [56, 189, 248, 200],
      getTileData: async ({ url: tileUrl, index, signal }: any) => {
        if (archive) {
          const r = await archive.getZxy(index.z, index.x, index.y, signal);
          return r?.data ? parse(r.data, MVTLoader, mvt(index) as any) : null;
        }
        return tileUrl ? load(tileUrl, MVTLoader, { ...mvt(index), fetch: { signal } } as any) : null;
      },
      onTileError: () => { /* тайл поза знімком — пропускаємо */ },
      renderSubLayers: (props: any) => new GeoJsonLayer({
        ...props,
        id: `${props.id}-geo`,
        extruded: true, filled: true, stroked: false, wireframe: false,
        // MVT у WGS84: зовнішні кільця проти годинникової стрілки — інакше нормалі стін інвертовані й стіни темні
        _windingOrder: 'CCW',
        getElevation: (f: any) => f.properties.h ?? (f.properties.floors || 1) * mpf,
        getFillColor: (f: any) => floorsColor(f.properties.floors || 1),
        material,
      }),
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
