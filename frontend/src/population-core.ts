// «Стратегія» → «Населення»: три варіанти до 2034 року (tools/build_population.py → access/population.json). Чисті функції без DOM.
export type Variant = 'low' | 'mid' | 'high';
export type Paths = Record<Variant, number[]>;
export interface DistrictNow { population: number; kids: number; pupils: number | null; class: number; shelter_pct: number | null }
export interface Population {
  generated_at: string; years: number[]; variants: Variant[];
  population: Paths & { stat2022: number; checks: { pupils: number; deaths: number }; city_claim: number };
  births: Record<string, number>;
  kindergarten: Paths & { past: Record<string, number>; capacity: number; shelter_places: number; design: number; rate: number; check: Record<string, number> };
  school: Paths & { first_grade: number; stay: Record<Variant, number>; senior_range: [number, number] };
  shelter: { capacity: number; date: string };
  districts: Record<string, DistrictNow>;
  sources: { title: string; url: string }[];
}
export const VARIANT: Record<Variant, string> = { low: 'нижній', mid: 'середній', high: 'верхній' };
const last = (a: number[]) => a[a.length - 1];

/** Скільки місць в укриттях бракує до «місце для кожного»: на початку й наприкінці, за варіантами. */
export const shelterGap = (p: Population, v: Variant) => ({ now: Math.max(0, p.population[v][0] - p.shelter.capacity), then: Math.max(0, last(p.population[v]) - p.shelter.capacity) });
/** У скільки разів зміниться число до останнього року. */
export const growth = (path: number[]) => last(path) / path[0];

/** Район за припущення, що його частка в місті не зміниться: [нижній, середній, верхній]. */
export function district(p: Population, name: string) {
  const d = p.districts[name], share = d.population / p.population.stat2022;
  const of = (f: (v: Variant) => number) => p.variants.map(f) as [number, number, number];
  return {
    now: of((v) => p.population[v][0] * share), then: of((v) => last(p.population[v]) * share),
    kids: of((v) => (last(p.kindergarten[v]) / p.kindergarten.past['2025']) * d.kids),
    pupils: d.pupils == null ? null : of((v) => d.pupils! * growth(p.school[v])),
  };
}

export function populationCsv(p: Population): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const rows: [string, Paths][] = [['Мешканці на початок року', p.population], ['Вихованці комунальних садків', p.kindergarten], ['Учні комунальних шкіл', p.school]];
  return [['Показник', 'Варіант', ...p.years.map(String)].map(q).join(';'),
    ...rows.flatMap(([t, x]) => p.variants.map((v) => [q(t), q(VARIANT[v]), ...x[v]].join(';'))),
    [q('Місць в укриттях бракує'), q(VARIANT.mid), ...p.population.mid.map((n) => Math.max(0, n - p.shelter.capacity))].join(';')].join('\r\n');
}
