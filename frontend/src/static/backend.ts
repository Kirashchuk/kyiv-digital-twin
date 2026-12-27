// Статичний режим (GitHub Pages): браузерна реалізація API-шлюзу без сервера.
// * ГІС Києва (ArcGIS, CORS дозволено) і Open-Meteo — запити напряму з браузера (LIVE);
// * Портал даних Києва (без CORS) — знімок, зроблений під час збирання сайту (ЗНІМОК);
// * внутрішні системи КМДА — синтетичні заглушки (ЗАГЛУШКА);
// * вхід і пропозиції мешканців — лише в localStorage цього браузера (демо).
import type { Catalog, LayerResult, Provider, User } from '../api';
import { cleanProps } from '../privacy';
import { isPointSnapshot, loadPointSnapshot } from '../snapshots';

const BASE = `${import.meta.env.BASE_URL}static-data/`;
/**
 * HTTPS-проксі живих даних (Cloudflare Worker) — поки не підключено; код проксі збережено в гілці claude/realtime-proxy-cloudflare.
 * Якщо збірці задати VITE_REALTIME_PROXY, транспорт і тривога братимуться з нього; без нього — заглушки.
 */
const PROXY = String(import.meta.env.VITE_REALTIME_PROXY ?? '').replace(/\/+$/, '');
const ARCGIS = 'https://gis.kyivcity.gov.ua/server/rest/services/KYIV_API';
const KYIV_BBOX = [30.2394, 50.213, 30.8257, 50.5908];
const CENTER = [30.5234, 50.4501];
const DISTRICTS = ['Голосіївський', 'Дарницький', 'Деснянський', 'Дніпровський', 'Оболонський', 'Печерський',
  'Подільський', 'Святошинський', "Солом'янський", 'Шевченківський'];

type FC = { type: 'FeatureCollection'; features: any[] };
let catalogCache: any = null;
const cache = new Map<string, any>();

async function fullCatalog() {
  if (!catalogCache) catalogCache = await (await fetch(`${BASE}catalog.json`)).json();
  return catalogCache;
}
async function layerMeta(id: string) {
  const l = (await fullCatalog()).layers.find((x: any) => x.id === id);
  if (!l) throw new Error(`404: layer ${id}`);
  return l;
}

// ------------------------------------------------------------------ детермінований генератор
function rng(seed: string) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 1e9) / 1e9; };
}
const pick = <T,>(r: () => number, a: T[]) => a[Math.floor(r() * a.length)];
const pt = (lon: number, lat: number, p: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { ...p, _synthetic: true } });
const rect = (x0: number, y0: number, x1: number, y1: number) => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]];

function tileBbox(z: number, x: number, y: number) {
  const n = 2 ** z;
  const lat = (yy: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * yy) / n))) * 180) / Math.PI;
  return [(x / n) * 360 - 180, lat(y + 1), ((x + 1) / n) * 360 - 180, lat(y)];
}

