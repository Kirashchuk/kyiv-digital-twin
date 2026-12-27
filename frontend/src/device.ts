// Який рівень графіки (quality.ts) дати пристрою і коли вважати рух карти повільним. Чисті правила, без браузера: tests/device.test.ts.

/**
 * Рівень за пристроєм. Safari не повідомляє обсяг пам'яті, а про кожен процесор, менший за 8 ядер, каже «4»
 * (WebKit, NavigatorBase.cpp), тож 4 ядра без відомої пам'яті — це звичайний iPhone, а не слабкий телефон.
 */
export function deviceLevel(touch: boolean, memory: number | undefined, cores: number | undefined): 0 | 1 | 2 {
  if (memory == null) return touch ? ((cores ?? 8) <= 2 ? 0 : 1) : (cores ?? 8) <= 2 ? 1 : 2;
  if (touch) return memory <= 3 || (cores ?? 8) <= 4 ? 0 : 1;
  return memory <= 2 || (cores ?? 8) <= 2 ? 1 : 2;
}

/**
 * Чи рухається карта ривками. `cap` — скільки кадрів за секунду взагалі дає браузер: у режимі енергозбереження
 * iPhone обмежує всі сторінки до 30, і це не привід спрощувати графіку.
 */
export const tooSlow = (fps: number, antialias: boolean, cap: number) => fps < Math.min(antialias ? 40 : 28, cap * 0.65);

/** Найменша частка роздільності сцени під час руху: нижче зникають вікна. */
export const MIN_SCALE = 0.6;
/**
 * Роздільність сцени, поки карта рухається. Рух має бути плавним навіть на вбудованій відеокарті, а розмиту на мить
 * картинку око під час руху майже не помічає: на зупинці кадр знову повний. `gap` — звичайний проміжок між кадрами, мс,
 * `best` — найменший, який дає екран (16,7 на 60 Гц), `calm` — скільки разів поспіль кадри йшли без затримки.
 */
export function nextScale(scale: number, gap: number, best: number, calm: number): number {
  const target = Math.max(18, best * 1.1), round = (v: number) => Math.round(v * 20) / 20;
  if (gap > target * 1.2) return Math.max(MIN_SCALE, Math.min(scale - 0.05, round(scale * Math.max(0.6, Math.sqrt(target / gap)))));
  return calm >= 8 && scale < 1 ? Math.min(1, round(scale + 0.1)) : scale;
}
