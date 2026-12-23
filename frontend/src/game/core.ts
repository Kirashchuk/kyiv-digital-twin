// Хід гри: проєкти, час, гроші, довіра громади, цілі місії. Усі зміни міста — це список проєктів: збереження,
// посилання і скасування просто проходять його від початку (rebuild). Без інтерфейсу й карти — перевіряється тестами.
import { BRIDGE_M, CONVERT_SHARE, DEMOLISH_M2, INCOME, M2_PER_PERSON, PARK_MIN_HA, RESETTLE, toolOf, type Goal, type Mission, type Placed } from './rules.ts';
import { sampleLine, World, type Kpi, type XY } from './world.ts';
import { area, centroid } from './shapes.ts';

/** Наявна будівля на момент рішення: усе, що треба, щоб повторити його без тайлів карти. */
export interface Old { oid: number; p: XY; area: number; floors: number; people: number; serves: [string, XY][] }
/** Новий будинок: контур (метри) і поверхи. */
export interface Block { ring: XY[]; floors: number }

export type Spec =
  | { k: 'home'; tool: string; blocks: Block[]; clears: Old[]; green: number } // green — м² зелені, яку займе забудова
  | { k: 'service'; tool: string; ring: XY[]; at: XY; floors: number; clears: Old[]; green: number }
  | { k: 'park'; ring: XY[]; clears: Old[]; green: number }                                 // green — м² нової зелені
  | { k: 'path'; line: XY[]; bridge: number; over?: XY[][] }                                // bridge — метрів містком, over — де саме
  | { k: 'clear'; clears: Old[] }
  | { k: 'raise'; old: Old; floors: number }
  | { k: 'convert'; tool: string; old: Old; take: number };                                   // take — скільки мешканців переїде

export interface Project {
  id: number; spec: Spec; at: number; ready: number; done: boolean;
  cost: number;
  homes: { i: number; cap: number; now: number }[];   // житло проєкту: номер у World, місткість, скільки вже заселено
  into: number;                                       // скільком мешканцям послуга ввійшла в норму
}
export type Event = { kind: 'done' | 'trust' | 'goal' | 'win' | 'late' | 'info'; text: string; p?: XY };

export const START_YEAR = 2027;
export const MONTHS = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень', 'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень'];
export const dateOf = (m: number) => `${MONTHS[((m % 12) + 12) % 12]} ${START_YEAR + Math.floor(m / 12)}`;
const FILL_MONTHS = 10;             // за стільки місяців новий будинок заселяється в доброму місці
export const TRUST_MIN = 25;        // нижче громада не дає зносити й ущільнювати
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const floorArea = (o: { area: number; floors: number }) => o.area * Math.max(1, o.floors);

/** Квадратних метрів і мешканців у нових будинках. */
export const capacityOf = (b: Block) => Math.round((Math.abs(area(b.ring)) * b.floors) / M2_PER_PERSON);

export interface Price { cost: number; months: number; moved: number }
/** Скільки мешканців переїде, якщо зробити послугу в житловому будинку: для амбулаторії — перший поверх, для укриття — ніхто. */
export const takeOf = (tool: string, o: Old) => (tool === 'clinic' ? Math.round(o.people / Math.max(1, o.floors)) : tool === 'shelter' || tool === 'heating' ? 0 : o.people);
/** Скільки коштує і триває рішення. */
export function priceOf(s: Spec): Price {
  const clears = 'clears' in s ? s.clears : [], moved = s.k === 'convert' ? s.take : clears.reduce((a, o) => a + o.people, 0);
  let cost = moved * RESETTLE, months = 0;
  cost += clears.reduce((a, o) => a + floorArea(o) * DEMOLISH_M2, 0);
  if (s.k === 'home') months = toolOf(s.tool).months;
  if (s.k === 'service') { const t = toolOf(s.tool); cost += t.cost; months = t.months; }
  if (s.k === 'convert') { const t = toolOf(s.tool); cost += t.cost * CONVERT_SHARE; months = Math.ceil(t.months * CONVERT_SHARE); }
  if (s.k === 'park') { const t = toolOf('park'), ha = Math.abs(area(s.ring)) / 1e4; cost += t.cost * ha; months = Math.round(t.months * clamp(ha, 0.5, 3)); }
  if (s.k === 'path') { const t = toolOf('path'), L = lengthOf(s.line); cost += (t.cost * (L - s.bridge)) / 1000 + s.bridge * BRIDGE_M; months = s.bridge > 0 ? 14 : t.months; }
  if (s.k === 'raise') months = 10;
  return { cost, months, moved };
}
export const lengthOf = (l: XY[]) => l.slice(1).reduce((a, p, i) => a + Math.hypot(p[0] - l[i][0], p[1] - l[i][1]), 0);

