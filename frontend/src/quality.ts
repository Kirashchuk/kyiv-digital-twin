// Рівень графіки під пристрій: однакова модель міста, але різна кількість пікселів, дерев і деталей тіней.
//
// Телефон має екран щільністю 3: повний розмір — це 3 млн пікселів на кожен із двох шарів карти, удесятеро більше,
// ніж око розрізняє на 3D-моделі. Тому 3D малюється з меншою щільністю (під час руху карти — ще меншою, на зупинці
// різко), підписи й вулиці підкладки лишаються чіткими. Рівень вибирається за пристроєм, а якщо карта все одно
// рухається ривками — знижується сам (deck.ts, watchFrameRate) і запам'ятовується на два тижні.
// `?q=0…2` в адресі — примусово, для вимірювань.
export interface Quality {
  dpr: number;          // щільність пікселів 3D-моделі, не більше
  moveDpr: number;      // те саме, поки карта рухається
  mapDpr: number;       // щільність підкладки з підписами
  shadowMap: number;    // розмір карти тіней по довшій стороні, пікселів
  shadows: boolean;     // тіні ввімкнено одразу
  farTreeShadows: boolean;
  roofShadows: boolean; // тіні від схилів, парапетів і надбудов дахів
  trees: number;        // дерев одночасно
  treeRadius: number;   // найдалі від центру виду, м
  cacheMB: number;      // будинки, які лишаються в пам'яті поза видом
}
const LEVELS: Quality[] = [
  { dpr: 1.25, moveDpr: 1, mapDpr: 1.5, shadowMap: 1024, shadows: false, farTreeShadows: false, roofShadows: false, trees: 5000, treeRadius: 1000, cacheMB: 24 },
  { dpr: 1.75, moveDpr: 1, mapDpr: 2, shadowMap: 1280, shadows: true, farTreeShadows: false, roofShadows: false, trees: 11000, treeRadius: 1500, cacheMB: 40 },
  { dpr: 2, moveDpr: 1.25, mapDpr: 2, shadowMap: 2048, shadows: true, farTreeShadows: true, roofShadows: true, trees: 32000, treeRadius: 2400, cacheMB: 96 },
];
const KEY = 'kdt.quality';
const KEEP_MS = 14 * 24 * 3600 * 1000;

function initial(): number {
  const forced = new URLSearchParams(location.search).get('q');
  if (forced && /^[012]$/.test(forced)) return +forced;
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (s && Date.now() - s.at < KEEP_MS) return s.level;
  } catch { /* зіпсований запис — визначаємо заново */ }
  const memory = (navigator as any).deviceMemory ?? 8, cores = navigator.hardwareConcurrency ?? 8;
  const touch = matchMedia('(hover: none) and (pointer: coarse)').matches;
  if (touch) return memory <= 3 || cores <= 4 ? 0 : 1;
  return memory <= 2 || cores <= 2 ? 1 : 2;
}

let level = initial();
export const quality = () => LEVELS[level];
export const qualityLevel = () => level;
/** На рівень легше; false — уже найлегший. */
export function lowerQuality(): boolean {
  if (!level) return false;
  level--;
  localStorage.setItem(KEY, JSON.stringify({ level, at: Date.now() }));
  return true;
}
export const pixelRatio = (max: number) => Math.min(window.devicePixelRatio || 1, max);