function stub(id: string, bbox = KYIV_BBOX): any {
  const hour = new Date().toISOString().slice(0, 13);
  const [minx, miny, maxx, maxy] = bbox;
  const pts = (n: number, f: (r: () => number, i: number) => any) => {
    const r = rng(id + bbox.join());
    return { type: 'FeatureCollection', features: Array.from({ length: n }, (_, i) =>
      pt(minx + r() * (maxx - minx), miny + r() * (maxy - miny), { objectid: i + 1, _layer: id, ...f(r, i) })) };
  };
  switch (id) {
    case 'air_alert': { const d = new Date(); return { region: 'м. Київ', active: (d.getUTCHours() * 60 + d.getUTCMinutes()) % 180 < 25, _synthetic: true }; }
    case 'traffic': {
      const r = rng(`traffic${hour}`);
      return { type: 'FeatureCollection', features: Array.from({ length: 36 }, (_, i) => {
        const a = (i * 2 * Math.PI) / 36, len = 0.06 + r() * 0.1;
        return { type: 'Feature', geometry: { type: 'LineString', coordinates: Array.from({ length: 6 }, (_, k) =>
          [CENTER[0] + Math.cos(a) * len * (k + 1) / 6 * 1.55, CENTER[1] + Math.sin(a) * len * (k + 1) / 6]) },
        properties: { segment: `S${i}`, congestion: +r().toFixed(2), _synthetic: true, _layer: 'traffic' } };
      }) };
    }
    case 'water_outages': {
      const r = rng(`water${hour.slice(0, 10)}`);
      return { type: 'FeatureCollection', features: Array.from({ length: 6 }, () => {
        const x = 30.35 + r() * 0.37, y = 50.35 + r() * 0.18;
        return { type: 'Feature', geometry: { type: 'Polygon', coordinates: rect(x - 0.006, y - 0.004, x + 0.006, y + 0.004) },
          properties: { reason: pick(r, ['аварійні роботи', 'планові роботи']), district: pick(r, DISTRICTS), _synthetic: true, _layer: id } };
      }) };
    }
    case 'power_outages': {
      const r = rng(`power${hour}`), feats: any[] = [];
      for (let i = 0; i < 8; i++) for (let j = 0; j < 6; j++) {
        if (r() > 0.35) continue;
        const x0 = KYIV_BBOX[0] + (KYIV_BBOX[2] - KYIV_BBOX[0]) * i / 8, y0 = KYIV_BBOX[1] + (KYIV_BBOX[3] - KYIV_BBOX[1]) * j / 6;
        feats.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: rect(x0, y0, x0 + (KYIV_BBOX[2] - KYIV_BBOX[0]) / 8, y0 + (KYIV_BBOX[3] - KYIV_BBOX[1]) / 6) },
          properties: { queue: `${1 + Math.floor(r() * 6)}.${1 + Math.floor(r() * 2)}`, _synthetic: true, _layer: id } });
      }
      return { type: 'FeatureCollection', features: feats };
    }
    case 'vehicles': {
      const t = Date.now() / 1000, r = rng('vehicles');
      return { type: 'FeatureCollection', features: Array.from({ length: 350 }, (_, i) => {
        const a0 = r() * 2 * Math.PI, rad = 0.01 + r() * 0.12, sp = (0.00002 + r() * 0.00006) * (i % 2 ? 1 : -1), a = a0 + (sp * t) / rad;
        return pt(CENTER[0] + Math.cos(a) * rad * 1.55, CENTER[1] + Math.sin(a) * rad, { id: `stub${i}`, kind: pick(r, ['tram', 'trolleybus', 'bus', 'bus']), _layer: id });
      }) };
    }
    case 'buildings': {
      const r = rng(`b${bbox.join()}`);
      return { type: 'FeatureCollection', features: Array.from({ length: 120 }, () => {
        const x = minx + r() * (maxx - minx), y = miny + r() * (maxy - miny);
        return { type: 'Feature', geometry: { type: 'Polygon', coordinates: rect(x - 0.00025, y - 0.00012, x + 0.00025, y + 0.00012) },
          properties: { objectid: Math.floor(r() * 1e7), floors: String(pick(r, [2, 5, 9, 9, 12, 16, 25])), _synthetic: true, _layer: id } };
      }) };
    }
    case 'weather': return { current: { temperature_2m: 0, wind_speed_10m: 10 }, daily: { shortwave_radiation_sum: [2] }, _synthetic: true };
    case 'proposals': return proposalsFC();
    default: return pts(200, (r) => ({ type: pick(r, ['синтетичний об’єкт']), district: pick(r, DISTRICTS) }));
  }
}

// ------------------------------------------------------------------ реальні джерела з браузера
/** Таймаут запиту разом зі скасуванням ззовні (шар вимкнули або прийшов новіший запит). */
function withTimeout(ms: number, signal?: AbortSignal): AbortSignal {
  const t = AbortSignal.timeout(ms);
  return signal && 'any' in AbortSignal ? (AbortSignal as any).any([signal, t]) : t;
}

