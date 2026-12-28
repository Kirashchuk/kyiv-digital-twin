// Обчислення планувальника (без інтерфейсу й карти): хто живе за межами норми і де новий об'єкт допоможе найбільше.
//
// Задача «максимального покриття» (maximal covering location problem): кілька точок, норма, якомога більше мешканців,
// яким до точки не далі за норму пішки (walk-core.ts). Повний перебір надто довгий, тож підбір жадібний: щоразу
// найкраще місце для тих, кого ще не охоплено. Місця-кандидати — сітка 100 м там, де є забудова, потім уточнення
// довкола найкращих кроком 50 і 25 м. Щоб не рахувати шляхи від кожного кандидата, їх упорядковано за верхньою
// межею — мешканцями в колі такого самого радіуса: шлях не коротший за пряму, тож більше точка не охопить.
import type { Place, WalkNet } from './walk-core';

/** Житлові будинки поза нормою: координати в метрах (локальна площина), мешканці, норма для цього будинку. */
export interface Demand { oid: Int32Array; x: Float64Array; y: Float64Array; w: Float64Array; r: Float64Array; n: number }
export interface Site { x: number; y: number; gain: number; covered: number[] }

export const CELL = 100;
const REFINE = 10;                   // скільки найкращих клітинок уточнюємо щоразу
/** Довше за це без паузи не рахуємо: сторінка має відповідати на дотики (мс). */
const SLICE_MS = 24;
const STEP_M = 10;                    // крок відстаней у файлах access/*.kdt
/** Чи вкладається шлях у норму: порівнюємо з тим самим округленням, що й паспорт. */
const within = (d: number, r: number) => Math.round(d / STEP_M) * STEP_M <= r;
const pause = () => new Promise<void>((r) => setTimeout(r));

/** Попит, прив'язаний до мережі: для кожного відрізка — будинки, що виходять на нього. */
export class Reach {
  readonly d: Demand;
  private readonly net: WalkNet;
  private readonly rMax: number;
  private places: Place[] = [];
  private byEdge = new Map<number, number[]>();
  private readonly seen: Int32Array;
  private stamp = 0;
  private readonly grid = new Map<number, number[]>();       // будинки за клітинками DIRECT: навпростець двором

  constructor(net: WalkNet, d: Demand) {
    this.net = net; this.d = d;
    let m = 0;
    for (let i = 0; i < d.n; i++) m = Math.max(m, d.r[i]);
    this.rMax = m;
    this.seen = new Int32Array(d.n);
  }

  /** Прив'язати будинки до мережі (десятки тисяч), не займаючи сторінку надовго. alive — чи результат ще потрібен. */
  async prepare(alive: () => boolean = () => true): Promise<boolean> {
    let t = performance.now();
    for (let i = this.places.length; i < this.d.n; i++) {
      const p = this.net.snap(this.d.x[i], this.d.y[i]);
      this.places.push(p);
      const l = this.byEdge.get(p.e);
      if (l) l.push(i); else this.byEdge.set(p.e, [i]);
      const g = Math.floor(p.x / 50) * 100000 + Math.floor(p.y / 50), q = this.grid.get(g);
      if (q) q.push(i); else this.grid.set(g, [i]);
      if (!(i & 255) && performance.now() - t > SLICE_MS) { await pause(); if (!alive()) return false; t = performance.now(); }
    }
    return true;
  }

  /** Кого охопить точка: індекси попиту в межах норми пішки, крім уже охоплених. */
  from(x: number, y: number, done?: Uint8Array): { gain: number; covered: number[] } {
    const { net, d } = this, s = net.snap(x, y), st = ++this.stamp;
    let gain = 0;
    const covered: number[] = [], hits: number[] = [];
    const see = (i: number) => { if (this.seen[i] !== st && !done?.[i]) { this.seen[i] = st; hits.push(i); } };
    this.byEdge.get(s.e)?.forEach(see);
    const gx = Math.floor(x / 50), gy = Math.floor(y / 50);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) this.grid.get((gx + i) * 100000 + gy + j)?.forEach(see);
    net.explore(s, this.rMax + 5, (v) => net.edgesOf(v, (e) => this.byEdge.get(e)?.forEach(see)));
    for (const i of hits) if (within(net.between(s, this.places[i]), d.r[i])) { gain += d.w[i]; covered.push(i); }
    return { gain, covered };
  }

  /** Вулиці й двори, якими від точки можна дійти в межах r: пари кінців відрізків (метри) — для карти. */
  streets(x: number, y: number, r: number): [number, number, number, number][] {
    const { net } = this, s = net.snap(x, y), out: [number, number, number, number][] = [], used = new Set<number>();
    net.explore(s, r, (v, dv) => net.edgesOf(v, (e) => {
      if (used.has(e)) return;
      used.add(e);
      const u = net.a[e] === v ? net.b[e] : net.a[e], k = Math.min(1, (r - dv) / Math.max(net.len[e], 0.1));
      out.push([net.x[v], net.y[v], net.x[v] + k * (net.x[u] - net.x[v]), net.y[v] + k * (net.y[u] - net.y[v])]);
    }));
    return out;
  }
}

