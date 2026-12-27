// Камера сцени з матриці deck.gl: де стоїть, куди дивиться і якими променями крізь кути екрана видно землю.
// Чиста геометрія, без браузера: tests/camera.test.ts.
import type { V3 } from './sky';

export interface Camera {
  eye: V3;
  /** Напрямок оптичної осі. Це не завжди промінь крізь середину екрана: панель збоку зсуває вісь (setPadding). */
  forward: V3;
  /** Промінь у лівий нижній кут і прирости до правого нижнього й лівого верхнього; довжина вздовж осі — 1. */
  rays: [V3, V3, V3];
  /** Розмір пікселя на відстані 1. */
  pixel: number;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** `world(x, y, z)` — точка сцени за пікселем екрана (вісь y вниз) і глибиною −1…1; w, h — розмір екрана. */
export function cameraOf(world: (x: number, y: number, z: number) => V3, w: number, h: number): Camera {
  // положення — перетин двох променів крізь протилежні кути
  const a = world(0, 0, -1), b = world(w, h, -1), da = sub(world(0, 0, 1), a), db = sub(world(w, h, 1), b), o = sub(a, b);
  const A = dot(da, da), B = dot(da, db), C = dot(db, db), D = dot(da, o), E = dot(db, o), t = (B * E - C * D) / (A * C - B * B);
  const eye: V3 = [a[0] + da[0] * t, a[1] + da[1] * t, a[2] + da[2] * t];
  // дальня площина перпендикулярна до оптичної осі, хоч би де на екрані була її середина
  const lb = world(0, h, 1), right = sub(world(w, h, 1), lb), up = sub(world(0, 0, 1), lb), n = cross(up, right), len = Math.hypot(...n);
  const forward = n.map((v) => v / len) as V3, first = sub(lb, eye), k = 1 / dot(first, forward);
  const scale = (v: V3) => v.map((x) => x * k) as V3;
  const rx = scale(right);
  return { eye, forward, rays: [scale(first), rx, scale(up)], pixel: Math.hypot(...rx) / w };
}
