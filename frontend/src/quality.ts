// Рівень графіки під пристрій: однакова модель міста, але різна кількість пікселів, дерев і деталей тіней.
//
// Телефон має екран щільністю 3: повний розмір — це 3 млн пікселів на кожен із двох шарів карти, удесятеро більше,
// ніж око розрізняє на 3D-моделі. Тому 3D малюється з меншою щільністю (під час руху карти — ще меншою, на зупинці
// різко), підписи й вулиці підкладки лишаються чіткими. Рівень вибирається за пристроєм, а якщо карта все одно
// рухається ривками — знижується сам (deck.ts, watchFrameRate) і запам'ятовується на два тижні.
// Людина може вибрати рівень сама (меню «Світло»). `?q=0…2` в адресі — примусово, для вимірювань.
import { deviceLevel } from './device';

export interface Quality {
  dpr: number;          // щільність пікселів 3D-моделі, не більше
  moveDpr: number;      // те саме, поки карта рухається
  mapDpr: number;       // щільність підкладки з підписами
  samples: number;      // скільки кадрів складається, поки камера стоїть; 0 — без буфера сцени, одразу на екран
  sunMaps: [number, number]; // розмір карт тіней: ближньої й дальньої, пікселів
  openMap: number;      // розмір карти «скільки неба видно»; 0 — без неї
  shadows: boolean;     // тіні ввімкнено одразу
  farTreeShadows: boolean;
  roofShadows: boolean; // тіні від схилів, парапетів і надбудов дахів
  trees: number;        // дерев одночасно
  cars: number;         // авто на вулицях одночасно (для вигляду)
  treeRadius: number;   // найдалі від центру виду, м
  cacheMB: number;      // будинки, які лишаються в пам'яті поза видом
}
const LEVELS: Quality[] = [
  { dpr: 1.25, moveDpr: 1, mapDpr: 1.5, samples: 0, sunMaps: [1024, 1024], openMap: 0, shadows: false, farTreeShadows: false, roofShadows: false, trees: 5000, cars: 0, treeRadius: 1000, cacheMB: 24 },
  { dpr: 1.75, moveDpr: 1, mapDpr: 2, samples: 10, sunMaps: [1536, 1024], openMap: 512, shadows: true, farTreeShadows: false, roofShadows: false, trees: 11000, cars: 1500, treeRadius: 1500, cacheMB: 40 },
  { dpr: 2, moveDpr: 1.25, mapDpr: 2, samples: 28, sunMaps: [3072, 2048], openMap: 1024, shadows: true, farTreeShadows: true, roofShadows: true, trees: 32000, cars: 7000, treeRadius: 2400, cacheMB: 96 },
];
const KEY = 'kdt.quality.2';                    // 2: рівні, знижені до версії 0.10, не переносяться
const CHOICE = 'kdt.graphics';                  // рівень, який людина вибрала сама (меню «Світло»)
const KEEP_MS = 14 * 24 * 3600 * 1000;

const isLevel = (v: string | null): v is string => !!v && /^[012]$/.test(v);
const forced = new URLSearchParams(location.search).get('q');
let choice = localStorage.getItem(CHOICE);

function automatic(): number {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (s && Date.now() - s.at < KEEP_MS) return s.level;
  } catch { /* зіпсований запис — визначаємо заново */ }
  return deviceLevel(matchMedia('(hover: none) and (pointer: coarse)').matches, (navigator as any).deviceMemory, navigator.hardwareConcurrency);
}

let level = isLevel(forced) ? +forced : isLevel(choice) ? +choice : automatic();
export const quality = () => LEVELS[level];
export const qualityLevel = () => level;
/** Рівень, вибраний людиною, або 'auto'. */
export const qualityChoice = () => (isLevel(choice) ? choice : 'auto');
/** Вибір людини: рівень 0–2 або 'auto'. Вибраний рівень сам не знижується. */
export function chooseQuality(v: string) {
  choice = isLevel(v) ? v : null;
  if (choice) localStorage.setItem(CHOICE, choice); else { localStorage.removeItem(CHOICE); localStorage.removeItem(KEY); }
  level = choice ? +choice : automatic();
}
/** На рівень легше; false — уже найлегший або рівень вибрала людина. */
export function lowerQuality(): boolean {
  if (!level || qualityChoice() !== 'auto') return false;
  level--;
  localStorage.setItem(KEY, JSON.stringify({ level, at: Date.now() }));
  return true;
}
export const pixelRatio = (max: number) => Math.min(window.devicePixelRatio || 1, max);
