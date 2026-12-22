// Обчислення планувальника (без інтерфейсу й карти): хто живе за межами норми і де новий об'єкт допоможе найбільше.
// Задача «максимального покриття» (maximal covering location problem): кілька точок, радіус, якомога більше мешканців.
// Повний перебір надто довгий, тож — жадібний підбір: щоразу найкраща клітинка сітки 50 м для тих, кого ще не
// охоплено. Для такої задачі він дає щонайменше 1 − 1/e ≈ 63 % найкращого охоплення на цій самій сітці.

/** Житлові будинки поза нормою: координати в метрах (локальна площина), мешканці, радіус норми для цього будинку. */
export interface Demand { oid: Int32Array; x: Float64Array; y: Float64Array; w: Float64Array; r: Float64Array; n: number }
export interface Site { x: number; y: number; gain: number; covered: number[] }

export const CELL = 50;

/** Мешканці, яких охопить точка: індекси попиту в межах радіуса, крім уже охоплених. */
export function reach(d: Demand, x: number, y: number, done?: Uint8Array): { gain: number; covered: number[] } {
  let gain = 0;
  const covered: number[] = [];
  for (let i = 0; i < d.n; i++) {
    if (done?.[i]) continue;
    const dx = d.x[i] - x, dy = d.y[i] - y, r = d.r[i];
    if (dx * dx + dy * dy <= r * r) { gain += d.w[i]; covered.push(i); }
  }
  return { gain, covered };
}

/**
 * Жадібний підбір k точок. allowed(x, y) — чи можна пропонувати клітинку (поруч є забудова, а не річка чи ліс);
 * done — кого вже охоплюють точки, поставлені вручну.
 */
export function greedy(d: Demand, k: number, allowed: (x: number, y: number) => boolean = () => true, done?: Uint8Array): Site[] {
  if (!d.n) return [];
  const left = done ? done.slice() : new Uint8Array(d.n);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, rMax = 0;
  for (let i = 0; i < d.n; i++) {
    x0 = Math.min(x0, d.x[i]); y0 = Math.min(y0, d.y[i]); x1 = Math.max(x1, d.x[i]); y1 = Math.max(y1, d.y[i]); rMax = Math.max(rMax, d.r[i]);
  }
  x0 -= rMax; y0 -= rMax; x1 += rMax; y1 += rMax;
  const W = Math.ceil((x1 - x0) / CELL) + 1, H = Math.ceil((y1 - y0) / CELL) + 1;
  const score = new Float64Array(W * H);
  // додати (+1) або прибрати (−1) внесок будинку в усі клітинки, з яких його буде охоплено
  const spread = (i: number, sign: number) => {
    const r = d.r[i], w = d.w[i] * sign;
    const cy0 = Math.max(0, Math.ceil((d.y[i] - r - y0) / CELL)), cy1 = Math.min(H - 1, Math.floor((d.y[i] + r - y0) / CELL));
    for (let cy = cy0; cy <= cy1; cy++) {
      const dy = y0 + cy * CELL - d.y[i];
      const half = Math.sqrt(Math.max(0, r * r - dy * dy));
      const cx0 = Math.max(0, Math.ceil((d.x[i] - half - x0) / CELL)), cx1 = Math.min(W - 1, Math.floor((d.x[i] + half - x0) / CELL));
      for (let c = cy * W + cx0; c <= cy * W + cx1; c++) score[c] += w;
    }
  };
  for (let i = 0; i < d.n; i++) if (!left[i]) spread(i, 1);
  const banned = new Uint8Array(W * H);
  const out: Site[] = [];
  while (out.length < k) {
    let best = -1, bs = 0.5;
    for (let c = 0; c < score.length; c++) if (score[c] > bs && !banned[c]) { bs = score[c]; best = c; }
    if (best < 0) break;
    const x = x0 + (best % W) * CELL, y = y0 + Math.floor(best / W) * CELL;
    if (!allowed(x, y)) { banned[best] = 1; continue; }
    const { gain, covered } = reach(d, x, y, left);
    if (gain <= 0) { banned[best] = 1; continue; }
    for (const i of covered) { left[i] = 1; spread(i, -1); }
    out.push({ x, y, gain, covered });
  }
  return out;
}
