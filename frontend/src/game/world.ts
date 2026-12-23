// Місто гри: мешканці, відстані до 13 послуг і зелень для кожного будинку, які змінюються разом із картою.
// Без інтерфейсу й карти, щоб усе перевірялося тестами. Координати — метри від південно-західного кута меж Києва,
// відстані — ті самі одиниці (10 м) і та сама пішохідна мережа, що в паспорті будинку.
import type { Service } from '../access';
import type { Place, WalkNet } from '../walk-core';
import { GREEN_FULL, MAX_DENSITY, PLACES, QUALITY, type Placed } from './rules.ts';

export type XY = [number, number];
/** Дані двійника на старті: масиви за objectid. */
export interface Source {
  n: number; x: Float32Array; y: Float32Array; residents: ArrayLike<number>; level: Uint8Array; green: Uint8Array;
  services: Service[]; dist: Record<string, Uint8Array>; points: Record<string, { x: Float32Array; y: Float32Array; n: number }>;
  net: WalkNet; people: number;                  // мешканців усього міста — для середньої місткості закладу
}
export interface Kpi {
  people: number; homes: number;
  within: Record<string, number>;                // частка мешканців у межах норми для кожної послуги
  needs: number;                                 // послуг у нормі на мешканця
  quality: number; green: number; density: number;
  places: Record<Placed, { have: number; need: number }>;
}

/** Далі відстань не розрізняємо: 255 = 2,55 км і більше. */
const FAR = 255, STEP = 10, REACH = FAR * STEP;
const EXTRA = 4000;                              // місце для нових будинків
const CELL = 100, W = 700;
const GREEN_R = 300;
const PLACE_KEYS = Object.keys(PLACES) as Placed[];
const code = (m: number) => (m < REACH ? Math.round(m / STEP) : FAR);

export class World {
  readonly src: Source;
  readonly N: number;
  net: WalkNet;
  x: Float32Array; y: Float32Array; level: Uint8Array;
  people: Float32Array; green: Float32Array;
  dist: Record<string, Uint8Array> = {};
  points: Record<string, XY[]> = {};
  /** Місця, додані чи втрачені відносно початку: наявні заклади вважаємо такими, що якраз вистачає на старті. */
  extraPlaces: Record<Placed, { d: number; n: number }[]> = { kindergarten: [], school: [] };
  used = 0;                                      // скільки нових будинків додано
  private baseHomes: Int32Array;
  private grid = new Map<number, number[]>();
  private all = new Map<number, number[]>();     // усі будівлі, зокрема нежитлові, — щоб знати район
  private places: (Place | undefined)[];
  private netPlaces = new Map<string, Place>();
  private startPeople: Float64Array;             // мешканців району на старті (0 — усе місто)
  private crowd = new Float64Array(W * W);       // мешканців у клітинці 100 м
  private crowdSum: Float64Array | null = null;

  constructor(src: Source) {
    this.src = src; this.net = src.net;
    const N = (this.N = src.n + EXTRA);
    this.x = new Float32Array(N); this.y = new Float32Array(N); this.level = new Uint8Array(N);
    this.people = new Float32Array(N); this.green = new Float32Array(N);
    this.places = new Array(N);
    const homes: number[] = [];
    this.startPeople = new Float64Array(64);
    for (let i = 1; i < src.n; i++) if (src.level[i] & 63) {
      const c = Math.floor(src.y[i] / CELL) * W + Math.floor(src.x[i] / CELL), q = this.all.get(c);
      if (q) q.push(i); else this.all.set(c, [i]);
    }
    for (let i = 1; i < src.n; i++) if (src.residents[i] > 0) {
      homes.push(i);
      this.startPeople[src.level[i] & 63] += src.residents[i]; this.startPeople[0] += src.residents[i];
    }
    this.baseHomes = Int32Array.from(homes);
    this.reset();
  }

  /** Повернути місто до реальних даних. Прив'язка будинків до мережі лишається, поки мережа та сама. */
  reset() {
    const { src } = this;
    if (this.net !== src.net) { this.net = src.net; this.places = new Array(this.N); this.netPlaces.clear(); }
    this.used = 0;
    this.x.set(src.x); this.y.set(src.y); this.level.set(src.level);
    this.people.fill(0); this.green.fill(0);
    for (let i = 0; i < src.n; i++) { this.people[i] = src.residents[i]; this.green[i] = src.green[i]; }
    for (const s of src.services) {
      const d = this.dist[s.id] ?? (this.dist[s.id] = new Uint8Array(this.N));
      d.fill(FAR); d.set(src.dist[s.id]);
      const p = src.points[s.id];
      this.points[s.id] = p ? Array.from({ length: p.n }, (_, i) => [p.x[i], p.y[i]] as XY) : [];
    }
    this.extraPlaces = { kindergarten: [], school: [] };
    this.grid.clear(); this.crowd.fill(0); this.crowdSum = null;
    for (const i of this.baseHomes) { this.file(i); this.crowd[this.cellOf(i)] += this.people[i]; }
  }

