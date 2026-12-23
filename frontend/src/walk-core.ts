// Пішохідна мережа в браузері (public/access/walk.kdt, збирає backend/tools/walk.py): шлях дорогами, стежками й дворами.
// Прив'язка точки до мережі й довжина шляху — ті самі формули, що й у walk.py: інакше планувальник обіцяв би не те,
// що показує паспорт. Збіг звіряє tests/walk.test.ts. Координати — метри від південно-західного кута меж Києва.

const QUANT_M = 0.5;           // крок координат у файлі
const DIRECT_M = 40;           // ближче за це — навпростець
const MAJOR_PENALTY = 4;       // велика вулиця має бути у стільки разів ближчою, щоб прив'язатися до неї
const CELL = 100;              // клітинка пошуку відрізків, м

/** Мережа масивами: вузли в метрах і відрізки між ними; major — велика вулиця. */
export interface NetParts {
  x: Float32Array; y: Float32Array; a: Int32Array; b: Int32Array; major: Uint8Array;
  /** Відрізки, до яких не прив'язуємо: їх замінили частини (див. withLines). */
  cut?: Set<number>;
}

function decode(raw: Uint8Array): NetParts {
  const head = new DataView(raw.buffer, raw.byteOffset);
  const n = head.getUint32(0, true), m = head.getUint32(4, true);
  let p = 8;
  const varint = () => { let v = 0, s = 1, c = 0; do { c = raw[p++]; v += (c & 127) * s; s *= 128; } while (c > 127); return v; };
  const zigzag = () => { const v = varint(); return v & 1 ? -(v + 1) / 2 : v / 2; };
  const coords = () => { const o = new Float32Array(n); for (let i = 0, q = 0; i < n; i++) { q += zigzag(); o[i] = q * QUANT_M; } return o; };
  const x = coords(), y = coords();
  const a = new Int32Array(m), b = new Int32Array(m), major = new Uint8Array(m);
  for (let i = 0, q = 0; i < m; i++) { q += varint(); a[i] = q; }
  for (let i = 0; i < m; i++) { const v = varint(); major[i] = v & 1; b[i] = a[i] + (v >> 1); }
  if (p !== raw.length) throw new Error('walk.kdt пошкоджено');
  return { x, y, a, b, major };
}

/** Місце на мережі: відрізок, частка вздовж нього, підхід у метрах; x, y — сама точка. */
export interface Place { x: number; y: number; e: number; t: number; d: number }

export class WalkNet {
  readonly n: number;
  readonly m: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly a: Int32Array;
  readonly b: Int32Array;
  readonly len: Float32Array;
  private readonly major: Uint8Array;
  readonly cut: Set<number>;
  private readonly off: Int32Array;            // сусіди вузла v: adj[off[v] … off[v + 1]) — номери відрізків
  private readonly adj: Int32Array;
  private readonly W: number;
  private readonly H: number;
  private readonly cellOff: Int32Array;
  private readonly cells: Int32Array;
  // пошук шляху: масиви спільні для всіх запитів, відмітка stamp каже, чиї в них числа
  private readonly dist: Float64Array;
  private readonly from: Int32Array;           // відрізок, яким прийшли; −1 — початок
  private readonly mark: Int32Array;
  private stamp = 0;
  private heapD: Float64Array = new Float64Array(1024);
  private heapV: Int32Array = new Int32Array(1024);
  private heapN = 0;

  constructor(source: Uint8Array | NetParts) {
    const parts = source instanceof Uint8Array ? decode(source) : source;
    const { x, y, a, b } = parts, n = (this.n = x.length), m = (this.m = a.length);
    this.x = x; this.y = y; this.a = a; this.b = b; this.major = parts.major; this.cut = parts.cut ?? new Set();
    const len = (this.len = new Float32Array(m));
    const off = (this.off = new Int32Array(n + 1));
    for (let i = 0; i < m; i++) { off[a[i] + 1]++; off[b[i] + 1]++; len[i] = Math.hypot(x[a[i]] - x[b[i]], y[a[i]] - y[b[i]]); }
    for (let i = 0; i < n; i++) off[i + 1] += off[i];
    const adj = (this.adj = new Int32Array(2 * m)), at = off.slice();
    for (let i = 0; i < m; i++) { adj[at[a[i]]++] = i; adj[at[b[i]]++] = i; }
    // сітка: відрізок лежить у кожній клітинці, яку зачіпає його рамка
    let X = 0, Y = 0;
    for (let i = 0; i < n; i++) { if (x[i] > X) X = x[i]; if (y[i] > Y) Y = y[i]; }
    this.W = Math.floor(X / CELL) + 1; this.H = Math.floor(Y / CELL) + 1;
    const cellOff = (this.cellOff = new Int32Array(this.W * this.H + 1));
    this.eachCell((c) => { cellOff[c + 1]++; });
    for (let c = 0; c < this.W * this.H; c++) cellOff[c + 1] += cellOff[c];
    const cells = (this.cells = new Int32Array(cellOff[this.W * this.H])), put = cellOff.slice();
    this.eachCell((c, e) => { cells[put[c]++] = e; });
    this.dist = new Float64Array(n); this.from = new Int32Array(n); this.mark = new Int32Array(n);
  }

