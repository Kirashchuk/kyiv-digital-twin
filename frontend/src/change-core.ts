// Зміни в часі: порівняння двох місяців і довга зміна зелені. Чисті функції без DOM, їх перевіряє tests/change.test.ts.
import type { History, Indicator, Month, Profile } from './profile-core';

export interface Place { kind: 'lost' | 'gained'; ha: number; year: number; district: number; residents: number; lon: number; lat: number; near: string | null }
/** access/green-history.json; масиви — місто, далі райони в порядку districts. */
export interface GreenHistory {
  districts: string[]; before: [number, number]; after: [number, number];
  lost_ha: number[]; gained_ha: number[]; noise_ha: number;
  lost_by_year: Record<string, number[]>; gained_by_year: Record<string, number[]>;
  residents_less: number[]; residents_more: number[]; notable: number;
  places: Place[]; near_people: number; scenes: Record<string, string[]>; attribution: string;
}

const NAMES = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень', 'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень'];
export const monthName = (m: string) => `${NAMES[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
export const nextMonth = (m: string) => { const y = +m.slice(0, 4), n = +m.slice(5, 7); return n === 12 ? `${y + 1}-01` : `${y}-${String(n + 1).padStart(2, '0')}`; };

export interface Move { d: number; trend: 1 | -1 | 0 }
/** Зміна показника; null — у котромусь із місяців немає свіжих даних. trend: 1 — стало краще, −1 — гірше,
 *  0 — без помітної зміни або опис без оцінки. Помітна зміна — від 1 пункту для відсотків, від 5 % значення для інших одиниць. */
export function move(i: Pick<Indicator, 'id' | 'unit' | 'better'>, a: Month, b: Month, k: number): Move | null {
  const x = a.values[i.id]?.[k], y = b.values[i.id]?.[k];
  if (x == null || y == null || a.stale.includes(i.id) || b.stale.includes(i.id)) return null;
  const d = Math.round((y - x) * 10) / 10;
  const big = i.unit === '%' ? Math.abs(d) >= 1 : Math.abs(d) >= 0.05 * Math.max(Math.abs(x), 0.1);
  return { d, trend: (big ? Math.sign(d) * i.better + 0 : 0) as Move['trend'] };
}

/** Чи виконується показник для одного будинку: за бітами послуг і рівнем транспорту + 1. null — по будинках не рахується. */
export function homeTest(i: Pick<Indicator, 'id' | 'paint'>, bits: string[]): ((mask: number, level: number) => boolean) | null {
  if (i.id === 'transit') return (_, level) => level >= 5;                 // рівень 4 і вище
  if (i.id === 'many') { const all = bits.map((b, n) => (b === 'step_free' ? 0 : 1 << n)).reduce((a, b) => a | b, 0); return (mask) => ones(mask & all) >= 10; }
  const bit = bits.indexOf(i.paint?.startsWith('svc:') ? i.paint.slice(4) : i.id);
  return bit < 0 ? null : (mask) => ((mask >> bit) & 1) === 1;
}
const ones = (v: number) => { let n = 0; for (; v; v &= v - 1) n++; return n; };

/** Скільки мешканців здобули й утратили: [місто, райони…]. */
export function tally(n: number, residents: ArrayLike<number>, district: (o: number) => number, was: (o: number) => boolean, now: (o: number) => boolean, districts: number) {
  const got = new Array<number>(districts + 1).fill(0), lost = new Array<number>(districts + 1).fill(0);
  for (let o = 1; o < n; o++) {
    const r = residents[o];
    if (!r) continue;
    const a = was(o), b = now(o);
    if (a !== b) { const t = b ? got : lost; t[0] += r; t[district(o)] += r; }
  }
  return { got, lost };
}

/** Усі записи й зміна зелені одним довгим списком: рядок — показник у місяці. */
export function changesCsv(p: Profile, h: History, g: GreenHistory): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`, n = (v: number) => String(v).replace('.', ',');
  const span = `${g.before[0]}–${g.before[1]} і ${g.after[0]}–${g.after[1]}`;
  const green: [string, string, number[]][] = [['Стійко втрачена зелень', 'га', g.lost_ha], ['Стійко отримана зелень', 'га', g.gained_ha],
    [`Менше зелені біля дому, від ${g.notable} пунктів`, '% мешканців', g.residents_less], [`Більше зелені біля дому, від ${g.notable} пунктів`, '% мешканців', g.residents_more]];
  return [['Період', 'Показник', 'Одиниця', 'Київ', ...h.districts, 'Свіжі дані'].map(q).join(';'),
    ...green.map(([t, u, v]) => [q(span), q(t), q(u), ...v.map(n), q('так')].join(';')),
    ...h.months.flatMap((m) => p.indicators.filter((i) => m.values[i.id]).map((i) => [q(m.month), q(i.title), q(i.unit), ...m.values[i.id].map(n), q(m.stale.includes(i.id) ? 'ні' : 'так')].join(';')))].join('\r\n');
}
