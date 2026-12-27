// Звернення до 1551: зведення за рік і порівняння зі стратегією міста. Чисті функції без DOM, їх перевіряє tests/appeals.test.ts.
import { stateOf, type Goal } from './goals-core.ts';

export interface Theme { id: string; title: string; goals: string[]; note?: string }
/** Числа теми за місяць: [без району, район 1…10]. */
export interface Month { month: string; all: number; themes: Record<string, number[]>; contents: [number, number][] }
export interface Appeals { source: { title: string; url: string }; districts: string[]; themes: Theme[]; contents: [number, string][]; months: Month[] }
export interface Row {
  theme: Theme; count: number; share: number;    // за рік у місті: кількість і частка від усіх звернень
  months: number[]; top: [string, number][];
  rate: number[] | null;                         // на 1000 мешканців: місто, райони 1…10; null, якщо район здебільшого невідомий
}

export const WINDOW = 12;
export const OTHER = 'other';
/** Менша частка звернень із відомим районом не дає чесно порівняти райони. */
const LOCATED = 0.7;
const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);

export const lastYear = (a: Appeals) => a.months.slice(-WINDOW);

/** Теми від найчастішої; residents — мешканці районів у порядку a.districts. */
export function rows(a: Appeals, residents: number[]): Row[] {
  const year = lastYear(a), all = sum(year.map((m) => m.all));
  return a.themes.map((theme, t) => {
    const by = a.districts.map((_, d) => sum(year.map((m) => m.themes[theme.id][d + 1])));
    const months = year.map((m) => sum(m.themes[theme.id])), count = sum(months), known = sum(by);
    const what = new Map<string, number>();
    for (const m of year) for (const [i, n] of m.contents) if (a.contents[i][0] === t) what.set(a.contents[i][1], (what.get(a.contents[i][1]) ?? 0) + n);
    return {
      theme, count, share: count / all, months, top: [...what].sort((x, y) => y[1] - x[1]).slice(0, 3),
      rate: known / count < LOCATED ? null : [known / sum(residents), ...by.map((n, d) => n / residents[d])].map((v) => 1000 * v),
    };
  }).sort((x, y) => y.count - x.count);
}

/** Що про тему каже стратегія: показники за назвою. */
export const goalsOf = (t: Theme, goals: Goal[]) => t.goals.map((title) => goals.find((g) => g.title === title)).filter((g): g is Goal => !!g);

/** Чи збігаються цілі зі скаргами: частка звернень у темах без жодного показника, з виконаним планом і з невиконаним. */
export function match(all: Row[], goals: Goal[]) {
  const out = { none: 0, met: 0, behind: 0 };
  for (const r of all) {
    const g = goalsOf(r.theme, goals);
    out[!g.length ? 'none' : g.every((x) => stateOf(x) === 'met') ? 'met' : 'behind'] += r.share;
  }
  return out;
}

/** Теми, про які в районі k пишуть помітно частіше, ніж у місті. */
export const louder = (all: Row[], k: number, n = 3) => all.filter((r) => r.rate && r.rate[k] >= 1.25 * r.rate[0] && r.rate[k] - r.rate[0] >= 1)
  .sort((x, y) => (y.rate![k] - y.rate![0]) - (x.rate![k] - x.rate![0])).slice(0, n);