  private eachCell(fn: (cell: number, e: number) => void) {
    const { x, y, a, b, W } = this;
    for (let e = 0; e < this.m; e++) {
      if (this.cut.has(e)) continue;
      const xa = x[a[e]], xb = x[b[e]], ya = y[a[e]], yb = y[b[e]];
      const c0 = Math.floor(Math.min(xa, xb) / CELL), c1 = Math.floor(Math.max(xa, xb) / CELL);
      const r0 = Math.floor(Math.min(ya, yb) / CELL), r1 = Math.floor(Math.max(ya, yb) / CELL);
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) fn(r * W + c, e);
    }
  }

  /** Найближче місце мережі: звичайні вулиці й стежки мають перевагу над великими вулицями. */
  snap(px: number, py: number): Place {
    const { x, y, a, b, W, H } = this;
    let e1 = -1, d1 = Infinity, t1 = 0, e2 = -1, d2 = Infinity, t2 = 0;
    const cx = Math.floor(px / CELL), cy = Math.floor(py / CELL);
    const edge = Math.min(px - cx * CELL, (cx + 1) * CELL - px, py - cy * CELL, (cy + 1) * CELL - py);
    for (let ring = 0; ring < W + H; ring++) {
      if (ring && edge + (ring - 1) * CELL > d1) break;                // усе далі за знайдене
      for (let r = cy - ring; r <= cy + ring; r++) {
        if (r < 0 || r >= H) continue;
        const step = r === cy - ring || r === cy + ring ? 1 : Math.max(1, 2 * ring);
        for (let c = cx - ring; c <= cx + ring; c += step) {
          if (c < 0 || c >= W) continue;
          for (let k = this.cellOff[r * W + c]; k < this.cellOff[r * W + c + 1]; k++) {
            const e = this.cells[k], ax = x[a[e]], ay = y[a[e]], dx = x[b[e]] - ax, dy = y[b[e]] - ay;
            let t = ((px - ax) * dx + (py - ay) * dy) / Math.max(dx * dx + dy * dy, 1e-9);
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
            if (this.major[e]) { if (d < d2) { d2 = d; e2 = e; t2 = t; } } else if (d < d1) { d1 = d; e1 = e; t1 = t; }
          }
        }
      }
    }
    return d2 * MAJOR_PENALTY < d1 ? { x: px, y: py, e: e2, t: t2, d: d2 } : { x: px, y: py, e: e1, t: t1, d: d1 };
  }

  private push(d: number, v: number) {
    if (this.heapN === this.heapD.length) {
      const D = new Float64Array(2 * this.heapN), V = new Int32Array(2 * this.heapN);
      D.set(this.heapD); V.set(this.heapV); this.heapD = D; this.heapV = V;
    }
    const D = this.heapD, V = this.heapV;
    let i = this.heapN++;
    while (i) { const q = (i - 1) >> 1; if (D[q] <= d) break; D[i] = D[q]; V[i] = V[q]; i = q; }
    D[i] = d; V[i] = v;
  }
  private pop() {
    const D = this.heapD, V = this.heapV, d = D[--this.heapN], v = V[this.heapN], n = this.heapN;
    let i = 0;
    for (;;) {
      let q = 2 * i + 1;
      if (q >= n) break;
      if (q + 1 < n && D[q + 1] < D[q]) q++;
      if (D[q] >= d) break;
      D[i] = D[q]; V[i] = V[q]; i = q;
    }
    D[i] = d; V[i] = v;
  }

  /** Найкоротші шляхи від місця до всіх вузлів не далі за limit. visit — вузли за зростанням відстані. */
  explore(s: Place, limit: number, visit?: (v: number, d: number) => void) { this.exploreAll([s], limit, visit); }

  /** Те саме від кількох місць одразу: до кожного вузла — шлях від найближчого з них. */
  exploreAll(sources: Place[], limit: number, visit?: (v: number, d: number) => void) {
    const { dist, from, mark, off, adj, a, b, len } = this, st = ++this.stamp;
    const relax = (v: number, d: number, e: number) => {
      if (d > limit || (mark[v] === st && dist[v] <= d)) return;
      mark[v] = st; dist[v] = d; from[v] = e; this.push(d, v);
    };
    this.heapN = 0;
    for (const s of sources) {
      relax(a[s.e], s.d + s.t * len[s.e], -1);
      relax(b[s.e], s.d + (1 - s.t) * len[s.e], -1);
    }
    while (this.heapN) {
      const d = this.heapD[0], v = this.heapV[0];
      this.pop();
      if (d > dist[v]) continue;
      visit?.(v, d);
      for (let k = off[v]; k < off[v + 1]; k++) { const e = adj[k]; relax(a[e] === v ? b[e] : a[e], d + len[e], e); }
    }
  }
  /** Довжина шляху до вузла після explore; Infinity — далі за limit. */
  at(v: number) { return this.mark[v] === this.stamp ? this.dist[v] : Infinity; }
  /** Відрізок, яким дерево шляхів приходить у вузол після explore; −1 — початок. */
  cameBy(v: number) { return this.mark[v] === this.stamp ? this.from[v] : -1; }
  edgesOf(v: number, fn: (e: number) => void) { for (let k = this.off[v]; k < this.off[v + 1]; k++) fn(this.adj[k]); }

  /** Скільки йти від місця, з якого почато explore, до місця p. */
  between(s: Place, p: Place): number {
    const straight = Math.hypot(s.x - p.x, s.y - p.y);
    if (straight <= DIRECT_M) return straight;
    const L = this.len[p.e];
    let d = Math.min(this.at(this.a[p.e]) + p.d + p.t * L, this.at(this.b[p.e]) + p.d + (1 - p.t) * L);
    if (s.e === p.e) d = Math.min(d, s.d + p.d + Math.abs(s.t - p.t) * L);
    return Math.max(d, straight);
  }

  /** Лінія шляху від s до p (після explore від s): точки в метрах. */
  path(s: Place, p: Place): [number, number][] {
    const ends: [number, number][] = [[s.x, s.y], [p.x, p.y]];
    if (Math.hypot(s.x - p.x, s.y - p.y) <= DIRECT_M) return ends;
    const { x, y, a, b, len } = this;
    const on = (q: Place): [number, number] => [x[a[q.e]] + q.t * (x[b[q.e]] - x[a[q.e]]), y[a[q.e]] + q.t * (y[b[q.e]] - y[a[q.e]])];
    const da = this.at(a[p.e]) + p.t * len[p.e], db = this.at(b[p.e]) + (1 - p.t) * len[p.e];
    if (s.e === p.e && s.d + Math.abs(s.t - p.t) * len[p.e] <= Math.min(da, db)) return [ends[0], on(s), on(p), ends[1]];
    if (!isFinite(Math.min(da, db))) return ends;
    const back: [number, number][] = [ends[1], on(p)];
    for (let v = da <= db ? a[p.e] : b[p.e]; ;) {
      back.push([x[v], y[v]]);
      const e = this.from[v];
      if (e < 0) break;
      v = a[e] === v ? b[e] : a[e];
    }
    back.push(on(s), ends[0]);
    return back.reverse();
  }

  /**
   * Нова мережа з доданими стежками (ламані в метрах). Стежка з'єднується з кожною вулицею, яку перетинає, а кінці —
   * з найближчою вулицею, якщо вона не далі за joinM. Наявні відрізки й вузли зберігають номери, тож місця, знайдені
   * snap() у старій мережі, лишаються правильними. joined — скільки з'єднань вийшло: 0 — стежка нікуди не веде.
   */
  withLines(lines: [number, number][][], joinM = 60): { net: WalkNet; joined: number } {
    const X: number[] = [], Y: number[] = [], A: number[] = [], B: number[] = [], M: number[] = [];
    const xOf = (v: number) => (v < this.n ? this.x[v] : X[v - this.n]), yOf = (v: number) => (v < this.n ? this.y[v] : Y[v - this.n]);
    const node = (x: number, y: number) => { X.push(x); Y.push(y); return this.n + X.length - 1; };
    const link = (p: number, q: number, major = 0) => { if (p !== q) { A.push(Math.min(p, q)); B.push(Math.max(p, q)); M.push(major); } };
    const cuts = new Map<number, [number, number][]>();          // наявний відрізок → [частка, новий вузол]
    /** Вузол на наявному відрізку e в частці u його довжини. */
    const onEdge = (e: number, u: number) => {
      if (u * this.len[e] < 0.5) return this.a[e];
      if ((1 - u) * this.len[e] < 0.5) return this.b[e];
      const list = cuts.get(e) ?? cuts.set(e, []).get(e)!, same = list.find(([t]) => Math.abs(t - u) * this.len[e] < 0.5);
      if (same) return same[1];
      const ax = this.x[this.a[e]], ay = this.y[this.a[e]];
      const v = node(ax + u * (this.x[this.b[e]] - ax), ay + u * (this.y[this.b[e]] - ay));
      list.push([u, v]);
      return v;
    };
    let joined = 0;
    for (const line of lines) {
      if (line.length < 2) continue;
      const ends = line.map(([x, y]) => node(x, y));
      for (const i of [0, line.length - 1]) {
        const s = this.snap(...line[i]);
        if (s.e >= 0 && s.d <= joinM) { link(ends[i], onEdge(s.e, s.t)); joined++; }
      }
      for (let i = 1; i < line.length; i++) {
        const [px, py] = line[i - 1], [qx, qy] = line[i], dx = qx - px, dy = qy - py;
        const stops: [number, number][] = [[0, ends[i - 1]], [1, ends[i]]], seen = new Set<number>();
        const c0 = Math.max(0, Math.floor(Math.min(px, qx) / CELL)), c1 = Math.min(this.W - 1, Math.floor(Math.max(px, qx) / CELL));
        const r0 = Math.max(0, Math.floor(Math.min(py, qy) / CELL)), r1 = Math.min(this.H - 1, Math.floor(Math.max(py, qy) / CELL));
        for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) for (let k = this.cellOff[r * this.W + c]; k < this.cellOff[r * this.W + c + 1]; k++) {
          const e = this.cells[k];
          if (seen.has(e)) continue;
          seen.add(e);
          const ax = this.x[this.a[e]], ay = this.y[this.a[e]], ex = this.x[this.b[e]] - ax, ey = this.y[this.b[e]] - ay;
          const det = dx * ey - dy * ex;
          if (Math.abs(det) < 1e-9) continue;
          const t = ((ax - px) * ey - (ay - py) * ex) / det, u = ((ax - px) * dy - (ay - py) * dx) / det;
          if (t <= 0.001 || t >= 0.999 || u < 0 || u > 1) continue;
          stops.push([t, onEdge(e, u)]); joined++;
        }
        stops.sort((p, q) => p[0] - q[0]);
        for (let k = 1; k < stops.length; k++) link(stops[k - 1][1], stops[k][1]);
      }
    }
    // розрізаний відрізок: сам він лишається, а поруч лягають його частини — від кінця через усі перетини до кінця
    for (const [e, list] of cuts) {
      const chain = [this.a[e], ...list.sort((p, q) => p[0] - q[0]).map(([, v]) => v), this.b[e]];
      for (let k = 1; k < chain.length; k++) link(chain[k - 1], chain[k], this.major[e]);
    }
    const n = this.n + X.length, m = this.m + A.length;
    const x = new Float32Array(n), y = new Float32Array(n), a = new Int32Array(m), b = new Int32Array(m), major = new Uint8Array(m);
    x.set(this.x); y.set(this.y); a.set(this.a); b.set(this.b); major.set(this.major);
    for (let v = this.n; v < n; v++) { x[v] = xOf(v); y[v] = yOf(v); }
    a.set(A, this.m); b.set(B, this.m); major.set(M, this.m);
    return { net: new WalkNet({ x, y, a, b, major, cut: new Set([...this.cut, ...cuts.keys()]) }), joined };
  }
}
