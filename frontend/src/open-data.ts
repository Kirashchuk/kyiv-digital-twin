// Завантаження таблиць міста (public/open-data): перелік, окрема таблиця, факти про окремі будинки.
import { metres } from './access';
import { decodeTable, type Table, type TableFile, type TableInfo } from './table';

export const TABLES_DIR = `${import.meta.env.BASE_URL}open-data/`;
export interface TableIndex { topics: Record<string, string>; tables: (TableInfo & { map: boolean })[] }
const once = <T,>(fn: () => Promise<T>) => { let p: Promise<T> | null = null; return () => (p ??= fn().catch((e) => { p = null; throw e; })); };
export async function getJson(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Не вдалося завантажити ${url.split('/').pop()} (HTTP ${r.status})`);
  return r.json();
}

export const loadTableIndex = once<TableIndex>(() => getJson(`${TABLES_DIR}index.json`));
const files = new Map<string, Promise<Table>>();
export function loadTable(id: string): Promise<Table> {
  let p = files.get(id);
  if (!p) { p = getJson(`${TABLES_DIR}${id}.json`).then((f: TableFile) => decodeTable(f)); p.catch(() => files.delete(id)); files.set(id, p); }
  return p;
}

export interface HomeFacts {
  energy: [string, string | null][];           // рік і роботи міської програми співфінансування
  trees: [number, string] | null;              // скільки дерев дозволено зрізати за актами і дата останнього акта
  fair: { name: string; dates: string[]; m: number } | null;   // найближчий ярмарок у межах 1,5 км по прямій
}
const loadHomes = once<{ energy: Record<string, HomeFacts['energy']>; trees: Record<string, [number, string]> }>(() => getJson(`${TABLES_DIR}homes.json`));

/** Що таблиці міста кажуть саме про цей будинок. */
export async function homeFacts(oid: number, lon: number, lat: number): Promise<HomeFacts> {
  const [h, f] = await Promise.all([loadHomes(), loadTable('fairs').catch(() => null)]);
  let fair: HomeFacts['fair'] = null;
  if (f?.lon && f.lat) for (let i = 0; i < f.n; i++) {
    if (f.lon[i] == null) continue;
    const m = metres(lon, lat, f.lon[i]!, f.lat[i]!);
    if (m < (fair?.m ?? 1500)) fair = { name: String(f.col.name[i]), dates: String(f.col.dates[i]).split(','), m };
  }
  return { energy: h.energy[oid] ?? [], trees: h.trees[oid] ?? null, fair };
}
