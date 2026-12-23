// Маленькі мережі для тестів: той самий формат, що й у backend/tools/walk.py (write), але без gzip.
import { WalkNet } from '../src/walk-core.ts';

export function makeNet(nodes: [number, number][], edges: [number, number, boolean?][]): WalkNet {
  const out: number[] = [];
  const u32 = (v: number) => out.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
  const varint = (v: number) => { while (v > 127) { out.push((v & 127) | 128); v = Math.floor(v / 128); } out.push(v); };
  const zigzag = (v: number) => varint(v >= 0 ? v * 2 : -v * 2 - 1);
  const e = edges.map(([a, b, m]) => [Math.min(a, b), Math.max(a, b), m ? 1 : 0]).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  u32(nodes.length); u32(e.length);
  for (const k of [0, 1]) nodes.forEach((n, i) => zigzag(Math.round(n[k] * 2) - (i ? Math.round(nodes[i - 1][k] * 2) : 0)));
  e.forEach(([a], i) => varint(a - (i ? e[i - 1][0] : 0)));
  e.forEach(([a, b, m]) => varint((b - a) * 2 + m));
  return new WalkNet(Uint8Array.from(out));
}

/** Квартальна сітка вулиць size × size з кроком step метрів. */
export function makeGrid(size: number, step: number): WalkNet {
  const nodes: [number, number][] = [], edges: [number, number][] = [];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    nodes.push([x * step, y * step]);
    if (x) edges.push([y * size + x - 1, y * size + x]);
    if (y) edges.push([(y - 1) * size + x, y * size + x]);
  }
  return makeNet(nodes, edges);
}
