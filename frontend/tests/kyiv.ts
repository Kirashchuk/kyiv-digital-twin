// Справжні дані Києва для тестів гри: ті самі файли public/access, що й у браузері.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { Source } from '../src/game/world.ts';
import { WalkNet } from '../src/walk-core.ts';

const ACCESS = new URL('../public/access/', import.meta.url);
const kdt = (f: string) => { const b = gunzipSync(readFileSync(new URL(f, ACCESS))); return new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const json = (f: string) => JSON.parse(readFileSync(new URL(f, ACCESS), 'utf-8'));
export const KX = Math.cos((50.45 * Math.PI) / 180) * 111320, KY = 110540;

export function kyiv() {
  const city = json('city.json'), raw = kdt('base.kdt'), n: number = city.objectids, box: number[] = city.bbox;
  const u16 = (k: number) => new Uint16Array(raw.slice(2 * n * k, 2 * n * (k + 1)).buffer);
  const gx = u16(0), gy = u16(1), x = new Float32Array(n), y = new Float32Array(n);
  for (let i = 0; i < n; i++) { x[i] = (gx[i] / 65535) * (box[2] - box[0]) * KX; y[i] = (gy[i] / 65535) * (box[3] - box[1]) * KY; }
  const points: Source['points'] = {};
  for (const [id, s] of Object.entries<any>(json('services.json'))) {
    if (id === 'park') continue;                 // відстань до парку — до його входів, а в файлі лише середини
    const m = s.x.length, px = new Float32Array(m), py = new Float32Array(m);
    for (let i = 0, a = 0, b = 0; i < m; i++) { a += s.x[i]; b += s.y[i]; px[i] = (a / 1e5 - box[0]) * KX; py[i] = (b / 1e5 - box[1]) * KY; }
    points[id] = { x: px, y: py, n: m };
  }
  const src: Source = { n, x, y, residents: u16(2), level: raw.slice(6 * n, 7 * n), green: raw.slice(8 * n, 9 * n), services: city.services, points,
    dist: Object.fromEntries(city.services.map((s: any) => [s.id, kdt(`${s.id}.kdt`)])), net: new WalkNet(kdt('walk.kdt')), people: city.population };
  const at = (lon: number, lat: number): [number, number] => [(lon - box[0]) * KX, (lat - box[1]) * KY];
  return { city, src, at };
}
