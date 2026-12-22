// Доступність послуг для кожного будинку (tools/build_access.py → public/access): відстані, мешканці, тип забудови.
// Файли вантажаться, коли їх уперше потребує вкладка; усе місто — кілька типізованих масивів за objectid.
import { api } from './api';
import { fetchKdt } from './kdt';

export interface Service {
  id: string; title: string; group: string; src: string; count: number;
  near: [number, number];                        // радіус, м: для будинків до 5 поверхів і від 6
  norm: string | null;                           // документ, звідки радіус; null — орієнтир платформи
  note?: string;                                 // що саме пораховано, якщо назви мало
  within: number; beyond_residents: number;
  quantiles_m: number[];                         // 21 квантиль відстані, зважений на мешканців
  districts: Record<string, { within: number; median_m: number }>;
}
export interface City {
  generated_at: string; population: number; population_note: string; buildings: number; residential_buildings: number;
  bbox: number[]; objectids: number; step_m: number; types: string[]; type_counts: [number, number][];
  services: Service[]; needs_met: { histogram: number[]; median: number }; green_quantiles: number[];
  districts: Record<string, { population: number; area_km2: number; buildings: number; center: [number, number]; bounds: [number, number, number, number];
    green_median: number; needs_median: number; types: number[] }>;
  floors: [number, number, number, number][];
  shelters: { total: number; active: number; open: number; pupils_only: number };   // реєстр укриттів ГІС
  alerts: { count: number; hours: number; longest_h: number; until: string; months: Record<string, [number, number]>; weekday_hour_min: number[][] } | null;
}
export interface Base { x: Uint16Array; y: Uint16Array; residents: Uint16Array; district: Uint8Array; type: Uint8Array; green: Uint8Array; n: number }
export interface Points { lon: Float64Array; lat: Float64Array; name: (i: number) => string; n: number }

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

const loadManagers = once<Map<number, string>>(async () => {
  const j: { names: string[]; oid: number[]; n: number[] } = await json('managers.json');
  const m = new Map<number, string>();
  let o = 0;
  j.oid.forEach((d, i) => { o += d; m.set(o, j.names[j.n[i]]); });
  return m;
});
export const managerOf = async (oid: number) => (await loadManagers().catch(() => null))?.get(oid) ?? null;

// ------------------------------------------------------------------ геометрія й тексти
export const KX = Math.cos((50.45 * Math.PI) / 180) * 111320;
export const KY = 110540;
export const metres = (aLon: number, aLat: number, bLon: number, bLat: number) => Math.hypot((aLon - bLon) * KX, (aLat - bLat) * KY);

export const lonOf = (b: Base, c: City, oid: number) => c.bbox[0] + (b.x[oid] / 65535) * (c.bbox[2] - c.bbox[0]);
export const latOf = (b: Base, c: City, oid: number) => c.bbox[1] + (b.y[oid] / 65535) * (c.bbox[3] - c.bbox[1]);
export const districtNames = (c: City) => Object.keys(c.districts);     // порядок = номер району − 1
export const districtOf = (b: Base, oid: number) => b.district[oid] & 127;
/** Будинок від 6 поверхів: для нього норми відстаней суворіші. */
export const isTall = (b: Base, oid: number) => (b.district[oid] & 128) !== 0;
export const radiusFor = (s: Service, tall: boolean) => s.near[tall ? 1 : 0];

/** Будівля, найближча до точки (центр не далі за maxM). Житлові мають перевагу над сараями поруч. */
export async function buildingAt(lon: number, lat: number, maxM = 80): Promise<number | null> {
  const [c, b] = await Promise.all([loadCity(), loadBase()]);
  let best = -1, bd = maxM;
  const kx = ((c.bbox[2] - c.bbox[0]) / 65535) * KX, ky = ((c.bbox[3] - c.bbox[1]) / 65535) * KY;
  const x = ((lon - c.bbox[0]) * KX) / kx, y = ((lat - c.bbox[1]) * KY) / ky;
  for (let i = 1; i < b.n; i++) {
    if (!b.x[i]) continue;
    const dx = Math.abs(b.x[i] - x) * kx;
    if (dx > bd) continue;
    const d = Math.hypot(dx, (b.y[i] - y) * ky) + (b.residents[i] ? 0 : 20);
    if (d < bd) { bd = d; best = i; }
  }
  return best < 0 ? null : best;
}

export function nearestPoint(p: Points, lon: number, lat: number): number {
  let best = -1, bd = Infinity;
  for (let i = 0; i < p.n; i++) { const d = metres(lon, lat, p.lon[i], p.lat[i]); if (d < bd) { bd = d; best = i; } }
  return best;
}

/** Частка мешканців міста, які живуть не далі за d метрів від послуги (0…1), — за квантилями. */
export function shareCloser(q: number[], v: number): number {
  if (v < q[0]) return 0;
  for (let i = 1; i < q.length; i++) if (v <= q[i]) return (i - 1 + (q[i] > q[i - 1] ? (v - q[i - 1]) / (q[i] - q[i - 1]) : 1)) / (q.length - 1);
  return 1;
}

/** Хвилини пішки: пряма відстань × 1,3 (обхід будинків і кварталів), 4,5 км/год. */
export const walkMinutes = (m: number) => Math.max(1, Math.round((m * 1.3) / 75));
export const fmt = (v: number) => Math.round(v).toLocaleString('uk-UA');
export const pct = (v: number, digits = 0) => `${(v * 100).toLocaleString('uk-UA', { maximumFractionDigits: digits })}\u00a0%`;
export const fmtM = (m: number) => (m >= 2550 ? 'понад 2,5 км' : m >= 1000 ? `${(m / 1000).toLocaleString('uk-UA', { maximumFractionDigits: 1 })} км` : `${m < 10 ? 'до 10' : Math.round(m)} м`);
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