export function titleOf(s: Spec): string {
  if (s.k === 'home') { const n = s.blocks.length; return n > 1 ? `Квартал, ${n} буд.` : `Будинок, ${s.blocks[0].floors} пов.`; }
  if (s.k === 'service') return toolOf(s.tool).title;
  if (s.k === 'park') { const ha = Math.abs(area(s.ring)) / 1e4; return `${ha >= PARK_MIN_HA ? 'Парк' : 'Сквер'}, ${ha.toLocaleString('uk-UA', { maximumFractionDigits: ha < 1 ? 2 : 1 })} га`; }
  if (s.k === 'path') return `${s.bridge > 0 ? 'Стежка з містком' : 'Стежка'}, ${Math.round(lengthOf(s.line))} м`;
  if (s.k === 'clear') return s.clears.length > 1 ? `Знесено будівель: ${s.clears.length}` : 'Знесено будівлю';
  if (s.k === 'raise') return `Надбудова до ${s.floors} пов.`;
  return `${toolOf(s.tool).title} у наявній будівлі`;
}
/** Де проєкт на карті. */
export function whereOf(s: Spec): XY {
  if (s.k === 'home') return centroid(s.blocks[0].ring);
  if (s.k === 'service') return s.at;
  if (s.k === 'park') return centroid(s.ring);
  if (s.k === 'path') return s.line[Math.floor(s.line.length / 2)];
  if (s.k === 'clear') return s.clears[0].p;
  return s.old.p;
}

export class Game {
  readonly world: World;
  mission: Mission;
  district: number;
  month = 0;
  money: number;
  trust = 60;
  projects: Project[] = [];
  /** Переселені, які чекають на житло: нові будинки спершу заселяють вони. */
  waiting = 0;
  start: Kpi; now: Kpi;
  history: { month: number; quality: number; people: number; money: number; trust: number }[] = [];
  won: number | null = null;        // місяць перемоги
  /** Миттєве будівництво — у вільній грі. */
  instant: boolean;
  /** Що змінилося на карті відносно тайлів двійника. */
  gone = new Set<number>();
  raised = new Map<number, number>();
  private nextId = 1;

  constructor(world: World, mission: Mission, district: number) {
    this.world = world; this.mission = mission; this.district = district;
    this.money = mission.money; this.instant = mission.months === null;
    world.reset();
    this.start = this.now = world.kpi(district);
    this.log();
  }
  /** У вільній грі показники можна дивитися для будь-якого району: start — яким він був до змін. */
  watch(district: number) {
    this.district = district;
    this.start = (this.before ??= Array.from({ length: 11 }, () => null as Kpi | null))[district] ?? this.untouched(district);
    this.refresh();
  }
  private before: (Kpi | null)[] | null = null;
  private untouched(d: number): Kpi {
    const kept = this.projects;
    if (kept.length) { this.projects = []; this.rebuild(); }
    const k = (this.before![d] = this.world.kpi(d));
    if (kept.length) { this.projects = kept; this.rebuild(); }
    return k;
  }
  private log() { this.history.push({ month: this.month, quality: this.now.quality, people: this.now.people, money: this.money, trust: this.trust }); }
  get rich() { return !isFinite(this.money); }
  income() { return this.now.people * INCOME; }

