// Розставлення авто й ліхтарів уздовж вулиць OpenStreetMap: лише для вигляду, це не дані про рух чи освітлення (так і
// написано біля перемикача в меню «Світло»). Місця сталі: та сама вулиця завжди має ті самі авто. Уночі плями світла
// від ліхтарів лягають на дорогу, стіни й дерева (render/scene.ts, карта світла).
import { DecorLayer } from './render/decor-layer';
import { setLamps } from './render/scene';
import { quality } from './quality';
import { state } from './state';

export const KX = Math.cos((50.45 * Math.PI) / 180) * 111320, KY = 110540;
type RGB = [number, number, number];
interface Item { p: [number, number, number]; s: [number, number, number, number]; c: RGB }

/** Проїжджа частина, м (двостороння, одностороння), авто в русі на км смуги, частка зайнятих місць біля бордюру, ліхтарі. */
const STREETS: Record<string, { w: number; w1: number; flow: number; park: number; lamps: boolean }> = {
  motorway: { w: 26, w1: 13, flow: 16, park: 0, lamps: true }, trunk: { w: 22, w1: 11.5, flow: 20, park: 0, lamps: true },
  primary: { w: 17, w1: 9, flow: 22, park: 0.12, lamps: true }, secondary: { w: 13, w1: 7.5, flow: 18, park: 0.3, lamps: true },
  tertiary: { w: 10, w1: 6.5, flow: 12, park: 0.45, lamps: true }, minor: { w: 7, w1: 4.5, flow: 4, park: 0.5, lamps: true },
  service: { w: 4.5, w1: 4, flow: 0.8, park: 0.16, lamps: false },
};
/** Кольори авто в місті: здебільшого білі, сірі й чорні. */
const PAINT: RGB[] = [[214, 214, 210], [224, 224, 222], [150, 153, 156], [96, 99, 103], [34, 35, 38], [24, 25, 28], [62, 66, 72], [178, 180, 181], [40, 58, 92], [116, 26, 24], [120, 108, 90], [30, 62, 50]];
const WARM: RGB = [255, 196, 128], WHITE: RGB = [255, 232, 200];

