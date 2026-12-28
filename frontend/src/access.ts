// Доступність послуг для кожного будинку (tools/build_access.py → public/access): відстані, мешканці, тип забудови.
// Файли вантажаться, коли їх уперше потребує вкладка; усе місто — кілька типізованих масивів за objectid.
import { api } from './api';
import { fetchKdt } from './kdt';
import { readTransitCell, homeTransit, type HomeTransit, type TransitCell, type TransitCity } from './transit-core';
import type { Appeals } from './appeals-core';
import type { Population } from './population-core';
import type { GreenHistory } from './change-core';
import type { Goals } from './goals-core';
import type { Invest } from './invest-core';
import { readCells, type Cells, type Land } from './land-core';
import type { History, Profile } from './profile-core';
import type { WalkNet } from './walk-core';

export interface Service {
  id: string; title: string; group: string; src: string; count: number;
  near: [number, number];                        // норма, м: для нижчих будинків і для будинків від tall_from поверхів
  tall_from: number;
  radius_norm?: boolean;                         // документ задає радіус обслуговування й не каже, як його міряти
  norm: string | null;                           // документ, звідки радіус; null — орієнтир платформи
  note?: string;                                 // що саме пораховано, якщо назви мало
  within: number; beyond_residents: number;      // пішки
  within_straight: number;                       // те саме по прямій — для порівняння
  quantiles_m: number[];                         // 21 квантиль відстані, зважений на мешканців
  districts: Record<string, { within: number; median_m: number }>;
}
export interface City {
  generated_at: string; population: number; population_note: string; buildings: number; residential_buildings: number;
  home_cell_m: number; home_cells: string[];     // паспортні клітинки: крок і назви файлів homes/<назва>.kdt
  bbox: number[]; objectids: number; step_m: number; types: string[]; type_counts: [number, number][];
  services: Service[]; needs_met: { histogram: number[]; median: number }; green_quantiles: number[];
  districts: Record<string, { population: number; area_km2: number; buildings: number; center: [number, number]; bounds: [number, number, number, number];
    green_median: number; needs_median: number; types: number[] }>;
  floors: [number, number, number, number][];
  shelters: { total: number; active: number; open: number; pupils_only: number };   // реєстр укриттів ГІС
  alerts: { count: number; hours: number; longest_h: number; until: string; months: Record<string, [number, number]>; weekday_hour_min: number[][] } | null;
}
export interface Base { x: Uint16Array; y: Uint16Array; residents: Uint16Array; district: Uint8Array; type: Uint8Array; green: Uint8Array; n: number }
export interface Points { lon: Float64Array; lat: Float64Array; name: (i: number) => string; n: number; color?: (i: number) => [number, number, number] }