  /** Чому рішення не можна прийняти; null — можна. */
  refusal(s: Spec): string | null {
    const { cost, moved } = priceOf(s);
    if (cost > this.money) return `Бракує ${money(cost - this.money)}`;
    if (this.trust < TRUST_MIN && !this.rich && (moved > 0 || s.k === 'home' || s.k === 'raise')) return 'Громада не довіряє: спершу зробіть щось корисне для мешканців';
    if (s.k === 'service' || s.k === 'convert') {
      const t = toolOf(s.tool), p = s.k === 'service' ? s.at : s.old.p;
      if (t.minPeople) {
        const n = this.world.peopleAround(p[0], p[1], 500);
        if (n < t.minPeople) return `Бізнес не відкриється: у межах 500 м живе ${Math.round(n)}, треба від ${t.minPeople}`;
      }
    }
    return null;
  }

  begin(spec: Spec): Project {
    const { cost, months, moved } = priceOf(spec);
    const p: Project = { id: this.nextId++, spec, at: this.month, ready: this.month + (this.instant ? 0 : months), done: false, cost, homes: [], into: 0 };
    this.projects.push(p);
    this.money -= cost;
    if (moved) { this.waiting += moved; this.trust -= clamp((moved / Math.max(1, this.now.people)) * 2500, 1, 20); }
    if (spec.k === 'home' || spec.k === 'raise') {              // ущільнення: сусіди в межах 200 м
      const w = whereOf(spec), near = this.world.peopleAround(w[0], w[1], 200);
      this.trust -= clamp(near / 700, 0, 4);
    }
    if ((spec.k === 'home' || spec.k === 'service') && spec.green > 500) this.trust -= clamp(spec.green / 1500, 0, 12);   // вирубані дерева
    this.trust = clamp(this.trust, 0, 100);
    this.break(spec);
    if (p.ready <= this.month) this.finish(p);
    this.refresh();
    return p;
  }

  /** Знесення — одразу з початком проєкту. */
  private break(s: Spec) {
    const w = this.world;
    const drop = (o: Old) => {
      this.gone.add(o.oid);
      if (w.people[o.oid] > 0) w.settle(o.oid, 0);
      for (const svc of new Set(o.serves.map(([id]) => id))) w.close(svc, o.serves.filter(([id]) => id === svc).map(([, p]) => p));
    };
    if ('clears' in s) s.clears.forEach(drop);
    if (s.k === 'convert' && s.take) w.settle(s.old.oid, Math.max(0, w.people[s.old.oid] - s.take));
    if ((s.k === 'home' || s.k === 'service') && s.green > 0) w.addGreen(s.k === 'home' ? s.blocks.map((b) => centroid(b.ring)) : [s.at], -s.green);
  }

  /** Завершення: об'єкт починає працювати. */
  private finish(p: Project) {
    const s = p.spec, w = this.world;
    p.done = true;
    const open = (svc: string, pts: XY[], places?: number) => { p.into = Math.round(w.gain(svc, pts, 0).into); w.open(svc, pts, places); };
    if (s.k === 'service') { const t = toolOf(s.tool); if (t.svc) open(t.svc, [s.at], t.places); }
    if (s.k === 'convert') { const t = toolOf(s.tool); if (t.svc) open(t.svc, [s.old.p], t.places); }
    if (s.k === 'park') {
      const edge = sampleLine([...s.ring, s.ring[0]], 40);
      if (Math.abs(area(s.ring)) / 1e4 >= PARK_MIN_HA) open('park', edge);
      if (s.green > 0) w.addGreen(sampleLine([...s.ring, s.ring[0]], 80), s.green);
    }
    if (s.k === 'path') w.connect([s.line]);
    if (s.k === 'home') for (const b of s.blocks) {
      const c = centroid(b.ring), i = w.addHome(c[0], c[1], b.floors, 0);
      if (i >= 0) p.homes.push({ i, cap: capacityOf(b), now: 0 });
    }
    if (s.k === 'raise') {
      this.raised.set(s.old.oid, s.floors);
      w.setFloors(s.old.oid, s.floors);
      const add = Math.round(((s.floors - s.old.floors) * s.old.area) / M2_PER_PERSON);
      p.homes.push({ i: s.old.oid, cap: add, now: 0 });
    }
    if (this.instant) for (const h of p.homes) this.moveIn(h, h.cap);
    if (p.into > 0) this.trust = clamp(this.trust + clamp(p.into / 900, 0.3, 4), 0, 100);
  }
  private moveIn(h: Project['homes'][number], n: number) {
    n = Math.min(n, h.cap - h.now);
    if (n <= 0) return;
    h.now += n;
    this.world.settle(h.i, this.world.people[h.i] + n);
    this.waiting = Math.max(0, this.waiting - n);
  }