async function arcgis(meta: any, bbox?: number[], signal?: AbortSignal): Promise<FC> {
  const p = meta.params;
  const layers: number[] = p.layers ?? [p.layer];
  const feats: any[] = [];
  for (const lid of layers) {
    let offset = 0;
    for (;;) {
      const q = new URLSearchParams({ where: p.where ?? '1=1', outFields: (p.out_fields ?? ['*']).join(','), outSR: '4326',
        geometryPrecision: '6', f: 'geojson', resultRecordCount: '2000', resultOffset: String(offset) });
      if (bbox) { q.set('geometry', bbox.map((v) => v.toFixed(6)).join(',')); q.set('geometryType', 'esriGeometryEnvelope'); q.set('inSR', '4326'); q.set('spatialRel', 'esriSpatialRelIntersects'); }
      const r = await fetch(`${ARCGIS}/${encodeURIComponent(p.service)}/FeatureServer/${lid}/query?${q}`, { signal: withTimeout(30000, signal) });
      if (!r.ok) throw new Error(`ArcGIS HTTP ${r.status}`);
      const j = await r.json();
      if (j.error) throw new Error(`ArcGIS: ${JSON.stringify(j.error)}`);
      for (const f of j.features ?? []) { f.properties = { ...cleanProps(f.properties), _layer: meta.id, _sublayer: lid }; feats.push(f); }
      if (!(j.exceededTransferLimit || j.properties?.exceededTransferLimit) || !j.features?.length || feats.length >= (p.max_features ?? 20000)) break;
      offset += j.features.length;
    }
  }
  return { type: 'FeatureCollection', features: feats };
}

/** Живі дані через HTTPS-проксі: транспорт (компактні масиви → GeoJSON) і стан тривоги. */
async function viaProxy(meta: any, bbox?: number[], signal?: AbortSignal): Promise<LayerResult> {
  const path = meta.connector === 'realtime_vehicles' ? 'vehicles' : 'alert';
  try {
    const r = await fetch(`${PROXY}/${path}`, { signal: withTimeout(12000, signal) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
    // тривога без токена на проксі — звичайна заглушка, а не збій
    if (j.configured === false) return wrap(meta, 'stub', stub(meta.id, bbox));
    if (path === 'alert') return wrap(meta, 'live', j);
    const k = Object.fromEntries((j.fields as string[]).map((f, i) => [f, i]));
    const features = j.vehicles.map((v: any[]) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [v[k.lon], v[k.lat]] },
      properties: { id: v[k.id], route: v[k.route], kind: v[k.kind], label: v[k.label], bearing: v[k.bearing],
        speed_ms: v[k.speed], timestamp: v[k.ts], _layer: meta.id } }));
    return wrap(meta, 'live', { type: 'FeatureCollection', features }, j.stale ? `дані на ${j.fetched_at} (фід міста не відповідає)` : null);
  } catch (e: any) {
    if (signal?.aborted) throw e;
    return wrap(meta, 'fallback', stub(meta.id, bbox), String(e?.message ?? e));
  }
}

