// QR-код для друкованого паспорта: байтовий режим, рівень корекції M, версії 1–8 (до 152 байтів). За ISO/IEC 18004.
const TOTAL = [0, 26, 44, 70, 100, 134, 172, 196, 242];       // усіх кодових слів
const EC = [0, 10, 16, 26, 18, 24, 16, 18, 22];                // слів корекції в блоці
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4];
const ALIGN = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42]];

const mul = (a: number, b: number) => { let r = 0; for (; b; b >>= 1, a = (a << 1) ^ (a & 128 ? 0x11d : 0)) if (b & 1) r ^= a; return r; };
/** Слова корекції Ріда — Соломона для блоку даних. */
function remainder(data: number[], n: number): number[] {
  let g = [1];
  for (let i = 0, root = 1; i < n; i++, root = mul(root, 2)) {
    const next = [...g, 0];
    for (let j = 0; j < g.length; j++) next[j + 1] ^= mul(g[j], root);
    g = next;
  }
  const r = new Array(n).fill(0);
  for (const d of data) { const f = d ^ r.shift()!; r.push(0); for (let i = 0; i < n; i++) r[i] ^= mul(g[i + 1], f); }
  return r;
}

const MASK: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0, (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** Клітинки коду: [рядок][стовпець], true — чорна. */
export function qrMatrix(text: string): boolean[][] {
  const bytes = [...new TextEncoder().encode(text)];
  const v = TOTAL.findIndex((t, i) => i > 0 && t - EC[i] * BLOCKS[i] >= bytes.length + 2);
  if (v < 0) throw new Error('Текст задовгий для QR-коду');
  const room = TOTAL[v] - EC[v] * BLOCKS[v], size = 17 + 4 * v;
  // дані: режим 0100, довжина 8 бітів, байти, кінець, заповнювачі
  const bits = [0, 1, 0, 0, ...bin(bytes.length, 8), ...bytes.flatMap((b) => bin(b, 8)), 0, 0, 0, 0];
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join('').padEnd(8, '0'), 2));
  data.length = Math.min(data.length, room);
  for (let i = 0; data.length < room; i++) data.push(i % 2 ? 0x11 : 0xec);
  // блоки: коротші спереду, далі слова всіх блоків упереміж
  const short = Math.floor(room / BLOCKS[v]), long = room % BLOCKS[v], blocks: number[][] = [];
  for (let b = 0, at = 0; b < BLOCKS[v]; b++) { const n = short + (b >= BLOCKS[v] - long ? 1 : 0); blocks.push(data.slice(at, at + n)); at += n; }
  const ecc = blocks.map((b) => remainder(b, EC[v])), words: number[] = [];
  for (let i = 0; i <= short; i++) for (const b of blocks) if (i < b.length) words.push(b[i]);
  for (let i = 0; i < EC[v]; i++) for (const e of ecc) words.push(e[i]);

  const m: boolean[][] = Array.from({ length: size }, () => new Array(size).fill(false)), fixed = m.map((r) => r.slice());
  const set = (x: number, y: number, on: boolean) => { if (x >= 0 && y >= 0 && x < size && y < size) { m[y][x] = on; fixed[y][x] = true; } };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
    const d = Math.max(Math.abs(dx), Math.abs(dy));
    set(cx + dx, cy + dy, d !== 2 && d !== 4);
  }
  const a = ALIGN[v];
  for (const x of a) for (const y of a) {
    if ((x === 6 && y === 6) || (x === 6 && y === size - 7) || (x === size - 7 && y === 6)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  const format = (mask: number) => {                 // рівень M = 00, маска, 10 бітів БЧХ
    let r = mask;
    for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >> 9) * 0x537);
    const f = ((mask << 10) | r) ^ 0x5412, bit = (i: number) => ((f >> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (v >= 7) {
    let r = v;
    for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >> 11) * 0x1f25);
    const f = (v << 12) | r;
    for (let i = 0; i < 18; i++) { const on = ((f >> i) & 1) === 1, p = size - 11 + (i % 3), q = Math.floor(i / 3); set(p, q, on); set(q, p, on); }
  }
  // дані — змійкою парами стовпців справа наліво
  for (let right = size - 1, k = 0; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = (right + 1) & 2 ? i : size - 1 - i;
      if (fixed[y][x]) continue;
      m[y][x] = k < words.length * 8 && ((words[k >> 3] >> (7 - (k & 7))) & 1) === 1;
      k++;
    }
  }
  const flip = (mask: number) => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && MASK[mask](x, y)) m[y][x] = !m[y][x]; };
  let best = 0, least = Infinity;
  for (let k = 0; k < 8; k++) { flip(k); format(k); const p = penalty(m); if (p < least) { least = p; best = k; } flip(k); }
  flip(best); format(best);
  return m;
}
const bin = (v: number, n: number) => Array.from({ length: n }, (_, i) => (v >> (n - 1 - i)) & 1);

/** Штраф за одноманітність: довгі смуги, квадрати 2 × 2, візерунки, схожі на кутові мітки, перевага одного кольору. */
function penalty(m: boolean[][]): number {
  const n = m.length;
  let p = 0, dark = 0;
  for (const get of [(a: number, b: number) => m[a][b], (a: number, b: number) => m[b][a]]) for (let a = 0; a < n; a++) {
    let s = '';
    for (let b = 0, run = 0; b < n; b++) { s += get(a, b) ? 1 : 0; run = b && get(a, b) === get(a, b - 1) ? run + 1 : 1; if (run === 5) p += 3; else if (run > 5) p++; }
    for (let b = 0; b <= n - 11; b++) { const w = s.slice(b, b + 11); if (w === '10111010000' || w === '00001011101') p += 40; }
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (m[y][x]) dark++;
    if (x && y && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x] && m[y][x] === m[y - 1][x - 1]) p += 3;
  }
  return p + Math.floor(Math.abs((dark / (n * n)) * 100 - 50) / 5) * 10;
}

/** SVG з білим полем у 4 клітинки. */
export function qrSvg(text: string): string {
  const m = qrMatrix(text), n = m.length + 8;
  const d = m.flatMap((r, y) => r.map((on, x) => (on ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join('');
  return `<svg class="qr" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" role="img" aria-label="QR-код посилання"><path fill="#fff" stroke="none" d="M0 0h${n}v${n}H0z"/><path fill="#000" stroke="none" d="${d}"/></svg>`;
}
