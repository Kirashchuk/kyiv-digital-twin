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