  // ---------------------------------------------------------------- пошук
  private cellOf(i: number) { return Math.floor(this.y[i] / CELL) * W + Math.floor(this.x[i] / CELL); }
  private file(i: number) { const c = this.cellOf(i), q = this.grid.get(c); if (q) q.push(i); else this.grid.set(c, [i]); }
  /** Житлові будинки не далі за r по прямій. */
  near(x: number, y: number, r: number, fn: (i: number, d: number) => void) {
    for (let cy = Math.floor((y - r) / CELL); cy <= Math.floor((y + r) / CELL); cy++) for (let cx = Math.floor((x - r) / CELL); cx <= Math.floor((x + r) / CELL); cx++) {
      const q = this.grid.get(cy * W + cx);
      if (q) for (const i of q) { const d = Math.hypot(this.x[i] - x, this.y[i] - y); if (d <= r) fn(i, d); }
    }
  }
  /** Усі житлові будинки: наявні й нові. */
  each(fn: (i: number) => void) {
    for (const i of this.baseHomes) if (this.people[i] > 0) fn(i);
    for (let k = 0; k < this.used; k++) if (this.people[this.src.n + k] > 0) fn(this.src.n + k);
  }
  placeOf(i: number): Place { return (this.places[i] ??= this.net.snap(this.x[i], this.y[i])); }
  private spot(p: XY): Place {
    const k = `${p[0].toFixed(1)}:${p[1].toFixed(1)}`;
    let s = this.netPlaces.get(k);
    if (!s) this.netPlaces.set(k, s = this.net.snap(p[0], p[1]));
    return s;
  }
  radius(s: Service, i: number) { return s.near[this.level[i] & (s.tall_from >= 6 ? 128 : 64) ? 1 : 0]; }
  service(id: string) { return this.src.services.find((s) => s.id === id)!; }
  /** Район точки: той самий, що в найближчої будівлі, зокрема нежитлової, — промзони теж належать районам. */
  districtAt(x: number, y: number): number {
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    let best = Infinity, k = 0;
    for (let r = 0; r <= 25 && (r - 1) * CELL <= best; r++) for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i += Math.abs(j) === r ? 1 : Math.max(1, 2 * r)) {
      for (const o of this.all.get((cy + j) * W + cx + i) ?? []) { const d = Math.hypot(this.src.x[o] - x, this.src.y[o] - y); if (d < best) { best = d; k = this.src.level[o] & 63; } }
    }
    return k;
  }

  // ---------------------------------------------------------------- зміни
  /** Кому об'єкт у цих точках стане ближчим: пари [будинок, нова відстань у десятках метрів]. Міста не змінює. */
  private closer(svc: string, pts: XY[], limit = REACH): [number, number][] {
    const d = this.dist[svc], best = new Map<number, number>();
    for (const p of pts) {
      const s = this.spot(p);
      this.net.explore(s, limit + 5);
      this.near(p[0], p[1], limit, (i) => {
        const m = code(this.net.between(s, this.placeOf(i)));
        if (m < (best.get(i) ?? d[i])) best.set(i, m);
      });
    }
    return [...best];
  }

  /** Попередня оцінка: скільки мешканців нова точка введе в межі норми й скільком стане ближче. */
  gain(svc: string, pts: XY[], district = 0): { into: number; closer: number; homes: number[] } {
    const s = this.service(svc), d = this.dist[svc];
    let into = 0, closer = 0;
    const homes: number[] = [];                  // хто саме ввійде в норму
    for (const [i, m] of this.closer(svc, pts, Math.max(...s.near))) {
      if (district && (this.level[i] & 63) !== district) continue;
      const r = this.radius(s, i);
      if (d[i] * STEP > r && m * STEP <= r) { into += this.people[i]; homes.push(i); }
      closer += this.people[i];
    }
    return { into, closer, homes };
  }

  /** Відкрити послугу. pts — входи (для парку — точки межі). */
  open(svc: string, pts: XY[], places?: number) {
    const d = this.dist[svc];
    for (const [i, m] of this.closer(svc, pts)) d[i] = m;
    this.points[svc].push(...pts);
    if (places && svc in this.extraPlaces) this.addPlaces(svc as Placed, pts[0], places);
  }

  /** Закрити послугу: точки в межах цих місць зникають, відстані рахуються до решти. */
  close(svc: string, pts: XY[]) {
    const gone = new Set(pts.map((p) => `${p[0].toFixed(1)}:${p[1].toFixed(1)}`));
    const left = this.points[svc].filter((p) => !gone.has(`${p[0].toFixed(1)}:${p[1].toFixed(1)}`));
    if (left.length === this.points[svc].length) return;
    this.points[svc] = left;
    // чиє місце могло бути найближчим: шлях до нього дорівнює теперішній відстані (з точністю округлення)
    const homes = new Set<number>(), d = this.dist[svc];
    for (const p of pts) {
      const s = this.spot(p);
      this.net.explore(s, REACH + 5);
      this.near(p[0], p[1], REACH, (i) => { if (d[i] < FAR && code(this.net.between(s, this.placeOf(i))) <= d[i] + 2) homes.add(i); });
    }
    this.recount(svc, homes, Math.max);
    if (svc in this.extraPlaces) for (const p of pts) this.addPlaces(svc as Placed, p, -this.typicalPlaces(svc as Placed));
  }

  /** Середня місткість наявного закладу, якщо місць у місті якраз за нормою. */
  typicalPlaces(svc: Placed) { return Math.round((PLACES[svc] * this.src.people) / 1000 / Math.max(1, this.service(svc).count)); }
  private addPlaces(svc: Placed, p: XY, n: number) { this.extraPlaces[svc].push({ d: this.districtAt(p[0], p[1]), n }); }

  /**
   * Відстані від цих будинків до найближчих точок послуги — одним пошуком від усіх точок довкола. keep вибирає між
   * старою і новою відстанню: без закритого закладу ближче не стане (Math.max), з новою стежкою не стане далі (Math.min).
   */
  private recount(svc: string, homes: Iterable<number>, keep: (a: number, b: number) => number) {
    const list = [...homes];
    if (!list.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const i of list) { x0 = Math.min(x0, this.x[i]); x1 = Math.max(x1, this.x[i]); y0 = Math.min(y0, this.y[i]); y1 = Math.max(y1, this.y[i]); }
    const pts = this.points[svc].filter((p) => p[0] >= x0 - REACH && p[0] <= x1 + REACH && p[1] >= y0 - REACH && p[1] <= y1 + REACH);
    const spots = pts.map((p) => this.spot(p)), byEdge = new Map<number, Place[]>(), byCell = new Map<number, Place[]>();
    const put = (m: Map<number, Place[]>, k: number, s: Place) => { const q = m.get(k); if (q) q.push(s); else m.set(k, [s]); };
    for (const s of spots) { put(byEdge, s.e, s); put(byCell, Math.floor(s.y / 50) * 20000 + Math.floor(s.x / 50), s); }
    const { net } = this, d = this.dist[svc];
    net.exploreAll(spots, REACH + 5);
    for (const i of list) {
      const p = this.placeOf(i), L = net.len[p.e];
      let m = Math.min(net.at(net.a[p.e]) + p.t * L, net.at(net.b[p.e]) + (1 - p.t) * L) + p.d;
      for (const s of byEdge.get(p.e) ?? []) m = Math.min(m, Math.max(s.d + p.d + Math.abs(s.t - p.t) * L, Math.hypot(s.x - p.x, s.y - p.y)));
      const cx = Math.floor(p.x / 50), cy = Math.floor(p.y / 50);
      for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) for (const s of byCell.get((cy + j) * 20000 + cx + k) ?? []) {
        const direct = Math.hypot(s.x - p.x, s.y - p.y);
        if (direct <= 40) m = Math.min(m, direct);
      }
      d[i] = keep(d[i], code(m));
    }
  }

  /**
   * Прокласти стежки. Послуги, чиї точки межі невідомі (наявні парки), рахуються інакше: до них лише ближчає —
   * стежка веде від будинку до сусіда, у якого парк уже поруч. joined = 0 — стежка ні з чим не з'єднана.
   */
  connect(lines: XY[][]): number {
    const { net, joined } = this.net.withLines(lines);
    if (!joined) return 0;
    this.net = net;
    this.netPlaces.clear();
    const homes = new Set<number>();
    const pts = lines.flatMap((l) => sampleLine(l, 60));
    for (const p of pts) {
      this.near(p[0], p[1], 250, (i) => { this.places[i] = undefined; });
      this.near(p[0], p[1], 1800, (i) => homes.add(i));
    }
    for (const i of homes) if (this.places[i] && net.cut.has(this.places[i]!.e)) this.places[i] = undefined;   // вулицю розрізано
    for (const s of this.src.services) if (this.src.points[s.id]) this.recount(s.id, homes, Math.min); else this.relaxAlong(s.id, homes);
    return joined;
  }

  /** Для послуг без відомих точок: шлях до найближчого сусіда + його відстань, якщо так коротше. */
  private relaxAlong(svc: string, homes: Set<number>) {
    const { net } = this, d = this.dist[svc], list = [...homes];
    // будинок з відомою відстанню — «джерело» з початковим шляхом d: додаємо його до підходу p.d
    const from = list.filter((i) => d[i] < FAR).map((i) => { const p = this.placeOf(i); return { ...p, d: Math.max(0, d[i] * STEP - p.d) }; });
    net.exploreAll(from, REACH);
    for (const i of list) {
      const p = this.placeOf(i), L = net.len[p.e];
      const m = Math.min(net.at(net.a[p.e]) + p.t * L, net.at(net.b[p.e]) + (1 - p.t) * L) + p.d;
      if (code(m) + 1 < d[i]) d[i] = code(m);
    }
  }

  /** Новий житловий будинок; повертає його номер (далі за номерами ГІС) або −1, якщо місця немає. */
  addHome(x: number, y: number, floors: number, people: number): number {
    if (this.used >= EXTRA) return -1;
    const i = this.src.n + this.used++;
    this.x[i] = x; this.y[i] = y; this.places[i] = undefined;
    this.level[i] = this.districtAt(x, y) | (floors >= 3 ? 64 : 0) | (floors >= 6 ? 128 : 0);
    // зелень довкола — як у найближчого сусіда
    let best = Infinity; this.green[i] = 30;
    this.near(x, y, 400, (j, d) => { if (d < best) { best = d; this.green[i] = this.green[j]; } });
    this.file(i);
    this.measure(i);
    this.settle(i, people);
    return i;
  }

  /** Відстані від одного будинку до всіх послуг. */
  private measure(i: number) {
    const s = this.placeOf(i);
    for (const svc of this.src.services) if (!this.src.points[svc.id]) {
      // точок послуги немає в даних (парки): відстань сусіда плюс шлях до нього
      let m = REACH;
      this.net.explore(s, 700);
      this.near(this.x[i], this.y[i], 400, (j) => { if (j !== i) m = Math.min(m, this.net.between(s, this.placeOf(j)) + this.dist[svc.id][j] * STEP); });
      this.dist[svc.id][i] = code(m);
    }
    this.net.explore(s, REACH + 5);
    for (const svc of this.src.services) {
      let m = this.src.points[svc.id] ? REACH : this.dist[svc.id][i] * STEP;
      for (const p of this.points[svc.id]) {
        if (Math.abs(p[0] - this.x[i]) > m || Math.abs(p[1] - this.y[i]) > m) continue;
        m = Math.min(m, this.net.between(s, this.spot(p)));
      }
      this.dist[svc.id][i] = code(m);
    }
  }

  /** Скільки людей живе в будинку. */
  settle(i: number, people: number) {
    this.crowd[this.cellOf(i)] += people - this.people[i]; this.crowdSum = null;
    this.people[i] = people;
  }
  setFloors(i: number, floors: number) { this.level[i] = (this.level[i] & 63) | (floors >= 3 ? 64 : 0) | (floors >= 6 ? 128 : 0); }

  /** Змінити зелень: m2 — скільки квадратних метрів додалося (або зникло, якщо від'ємне) довкола точок. */
  addGreen(pts: XY[], m2: number) {
    const part = (m2 / pts.length / (Math.PI * GREEN_R * GREEN_R)) * 100;
    for (const p of pts) this.near(p[0], p[1], GREEN_R, (i) => { this.green[i] = Math.min(100, Math.max(0, this.green[i] + part)); });
  }

  // ---------------------------------------------------------------- показники
  /** Мешканців на гектар у квадраті 500 × 500 м довкола. */
  densityAt(x: number, y: number) {
    if (!this.crowdSum) {
      const s = (this.crowdSum = new Float64Array((W + 1) * (W + 1)));
      for (let r = 0; r < W; r++) for (let c = 0, row = 0; c < W; c++) { row += this.crowd[r * W + c]; s[(r + 1) * (W + 1) + c + 1] = s[r * (W + 1) + c + 1] + row; }
    }
    const s = this.crowdSum, cx = Math.floor(x / CELL), cy = Math.floor(y / CELL), k = W + 1;
    const x0 = Math.max(0, cx - 2), y0 = Math.max(0, cy - 2), x1 = Math.min(W, cx + 3), y1 = Math.min(W, cy + 3);
    return Math.max(0, s[y1 * k + x1] - s[y0 * k + x1] - s[y1 * k + x0] + s[y0 * k + x0]) / 25;
  }

  /** Чи вистачає місць (0…1) для території: наявних на старті рівно за нормою, далі — плюс нові, мінус закриті. */
  placesOf(svc: Placed, district: number, people: number) {
    const need = (PLACES[svc] * people) / 1000;
    let have = (PLACES[svc] * this.startPeople[district]) / 1000;
    for (const p of this.extraPlaces[svc]) if (!district || p.d === district) have += p.n;
    return { have: Math.max(0, Math.round(have)), need: Math.round(need) };
  }

  /** Складові якості життя одного будинку, кожна 0…1. */
  partsOf(i: number, places: number): { needs: number; green: number; places: number; density: number; met: number } {
    let sum = 0, met = 0;
    for (const s of this.src.services) {
      const k = (this.dist[s.id][i] * STEP) / this.radius(s, i);
      if (k <= 1) { sum++; met++; } else if (k <= 1.5) sum += 0.5;           // трохи далі за норму — пів потреби
    }
    const dn = this.densityAt(this.x[i], this.y[i]);
    return { needs: sum / this.src.services.length, met, green: Math.min(1, this.green[i] / GREEN_FULL), places,
      density: dn <= MAX_DENSITY ? 1 : Math.max(0, 1 - (dn - MAX_DENSITY) / (2 * MAX_DENSITY)) };
  }
  qualityOf(i: number, places: number) {
    const p = this.partsOf(i, places);
    return 100 * (QUALITY.needs * p.needs + QUALITY.green * p.green + QUALITY.places * p.places + QUALITY.density * p.density);
  }
  /** Складова «місця»: середнє покриття садків і шкіл території. */
  placesScore(district: number, people: number) {
    return PLACE_KEYS.reduce((a, k) => { const p = this.placesOf(k, district, people); return a + Math.min(1, p.have / Math.max(1, p.need)); }, 0) / PLACE_KEYS.length;
  }

  /** Показники території: district — номер району, 0 — усе місто. */
  kpi(district = 0): Kpi {
    let people = 0, homes = 0, needs = 0, quality = 0, green = 0, density = 0;
    const S = this.src.services, within = new Float64Array(S.length), D = S.map((s) => this.dist[s.id]);
    const mine = (i: number) => !district || (this.level[i] & 63) === district;
    this.each((i) => { if (mine(i)) { people += this.people[i]; homes++; } });
    const places = this.placesScore(district, people);
    this.each((i) => {
      if (!mine(i)) return;
      const w = this.people[i];
      for (let k = 0; k < S.length; k++) if (D[k][i] * STEP <= this.radius(S[k], i)) { within[k] += w; needs += w; }
      quality += w * this.qualityOf(i, places); green += w * this.green[i]; density += w * this.densityAt(this.x[i], this.y[i]);
    });
    const w = Math.max(1, people);
    return { people, homes, within: Object.fromEntries(S.map((s, k) => [s.id, within[k] / w])), needs: needs / w, quality: quality / w, green: green / w, density: density / w,
      places: { kindergarten: this.placesOf('kindergarten', district, people), school: this.placesOf('school', district, people) } };
  }

  /** Мешканці довкола точки в радіусі r по прямій. */
  peopleAround(x: number, y: number, r: number) { let n = 0; this.near(x, y, r, (i) => { n += this.people[i]; }); return n; }
}

/** Точки вздовж ламаної з кроком не більше step метрів, з вершинами. */
export function sampleLine(l: XY[], step: number): XY[] {
  const out: XY[] = [];
  for (let i = 0; i < l.length; i++) {
    out.push(l[i]);
    if (i + 1 < l.length) {
      const L = Math.hypot(l[i + 1][0] - l[i][0], l[i + 1][1] - l[i][1]), k = Math.floor(L / step);
      for (let j = 1; j <= k; j++) if ((j * step) / L < 0.999) out.push([l[i][0] + ((l[i + 1][0] - l[i][0]) * j * step) / L, l[i][1] + ((l[i + 1][1] - l[i][1]) * j * step) / L]);
    }
  }
  return out;
}