  refresh() { this.now = this.world.kpi(this.district); }

  /** Один місяць. */
  tick(): Event[] {
    const out: Event[] = [];
    this.month++;
    this.money += this.income();
    let dirty = false;
    for (const p of this.projects) {
      if (!p.done && p.ready <= this.month) {
        this.finish(p); dirty = true;
        out.push({ kind: 'done', text: `${titleOf(p.spec)}: готово${p.into ? `, у нормі ще ${folk(p.into)}` : ''}`, p: whereOf(p.spec) });
      }
      if (p.done) for (const h of p.homes) if (h.now < h.cap) {
        // у місце, де всього вистачає, люди їдуть швидше
        const q = this.world.qualityOf(h.i, 1);
        this.moveIn(h, Math.ceil((h.cap / FILL_MONTHS) * clamp((q - 45) / 35, 0.3, 1.2) * (this.waiting > 0 ? 1.5 : 1)));
        dirty = true;
      }
    }
    if (dirty) this.refresh();
    // довіра тягнеться до рівня, який відповідає змінам якості життя від початку гри
    const target = clamp(60 + (this.now.quality - this.start.quality) * 6 - (this.waiting / Math.max(1, this.now.people)) * 400, 5, 95);
    this.trust += (target - this.trust) * 0.05;
    if (this.trust < TRUST_MIN && this.history.at(-1)!.trust >= TRUST_MIN) out.push({ kind: 'trust', text: 'Довіра громади впала: зносити й ущільнювати поки не дадуть' });
    this.log();
    if (this.won === null && this.mission.goals.length) {
      if (this.goals().every((g) => g.ok)) { this.won = this.month; out.push({ kind: 'win', text: `Місію «${this.mission.title}» виконано` }); }
      else if (this.month === this.mission.months) out.push({ kind: 'late', text: 'Час вийшов. Можна грати далі, але без зірок' });
    }
    return out;
  }

  goals(): { text: string; ok: boolean; share: number; now: string }[] {
    return this.mission.goals.map((g) => goalState(g, this));
  }
  /** Зірки: виконано; з довірою від 60; і раніше, ніж за три чверті строку. */
  stars(): number {
    if (this.won === null || (this.mission.months && this.won > this.mission.months)) return 0;
    const t = this.history.find((h) => h.month === this.won)?.trust ?? 0;
    return 1 + (t >= 60 ? 1 : 0) + (this.won <= this.mission.months! * 0.75 ? 1 : 0);
  }

  /** Прибрати проєкт: гроші повертаються, місто перераховується без нього. */
  cancel(id: number): boolean {
    const p = this.projects.find((q) => q.id === id);
    if (!p) return false;
    // пізніші рішення могли спиратися на це (наприклад, будинок на розчищеному місці)
    this.projects = this.projects.filter((q) => q !== p);
    this.money += p.done && !this.instant ? 0 : p.cost;
    this.rebuild();
    return true;
  }
  /** Чи можна ще скасувати з поверненням грошей. */
  refundable(p: Project) { return this.instant || !p.done; }

  /** Перерахувати місто за списком проєктів. */
  rebuild() {
    const w = this.world, { money, trust } = this;
    w.reset(); this.gone.clear(); this.raised.clear(); this.waiting = 0;
    for (const p of this.projects) {
      const filled = p.homes.map((h) => h.now), into = p.into;
      this.waiting += priceOf(p.spec).moved;
      this.break(p.spec);
      p.homes = [];
      if (!p.done) continue;
      this.finish(p);
      if (into) p.into = into;
      p.homes.forEach((h, i) => { const n = filled[i] ?? 0; w.settle(h.i, w.people[h.i] + n - h.now); h.now = n; });
      this.waiting = Math.max(0, this.waiting - filled.reduce((a, b) => a + b, 0));
    }
    this.money = money; this.trust = trust;
    this.refresh();
  }