async function openmeteo(meta: any, signal?: AbortSignal) {
  if (meta.params.kind === 'weather') {
    const q = new URLSearchParams({ latitude: '50.4501', longitude: '30.5234', timezone: 'Europe/Kyiv', forecast_days: '1',
      current: 'temperature_2m,relative_humidity_2m,wind_speed_10m,cloud_cover,shortwave_radiation', daily: 'sunrise,sunset,shortwave_radiation_sum' });
    return (await fetch(`https://api.open-meteo.com/v1/forecast?${q}`, { signal })).json();
  }
  const grid: number[][] = [];
  for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++)
    grid.push([KYIV_BBOX[1] + (KYIV_BBOX[3] - KYIV_BBOX[1]) * (i + 0.5) / 5, KYIV_BBOX[0] + (KYIV_BBOX[2] - KYIV_BBOX[0]) * (j + 0.5) / 5]);
  const q = new URLSearchParams({ latitude: grid.map((g) => g[0].toFixed(4)).join(','), longitude: grid.map((g) => g[1].toFixed(4)).join(','),
    current: 'european_aqi,pm2_5,pm10,nitrogen_dioxide,ozone', timezone: 'Europe/Kyiv' });
  const rows = await (await fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?${q}`, { signal })).json();
  return { type: 'FeatureCollection', features: (Array.isArray(rows) ? rows : [rows]).map((row: any, i: number) =>
    ({ type: 'Feature', geometry: { type: 'Point', coordinates: [grid[i][1], grid[i][0]] }, properties: { ...row.current, _layer: meta.id } })) };
}

function wrap(meta: any, mode: string, data: any, error: string | null = null, extra: any = {}): LayerResult {
  return { layer_id: meta.id, mode_used: mode as any, synthetic: mode === 'stub' || mode === 'fallback', source_name: meta.source_name,
    source_url: meta.source_url, fetched_at: new Date().toISOString(), error,
    feature_count: data?.type === 'FeatureCollection' ? data.features.length : null, data, ...extra };
}

async function fetchLayer(id: string, bbox?: number[], signal?: AbortSignal): Promise<LayerResult> {
  const meta = await layerMeta(id);
  // точкові шари — компактний знімок (tools/build_points.py), один запит на сесію; bbox тут не потрібен
  if (isPointSnapshot(meta)) return loadPointSnapshot(meta);
  const key = `${id}:${bbox?.join() ?? ''}`;
  if (cache.has(key) && !meta.refresh_s && id !== 'proposals') return cache.get(key);
  let res: LayerResult;
  if (id === 'proposals') res = wrap(meta, 'live', proposalsFC());
  else if (PROXY && (meta.connector === 'realtime_vehicles' || meta.connector === 'alerts_in_ua')) res = await viaProxy(meta, bbox, signal);
  else if (meta.connector === 'stub' || meta.connector === 'realtime_vehicles' || meta.connector === 'alerts_in_ua') {
    // транспорт у реальному часі — HTTP на IP-адресі: браузер блокує його на HTTPS-сторінці
    const live = meta.connector === 'realtime_vehicles';
    res = wrap(meta, live ? 'fallback' : 'stub', stub(id, bbox), live ? 'HTTP-джерело недоступне зі статичної HTTPS-сторінки (HTTPS-проксі не розгорнуто)' : null);
  } else if (meta.connector === 'ckan' || meta.connector === 'portal_file') {
    const snap = await (await fetch(`${BASE}layer_${id}.json`)).json();
    res = { ...snap, mode_used: 'snapshot', source_name: `${meta.source_name} — знімок ${snap.snapshot_at.slice(0, 10)}` };
  } else {
    try {
      const data = meta.connector === 'arcgis' ? await arcgis(meta, bbox, signal) : await openmeteo(meta, signal);
      res = wrap(meta, 'live', data);
    } catch (e: any) {
      if (signal?.aborted) throw e; // скасовано ззовні — не підміняти заглушкою і не кешувати
      res = wrap(meta, 'fallback', stub(id, bbox), String(e?.message ?? e));
    }
  }
  cache.set(key, res);
  return res;
}

// ------------------------------------------------------------------ геометрія і двійник
const R = 6371008.8;
function hav(a: number[], b: number[]) {
  const [l1, p1, l2, p2] = [a[0], a[1], b[0], b[1]].map((v) => (v * Math.PI) / 180);
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function centroid(g: any): number[] {
  if (g.type === 'Point') return g.coordinates;
  const ring = g.type === 'Polygon' ? g.coordinates[0] : g.type === 'MultiPolygon' ? g.coordinates.flatMap((p: any) => p[0]) : g.type === 'LineString' ? g.coordinates : g.coordinates.flat();
  return [ring.reduce((s: number, p: number[]) => s + p[0], 0) / ring.length, ring.reduce((s: number, p: number[]) => s + p[1], 0) / ring.length];
}
function ringArea(ring: number[][]) {
  const lat0 = (ring.reduce((s, p) => s + p[1], 0) / ring.length) * Math.PI / 180;
  const kx = Math.cos(lat0) * Math.PI * R / 180, ky = Math.PI * R / 180;
  let s = 0;
  for (let i = 0; i < ring.length - 1; i++) s += ring[i][0] * kx * ring[i + 1][1] * ky - ring[i + 1][0] * kx * ring[i][1] * ky;
  return Math.abs(s) / 2;
}
const polyArea = (g: any): number => g.type === 'Polygon' ? ringArea(g.coordinates[0]) - g.coordinates.slice(1).reduce((s: number, r: any) => s + ringArea(r), 0)
  : g.type === 'MultiPolygon' ? g.coordinates.reduce((s: number, p: any) => s + polyArea({ type: 'Polygon', coordinates: p }), 0) : 0;
function nearest(fc: FC, p: number[]) {
  let best: [number, any] | null = null;
  for (const f of fc.features) { if (!f.geometry) continue; const d = hav(p, centroid(f.geometry)); if (!best || d < best[0]) best = [d, f]; }
  return best;
}

function seeded(key: string, salt: string) { return rng(`${salt}|${key}`); }
const CLASS: Record<string, string> = { buildings: 'Будівля', shelters: 'Захисна споруда', heating_points: 'Пункт незламності', pump_rooms: 'Бювет',
  metro_stations: 'Станція метро', stops: 'Зупинка', property_lease: "Об'єкт комунального майна", playgrounds: 'Майданчик', districts: 'Район', proposals: 'Пропозиція мешканця' };
const NEAR: [string, string, string][] = [['shelters', 'nearest_shelter', 'address'], ['heating_points', 'nearest_heating_point', 'name_po'],
  ['metro_stations', 'nearest_metro', 'name'], ['stops', 'nearest_stop', 'name'], ['pump_rooms', 'nearest_pump_room', 'address']];

async function twinObject(layer: string, props: any, lon: number, lat: number) {
  const key = `${layer}:${props.objectid ?? props.id ?? `${lon.toFixed(6)},${lat.toFixed(6)}`}`;
  const synthetic = !!props._synthetic;
  const prov = { source: layer, mode: synthetic ? 'stub' : props._mode ?? 'live', synthetic }; // _mode: 'snapshot' — зі знімка
  const label = layer === 'buildings'
    ? [props.street_type_text, props.street_name, props.num_addr].filter(Boolean).join(' ') || props.addr || `Будівля #${props.objectid}`
    : String(props.name ?? props.name_po ?? props.address ?? props.title ?? props.id_object ?? `${CLASS[layer] ?? layer} #${props.objectid ?? '?'}`);
  const o: any = { key, layer, object_class: CLASS[layer] ?? layer, label, lon, lat, provenance: prov, state: [], relations: [], restrictions: [],
    attributes: Object.fromEntries(Object.entries(props).filter(([k]) => !k.startsWith('_'))) };
  // зв'язки — паралельно (раніше по черзі: перша картка чекала п'ять запитів поспіль)
  const targets = NEAR.filter(([target]) => target !== layer);
  const results = await Promise.all(targets.map(([target]) => fetchLayer(target).catch(() => null)));
  for (const [i, [target, kind, lf]] of targets.entries()) {
    const r = results[i];
    if (!r) continue;
    const hit = r.data?.features ? nearest(r.data, [lon, lat]) : null;
    if (hit) o.relations.push({ kind, target_layer: target, distance_m: Math.round(hit[0] * 10) / 10,
      target_label: String(hit[1].properties[lf] ?? hit[1].properties.address ?? '—'), provenance: { source: r.source_name, mode: r.mode_used, synthetic: r.synthetic } });
  }
  if (layer === 'buildings' || layer === 'property_lease') {
    const r = seeded(key, 'mayno'), sp = { source: 'ІАС «Майно» (заглушка)', mode: 'stub', synthetic: true };
    const communal = r() < 0.35;
    o.state.push({ name: 'ownership', value: communal ? 'комунальна' : pick(r, ['приватна', 'державна', 'невизначено']), provenance: sp });
    o.state.push({ name: 'technical_state', value: pick(r, ['задовільний', 'потребує ремонту', 'аварійний', 'після реконструкції']), provenance: sp });
    o.state.push({ name: 'usage', value: pick(r, ['житло', 'освіта', 'медицина', 'офіс', 'торгівля', 'не використовується']), provenance: sp });
    if (communal) o.relations.push({ kind: 'balance_holder', target_label: pick(r, ['КП «Керуюча компанія з ОЖФ»', 'Департамент освіти', 'КП «Київжитлоспецексплуатація»']), provenance: sp });
    for (const x of ['охоронна зона пам\'ятки', 'обмеження висотності', 'червоні лінії']) if (r() < 0.25) o.restrictions.push({ name: 'обмеження', value: x, provenance: sp });
    o.state.push({ name: 'heating', value: pick(seeded(key, new Date().toISOString().slice(0, 10)), ['подається', 'подається', 'подається', 'обмежено', 'відключено']),
      provenance: { source: 'Київтеплоенерго (заглушка)', mode: 'stub', synthetic: true } });
  }
  if (layer === 'playgrounds' && props.balanceHolderName) {
    o.relations.push({ kind: 'balance_holder', target_label: props.balanceHolderName, provenance: { source: 'Портал даних Києва (знімок)', mode: 'snapshot', synthetic: false } });
  }
  if (layer === 'shelters') {
    if (props.invalid != null) o.state.push({ name: 'доступність для МГН', value: props.invalid, provenance: prov });
    if (props.working_time) o.state.push({ name: 'режим роботи', value: props.working_time, provenance: prov });
  }
  return o;
}

