// Місто цілком (масштаб до 12,9): окремі будинки менші за піксель, тож аналіз показують кружки кварталів 300 × 300 м.
// Розмір — скільки людей живе, колір — стан, у якому живе більшість із них. Працює для будь-якого фарбування.
import { ScatterplotLayer } from '@deck.gl/layers';
import { KX, KY, latOf, loadBase, loadCity, lonOf, people, type Base, type City } from './access';
import { state } from './state';

export const DOTS_BELOW = 12.9;
const CELL_M = 300;
interface Dot { lon: number; lat: number; residents: number; share: number; color: [number, number, number]; r: number }

let base: Base | null = null, city: City | null = null;
let cache: { key: string; data: Dot[] } | null = null;

export const dotsReady = () => !!base;
export async function prepareDots() { [base, city] = await Promise.all([loadBase(), loadCity()]); }

function build(paint: NonNullable<typeof state.paint>): Dot[] {
  const b = base!, c = city!;
  const W = 400;
  const cells = new Map<number, { x: number; y: number; n: number; by: Map<number, number> }>();
  for (let o = 1; o < b.n; o++) {
    const w = b.residents[o];
    if (!w) continue;
    const rgb = paint.color(o);
    if (!rgb) continue;
    const x = (lonOf(b, c, o) - c.bbox[0]) * KX, y = (latOf(b, c, o) - c.bbox[1]) * KY;
    const k = Math.floor(y / CELL_M) * W + Math.floor(x / CELL_M);
    let q = cells.get(k);
    if (!q) cells.set(k, q = { x: 0, y: 0, n: 0, by: new Map() });
    const code = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
    q.x += x * w; q.y += y * w; q.n += w; q.by.set(code, (q.by.get(code) ?? 0) + w);
  }
  return [...cells.values()].filter((q) => q.n >= 5).map((q) => {
    const [code, top] = [...q.by].sort((p, r) => r[1] - p[1])[0];
    // площа кружка ~ мешканцям; 1500 людей і більше — кружок на всю клітинку
    return { lon: c.bbox[0] + q.x / q.n / KX, lat: c.bbox[1] + q.y / q.n / KY, residents: q.n, share: top / q.n,
      color: [(code >> 16) & 255, (code >> 8) & 255, code & 255] as [number, number, number], r: Math.max(38, 150 * Math.sqrt(Math.min(1, q.n / 1500))) };
  }).sort((a, z) => z.r - a.r);
}

export function dotLayer() {
  const p = state.paint!;
  if (cache?.key !== p.key) cache = { key: p.key, data: build(p) };
  return new ScatterplotLayer<Dot>({
    id: 'dots', data: cache.data, pickable: true, autoHighlight: true, highlightColor: [28, 35, 33, 60],
    getPosition: (d) => [d.lon, d.lat], getRadius: (d) => d.r, radiusMinPixels: 1.5, getFillColor: (d) => d.color,
    stroked: true, getLineColor: [251, 250, 247, 255], lineWidthUnits: 'pixels', getLineWidth: 0.7,
  });
}

export function dotTooltip(d: Dot): string {
  const hex = `#${d.color.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  const label = state.paint?.rows?.find(([c]) => c === hex)?.[1];
  return `Квартал: ≈ ${people(d.residents)}${label ? `\n${label}: ${Math.round(d.share * 100)} %` : ''}\nКлацніть, щоб наблизити`;
}
