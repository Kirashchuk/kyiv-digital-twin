// Знаки інструментів: контури 24 × 24, ті самі в панелі й на карті.
export const ICONS: Record<string, string> = {
  inspect: 'M5 3l14 8-6 1.6L10.5 19z',
  demolish: 'M4 20h16M6 20v-8l5-2v10M14 13l4-4M12 7l6 6 2-2-6-6z',
  clear: 'M5 7l5-3 8 3 1 8-7 5-7-4zM9 9l6 6M15 9l-6 6',
  house5: 'M4 20V8h16v12M8 12h1M12 12h1M16 12h1M8 16h1M12 16h1M16 16h1M3 20h18',
  house9: 'M4 20V5h7v7h9v8M7 9h1M7 13h1M7 17h1M12 16h1M16 16h1M3 20h18',
  tower: 'M8 20V3h8v17M11 7h2M11 11h2M11 15h2M4 20h16',
  quarter: 'M4 4h16v16H4zM8.5 8.5h7v7h-7zM4 12h4.5M15.5 12H20',
  kindergarten: 'M4 20v-9l8-6 8 6v9zM12 20v-5M9.5 11.5h5',
  school: 'M3 10l9-5 9 5-9 5zM7 12.5V17c3 2.4 7 2.4 10 0v-4.5M21 10v5',
  clinic: 'M4 5h16v15H4zM12 9v7M8.5 12.5h7',
  shelter: 'M4 20v-6a8 8 0 0 1 16 0v6M9 20v-5h6v5',
  heating: 'M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 .3 1.5 1 2 1.5 2C10 8 11 5 12 3z',
  water: 'M12 3c4 5 6 7.5 6 11a6 6 0 0 1-12 0c0-3.5 2-6 6-11z',
  playground: 'M5 20L9 5h6l4 15M9 5v9M15 5v9M8 14h8',
  pharmacy: 'M8 3h8v3H8zM7 6h10v15H7zM12 10v6M9 13h6',
  grocery: 'M4 5h2l2 10h10l2-7H7M9 19h.01M17 19h.01',
  recycling: 'M6 8h12l-1 12H7zM4 8h16M9.5 8V5h5v3M10.5 12v5M13.5 12v5',
  park: 'M12 21v-7M12 14c-4 0-6-2-6-5a6 6 0 0 1 12 0c0 3-2 5-6 5z',
  path: 'M5 20c0-5 5-4 7-8s2-5 7-8M5 20h.01M19 4h.01',
  stop: 'M6 4h12v12H6zM6 11h12M9 19v-3M15 19v-3M9 13.5h.01M15 13.5h.01',
  metro: 'M4 18L8 7l4 7 4-7 4 11M3 18h4M17 18h4',
};
export const svg = (id: string) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[id]}"/></svg>`;
const pins = new Map<string, { url: string; width: number; height: number; anchorY: number }>();
/** Знак на карті: кружок з контуром інструмента й ніжкою. */
export function pin(id: string, color: string) {
  const k = `${id}${color}`;
  let p = pins.get(k);
  if (!p) {
    const s = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="116" viewBox="0 0 48 58"><path d="M24 57l-6-12h12z" fill="${color}" stroke="#fff" stroke-width="2"/><circle cx="24" cy="24" r="21.5" fill="${color}" stroke="#fff" stroke-width="3"/><g transform="translate(9 9) scale(1.25)" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[id]}"/></g></svg>`;
    pins.set(k, p = { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`, width: 96, height: 116, anchorY: 114 });
  }
  return p;
}
