// Черговість вкладень: що будувати першим за наявного бюджету (tools/build_invest.ts). Чисті функції без DOM, їх перевіряє tests/invest.test.ts.
import { growth, type Population, type Variant } from './population-core.ts';

/** Місця одного напряму за спаданням користі: gain — мешканці, яким не допомогли попередні місця цього ж напряму. */
export interface Sites { lon: number[]; lat: number[]; gain: number[]; district: number[]; oid: number[]; land?: number[] }
export interface Kind {
  id: string; one: string; about: string;
  per: 'object' | 'person'; cost: [number, number];              // найнижча й найвища ціна: за об'єкт чи за місце в укритті, грн
  capacity?: number;                                             // місць в одному підвалі (для укриттів)
  change?: 'kindergarten' | 'school';                            // чий прогноз до 2034 року міняє потребу
  land?: boolean;                                                // чи перевіряється вільна земля поруч
  note?: string; sources: [string, string][];
  beyond: number; sites: Sites;
}
/** access/invest.json */
export interface Invest {
  generated_at: string; prices_at: string; districts: string[]; min_gain: number; max_sites: number;
  budget: { year: number; capital: number; title: string; url: string }; kinds: Kind[];
}
/** people — найбільше мешканців на гривню; fair — напрямам порівну грошей. */
export type Rule = 'people' | 'fair';
export interface Choice { budget: number; district: number; rule: Rule; weight: Record<string, number> }
/** k — номер напряму, i — номер місця в ньому. */
export interface Item { k: number; i: number; gain: number; cost: number; score: number }
/** Одна сукупність припущень: ціна кожного напряму, зміна потреби до 2034 року, множник до ваги. */
export interface World { price: number[]; need: number[]; tilt: number[] }

/** Середня ціна: ціни відрізняються в рази, тож середина береться на шкалі відношень. */
export const middle = ([lo, hi]: [number, number]) => Math.sqrt(lo * hi);
const need = (d: Invest, p: Population, v: Variant) => d.kinds.map((k) => growth(p[k.change ?? 'population'][v]));
export const usual = (d: Invest, p: Population): World => ({ price: d.kinds.map((k) => middle(k.cost)), need: need(d, p, 'mid'), tilt: d.kinds.map(() => 1) });

/** Перша черга: об'єкти в тому порядку, у якому їх варто брати, доки вистачає грошей. Що не вміщається, пропускається. */
export function queue(d: Invest, w: World, c: Choice): Item[] {
  const lists = d.kinds.map((kind, k) => {
    const s = kind.sites, out: Item[] = [], weight = (c.weight[kind.id] ?? 1) * w.tilt[k];
    if (weight > 0) for (let i = 0; i < s.gain.length; i++) {
      if (c.district && s.district[i] !== c.district) continue;
      const gain = s.gain[i], each = kind.per === 'person';       // ціна за людину: усі місця рівні, і першим іде більше
      out.push({ k, i, gain, cost: w.price[k] * (each ? gain : 1), score: ((each ? 1 : gain) * weight * w.need[k]) / w.price[k] });
    }
    return out;
  });
  const first = (a: Item, b: Item) => b.score - a.score || b.gain - a.gain;
  const chosen: Item[] = [];
  let left = c.budget;
  if (c.rule === 'people') {
    for (const x of lists.flat().sort(first)) if (x.cost <= left) { chosen.push(x); left -= x.cost; }
    return chosen;
  }
  // порівну: щоразу черга напряму, який поки отримав найменше грошей на одиницю ваги
  const spent = lists.map(() => 0), at = lists.map(() => 0);
  for (;;) {
    let best = -1;
    for (let k = 0; k < lists.length; k++) {
      while (at[k] < lists[k].length && lists[k][at[k]].cost > left) at[k]++;
      const x = lists[k][at[k]];
      if (x && (best < 0 || spent[k] < spent[best] || (spent[k] === spent[best] && first(x, lists[best][at[best]]) < 0))) best = k;
    }
    if (best < 0) return chosen;
    const x = lists[best][at[best]++];
    chosen.push(x); left -= x.cost;
    spent[best] += x.cost / ((c.weight[d.kinds[best].id] ?? 1) * w.tilt[best]);
  }
}

/** Повторювані «випадкові» числа 0…1: ті самі дані завжди дають ту саму відповідь. */
function random(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const TRIES = 200;
export const SURE = 0.8;
const key = (x: { k: number; i: number }) => x.k * 1000 + x.i;
/** У якій частці перевірок об'єкт лишається в першій черзі, якщо ціни, потреба й вага напрямів інші. */
export function robustness(d: Invest, p: Population, c: Choice, tries = TRIES): (x: { k: number; i: number }) => number {
  const rnd = random(2034), low = need(d, p, 'low'), high = need(d, p, 'high'), hits = new Map<number, number>();
  for (let t = 0; t < tries; t++) {
    const v = rnd();                               // прогноз один на всі напрями: місто не може водночас рости й меншати
    const w: World = { price: d.kinds.map(({ cost: [lo, hi] }) => lo * (hi / lo) ** rnd()), need: low.map((x, k) => x + v * (high[k] - x)), tilt: d.kinds.map(() => 4 ** (rnd() - 0.5)) };
    for (const x of queue(d, w, c)) hits.set(key(x), (hits.get(key(x)) ?? 0) + 1);
  }
  return (x) => (hits.get(key(x)) ?? 0) / tries;
}

export interface Row { k: number; count: number; cost: number; gain: number }
/** Підсумок за напрямами, у порядку kinds. Мешканців різних напрямів не можна додавати: це часто ті самі люди. */
export function totals(d: Invest, items: Item[]): Row[] {
  const rows = d.kinds.map((_, k) => ({ k, count: 0, cost: 0, gain: 0 }));
  for (const x of items) { const r = rows[x.k]; r.count++; r.cost += x.cost; r.gain += x.gain; }
  return rows;
}
/** Скільки підвалів середньої місткості потрібно на місце в черзі. */
export const basements = (k: Kind, gain: number) => (k.capacity ? Math.ceil(gain / k.capacity) : 0);

export function investCsv(d: Invest, items: Item[], sure: (x: Item) => number, title: (id: string) => string): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`, n = (v: number, f = 0) => v.toFixed(f).replace('.', ',');
  return [['Черга', 'Напрям', 'Район', 'Широта', 'Довгота', 'Мешканців наблизиться', 'Ціна середня, грн', 'Ціна від, грн', 'Ціна до, грн', 'Лишається в черзі, % перевірок'].map(q).join(';'),
    ...items.map((x, j) => {
      const k = d.kinds[x.k], s = k.sites, m = k.per === 'person' ? x.gain : 1;
      return [j + 1, q(title(k.id)), q(d.districts[s.district[x.i] - 1] ?? ''), n(s.lat[x.i], 5), n(s.lon[x.i], 5), x.gain, n(x.cost), n(k.cost[0] * m), n(k.cost[1] * m), n(100 * sure(x))].join(';');
    })].join('\r\n');
}
