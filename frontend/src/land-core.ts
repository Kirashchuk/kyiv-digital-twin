// Територія для розвитку: де місто може рости (tools/build_land.py). Чисті функції без DOM, їх перевіряє tests/land.test.ts.
export type Kind = 'industry' | 'garages' | 'vacant';
export const KINDS: Kind[] = ['industry', 'garages', 'vacant'];
export type LandClass = 'water' | 'nature' | 'green' | 'used' | 'building';
/** Гектари: усього; без виявлених обмежень; те саме й добрий громадський транспорт. Масиви — місто, далі райони. */
export interface Reserve { all: number[]; free: number[]; ready: number[] }
/** access/land.json */
export interface Land {
  generated_at: string; districts: string[]; overture: string;
  city_ha: number[]; classes: Record<LandClass, number[]>; reserve: Record<Kind, Reserve>; total: Reserve;
  limits: Record<'shore' | 'heritage' | 'sanitary' | 'cemetery', number[]>;
  range: { free: [number, number]; ready: [number, number] };      // межі оцінки для міста: суворіші й м'якші припущення
  near_industry: Record<string, number[]>; population: number;     // мешканці не далі за стільки метрів від промзони
  rules: { away_industry: number; away_range: [number, number]; away_cemetery: number; around_monument: number; shores: Record<string, number>; good_level: number; min_ha: number };
  grid: { cell_m: number; nx: number; ny: number; origin: [number, number]; step: [number, number] };
}
/** access/land.kdt: стовпці по nx × ny квадратів, рядки з півдня на північ; частки у відсотках площі квадрата. */
export interface Cells { n: number; district: Uint8Array; closed: Uint8Array; industry: Uint8Array; garages: Uint8Array; vacant: Uint8Array; free: Uint8Array; level: Uint8Array; flags: Uint8Array }

export function readCells(raw: Uint8Array, g: Land['grid']): Cells {
  const n = g.nx * g.ny;
  if (raw.length !== 8 * n) throw new Error('land.kdt не відповідає land.json');
  const col = (k: number) => raw.subarray(k * n, (k + 1) * n);
  return { n, district: col(0), closed: col(1), industry: col(2), garages: col(3), vacant: col(4), free: col(5), level: col(6), flags: col(7) };
}

export const SOME = 20;                          // від якої частки площі, %, квадрат показує резерв (≈1,25 га)
export const reserveOf = (c: Cells, i: number) => c.industry[i] + c.garages[i] + c.vacant[i];

/** ready — резерв без виявлених обмежень і з добрим транспортом; later — без обмежень, але транспорт слабкий;
 *  limited — на більшій частині резерву є обмеження; closed — вода, заповідне, ліс чи парк; null — зайнято. */
export type Verdict = 'ready' | 'later' | 'limited' | 'closed';
export function verdict(c: Cells, i: number, good: number): Verdict | null {
  if (!c.district[i]) return null;
  const r = reserveOf(c, i);
  if (r >= SOME) return 2 * c.free[i] < r ? 'limited' : c.level[i] >= good ? 'ready' : 'later';
  return c.closed[i] >= 50 ? 'closed' : null;
}

export const LIMITS: [number, keyof Land['limits'], string][] = [[1, 'shore', 'берегова смуга'], [2, 'heritage', 'територія пам’ятки'], [4, 'sanitary', 'поруч промзона'], [8, 'cemetery', 'поруч кладовище']];
export const limitsOf = (flags: number) => LIMITS.filter(([b]) => flags & b).map(([, , t]) => t);

/** Оцінка, а не обмір: від 1000 га округлюємо до десятків. */
export const roundHa = (v: number) => (v >= 1000 ? Math.round(v / 10) * 10 : v >= 10 ? Math.round(v) : Math.round(v * 10) / 10);

const NAMES: Record<string, string> = { water: 'Вода', nature: 'Природно-заповідний фонд', green: 'Ліси, парки й сквери', used: 'Зайнято', building: 'Уже будується',
  industry: 'Промзони', garages: 'Гаражі', vacant: 'Вільні ділянки', shore: 'Берегова смуга', heritage: 'Територія пам’ятки', sanitary: 'Відступ від промзони', cemetery: 'Відступ від кладовища' };
export function landCsv(d: Land): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`, row = (t: string, v: number[]) => [q(t), ...v.map((x) => String(x).replace('.', ','))].join(';');
  const part = (t: string, r: Reserve) => [row(`${t}, га`, r.all), row(`${t}: без виявлених обмежень, га`, r.free), row(`${t}: без обмежень і з добрим транспортом, га`, r.ready)];
  return [['Показник', 'Київ', ...d.districts].map(q).join(';'), row('Площа, га', d.city_ha),
    ...Object.entries(d.classes).map(([k, v]) => row(`${NAMES[k]}, га`, v)),
    ...part('Резерв разом', d.total), ...KINDS.flatMap((k) => part(NAMES[k], d.reserve[k])),
    ...Object.entries(d.limits).map(([k, v]) => row(`Обмеження резерву: ${NAMES[k].toLowerCase()}, га`, v)),
    ...Object.entries(d.near_industry).map(([m, v]) => row(`Мешканці не далі за ${m} м від промзони`, v))].join('\r\n');
}
