// Таблиця відкритих даних (tools/build_tables.py, формат kdt-table/1): розбір, відбір, сортування, CSV і GeoJSON.
// Без DOM: той самий код працює на сторінці, у тестах і під час збирання сайту (open-data.plugin.ts).
export type ColumnType = 'text' | 'num' | 'flag' | 'date' | 'dates' | 'time' | 'url';
export interface Column { id: string; title: string; type: ColumnType; unit?: string; hint?: string }
export type Cell = string | number | null;
type Packed = Cell[] | { dict: Cell[]; idx: number[] };
export interface TableInfo {
  id: string; title: string; topic: string; about: string; source_name: string; source_url: string;
  snapshot_at: string; updated_at: string | null; until?: string; count: number;
}
export interface TableFile extends TableInfo {
  format: 'kdt-table/1'; main: string; facet: string | null; sort: [string, 1 | -1] | null; columns: Column[];
  data: Record<string, Packed>; lon?: (number | null)[]; lat?: (number | null)[]; building?: (number | null)[];
}
export interface Table extends TableInfo {
  main: string; facet: string | null; sort: [string, 1 | -1] | null; columns: Column[]; n: number;
  col: Record<string, Cell[]>;
  lon: (number | null)[] | null; lat: (number | null)[] | null; building: (number | null)[] | null;
}

export const kyivToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
/** Дати, що ще не минули. */
export const upcoming = (v: Cell, today: string) => String(v ?? '').split(',').filter((d) => d >= today);

/** Файл → стовпці. Рядки, у яких усі дати вже минули (ярмарки), не потрапляють у таблицю. */
export function decodeTable(f: TableFile, today = kyivToday()): Table {
  if (f.format !== 'kdt-table/1') throw new Error(`невідомий формат таблиці: ${f.format}`);
  let col: Record<string, Cell[]> = Object.fromEntries(f.columns.map((c) => {
    const p = f.data[c.id];
    return [c.id, Array.isArray(p) ? p : p.idx.map((i) => p.dict[i])];
  }));
  const deg = (a?: (number | null)[]) => a?.map((v) => (v == null ? null : v / 1e5)) ?? null;
  let lon = deg(f.lon), lat = deg(f.lat), building = f.building ?? null, n = f.count;
  const dates = f.columns.find((c) => c.type === 'dates');
  if (dates) {
    const keep = col[dates.id].map((v, i) => (upcoming(v, today).length ? i : -1)).filter((i) => i >= 0);
    const pick = <T,>(a: T[]) => keep.map((i) => a[i]);
    col = Object.fromEntries(Object.entries(col).map(([k, v]) => [k, k === dates.id ? pick(v).map((x) => upcoming(x, today).join(',')) : pick(v)]));
    lon = lon && pick(lon); lat = lat && pick(lat); building = building && pick(building); n = keep.length;
  }
  const { data: _d, columns, main, facet, sort, format: _f, ...info } = f;
  return { ...info, count: n, columns, main, facet, sort, n, col, lon, lat, building };
}

