// Висота сонця над горизонтом у Києві (спрощені формули NOAA, точність ~0,5°) і похідні множники освітлення:
// скільки світить сонце, наскільки темне небо, коли вмикаються вікна. Час — той самий, що на повзунку «Сонце».
const RAD = Math.PI / 180;
const KYIV = { lat: 50.45, lon: 30.52 };

/** Напрямок на сонце: одиничний вектор (схід, північ, угору). */
export function sunVector(ts: number, lat = KYIV.lat, lon = KYIV.lon): [number, number, number] {
  const d = (ts - 946728000000) / 86400000; // доби від J2000.0 (01.01.2000 12:00 UTC)
  const g = (357.529 + 0.98560028 * d) * RAD;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const e = (23.439 - 0.00000036 * d) * RAD;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = ((18.697374558 + 24.06570982441908 * d) % 24 + 24) % 24;
  const ha = (gmst * 15 + lon) * RAD - ra;
  const la = lat * RAD;
  return [-Math.cos(dec) * Math.sin(ha), Math.sin(dec) * Math.cos(la) - Math.cos(dec) * Math.sin(la) * Math.cos(ha),
    Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha)];
}
/** Висота сонця, градуси (від’ємна — сонце під горизонтом). */
export const sunElevation = (ts: number, lat = KYIV.lat, lon = KYIV.lon): number => Math.asin(sunVector(ts, lat, lon)[2]) / RAD;

/** Зсув київського часу від UTC, хв (з урахуванням літнього часу). */
function kyivOffsetMinutes(d: Date): number {
  const s = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Kyiv', timeZoneName: 'shortOffset' })
    .formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+2';
  const m = s.match(/GMT([+-]\d+)(?::(\d+))?/);
  return m ? +m[1] * 60 + Math.sign(+m[1]) * +(m[2] ?? 0) : 120;
}
/** День, для якого рахується сонце: null — сьогодні, інакше [місяць 1…12, число] поточного року. */
let sunDay: [number, number] | null = [6, 21];
export function setSunDay(d: [number, number] | null) { sunDay = d; }
export const getSunDay = () => sunDay;

/** Мітка часу (мс) для хвилин доби за київським часом у вибраний день (setSunDay). */
export function sunTimestamp(minutes: number): number {
  const now = sunDay ? new Date(Date.UTC(new Date().getUTCFullYear(), sunDay[0] - 1, sunDay[1], 12)) : new Date();
  const midnightUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return midnightUtc + (minutes - kyivOffsetMinutes(now)) * 60_000;
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export interface Daylight {
  elevation: number; // градуси
  sun: number;       // 0…1 — сила прямого сонячного світла
  sky: number;       // 0 — ніч, 1 — день (кольори підкладки й неба)
  night: number;     // 0…1 — частка «нічного міста»: світяться вікна, ліхтарі
}

export function daylight(ts: number): Daylight {
  const elevation = sunElevation(ts);
  return {
    elevation,
    sun: smooth(-2, 12, elevation),
    sky: smooth(-9, 6, elevation),
    night: 1 - smooth(-6, 4, elevation),
  };
}