const hash = (a: number, b: number, k: number) => {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(k, 0x9e3779b9);
  h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

let cars: Item[] = [], lamps: Item[] = [], version = 0;

/** Рахує авто й ліхтарі в радіусі від центру виду; roads — об'єкти шару transportation підкладки. */
export function placeDecor(roads: any[], lng: number, lat: number, radius: number, ground: (lon: number, lat: number) => number) {
  const cx = lng * KX, cy = lat * KY, R2 = radius * radius, taken = new Set<string>();
  const free = (x: number, y: number, m: number, tag: string) => {
    const k = `${tag}${Math.round(x / m)}/${Math.round(y / m)}`;
    if (taken.has(k)) return false;
    taken.add(k); return true;
  };
  /** Чи не стоїть поруч інше авто: габарит 5,4 × 2,3 м у напрямку руху. */
  const spots = new Map<string, number[][]>();
  const clear = (x: number, y: number, a: number) => {
    const i = Math.floor(x / 6), j = Math.floor(y / 6), c = Math.cos(a), s = Math.sin(a);
    for (let u = i - 1; u <= i + 1; u++) for (let v = j - 1; v <= j + 1; v++) for (const [px, py, pa] of spots.get(`${u}/${v}`) ?? []) {
      const dx = px - x, dy = py - y, hit = (k: number, l: number) => Math.abs(dx * k + dy * l) < 5.6 && Math.abs(dy * k - dx * l) < 2.3;
      if (hit(c, s) || hit(Math.cos(pa), Math.sin(pa)) || (Math.abs(Math.sin(pa - a)) > 0.3 && dx * dx + dy * dy < 25)) return false;
    }
    const k = `${i}/${j}`;
    (spots.get(k) ?? spots.set(k, []).get(k)!).push([x, y, a]);
    return true;
  };
  cars = []; lamps = [];
  const busy = state.cars && quality().cars > 0;          // авто вимкнено — не рахуємо місць даремно
  const put = (list: Item[], x: number, y: number, s: Item['s'], c: RGB) => { const lo = x / KX, la = y / KY; list.push({ p: [lo, la, ground(lo, la)], s, c }); };
  if (radius) for (const f of roads) {
    const st = STREETS[f.properties.class as string], t = f.geometry;
    if (!st || f.properties.brunnel === 'tunnel') continue;
    const oneway = f.properties.oneway === 1, w = oneway ? st.w1 : st.w, lanes = Math.max(1, Math.floor((oneway ? w : w / 2) / 3.3));
    for (const line of t.type === 'LineString' ? [t.coordinates] : t.type === 'MultiLineString' ? t.coordinates : []) {
      for (let i = 0; i + 1 < line.length; i++) {
        const ax = line[i][0] * KX, ay = line[i][1] * KY, dx = line[i + 1][0] * KX - ax, dy = line[i + 1][1] * KY - ay, len = Math.hypot(dx, dy);
        if (len < 1 || (ax - cx) ** 2 + (ay - cy) ** 2 > (radius + len) ** 2) continue;
        const ux = dx / len, uy = dy / len, nx = uy, ny = -ux, dir = Math.atan2(uy, ux);     // n — праворуч за рухом
        const at = (d: number, o: number): [number, number] => [ax + ux * d + nx * o, ay + uy * d + ny * o];
        const inside = (x: number, y: number) => (x - cx) ** 2 + (y - cy) ** 2 < R2;
        if (busy) {
          // у русі: крок 7 м уздовж кожної смуги, авто — за випадковістю клітинки
          for (let side = oneway ? 1 : -1; side <= 1; side += 2) for (let l = 0; l < lanes; l++) {
            const o = oneway ? (l + 0.5) * (w / lanes) - w / 2 : side * (l + 0.5) * (w / 2 / lanes);
            for (let d = 4; d < len; d += 7) {
              const [x, y] = at(d, o), gx = Math.round(x / 7), gy = Math.round(y / 7);
              if (hash(gx, gy, 31) > st.flow * 0.007 || !inside(x, y) || !clear(x, y, dir)) continue;
              car(x, y, side > 0 ? dir : dir + Math.PI, gx, gy);
            }
          }
          // біля бордюру
          if (st.park) for (let d = 9; d < len - 9; d += 6.2) for (const side of oneway ? [1] : [1, -1]) {
            const [x, y] = at(d, side * (w / 2 + (f.properties.class === 'service' ? 0.9 : -0.6))), gx = Math.round(x / 3), gy = Math.round(y / 3);
            if (hash(gx, gy, 57) > st.park * (0.4 + 1.2 * hash(Math.round(x / 60), Math.round(y / 60), 9)) || !inside(x, y) || !clear(x, y, dir)) continue;
            car(x, y, side > 0 ? dir : dir + Math.PI, gx, gy);
          }
        }
        if (st.lamps) for (let d = 6; d < len; d += 12) {
          const [x0, y0] = at(d, 0);
          if (!inside(x0, y0) || !free(x0, y0, w > 12 ? 30 : 34, 'l')) continue;
          for (const side of w > 12 ? [1, -1] : [hash(Math.round(x0), Math.round(y0), 3) > 0.5 ? 1 : -1]) {
            const [x, y] = at(d, side * (w / 2 + 0.9));
            put(lamps, x, y, [Math.atan2(-ny * side, -nx * side), 1, 1, w > 12 ? 1.15 : 0.9], w > 12 ? WHITE : WARM);
          }
        }
      }
    }
  }
  function car(x: number, y: number, a: number, gx: number, gy: number) {
    const r = hash(gx, gy, 5), van = r > 0.93, suv = r > 0.6;
    const k = 0.94 + 0.12 * hash(gx, gy, 8);
    put(cars, x, y, [a + (hash(gx, gy, 6) - 0.5) * 0.04, k * (van ? 1.22 : 1), van ? 1.1 : suv ? 1.04 : 1, van ? 1.45 : suv ? 1.17 : 1], van ? PAINT[1] : PAINT[Math.floor(hash(gx, gy, 7) ** 1.35 * PAINT.length)]);
  }
  const near = (t: Item) => (t.p[0] * KX - cx) ** 2 + (t.p[1] * KY - cy) ** 2, most = quality().cars;
  if (cars.length > most) { cars.sort((a, b) => near(a) - near(b)); cars.length = most; }
  version++;
  setLamps(lamps.map((l) => {
    const reach = 1.8;                                      // світильник винесено над дорогою
    return [l.p[0] + (Math.cos(l.s[0]) * reach) / KX, l.p[1] + (Math.sin(l.s[0]) * reach) / KY, l.c === WARM ? 1 : 0];
  }), lng, lat, radius);
}

export const decorCount = () => ({ cars: cars.length, lamps: lamps.length });

export function decorLayers(): any[] {
  if (!quality().cars) return [];
  return [state.cars && cars.length && new DecorLayer({ id: `decor-cars-${version}`, kind: 'car', data: cars }),
    state.lamps && lamps.length && new DecorLayer({ id: `decor-lamps-${version}`, kind: 'lamp', data: lamps })].filter(Boolean);
}