/**
 * Жадібний підбір k точок. allowed(x, y) — чи можна пропонувати місце (поруч є забудова, а не річка чи ліс);
 * done — кого вже охоплюють точки, поставлені вручну; alive — чи результат ще потрібен (інакше null);
 * min — на скількох мешканцях зупинитися: місця, що допоможуть меншій кількості, не потрібні.
 */
export async function greedy(reach: Reach, k: number, allowed: (x: number, y: number) => boolean = () => true, done?: Uint8Array,
  alive: () => boolean = () => true, min = 0.5): Promise<Site[] | null> {
  const d = reach.d;
  if (!d.n) return [];
  const left = done ? done.slice() : new Uint8Array(d.n);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, rMax = 0;
  for (let i = 0; i < d.n; i++) {
    x0 = Math.min(x0, d.x[i]); y0 = Math.min(y0, d.y[i]); x1 = Math.max(x1, d.x[i]); y1 = Math.max(y1, d.y[i]); rMax = Math.max(rMax, d.r[i]);
  }
  x0 -= rMax; y0 -= rMax; x1 += rMax; y1 += rMax;
  const W = Math.ceil((x1 - x0) / CELL) + 1, H = Math.ceil((y1 - y0) / CELL) + 1;
  // верхня межа для клітинки: мешканці, до яких не далі за норму по прямій (із запасом на округлення)
  const bound = new Float64Array(W * H);
  for (let i = 0; i < d.n; i++) {
    if (left[i]) continue;
    const r = d.r[i] + 5;
    const cy0 = Math.max(0, Math.ceil((d.y[i] - r - y0) / CELL)), cy1 = Math.min(H - 1, Math.floor((d.y[i] + r - y0) / CELL));
    for (let cy = cy0; cy <= cy1; cy++) {
      const dy = y0 + cy * CELL - d.y[i], half = Math.sqrt(Math.max(0, r * r - dy * dy));
      const cx0 = Math.max(0, Math.ceil((d.x[i] - half - x0) / CELL)), cx1 = Math.min(W - 1, Math.floor((d.x[i] + half - x0) / CELL));
      for (let c = cy * W + cx0; c <= cy * W + cx1; c++) bound[c] += d.w[i];
    }
  }
  const X = (c: number) => x0 + (c % W) * CELL, Y = (c: number) => y0 + Math.floor(c / W) * CELL;
  // межі лише спадають (охоплених більшає), тож учорашня оцінка — теж верхня межа: «ледачий» жадібний підбір
  const heap: number[] = [];
  const up = (i: number) => { while (i) { const q = (i - 1) >> 1; if (bound[heap[q]] >= bound[heap[i]]) break; [heap[q], heap[i]] = [heap[i], heap[q]]; i = q; } };
  const down = () => {
    for (let i = 0; ;) {
      let q = 2 * i + 1;
      if (q >= heap.length) break;
      if (q + 1 < heap.length && bound[heap[q + 1]] > bound[heap[q]]) q++;
      if (bound[heap[q]] <= bound[heap[i]]) break;
      [heap[q], heap[i]] = [heap[i], heap[q]]; i = q;
    }
  };
  for (let c = 0; c < W * H; c++) if (bound[c] > min && allowed(X(c), Y(c))) { heap.push(c); up(heap.length - 1); }
  const round = new Int32Array(W * H).fill(-1);
  const out: Site[] = [];
  const rest = async () => { if (performance.now() - t > SLICE_MS) { await pause(); t = performance.now(); } return alive(); };
  let t = performance.now();
  while (out.length < k) {
    // кілька найкращих клітинок: крок сітки грубий, тож переможця видно лише після уточнення
    const top: number[] = [];
    while (top.length < REFINE && heap.length && bound[heap[0]] > min) {
      const c = heap[0];
      if (round[c] === out.length) {
        top.push(c);
        heap[0] = heap[heap.length - 1]; heap.pop();
      } else {
        bound[c] = reach.from(X(c), Y(c), left).gain; round[c] = out.length;
        if (!(await rest())) return null;
      }
      down();
    }
    if (!top.length) break;
    let best: Site | null = null;
    for (const c of top) {
      let site: Site = { x: X(c), y: Y(c), ...reach.from(X(c), Y(c), left) };
      for (const step of [50, 25]) {
        const { x, y } = site;
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
          if ((!i && !j) || !allowed(x + i * step, y + j * step)) continue;
          const r = reach.from(x + i * step, y + j * step, left);
          if (r.gain > site.gain) site = { x: x + i * step, y: y + j * step, ...r };
        }
      }
      if (!best || site.gain > best.gain) best = site;
      if (!(await rest())) return null;
    }
    for (const c of top) { heap.push(c); up(heap.length - 1); }
    for (const i of best!.covered) left[i] = 1;
    out.push(best!);
  }
  return out;
}
