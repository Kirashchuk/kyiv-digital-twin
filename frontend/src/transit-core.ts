// Транспортна доступність будинку: які маршрути поруч, як часто вони їздять і який рівень 0–6 з цього виходить.
// Дані збирає backend/tools/build_transit.py; формули індексу — ті самі, що й там (методика PTAL), їх звіряє
// tests/transit.test.ts: інакше паспорт показував би не той рівень, що карта.

export interface TransitLevels { levels: number[]; levels_no_power: number[]; worse_no_power: number }   // мешканців на рівнях 0–6
export interface TransitCity {
  generated_at: string; schedule_from: string; day: string; window: [number, number];
  walk_m_min: number; step_m: number; bands: number[];
  reach_m: Record<string, number>; spare_min: Record<string, number>;     // за групою
  groups: Record<string, string>;                                         // вид → група, у якій маршрути рахуються разом
  routes: [string, string, number][];                                     // вид, номер, коли їздить (WHEN)
  silent: [string, string][];                                             // є в місті, але в розкладі рейсів не мають
  residents: TransitLevels; districts: Record<string, TransitLevels>;
  index_quantiles: number[];                                              // 21 квантиль індексу, зважений на мешканців
}
/** Коли їздить маршрут: завжди; лише з електрикою; лише замість електротранспорту. */
export const WHEN = { always: 0, power: 1, outage: 2 } as const;
export const LEVELS = ['немає поруч', 'дуже слабка', 'слабка', 'середня', 'добра', 'дуже добра', 'відмінна'];

/** Маршрут, яким можна поїхати: з якої зупинки, скільки до неї йти, скільки рейсів за годину в один бік. */
export interface Ride { m: string; n: string; when: number; stop: string; lon: number; lat: number; d: number; perHour: number; value: number }
export interface HomeTransit { rides: Ride[]; index: number; level: number; noPower: { rides: number; index: number; level: number } }

type StopRow = [string, number, number, [number, number][]];              // назва, довгота, широта, [маршрут, рейсів за годину]
export interface TransitCell { oid: Uint32Array; from: Uint32Array; stop: Uint16Array; d: Uint8Array; stops: StopRow[] }

export function readTransitCell(raw: Uint8Array): TransitCell {
  const buf = raw.byteOffset % 4 ? raw.slice() : raw;
  const len = new DataView(buf.buffer, buf.byteOffset).getUint32(0, true);
  const head: { n: number; stops: StopRow[] } = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + len)));
  const n = head.n, at = 4 + len, from = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) from[i + 1] = from[i] + buf[at + 4 * n + i];
  const total = from[n], pairs = at + 5 * n;
  return { oid: new Uint32Array(buf.buffer, buf.byteOffset + at, n), from, stops: head.stops,
    stop: new Uint16Array(buf.slice(pairs, pairs + 2 * total).buffer), d: buf.subarray(pairs + 2 * total, pairs + 3 * total) };
}

/** Внесок маршруту: 30 / (пішки + половина інтервалу + запас на нерегулярність), хв. */
export const rideValue = (c: TransitCity, m: string, d: number, perHour: number) => 30 / (d / c.walk_m_min + 30 / perHour + c.spare_min[c.groups[m]]);

export const levelOf = (c: TransitCity, index: number) => (index <= 0 ? 0 : 1 + c.bands.filter((b) => b < index).length);

/** У кожній групі видів найкращий маршрут рахується повністю, решта — наполовину; групи додаються. */
export function indexOf(c: TransitCity, rides: Ride[]) {
  const by = new Map<string, { sum: number; best: number }>();
  for (const r of rides) {
    const g = by.get(c.groups[r.m]) ?? { sum: 0, best: 0 };
    by.set(c.groups[r.m], { sum: g.sum + r.value, best: Math.max(g.best, r.value) });
  }
  return [...by.values()].reduce((s, g) => s + (g.sum + g.best) / 2, 0);
}

export function homeTransit(c: TransitCity, cell: TransitCell, oid: number): HomeTransit | null {
  const i = cell.oid.indexOf(oid);
  if (i < 0) return null;
  const best = new Map<number, Ride>();
  for (let k = cell.from[i]; k < cell.from[i + 1]; k++) {
    const [stop, lon, lat, routes] = cell.stops[cell.stop[k]], d = cell.d[k] * c.step_m;
    for (const [r, perHour] of routes) {
      const [m, n, when] = c.routes[r];
      if (d > c.reach_m[c.groups[m]]) continue;
      const value = rideValue(c, m, d, perHour);
      if (value > (best.get(r)?.value ?? 0)) best.set(r, { m, n, when, stop, lon, lat, d, perHour, value });
    }
  }
  const all = [...best.values()].sort((a, b) => b.value - a.value);
  const rides = all.filter((r) => r.when !== WHEN.outage), dark = all.filter((r) => r.when !== WHEN.power);
  const index = indexOf(c, rides), without = indexOf(c, dark);
  return { rides, index, level: levelOf(c, index), noPower: { rides: dark.length, index: without, level: levelOf(c, without) } };
}

/** «кожні 12 хв», «раз на годину», «раз на 2 год». */
export function every(perHour: number) {
  const min = 60 / perHour;
  if (min < 55) return `кожні ${Math.max(1, Math.round(min))} хв`;
  return min < 80 ? 'раз на годину' : `раз на ${(min / 60).toLocaleString('uk-UA', { maximumFractionDigits: 1 })} год`;
}