  // ---------------------------------------------------------------- збереження
  save(): Saved {
    const r = (v: number) => Math.round(v * 10) / 10;
    return { v: 1, mission: this.mission.id, month: this.month, money: this.rich ? null : r(this.money), trust: r(this.trust), won: this.won,
      projects: this.projects.map((p) => [p.spec, p.at, p.ready, p.done ? 1 : 0, r(p.cost), p.homes.map((h) => h.now), p.into]),
      history: this.history.filter((_, i, a) => a.length < 60 || i % 6 === 0 || i === a.length - 1).map((h) => [h.month, r(h.quality), Math.round(h.people), this.rich ? 0 : Math.round(h.money), Math.round(h.trust)]) };
  }
  load(s: Saved) {
    this.month = s.month; this.money = s.money ?? Infinity; this.trust = s.trust; this.won = s.won;
    this.projects = s.projects.map(([spec, at, ready, done, cost, filled, into]) =>
      ({ id: this.nextId++, spec, at, ready, done: !!done, cost, homes: filled.map((now) => ({ i: 0, cap: now, now })), into }));
    this.history = s.history.map(([month, quality, people, m, trust]) => ({ month, quality, people, money: this.rich ? Infinity : m, trust }));
    this.rebuild();
  }
}
export interface Saved { v: 1; mission: string; month: number; money: number | null; trust: number; won: number | null;
  projects: [Spec, number, number, number, number, number[], number][]; history: [number, number, number, number, number][] }

const pc = (v: number) => `${(v * 100).toLocaleString('uk-UA', { maximumFractionDigits: 1 })} %`;
const num = (v: number, d = 0) => v.toLocaleString('uk-UA', { maximumFractionDigits: d });
const PLURAL = new Intl.PluralRules('uk');
/** «1 мешканець», «4 231 мешканець», «2 мешканці», «5 мешканців»; words — інший відмінок чи слово. */
export const folk = (v: number, words: [string, string, string] = ['мешканець', 'мешканці', 'мешканців']) => {
  const c = PLURAL.select(Math.round(v));
  return `${num(v)} ${words[c === 'one' ? 0 : c === 'few' ? 1 : 2]}`;
};
/** «284 млн грн», «1,2 млрд грн». */
export const money = (m: number) => (!isFinite(m) ? 'без обмежень' : Math.abs(m) < 0.05 ? '0 грн' : Math.abs(m) >= 1000 ? `${num(m / 1000, 1)} млрд грн` : `${num(m, Math.abs(m) < 10 ? 1 : 0)} млн грн`);

function goalState(g: Goal, game: Game): { text: string; ok: boolean; share: number; now: string } {
  const { now, start } = game;
  if (g.kind === 'within') {
    const s = game.world.service(g.svc), v = now.within[g.svc], v0 = start.within[g.svc];
    return { text: `${s.title} у межах норми: ${pc(g.value)}`, ok: v >= g.value - 1e-6, share: clamp((v - v0) / (g.value - v0), 0, 1), now: pc(v) };
  }
  if (g.kind === 'people') { const d = now.people - start.people; return { text: `Нових мешканців: ${num(g.value)}`, ok: d >= g.value, share: clamp(d / g.value, 0, 1), now: num(Math.max(0, d)) }; }
  if (g.kind === 'needs') return { text: `Послуг у нормі на мешканця: ${num(g.value, 1)}`, ok: now.needs >= g.value, share: clamp((now.needs - start.needs) / (g.value - start.needs), 0, 1), now: num(now.needs, 2) };
  if (g.kind === 'quality') {
    const d = now.quality - start.quality - g.delta;
    return { text: g.delta ? `Якість життя: +${num(g.delta, 1)}` : 'Якість життя не нижча, ніж на початку', ok: d >= -0.05, share: d >= -0.05 ? 1 : clamp(1 + d / 3, 0, 1), now: num(now.quality, 1) };
  }
  const short = (['kindergarten', 'school'] as Placed[]).map((k) => now.places[k]).map((p) => Math.max(0, p.need - p.have));
  const need = now.places.kindergarten.need + now.places.school.need;
  return { text: 'Місць у садках і школах вистачає', ok: short[0] + short[1] <= 0, share: clamp(1 - ((short[0] + short[1]) / need) * 20, 0, 1),
    now: short[0] + short[1] ? `бракує ${num(short[0])} і ${num(short[1])}` : 'вистачає' };
}
