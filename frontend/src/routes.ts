// Маршрути наземного транспорту: знімок ГІС Києва (tools/build_routes.py) → мережа ділянок, пошук, виділення.
//
// Кожна ділянка — відрізок «зупинка → наступна зупинка», спільний для всіх маршрутів, що ним ідуть.
// Тому мережу можна показати як інтенсивність: колір і товщина — скільки маршрутів проходить ділянкою.
import type { Layer } from '@deck.gl/core';
import { PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type { LayerMeta } from './api';
import { state } from './state';

type RGBA = [number, number, number, number];
const hex = (h: string, a = 255): RGBA => {
  const n = parseInt(h.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
};

/**
 * Види транспорту в порядку категоріальних кольорів. Набір перевірено валідатором палітри на темній підкладці:
 * сусідні кольори розрізняються і при порушеннях кольоросприйняття; вид завжди підписаний текстом.
 */
export const MODES = [
  { id: 'tram', title: 'Трамвай', label: 'Трамвай', color: '#e76624' },
  { id: 'trolleybus', title: 'Тролейбус', label: 'Тролейбус', color: '#338ced' },
  { id: 'bus', title: 'Автобус', label: 'Автобус', color: '#00a888' },
  { id: 'minibus', title: 'Маршрутне таксі', label: 'Маршрутка', color: '#9887ef' },
  { id: 'rail', title: 'Міська електричка', label: 'Електричка', color: '#e24d8b' },
] as const;
export const modeOf = (id: string) => MODES.find((m) => m.id === id) ?? MODES[2];

/** Інтенсивність мережі: маршрутів на ділянці → клас; один відтінок (синій) від темного до світлого, як і товщина. */
export const DENSITY = [
  { label: '1', max: 1, color: '#1b64be', width: 1.5 },
  { label: '2–3', max: 3, color: '#338ced', width: 2.5 },
  { label: '4–6', max: 6, color: '#6aabf1', width: 3.5 },
  { label: '7–10', max: 10, color: '#9dc8f7', width: 4.5 },
  { label: '11+', max: Infinity, color: '#cce3fd', width: 6 },
];
const densityClass = (c: number) => DENSITY.findIndex((d) => c <= d.max);
const DENSITY_RGBA = DENSITY.map((d) => hex(d.color, 235));

export interface Stop { idx: number; code: string; name: string; pos: [number, number] | null; groups: Set<string> }
export interface Seg { idx: number; a: number; b: number; path: [number, number][]; len: number; groups: string[] }
export interface RouteDir { m: string; n: string; d: string; t: number | null; a: number; b: number; s: number[]; km: number }
export interface RouteGroup { key: string; m: string; n: string; dirs: RouteDir[] }
export interface RoutesData {
  snapshot_at: string; source: string; source_url: string;
  modes: Record<string, { title: string; routes: number; directions: number; stops: number; route_km_avg: number }>;
  totals: { routes: number; directions: number; segments: number; stops: number; network_km: number };
  districts: Record<string, { stops: number; routes: number; area_km2: number | null; population: number | null;
    stops_per_km2: number | null; stops_per_10k: number | null }>;
  stops: Stop[]; segs: Seg[]; groups: Map<string, RouteGroup>; byCode: Map<string, number>;
}

export let routes: RoutesData | null = null;
let loading: Promise<RoutesData> | null = null;

function lengthM(path: [number, number][]) {
  let s = 0;
  for (let i = 1; i < path.length; i++) {
    const k = Math.cos(((path[i][1] + path[i - 1][1]) / 2) * Math.PI / 180);
    s += Math.hypot((path[i][0] - path[i - 1][0]) * k, path[i][1] - path[i - 1][1]) * 111195;
  }
  return s;
}

const MODE_ORDER = Object.fromEntries(MODES.map((m, i) => [m.id, i]));
export function compareGroups(a: RouteGroup, b: RouteGroup) {
  return MODE_ORDER[a.m] - MODE_ORDER[b.m] || (parseInt(a.n, 10) || 1e9) - (parseInt(b.n, 10) || 1e9) || a.n.localeCompare(b.n, 'uk');
}

function decode(raw: any): RoutesData {
  const k = 1 / raw.scale;
  const stops: Stop[] = raw.stops.map(([code, name, x, y]: any[], idx: number) =>
    ({ idx, code, name, pos: x == null ? null : [x * k, y * k], groups: new Set<string>() }));
  // координати ділянки: перша точка абсолютна, далі — цілі різниці × 1e5
  const segs: Seg[] = raw.segments.map(([a, b, flat]: [number, number, number[]], idx: number) => {
    const path: [number, number][] = [];
    let x = 0, y = 0;
    for (let i = 0; i < flat.length; i += 2) { x += flat[i]; y += flat[i + 1]; path.push([x * k, y * k]); }
    return { idx, a, b, path, len: lengthM(path), groups: [] };
  });
  const groups = new Map<string, RouteGroup>();
  for (const r of raw.routes as RouteDir[]) {
    const key = `${r.m}:${r.n}`;
    if (!groups.has(key)) groups.set(key, { key, m: r.m, n: r.n, dirs: [] });
    groups.get(key)!.dirs.push(r);
    for (const s of r.s) {
      const seg = segs[s];
      if (!seg.groups.includes(key)) seg.groups.push(key);
      stops[seg.a].groups.add(key); stops[seg.b].groups.add(key);
    }
  }
  return { ...raw, stops, segs, groups: new Map([...groups.entries()].sort((a, b) => compareGroups(a[1], b[1]))),
    byCode: new Map(stops.map((s) => [s.code, s.idx])) };
}

/** Знімок вантажиться один раз — для шару, пошуку і картки зупинки. */
export function ensureRoutes(meta?: LayerMeta): Promise<RoutesData> {
  const url = meta?.snapshot?.url ?? state.catalog?.layers.find((l) => l.id === 'routes')?.snapshot?.url ?? 'snapshots/routes.json';
  loading ??= fetch(`${import.meta.env.BASE_URL}${url}`)
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then((raw) => (routes = decode(raw)))
    .catch((e) => { loading = null; throw e; });
  return loading;
}

// ------------------------------------------------------------------ назви
export function groupLabel(g: { m: string; n: string }) {
  return g.m === 'rail' ? `Електричка ${g.n.replace(' - ', ' – ')}` : `${modeOf(g.m).label} ${g.n}`;
}
export function dirLabel(d: RouteDir) {
  const s = routes!.stops;
  return `${s[d.a].name || s[d.a].code} → ${s[d.b].name || s[d.b].code}`;
}
/** Кінцеві зупинки маршруту «А — Б» за першим напрямком. */
export function terminals(g: RouteGroup) {
  const d = g.dirs[0], s = routes!.stops;
  return `${s[d.a].name} — ${s[d.b].name}`;
}
/** Зупинки напрямку по порядку. */
export function dirStops(d: RouteDir): Stop[] {
  const { segs, stops } = routes!;
  return [stops[segs[d.s[0]].a], ...d.s.map((i) => stops[segs[i].b])];
}
/**
 * Дублювання маршруту: частка довжини напрямку на ділянках (між тими самими зупинками), якими йдуть й інші
 * маршрути — будь-якого виду і того самого виду, та скільки ще маршрутів у середньому на ділянці (зважено на довжину).
 */
export function sharing(d: RouteDir) {
  const { segs } = routes!;
  const self = `${d.m}:${d.n}`;
  let all = 0, any = 0, same = 0, others = 0;
  for (const i of d.s) {
    const seg = segs[i], len = seg.len;
    const other = seg.groups.filter((k) => k !== self);
    all += len; others += other.length * len;
    if (other.length) any += len;
    if (other.some((k) => k.startsWith(`${d.m}:`))) same += len;
  }
  return all ? { any: any / all, same: same / all, others: others / all } : { any: 0, same: 0, others: 0 };
}
/** Маршрути списком «Тролейбус 16, 18 · Автобус 24» (групи вже відсортовані). */
export function groupsSummary(keys: Iterable<string>, max = 40) {
  const byMode = new Map<string, string[]>();
  const sorted = [...keys].map((k) => routes!.groups.get(k)!).filter(Boolean).sort(compareGroups);
  for (const g of sorted.slice(0, max)) {
    const t = g.m === 'rail' ? 'Електричка' : modeOf(g.m).label;
    if (!byMode.has(t)) byMode.set(t, []);
    byMode.get(t)!.push(g.m === 'rail' ? g.n.replace(/^.*\((E\d)\)$/, '$1') : g.n);
  }
  const s = [...byMode.entries()].map(([t, ns]) => `${t} ${[...new Set(ns)].join(', ')}`).join(' · ');
  return sorted.length > max ? `${s} …` : s;
}

// ------------------------------------------------------------------ пошук
const norm = (s: string) => s.toLowerCase().replace(/[’ʼ`]/g, "'").replace(/\s+/g, ' ').trim();
/** Латинські літери в номерах (102A, 9K) пишуть і кирилицею — зводимо до кирилиці, як у ГІС. */
const LAT2CYR: Record<string, string> = { a: 'а', k: 'к', d: 'д', t: 'т', m: 'м', h: 'н', p: 'р', e: 'е', c: 'с', b: 'в', o: 'о' };
const toCyr = (s: string) => s.replace(/[a-z]/g, (c) => LAT2CYR[c] ?? c);

/** За номером (початок номера) або за назвою зупинки, через яку йде маршрут. */
export function searchRoutes(q: string, mode: string, limit = 60): { group: RouteGroup; via?: string }[] {
  if (!routes) return [];
  const query = toCyr(norm(q));
  const list = [...routes.groups.values()].filter((g) => mode === 'all' || g.m === mode);
  if (!query) return mode === 'all' ? [] : list.map((group) => ({ group }));
  const out: { group: RouteGroup; via?: string }[] = list.filter((g) => toCyr(norm(g.n)).startsWith(query)).map((group) => ({ group }));
  if (query.length >= 3) {
    const seen = new Set(out.map((o) => o.group.key));
    const via = new Map<string, string>();
    for (const s of routes.stops) {
      if (!s.name || !norm(s.name).includes(query)) continue;
      for (const k of s.groups) if (!via.has(k)) via.set(k, s.name);
    }
    for (const g of list) if (!seen.has(g.key) && via.has(g.key)) out.push({ group: g, via: via.get(g.key) });
  }
  return out.slice(0, limit);
}

// ------------------------------------------------------------------ шари deck.gl
const networkCache = new Map<string, { seg: Seg; count: number }[]>();
/** Ділянки мережі з кількістю маршрутів обраного виду (або всіх). */
export function network(mode: string) {
  if (!routes) return [];
  if (!networkCache.has(mode)) {
    const items = routes.segs.map((seg) => ({ seg, count: mode === 'all' ? seg.groups.length : seg.groups.filter((k) => k.startsWith(`${mode}:`)).length }))
      .filter((it) => it.count > 0)
      .sort((a, b) => a.count - b.count); // густіші ділянки малюються зверху
    networkCache.set(mode, items);
  }
  return networkCache.get(mode)!;
}

export function routeBounds(g: RouteGroup): [[number, number], [number, number]] {
  let x0 = 180, y0 = 90, x1 = -180, y1 = -90;
  for (const d of g.dirs) for (const i of d.s) for (const [x, y] of routes!.segs[i].path) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return [[x0, y0], [x1, y1]];
}

export function routeLayers(): Layer[] {
  if (!routes) return [];
  const mode = state.routeMode;
  const sel = state.routeSel ? routes.groups.get(state.routeSel) ?? null : null;
  const modeColor = mode === 'all' ? null : hex(modeOf(mode).color, 235);
  const layers: Layer[] = [new PathLayer({
    id: 'routes',
    data: network(mode),
    getPath: (it: any) => it.seg.path,
    widthUnits: 'pixels',
    getWidth: (it: any) => DENSITY[densityClass(it.count)].width,
    // з виділеним маршрутом решта мережі приглушена, щоб маршрут читався
    getColor: (it: any) => {
      const c = modeColor ?? DENSITY_RGBA[densityClass(it.count)];
      return sel ? [c[0], c[1], c[2], 70] : c;
    },
    capRounded: true, jointRounded: true,
    pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 110],
    updateTriggers: { getColor: [mode, !!sel] },
  } as any)];
  if (!sel) return layers;

  const col = hex(modeOf(sel.m).color);
  const segIds = [...new Set(sel.dirs.flatMap((d) => d.s))];
  const segs = segIds.map((i) => routes!.segs[i]);
  const stopIds = new Set<number>();
  for (const s of segs) { stopIds.add(s.a); stopIds.add(s.b); }
  const stops = [...stopIds].map((i) => routes!.stops[i]).filter((s) => s.pos);
  // підписи — лише кінцеві першого напрямку: у зворотному кінцеві часто сусідні (посадка/висадка) і підписи накладаються
  const ends = [sel.dirs[0].a, sel.dirs[0].b].map((i) => routes!.stops[i]).filter((s) => s.pos);
  layers.push(
    // темна «обводка» під лінією маршруту — читається і над світлими ділянками мережі
    new PathLayer({ id: 'routes-casing', data: segs, getPath: (s: Seg) => s.path, widthUnits: 'pixels', getWidth: 9,
      getColor: [2, 6, 23, 230], capRounded: true, jointRounded: true, pickable: false } as any),
    new PathLayer({ id: 'routes-sel', data: segs, getPath: (s: Seg) => s.path, widthUnits: 'pixels', getWidth: 5,
      getColor: col, capRounded: true, jointRounded: true, pickable: true, updateTriggers: { getColor: [sel.key] } } as any),
    new ScatterplotLayer({ id: 'routes-stops', data: stops, getPosition: (s: Stop) => s.pos!, radiusUnits: 'pixels', getRadius: 4,
      getFillColor: [248, 250, 252, 255], stroked: true, lineWidthUnits: 'pixels', getLineWidth: 2, getLineColor: col,
      pickable: true, updateTriggers: { getLineColor: [sel.key] } } as any),
    new TextLayer({ id: 'routes-labels', data: ends, getPosition: (s: Stop) => s.pos!, getText: (s: Stop) => s.name,
      characterSet: 'auto', fontFamily: 'Inter, "Segoe UI", system-ui, sans-serif', fontWeight: 600, getSize: 13,
      getColor: [248, 250, 252, 255], outlineWidth: 3, outlineColor: [2, 6, 23, 255], fontSettings: { sdf: true },
      getPixelOffset: [0, -14], getTextAnchor: 'middle', getAlignmentBaseline: 'bottom', pickable: false } as any),
  );
  return layers;
}

/** Підказка при наведенні: ділянка мережі (скільки маршрутів і які), зупинка виділеного маршруту. */
export function routeTooltip(layerId: string, obj: any): string | null {
  if (!routes || !obj) return null;
  if (layerId === 'routes-stops') return `${obj.name}\n${groupsSummary(obj.groups, 24)}`;
  const seg: Seg = obj.seg ?? obj;
  if (!seg?.groups) return null;
  const s = routes.stops;
  const count = obj.count ?? seg.groups.length;
  const shown = state.routeMode === 'all' ? seg.groups : seg.groups.filter((k) => k.startsWith(`${state.routeMode}:`));
  return `${s[seg.a].name} → ${s[seg.b].name}\nмаршрутів на ділянці: ${count}\n${groupsSummary(shown, 24)}`;
}