const plain = (s: string) => s.toLowerCase().replace(/[’'ʼ`"«»]/g, '').replace(/ґ/g, 'г');
export interface Filter { text?: string; equal?: Record<string, Cell>; box?: [number, number, number, number] | null }
const haystacks = new WeakMap<Table, string[]>();

/** Номери рядків, що пройшли відбір: усі слова запиту в тексті рядка, рівність у стовпцях, межі карти. */
export function filterRows(t: Table, f: Filter): number[] {
  const words = plain(f.text ?? '').split(/\s+/).filter(Boolean);
  let hay = haystacks.get(t);
  if (words.length && !hay) {
    const cols = t.columns.filter((c) => c.type !== 'flag' && c.type !== 'url').map((c) => t.col[c.id]);
    hay = Array.from({ length: t.n }, (_, i) => plain(cols.map((c) => c[i] ?? '').join(' ')));
    haystacks.set(t, hay);
  }
  const eq = Object.entries(f.equal ?? {});
  const out: number[] = [];
  for (let i = 0; i < t.n; i++) {
    if (eq.some(([k, v]) => t.col[k][i] !== v)) continue;
    if (words.length && !words.every((w) => hay![i].includes(w))) continue;
    if (f.box) {
      const x = t.lon?.[i], y = t.lat?.[i];
      if (x == null || y == null || x < f.box[0] || y < f.box[1] || x > f.box[2] || y > f.box[3]) continue;
    }
    out.push(i);
  }
  return out;
}

/** Порожні значення завжди в кінці; числа — як числа, текст — за українською абеткою. */
export function sortRows(t: Table, rows: number[], by: string, way: 1 | -1): number[] {
  const v = t.col[by], cmp = new Intl.Collator('uk', { numeric: true, ignorePunctuation: true }).compare;
  return [...rows].sort((a, b) => {
    const x = v[a], y = v[b];
    if (x == null || y == null) return x == null ? (y == null ? a - b : 1) : -1;
    return (typeof x === 'number' && typeof y === 'number' ? x - y : cmp(String(x), String(y))) * way || a - b;
  });
}

const flagText = (v: Cell) => (v == null ? '' : v ? 'так' : 'ні');
const head = (c: Column) => (c.unit ? `${c.title}, ${c.unit}` : c.title);

/** CSV. Для програм — кома й крапка (RFC 4180); для Excel з українськими налаштуваннями — крапка з комою, кома й BOM. */
export function toCsv(t: Table, rows: number[] | null = null, excel = false): string {
  const sep = excel ? ';' : ',', special = excel ? /[";\r\n]/ : /[",\r\n]/;
  const q = (v: string) => (special.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const cell = (c: Column, v: Cell) => (c.type === 'flag' ? flagText(v) : v == null ? '' : typeof v === 'number' ? (excel ? String(v).replace('.', ',') : String(v)) : v);
  const geo: [string, (number | null)[]][] = [];
  if (t.lon && t.lat) geo.push([excel ? 'Довгота' : 'lon', t.lon], [excel ? 'Широта' : 'lat', t.lat]);
  if (t.building) geo.push([excel ? 'Номер будівлі в ГІС' : 'building_objectid', t.building]);
  const lines = [[...t.columns.map((c) => (excel ? head(c) : c.id)), ...geo.map((g) => g[0])].map(q).join(sep)];
  for (const i of rows ?? Array.from({ length: t.n }, (_, k) => k)) {
    lines.push([...t.columns.map((c) => q(cell(c, t.col[c.id][i]))), ...geo.map(([, a]) => (a[i] == null ? '' : excel ? String(a[i]).replace('.', ',') : String(a[i])))].join(sep));
  }
  return (excel ? '\ufeff' : '') + lines.join('\r\n') + '\r\n';
}

/** GeoJSON з українськими назвами полів; лише рядки з координатами. */
export function toGeoJson(t: Table, rows: number[] | null = null): string {
  const features = (rows ?? Array.from({ length: t.n }, (_, k) => k)).filter((i) => t.lon?.[i] != null && t.lat?.[i] != null).map((i) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [t.lon![i], t.lat![i]] },
    properties: { ...Object.fromEntries(t.columns.map((c) => [head(c), c.type === 'flag' ? (t.col[c.id][i] == null ? null : !!t.col[c.id][i]) : t.col[c.id][i]])),
      ...(t.building ? { building_objectid: t.building[i] } : {}) },
  }));
  return JSON.stringify({ type: 'FeatureCollection', name: t.title, features });
}

const MONTH = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
export const ukDate = (d: string) => d.split('-').reverse().join('.');
/** Кілька дат коротко: «24, 26 грудня, 3 січня». */
export function ukDates(list: string[]): string {
  const by = new Map<string, number[]>();
  for (const d of list) by.set(d.slice(0, 7), [...(by.get(d.slice(0, 7)) ?? []), Number(d.slice(8))]);
  return [...by].map(([m, days]) => `${days.join(', ')} ${MONTH[Number(m.slice(5)) - 1]}`).join(', ');
}
/** Значення для людини. */
export function cellText(c: Column, v: Cell): string {
  if (v == null || v === '') return '';
  if (c.type === 'flag') return flagText(v);
  if (c.type === 'num') return Number(v).toLocaleString('uk-UA', { maximumFractionDigits: 2 });
  if (c.type === 'date') return ukDate(String(v));
  if (c.type === 'dates') return ukDates(String(v).split(','));
  return String(v);
}