function solar(b: any) {
  const roof = polyArea(b.geometry), usable = roof * 0.6, k = 0.2 * 0.8;
  const out: any = { roof_area_m2: +roof.toFixed(1), usable_area_m2: +usable.toFixed(1), installed_kwp_estimate: +(usable * 0.2).toFixed(1),
    annual_kwh_estimate: Math.round(usable * 1100 * k), note: 'Перше наближення без затінення; річна радіація 1100 кВт·год/м² — припущення, уточнити за PVGIS.' };
  if (b.today_radiation_mj_m2 != null) out.today_kwh_estimate = +((usable * b.today_radiation_mj_m2) / 3.6 * k).toFixed(1);
  return out;
}

async function shelterCoverage(bbox: number[], threshold: number) {
  if (bbox[2] - bbox[0] > 0.06 || bbox[3] - bbox[1] > 0.06) throw new Error('400: Область завелика: наблизьте карту (масштаб ≥ 14).');
  const b = await fetchLayer('buildings', bbox), s = await fetchLayer('shelters');
  let far = 0;
  const feats = b.data.features.map((f: any) => {
    const hit = nearest(s.data, centroid(f.geometry)); const d = hit?.[0];
    const covered = d != null && d <= threshold; if (!covered) far++;
    return { ...f, properties: { ...f.properties, shelter_distance_m: d != null ? Math.round(d) : null, covered } };
  });
  return { threshold_m: threshold, buildings: feats.length, uncovered: far, uncovered_share: feats.length ? far / feats.length : null,
    sources: { buildings: b.mode_used, shelters: s.mode_used }, synthetic: b.synthetic || s.synthetic, data: { type: 'FeatureCollection', features: feats } };
}

