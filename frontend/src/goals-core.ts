// Цілі міста: чи досягнуто запланованого на рік і скільки пройдено до цілі 2027 року. Чисті функції без DOM, їх перевіряє tests/goals.test.ts.
/** Значення записано так, як у документах міста: «27,9», «<25», «11–12», «так», «зростання», «–» (даних немає). */
export interface Goal {
  s: string; title: string; unit: string; base: string; plan: string; fact: string; page: number;
  goal?: string;                                 // ціль на 2027 рік, якщо вона є в Плані заходів
  better?: 1 | -1;                               // куди рухатись, коли з бази й плану цього не видно
  state?: State;                                 // для шкал, які не порівняти як числа (кредитний рейтинг)
  note?: string;
  map?: string; short?: string; why?: string;    // показник двійника, який показує цю ціль на карті, коротка назва й чим вимір відрізняється
}
export interface Goals { year: number; sections: [string, string][]; report: Doc; plan: Doc; goals: Goal[] }
interface Doc { title: string; url: string }
/** met — план року виконано; near — краще, ніж у базовому році, але менше за план; back — не краще за базовий рік; none — оцінити не можна. */
export type State = 'met' | 'near' | 'back' | 'none';
export const STATES: State[] = ['met', 'near', 'back', 'none'];

const NUMBER = /\d+(?:,\d+)?/g;
/** Числа з запису документа; діапазон дає обидві межі. */
const nums = (s: string) => (s.match(NUMBER) ?? []).map((x) => +x.replace(',', '.'));
export const value = (s: string): number | null => nums(s)[0] ?? null;

/** Куди має рухатися показник: 1 — вгору, −1 — вниз. */
export function direction(g: Goal): 1 | -1 {
  if (g.better) return g.better;
  if (g.plan === 'зменшення') return -1;
  const b = value(g.base), p = value(g.plan);
  return b != null && p != null && p < b ? -1 : 1;
}

export function stateOf(g: Goal): State {
  if (g.state) return g.state;
  if (g.fact === 'так') return 'met';
  if (g.fact === 'ні') return g.plan === 'так' ? 'back' : 'none';      // строк ще не настав
  const f = value(g.fact), b = value(g.base), up = direction(g);
  if (f == null) return 'none';
  const bounds = nums(g.plan);
  if (!bounds.length) return b == null ? 'none' : (f - b) * up > 0 ? 'met' : 'back';   // «тенденція до зростання / зменшення»
  const plan = up > 0 ? Math.min(...bounds) : Math.max(...bounds);     // діапазон: досить ближчої межі
  if ((f - plan) * up >= 0) return 'met';
  return b != null && (f - b) * up > 0 ? 'near' : 'back';
}

/** Місце значення на шляху від базового року (0) до цілі 2027 року (1); null — шляху немає. */
export function along(g: Goal, s: string): number | null {
  const b = value(g.base), t = g.goal ? value(g.goal) : null, v = value(s);
  return b == null || t == null || v == null || t === b ? null : (v - b) / (t - b);
}

export function tally(goals: Goal[]): Record<State, number> {
  const n = { met: 0, near: 0, back: 0, none: 0 };
  for (const g of goals) n[stateOf(g)]++;
  return n;
}

const UNIT_AFTER = new Set(['%', 'км']);
/** Число з одиницею, якщо вона коротка; довгу одиницю подають окремо. */
export const show = (g: Goal, s: string) => (UNIT_AFTER.has(g.unit) && /\d/.test(s) ? `${s}\u00a0${g.unit}` : s);
