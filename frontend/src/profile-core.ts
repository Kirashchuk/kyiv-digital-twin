// Стратегічний профіль: порівняння району з містом. Чисті функції без DOM, їх перевіряє tests/profile.test.ts.
export interface Indicator {
  id: string; dir: string; title: string; unit: string; about: string; src: string; digits: number;
  better: 1 | -1 | 0;                            // 1 — більше краще, −1 — менше краще, 0 — опис без оцінки
  paint?: string;                                // що показати по будинках (paint.ts); без нього карта фарбує райони
  values: number[];                              // місто, далі райони в порядку Profile.districts
  rank: number[];                                // місце району серед районів, 1 — найкраще
}
export interface Profile {
  generated_at: string; month: string; districts: string[]; directions: [string, string][]; indicators: Indicator[];
  stale: string[]; dates: { buildings: string; transit: string }; population_note: string;
}
export interface Month {
  month: string; date: string; values: Record<string, number[]>; stale: string[];
  counts?: Record<string, number>;               // скільки об'єктів послуги було тоді в джерелі
}
export interface History { districts: string[]; bits?: string[]; months: Month[] }

/** Розкид районів навколо значення міста: спільна міра, щоб порівнювати відсотки з іншими одиницями. */
export const spread = (i: Indicator) => Math.sqrt(i.values.slice(1).reduce((s, v) => s + (v - i.values[0]) ** 2, 0) / (i.values.length - 1)) || 1;

/** Наскільки район k (від 1) кращий (+) чи гірший (−) за місто, у розкидах; для описових показників 0. */
export const edge = (i: Indicator, k: number) => (i.better * (i.values[k] - i.values[0])) / spread(i);

/** Чи відмінність від міста варта уваги: і на тлі інших районів, і сама по собі (для відсотків — від 3 пунктів). */
export const notable = (i: Indicator, k: number) => Math.abs(edge(i, k)) >= 0.4 && (i.unit !== '%' || Math.abs(i.values[k] - i.values[0]) >= 3);

/** Найсильніші й найслабші показники району: лише помітні відмінності від міста, не більш як n. */
export function sides(all: Indicator[], k: number, n = 3) {
  const by = all.filter((i) => notable(i, k)).map((i) => ({ i, e: edge(i, k) }));
  return {
    strong: by.filter((x) => x.e > 0).sort((a, b) => b.e - a.e).slice(0, n).map((x) => x.i),
    weak: by.filter((x) => x.e < 0).sort((a, b) => a.e - b.e).slice(0, n).map((x) => x.i),
  };
}

export const num = (v: number, digits: number) => v.toLocaleString('uk-UA', { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const withUnit = (i: Indicator, v: number) => `${num(v, i.digits)}\u00a0${i.unit}`;
/** Коротко, для клітинки таблиці. */
export const short = (i: Indicator, v: number) => num(v, i.unit === '%' || v >= 10 ? 0 : 1);

/** П'ять рівних за кількістю районів груп: номер групи кожного району, 0 — найменші значення. */
export function groups(values: number[], steps = 5): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  return values.map((v) => Math.min(steps - 1, Math.floor((sorted.indexOf(v) * steps) / values.length)));
}

export function toCsv(p: Profile): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const dir = new Map(p.directions), better = { 1: 'більше краще', '-1': 'менше краще', 0: 'без оцінки' } as Record<string, string>;
  return [['Напрям', 'Показник', 'Одиниця', 'Оцінка', 'Київ', ...p.districts, 'Пояснення', 'Джерело', 'Місяць'].map(q).join(';'),
    ...p.indicators.map((i) => [q(dir.get(i.dir)!), q(i.title), q(i.unit), q(better[i.better]), ...i.values.map((v) => String(v).replace('.', ',')), q(i.about), q(i.src), p.month].join(';'))].join('\r\n');
}