const DIR = 'access/';
const once = <T,>(fn: () => Promise<T>) => { let p: Promise<T> | null = null; return () => (p ??= fn().catch((e) => { p = null; throw e; })); };
const json = async (f: string) => { const r = await fetch(`${import.meta.env.BASE_URL}${DIR}${f}`); if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`); return r.json(); };

export const loadCity = once<City>(() => json('city.json'));
export const loadBase = once<Base>(async () => {
  const [city, raw] = await Promise.all([loadCity(), fetchKdt(`${DIR}base.kdt`)]);
  const n = city.objectids;
  if (raw.length !== 9 * n) throw new Error('base.kdt не відповідає city.json');
  const u16 = (k: number) => new Uint16Array(raw.slice(2 * n * k, 2 * n * (k + 1)).buffer);
  const u8 = (k: number) => raw.subarray(6 * n + k * n, 6 * n + (k + 1) * n);
  return { x: u16(0), y: u16(1), residents: u16(2), district: u8(0), type: u8(1), green: u8(2), n };
});

const dist = new Map<string, Promise<Uint8Array>>();
/** Відстані до послуги для всіх будинків: одиниця = 10 м, 255 — 2,55 км і далі. */
export function loadDistances(id: string): Promise<Uint8Array> {
  let p = dist.get(id);
  if (!p) { p = fetchKdt(`${DIR}${id}.kdt`); p.catch(() => dist.delete(id)); dist.set(id, p); }
  return p;
}
/** Скільки з 13 послуг у межах норми + 1; 0 — нежитлова будівля. */
export const loadNeeds = once<Uint8Array>(() => fetchKdt(`${DIR}needs.kdt`));

export const loadServicePoints = once<Record<string, Points>>(async () => {
  const j: Record<string, { x: number[]; y: number[]; names: string[]; n: number[] }> = await json('services.json');
  const out: Record<string, Points> = {};
  for (const [id, s] of Object.entries(j)) {
    const n = s.x.length, lon = new Float64Array(n), lat = new Float64Array(n);
    let a = 0, b = 0;
    for (let i = 0; i < n; i++) { a += s.x[i]; b += s.y[i]; lon[i] = a / 1e5; lat[i] = b / 1e5; }
    out[id] = { lon, lat, n, name: (i) => s.names[s.n[i]] };
  }
  return out;
});

/** Пішохідна мережа міста (≈1,2 МБ): лише для планувальника й шляхів на карті, тож вантажиться на вимогу. */
export const loadWalk = once<WalkNet>(async () => {
  const [{ WalkNet }, raw] = await Promise.all([import('./walk-core'), fetchKdt(`${DIR}walk.kdt`)]);
  return new WalkNet(raw);
});

// ------------------------------------------------------------------ паспорт: одна клітинка міста замість усіх файлів
export interface HomeRow { d: number; straight: number; p: [number, number] | null; name: string | null }
export interface Home {
  oid: number; lon: number; lat: number; residents: number; level: number; type: number; green: number; needs: number;
  manager: string | null; rows: HomeRow[];       // rows — у порядку city.services
  cell: string;                                  // клітинка: та сама назва файла і в homes/, і в transit/
}
interface HomeCell { key: string; n: number; oid: Uint32Array; u16: Uint16Array; u8: Uint8Array; head: { places: Record<string, [number, number, string][]>; managers: string[] } }

const homeCells = new Map<string, Promise<HomeCell>>();
function loadHomeCell(key: string): Promise<HomeCell> {
  let p = homeCells.get(key);
  if (!p) {
    p = fetchKdt(`${DIR}homes/${key}.kdt`).then((raw) => {
      const buf = raw.byteOffset % 4 ? raw.slice() : raw;
      const len = new DataView(buf.buffer, buf.byteOffset).getUint32(0, true);
      const head = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + len))), n: number = head.n;
      const at = buf.byteOffset + 4 + len, wide = 4 + Object.keys(head.places).length;
      return { key, n, head, oid: new Uint32Array(buf.buffer, at, n), u16: new Uint16Array(buf.buffer, at + 4 * n, wide * n), u8: new Uint8Array(buf.buffer, at + 4 * n + 2 * wide * n) };
    });
    p.catch(() => homeCells.delete(key));
    homeCells.set(key, p);
  }
  return p;
}
const cellIndex = once<Uint16Array>(async () => { const r = await fetchKdt(`${DIR}cells.kdt`); return new Uint16Array(r.slice().buffer); });

function readHome(c: City, h: HomeCell, i: number): Home {
  const { n, u16, u8, head } = h, S = c.services;
  const wide = (k: number) => u16[k * n + i], byte = (k: number) => u8[k * n + i];
  return {
    oid: h.oid[i], cell: h.key, lon: c.bbox[0] + (wide(0) / 65535) * (c.bbox[2] - c.bbox[0]), lat: c.bbox[1] + (wide(1) / 65535) * (c.bbox[3] - c.bbox[1]),
    residents: wide(2), manager: head.managers[wide(3)] ?? null, level: byte(0), type: byte(1), green: byte(2), needs: byte(3),
    rows: S.map((s, k) => {
      const p = head.places[s.id][wide(4 + k)];
      return { d: byte(4 + k) * 10, straight: byte(4 + S.length + k) * 10, p: p ? [p[0], p[1]] : null, name: p?.[2] || null };
    }),
  };
}

/** Дані паспорта за номером будівлі; точка поруч (де клацнули) звільняє від покажчика cells.kdt. */
export async function homeOf(oid: number, lon?: number, lat?: number): Promise<Home | null> {
  const c = await loadCity();
  const find = async (key: string) => {
    const h = await loadHomeCell(key), i = h.oid.indexOf(oid);
    return i < 0 ? null : readHome(c, h, i);
  };
  if (lon != null && lat != null) for (const key of cellsAround(c, lon, lat, 0)) { const r = await find(key); if (r) return r; }
  const k = (await cellIndex())[oid];
  return k ? find(c.home_cells[k - 1]) : null;
}

function cellsAround(c: City, lon: number, lat: number, m: number) {
  const x = (lon - c.bbox[0]) * KX, y = (lat - c.bbox[1]) * KY, S = c.home_cell_m, out: string[] = [];
  for (let i = Math.floor((x - m) / S); i <= Math.floor((x + m) / S); i++) for (let j = Math.floor((y - m) / S); j <= Math.floor((y + m) / S); j++) {
    if (c.home_cells.includes(`${i}_${j}`)) out.push(`${i}_${j}`);
  }
  return out;
}

/** Будівля, найближча до точки (центр не далі за maxM). Житлові мають перевагу над сараями поруч. */
export async function homeAt(lon: number, lat: number, maxM = 80): Promise<Home | null> {
  const c = await loadCity();
  const cells = await Promise.all(cellsAround(c, lon, lat, maxM).map(loadHomeCell));
  let best: Home | null = null, bd = maxM;
  for (const h of cells) for (let i = 0; i < h.n; i++) {
    const bx = c.bbox[0] + (h.u16[i] / 65535) * (c.bbox[2] - c.bbox[0]), by = c.bbox[1] + (h.u16[h.n + i] / 65535) * (c.bbox[3] - c.bbox[1]);
    const d = metres(lon, lat, bx, by) + (h.u16[2 * h.n + i] ? 0 : 20);
    if (d < bd) { bd = d; best = readHome(c, h, i); }
  }
  return best;
}

// ------------------------------------------------------------------ транспорт (tools/build_transit.py)
export const loadTransit = once<TransitCity>(() => json('transit.json'));
/** Рівень транспортної доступності кожної будівлі + 1 (0 — будівлі немає): звичайний і без електротранспорту. */
export const loadTransitLevels = once<{ level: Uint8Array; noPower: Uint8Array }>(async () => {
  const raw = await fetchKdt(`${DIR}transit.kdt`), n = raw.length / 2;
  return { level: raw.subarray(0, n), noPower: raw.subarray(n) };
});
/** Види транспорту, яких місто зараз не показує в ГІС, і відколи це помічено (tools/build_routes.py, щоночі). */
export const loadPaused = once<Record<string, string>>(() => fetch(`${import.meta.env.BASE_URL}snapshots/paused.json`).then((r) => (r.ok ? r.json() : {})).catch(() => ({})));
const transitCells = new Map<string, Promise<TransitCell>>();
/** Маршрути поруч із будинком; null — розрахунку транспорту немає, решта паспорта від нього не залежить. */
export async function transitOf(h: Home): Promise<HomeTransit | null> {
  let p = transitCells.get(h.cell);
  if (!p) {
    p = fetchKdt(`${DIR}transit/${h.cell}.kdt`).then(readTransitCell);
    p.catch(() => transitCells.delete(h.cell));
    transitCells.set(h.cell, p);
  }
  try { const [c, cell] = await Promise.all([loadTransit(), p]); return homeTransit(c, cell, h.oid); } catch { return null; }
}

// ------------------------------------------------------------------ стратегічний профіль (tools/build_profile.py)
export const loadProfile = once<Profile>(() => json('profile.json'));
/** Ті самі показники за минулі місяці, по запису на місяць. */
export const loadHistory = once<History>(() => json('history.json'));
const months = new Map<string, Promise<{ bits: Uint16Array; level: Uint8Array }>>();
/** Один місяць по будинках (tools/months.py): біти послуг у межах норми за History.bits і рівень транспорту + 1. */
export function loadMonth(month: string) {
  let p = months.get(month);
  if (!p) {
    p = fetchKdt(`${DIR}months/${month}.kdt`).then((raw) => { const n = raw.length / 3; return { bits: new Uint16Array(raw.slice(0, 2 * n).buffer), level: raw.subarray(2 * n) }; });
    p.catch(() => months.delete(month));
    months.set(month, p);
  }
  return p;
}
/** Стійкі зміни зелені за знімками Sentinel-2 (tools/build_green_history.py): суми й місця; по будинках — 128 + зміна в пунктах, 0 — нежитлова. */
export const loadGreenHistory = once<GreenHistory>(() => json('green-history.json'));
export const loadGreenChange = once<Uint8Array>(() => fetchKdt(`${DIR}green-change.kdt`));
/** Цілі міста з Плану заходів і факт зі звіту; файл ведеться вручну, бо документи скановані. */
export const loadGoals = once<Goals>(() => json('goals.json'));
/** Територія для розвитку (tools/build_land.py): площі й квадрати 250 м. */
export const loadLand = once<Land>(() => json('land.json'));
export const loadLandCells = once<Cells>(async () => { const [d, raw] = await Promise.all([loadLand(), fetchKdt(`${DIR}land.kdt`)]); return readCells(raw, d.grid); });
export const loadAppeals = once<Appeals>(() => json('appeals.json'));
/** Місця для нових об'єктів у всіх напрямах і ціни (tools/build_invest.ts). */
export const loadInvest = once<Invest>(() => json('invest.json'));
export const loadPopulation = once<Population>(() => json('population.json'));

// ------------------------------------------------------------------ геометрія й тексти
export const KX = Math.cos((50.45 * Math.PI) / 180) * 111320;
export const KY = 110540;
export const metres = (aLon: number, aLat: number, bLon: number, bLat: number) => Math.hypot((aLon - bLon) * KX, (aLat - bLat) * KY);

export const lonOf = (b: Base, c: City, oid: number) => c.bbox[0] + (b.x[oid] / 65535) * (c.bbox[2] - c.bbox[0]);
export const latOf = (b: Base, c: City, oid: number) => c.bbox[1] + (b.y[oid] / 65535) * (c.bbox[3] - c.bbox[1]);
/** Порядок потреб на екрані: від щоденного до надзвичайного. У файлах порядок свій (city.services), від нього залежить формат. */
const GROUPS = ['Щоденне життя', 'Транспорт', 'Двір і довкілля', 'Безпека'];
export const byGroup = (s: Service[]) => [...s].sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
export const districtNames = (c: City) => Object.keys(c.districts);     // порядок = номер району − 1
// байт «район»: номер району, біт 64 — від 3 поверхів, біт 128 — від 6
export const districtOf = (b: Base, oid: number) => b.district[oid] & 63;
/** Норма залежить від поверховості; межа своя в кожному документі: 3 поверхи (ДБН Б.2.2-12) чи 6 (ДБН В.2.2-5). */
export const radiusAt = (s: Service, level: number) => s.near[level & (s.tall_from >= 6 ? 128 : 64) ? 1 : 0];
export const radiusFor = (s: Service, b: Base, oid: number) => radiusAt(s, b.district[oid]);
/** «300 м від 6 поверхів, 500 м для нижчих» або просто «800 м». */
export const radiusText = (s: Service) => (s.near[0] === s.near[1] ? `${fmt(s.near[0])} м` : `${s.near[1]} м від ${s.tall_from} поверхів, ${s.near[0]} м для нижчих`);

/** Частка мешканців міста, які живуть не далі за d метрів від послуги (0…1), — за квантилями. */
export function shareCloser(q: number[], v: number): number {
  if (v < q[0]) return 0;
  for (let i = 1; i < q.length; i++) if (v <= q[i]) return (i - 1 + (q[i] > q[i - 1] ? (v - q[i - 1]) / (q[i] - q[i - 1]) : 1)) / (q.length - 1);
  return 1;
}

/** Хвилини пішки, 4,5 км/год. */
export const walkMinutes = (m: number) => Math.max(1, Math.round(m / 75));
export const fmt = (v: number) => Math.round(v).toLocaleString('uk-UA');
export const pct = (v: number, digits = 0) => `${(v * 100).toLocaleString('uk-UA', { maximumFractionDigits: digits })}\u00a0%`;
/** Відстань тими самими одиницями, що й норма: «1 020 м» за норми 1 000 м, а не «1 км». */
export const fmtM = (m: number) => (m >= 2550 ? 'понад 2,5 км' : m >= 2000 ? `${(m / 1000).toLocaleString('uk-UA', { maximumFractionDigits: 1 })} км` : `${m < 10 ? 'до 10' : fmt(m)} м`);
const addresses = new Map<number, Promise<string | null>>();
/** Адреса будинку з ГІС Києва за номером будівлі (на вимогу, з пам'яттю). */
export function addressOf(oid: number): Promise<string | null> {
  let p = addresses.get(oid);
  if (!p) {
    p = api.objectById('buildings', oid).then((r) => {
      const a = r.feature?.properties;
      return [a?.street_type_text, a?.street_name, a?.num_addr].filter(Boolean).join(' ').replace(/^(шосе|площа|узвіз)\. /, '$1 ') || null;
    }).catch(() => { addresses.delete(oid); return null; });
    addresses.set(oid, p);
  }
  return p;
}

/** «1 мешканець, 3 мешканці, 5 мешканців». */
export function plural(n: number, one: string, few: string, many: string) {
  const a = Math.abs(Math.round(n)) % 100, b = a % 10;
  return b === 1 && a !== 11 ? one : b >= 2 && b <= 4 && (a < 12 || a > 14) ? few : many;
}
export const people = (n: number) => `${fmt(n)} ${plural(n, 'мешканець', 'мешканці', 'мешканців')}`;