// ------------------------------------------------------------------ участь (localStorage)
const PKEY = 'kdt.static.proposals';
const loadP = (): any[] => JSON.parse(localStorage.getItem(PKEY) ?? '[]');
const saveP = (a: any[]) => localStorage.setItem(PKEY, JSON.stringify(a));
function proposalsFC(): FC {
  return { type: 'FeatureCollection', features: loadP().slice().reverse().map((p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
    properties: { ...Object.fromEntries(Object.entries(p).filter(([k]) => !['lon', 'lat', 'voters', 'author_uid'].includes(k))), _layer: 'proposals' } })) };
}
function currentUser(): User {
  const t = localStorage.getItem('kdt.token');
  if (!t) throw new Error('401: Увійдіть, щоб виконати дію');
  return JSON.parse(b64d(t));
}
const session = (user: User) => ({ token: b64e(JSON.stringify(user)), user });
const b64e = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const b64d = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
const now = () => new Date().toISOString().slice(0, 19) + '+00:00';

export const staticApi = {
  catalog: async (): Promise<Catalog> => {
    const c = await fullCatalog();
    return { domains: c.domains, layers: c.layers.map(({ params: _p, ...rest }: any) => rest) };
  },
  layer: (id: string, bbox?: number[], signal?: AbortSignal) => fetchLayer(id, bbox, signal),
  tile: async (id: string, z: number, x: number, y: number) => {
    const meta = await layerMeta(id);
    if (z < (meta.min_zoom ?? 0)) return wrap(meta, 'skipped', { type: 'FeatureCollection', features: [] });
    return fetchLayer(id, tileBbox(z, x, y));
  },
  sources: async () => {
    const c = await fullCatalog();
    return Promise.all(c.layers.map(async (l: any) => {
      if (l.tiled) return { layer_id: l.id, title: l.title, mode_used: 'tiled', source_name: l.source_name, source_url: l.source_url };
      if (l.snapshot) return { layer_id: l.id, title: l.title, mode_used: 'snapshot', synthetic: false, source_name: l.source_name, source_url: l.source_url };
      const r = await fetchLayer(l.id);
      return { layer_id: l.id, title: l.title, mode_used: r.mode_used, synthetic: r.synthetic, error: r.error, source_name: r.source_name, source_url: r.source_url };
    }));
  },
  // Геокодер ГІС Києва напряму з браузера (CORS дозволено); правила шаблону — як у backend/app/geocode.py
  geocode: async (q: string) => {
    let s = q.replace(/[^0-9A-Za-zА-Яа-яІіЇїЄєҐґ'’ʼ\-\s,./]/g, ' ').replace(/[’ʼ]/g, "'").replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '');
    const m = s.match(/^(.*?)[\s,]+(\d+[\w\-/]*)$/u);
    let street = m ? m[1].replace(/^[\s,]+|[\s,]+$/g, '') : s;
    const number = m ? m[2] : '';
    street = street.replace(/^(вулиця|вул\.?|проспект|просп\.?|бульвар|бул\.?|провулок|пров\.?|площа|пл\.?)\s+/i, '');
    s = (number ? `%${street}, ${number}%` : `%${street}%`).replace(/'/g, "''");
    const qs = new URLSearchParams({ where: `UPPER(full_addr) LIKE UPPER('${s}')`, outFields: 'full_addr,full_addr_short,district1',
      outSR: '4326', f: 'geojson', resultRecordCount: '24' });
    try {
      const r = await fetch(`${ARCGIS}/${encodeURIComponent('Адреси')}/FeatureServer/0/query?${qs}`, { signal: AbortSignal.timeout(15000) });
      const j = await r.json();
      if (j.error) throw new Error(JSON.stringify(j.error));
      const results = (j.features ?? []).filter((f: any) => f.geometry?.type === 'Point').map((f: any) => {
        const full: string = f.properties.full_addr ?? '';
        const label = full.split(', ').filter((p) => p !== 'Україна' && !p.startsWith('м. ') && !p.endsWith(' район')).join(', ') || full;
        return { label, district: f.properties.district1 ?? null,
          full, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] };
      }).sort((a: any, b: any) => a.label.length - b.label.length || a.label.localeCompare(b.label)).slice(0, 8);
      return { mode_used: 'live' as const, results };
    } catch (e: any) {
      return { mode_used: 'fallback' as const, results: [], error: String(e?.message ?? e) };
    }
  },
  objectById: async (layer: string, objectid: number) => {
    const meta = await layerMeta(layer);
    if (meta.connector !== 'arcgis') throw new Error('400: object lookup is supported for ArcGIS layers only');
    const p = meta.params;
    const q = new URLSearchParams({ where: `objectid=${Math.trunc(objectid)}`, outFields: (p.out_fields ?? ['*']).join(','),
      outSR: '4326', geometryPrecision: '7', f: 'geojson' });
    try {
      const r = await fetch(`${ARCGIS}/${encodeURIComponent(p.service)}/FeatureServer/${p.layers?.[0] ?? p.layer}/query?${q}`,
        { signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`ArcGIS HTTP ${r.status}`);
      const j = await r.json();
      if (j.error) throw new Error(`ArcGIS: ${JSON.stringify(j.error)}`);
      const f = j.features?.[0] ?? null;
      if (f) f.properties = { ...cleanProps(f.properties), _layer: layer };
      return { mode_used: 'live' as const, feature: f, error: null };
    } catch (e: any) {
      return { mode_used: 'fallback' as const, feature: null, error: String(e?.message ?? e) };
    }
  },
  twinObject,
  solar: async (b: any) => solar(b),
  shelterCoverage,
  providers: async (): Promise<Provider[]> => [
    { id: 'kyiv_digital', title: 'Київ Цифровий', available: true, sandbox: true },
    { id: 'dev', title: 'Тестовий вхід', available: true }],
  // Сервера в цій версії немає, тож навчальний вхід — вікно на сторінці (ui/login.ts): профіль вигаданий, сесія лише в браузері
  sandboxLogin: async (profile: string) => session({ uid: b64e(`sandbox:${profile}`).slice(0, 16), alias: `Мешканець ${profile.slice(-1)}`, role: 'resident', provider: 'kyiv_digital_sandbox', verified: false }),
  devLogin: async (alias: string, role: string) => session({ uid: b64e(alias.toLowerCase()).slice(0, 16), alias, role: role as any, provider: 'dev', verified: false }),
  me: async () => currentUser(),
  proposals: async () => proposalsFC(),
  statuses: async () => ['подано', 'на розгляді', 'враховано', 'частково враховано', 'відхилено'],
  createProposal: async (p: any) => {
    const u = currentUser();
    if ((p.title ?? '').trim().length < 3 || (p.body ?? '').trim().length < 10) throw new Error('422: Назва від 3 і опис від 10 символів');
    const all = loadP();
    const rec = { ...p, id: (all.at(-1)?.id ?? 0) + 1, author_alias: u.alias, author_uid: u.uid, author_provider: u.provider, votes_verified: 0, created_at: now(), status: 'подано', votes: 0, voters: [],
      history: [{ at: now(), status: 'подано', actor: 'мешканець', justification: null }] };
    all.push(rec); saveP(all); return rec;
  },
  vote: async (id: number) => {
    const u = currentUser(), all = loadP(), p = all.find((x) => x.id === id);
    if (!p) throw new Error('404');
    if (!p.voters.includes(u.uid)) { p.voters.push(u.uid); p.votes++; }
    saveP(all); return p;
  },
  decide: async (id: number, d: any) => {
    const u = currentUser();
    if (u.role !== 'official') throw new Error('403: Лише для посадових осіб міста');
    if ((d.justification ?? '').trim().length < 10) throw new Error('422: Потрібне обґрунтування рішення');
    const all = loadP(), p = all.find((x) => x.id === id);
    if (!p) throw new Error('404');
    p.status = d.status; p.history.push({ at: now(), status: d.status, actor: d.actor || u.alias, justification: d.justification });
    saveP(all); return p;
  },
};
