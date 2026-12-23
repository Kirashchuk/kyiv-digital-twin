// Реалістичний вигляд будівель з відкритих даних. Колір даху — виміряний зі знімків Sentinel-2 (roofs.kdt,
// tools/build_satellite.py), а де не виміряний — типовий для класу. Фасад — за типом забудови (types.kdt,
// tools/build_access.py: хрущовка, сталінка, панельна секція, вежа, історичний дім…): палітра, поверх, вікна й балкони.
// Справжні кольори з OpenStreetMap (building:colour, roof:colour), якщо вони є, мають пріоритет, але зведені до
// фарб, які бувають на будинках: назви на кшталт «blue» чи «yellow» інакше давали кислотні плями.
import { fetchKdt } from './kdt';

type RGB = [number, number, number];

/** Порядок = код класу в appearance.bin (синхронно з backend/tools/build_appearance.py). */
export const CLASSES = [
  'unknown', 'house', 'apartment', 'historic', 'office', 'retail', 'industrial', 'garage',
  'utility', 'school', 'medical', 'public', 'religious', 'transport', 'wooden', 'metal',
] as const;
type Cls = (typeof CLASSES)[number];

/** Тип вікон для шейдера фасаду (building-layer.ts). */
export const WIN = { none: 0, residential: 1, house: 2, historic: 3, office: 4, retail: 5, industrial: 6, institution: 7, religious: 8,
  panel: 9, khrushchovka: 10, stalinka: 11, modern: 12, tower: 13 } as const;

/** Тип забудови = код у types.kdt (синхронно з TYPES у backend/tools/build_access.py). */
export const TYPE = { other: 0, house: 1, historic: 2, stalinka: 3, khrushchovka: 4, panelLow: 5, panelHigh: 6, tower: 7, modern: 8,
  apartment: 9, industrial: 10, public: 11, garage: 12 } as const;

const hex = (h: string): RGB => { const n = parseInt(h, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const pal = (s: string): RGB[] => s.split(' ').map(hex);

// Палітри стін — вицвілі фарби, цегла, керамічна плитка й панелі київської забудови. Дахи — запасний варіант
// для будівель, чий дах на знімку не виміряти (дрібні, під деревами).
const WALL: Record<Cls, RGB[]> = {
  unknown: pal('cfcbc1 c8c1b3 d3cab8 bdb7ab'),
  apartment: pal('d5d1c7 cac5ba c8bda9 d6cbb6 bdb6a9 b7b1a5 d0c2a8 b8ab97 dad5ca aaa9a5 9f7260 c3b49c'),
  historic: pal('dccba0 d2bb92 e3d8c0 c9b189 b58c6d a4674e d3c5b1 c3cabb d6b29d c1aa86 e6ddcb b0b9aa ccaf78 975844'),
  house: pal('d8cebc cbbca0 bca587 e0d8c8 ab9a7f c6b697 96604c c0c2be d3c3a5 b09a7e e3dccf 8f7f6b'),
  office: pal('8d959c a7acb0 737c84 b8bab8 c9c6bf 848e96'),
  retail: pal('c6c1b5 b5b1a5 a6abb0 d0cbc0 9a9ea1'),
  industrial: pal('a9a69e 9c9a94 b3b0a7 90958f a19688 828d95 b6b8b7 9a7462'),
  garage: pal('9b978f a69f93 8f8b83 aea79b 857f76 8b6a58'),
  utility: pal('b1aca2 a09b91 bcb7ac'),
  school: pal('d6cfbf c9bda6 ded8cb c5b292 bac3b7 b9a083'),
  medical: pal('dcdad3 d2d0c8 c9ccca'),
  public: pal('d8ccb1 ccbfa5 dfd7c6 b9b2a4'),
  religious: pal('ebe8df e6e2d6 dbd3c1 b9c6cf'),
  transport: pal('b8b5ad a8acaf c4c0b7'),
  wooden: pal('7e6045 6f5540 8a6b4d 635040 917453'),
  metal: pal('989da1 8c9297 a7abad 73838f'),
};
/** Палітри стін за типом забудови (мають перевагу над класом). */
const WALL_TYPE: Partial<Record<number, RGB[]>> = {
  [TYPE.khrushchovka]: pal('c9c4b8 bfb9ac d1ccc0 b0a797 a5806b bab3a5 cdc2ad a19b91 d6d0c2 9b7460'),
  [TYPE.panelLow]: pal('d1cec6 c5c2b9 bbb8b0 d8d4ca cec4b2 c1b5a4 b4b8b8 cabfaa bdad97 adb0ae c9b98d a3b09b'),
  [TYPE.panelHigh]: pal('d5d2ca c9c6be bfbcb4 dcd8ce d2c8b6 c5b9a8 b7bbbc c9b89f b3a48f d6cdbd bf9c80 b3bfae'),
  [TYPE.tower]: pal('d8d4cb cbc7be c1b8a8 bca78c d0c8ba b7b9b8 a98f79 dcd6c9'),
  [TYPE.stalinka]: pal('cfbd98 d3c09d c4af87 d9caab c0ac8b cdb99d b29f82 dbcfb8 c4a98a'),
  [TYPE.modern]: pal('dcd8d0 ccc6bb bbb09f ad927a 9f9b94 d2cbbc c2c5c5 937661 afb5b9 e0ddd6 a4552f 8c8f91'),
};
const ROOF: Record<Cls, RGB[]> = {
  unknown: pal('7d7c78 73736f 868480'),
  apartment: pal('7d7c78 73736f 868480 6a6a67 8a867d 64645f'),
  historic: pal('727b7b 7f7d79 84604f 6b7470 646c72 908f8b 7a5649'),
  house: pal('7a4c3d 6f6a64 5f5f5d 74716b 82584a 595d60 66584d 56624f 6c6e6e 8b6552 4f5254 777067'),
  office: pal('7e8184 6f7275 8c8e8f'),
  retail: pal('8f9091 7e8081 a0a09e'),
  industrial: pal('82827f 74777a 959592 7f7a71 65696b 7d5f52'),
  garage: pal('706f6c 7a7874 63625f 837d74'),
  utility: pal('72726f 7f7e7a'),
  school: pal('757672 82817c'),
  medical: pal('7c7e7f'),
  public: pal('727a7b 676c6e'),
  religious: pal('b3933f 6b7e74 5f7480 b3933f'),
  transport: pal('7f8181 717475'),
  wooden: pal('5f5045 6f706f 56585a 74493c'),
  metal: pal('90959a 82868c'),
};
const WINDOWS: Record<Cls, number> = {
  unknown: WIN.residential, apartment: WIN.residential, historic: WIN.historic, house: WIN.house, office: WIN.office,
  retail: WIN.retail, industrial: WIN.industrial, garage: WIN.none, utility: WIN.none, school: WIN.institution,
  medical: WIN.institution, public: WIN.institution, religious: WIN.religious, transport: WIN.retail,
  wooden: WIN.none, metal: WIN.none,
};

/** Частки форм дахів (назва → частка) для класу будівлі: усього і за смугами поверховості. */
interface RoofDefaults { all: Record<string, number>; by_floors?: Record<string, Record<string, number>> }

/** Висота за поверховістю: до minFloors — mpf на поверх, далі — відкалібрована лінійна модель (tools/heights.py). */
export interface HeightModel { a: number; b: number; minFloors: number; mpf: number }

export interface Appearance {
  codes: Uint8Array;                                   // objectid → клас | (розмір сліду << 5)
  ground: Uint8Array | null;                           // objectid → [основа, підйом центру] (рельєф, ground.bin)
  groundScale: [number, number, number];               // зсув і кроки кодів рельєфу, м
  osm: Map<number, [RGB | null, RGB | null, string]>;  // справжні кольори фасаду й даху і форма даху з OSM
  roofDefaults: Record<string, RoofDefaults>;          // типові форми дахів за класом (з будівель, позначених в OSM)
  heightModel: HeightModel | null;
  roofs: Uint8Array | null;                            // objectid → індекс кольору даху + 1 (Sentinel-2), 0 — не виміряно
  roofPalette: RGB[];
  roofScenes: string[];                                // знімки, з яких виміряно дахи
  types: Uint8Array | null;                            // objectid → тип забудови (TYPE)
  shops: Uint8Array | null;                            // objectid → код вітрин першого поверху (tools/build_shopfronts.py)
  photoWalls: Map<number, RGB>;                        // objectid → фарба стін за фото з Вікісховища (tools/build_walls.py)
  counts: Record<string, number>;
  osmCount: number;
}

/**
 * Колір з OSM → фарба, яка буває на будинку: насиченість і яскравість обмежено. У OSM кольори часто записані
 * назвами («blue» = #0000ff), і буквально вони світяться на карті; золото бань лишається теплішим.
 */
export function pigment(c: RGB): RGB {
  const [r, g, b] = c.map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2;
  const sat = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  let hue = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;   // 0…6
  let S = Math.min(sat, 0.29 + 0.08 * Math.cos((hue * Math.PI) / 3));       // теплі фарби насиченіші за холодні
  let L = 0.2 + 0.6 * Math.min(1, Math.max(0, (l - 0.05) / 0.92));          // найсвітліше — 0,8: на сонці біле не вибілюється
  if (d && (hue < 0.55 || hue > 5.5) && S > 0.2) L = Math.min(L, 0.5);       // червоний дах — цегла й черепиця, а не корал
  if (d && hue > 0.55 && hue < 1.4) { hue = 0.68; S = Math.min(sat, 0.46); L = Math.max(L, 0.6); }   // жовтий на стінах — вохра, на банях — золото
  if (d && hue > 3.3 && hue < 5.2) { hue = 3.35; S = Math.min(S, 0.2); }     // фіалкових дахів не буває: сталева синь
  const C = (1 - Math.abs(2 * L - 1)) * S, x = C * (1 - Math.abs((hue % 2) - 1)), m = L - C / 2;
  const [R, G, B] = hue < 1 ? [C, x, 0] : hue < 2 ? [x, C, 0] : hue < 3 ? [0, C, x] : hue < 4 ? [0, x, C] : hue < 5 ? [x, 0, C] : [C, 0, x];
  return [R, G, B].map((v) => Math.round((v + m) * 255)) as RGB;
}

/** Синюваті дахи на знімку відтінені серпанком і під теплим сонцем моделі здаються фіалковими: повертаємо сталевий відтінок. */
const steel = ([r, g, b]: RGB): RGB => (b > g + 6 && r > g - 8 ? [Math.round(r - (b - g) * 0.55), Math.round(g + (b - g) * 0.2), b] : [r, g, b]);

/** Жовтий дах на бані — золото, а на звичайному будинку — вицвіла вохра: без цього він світився на карті. */
export const ochre = ([r, g, b]: RGB): RGB => {
  if (Math.min(r, g) - b < 40 || Math.abs(r - g) > 40) return [r, g, b];
  const m = (r + g + b) / 3;
  return [r, g, b].map((v) => Math.round((m + (v - m) * 0.45) * 0.86)) as RGB;
};

let pending: Promise<Appearance | null> | null = null;
export let appearance: Appearance | null = null;

/** Класи будівель (207 КБ) і кольори з OSM; без них будівлі отримують вигляд за поверховістю й розміром. */
export function loadAppearance(): Promise<Appearance | null> {
  pending ??= (async () => {
    const base = `${import.meta.env.BASE_URL}tiles/buildings/`;
    try {
      const [bin, meta, tiles, roofs, roofMeta, types, shops, photo] = await Promise.all([
        fetch(`${base}appearance.bin`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(r.status))),
        fetch(`${base}appearance.json`).then((r): Promise<any> => (r.ok ? r.json() : Promise.resolve({}))),
        fetch(`${base}meta.json`).then((r): Promise<any> => (r.ok ? r.json() : Promise.resolve({}))).catch(() => ({})),
        fetchKdt('tiles/buildings/roofs.kdt').catch(() => null),
        fetch(`${base}roofs.json`).then((r): Promise<any> => (r.ok ? r.json() : Promise.resolve({}))).catch(() => ({})),
        fetchKdt('tiles/buildings/types.kdt').catch(() => null),
        fetchKdt('tiles/buildings/shopfronts.kdt').catch(() => null),
        fetch(`${base}walls.json`).then((r): Promise<any> => (r.ok ? r.json() : Promise.resolve({}))).catch(() => ({})),
      ]);
      const osm = new Map<number, [RGB | null, RGB | null, string]>();
      for (const [k, v] of Object.entries<string>(meta.osm ?? {})) {
        const [w, r, s] = v.split(',');
        osm.set(+k, [w ? pigment(hex(w)) : null, r ? pigment(hex(r)) : null, s ?? '']);
      }
      const g = meta.ground ?? {};
      const hm = tiles.heights?.model;
      appearance = { codes: new Uint8Array(bin), osm, counts: meta.class_counts ?? {}, osmCount: osm.size,
        roofDefaults: meta.roof_defaults ?? {},
        heightModel: hm?.a != null ? { a: hm.a, b: hm.b, minFloors: hm.min_floors ?? 3, mpf: hm.below_m_per_floor ?? 3 } : null,
        roofs: roofMeta.palette ? roofs : null, roofPalette: (roofMeta.palette ?? []).map((c: string) => ochre(steel(hex(c)))), roofScenes: roofMeta.scenes ?? [], types, shops,
        photoWalls: new Map(Object.entries<string>(photo.walls ?? {}).map(([k, c]) => [+k, hex(c)])),
        ground: null, groundScale: [g.offset_m ?? 80, g.step_m ?? 0.5, g.extra_step_m ?? 0.25] };
    } catch (e) {
      console.warn('appearance', e);
      appearance = null;
    }
    return appearance;
  })();
  return pending;
}

let groundPending: Promise<boolean> | null = null;
/** Рельєф під будівлями (413 КБ) — лише для ввімкненого рельєфу, рівня води й картки 3D-моделі. */
export function loadGround(): Promise<boolean> {
  groundPending ??= loadAppearance().then(async (a) => {
    const r = await fetch(`${import.meta.env.BASE_URL}tiles/buildings/ground.bin`);
    if (!a || !r.ok) throw new Error('ground.bin');
    a.ground = new Uint8Array(await r.arrayBuffer());
    return true;
  }).catch(() => { groundPending = null; return false; });
  return groundPending;
}

/** Цілочисельний хеш objectid → стабільний варіант кольору й «випадковість» вікон. */
const hash = (x: number) => {
  let h = Math.imul(x ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return h >>> 0;
};

/** Клас для будівлі без призначення в ГІС: за розміром сліду й поверховістю. */
function guess(bucket: number, floors: number): Cls {
  if (bucket === 0) return 'garage';                     // до 50 м²: гаражі, сараї, кіоски
  if (floors >= 5) return 'apartment';
  if (floors <= 2 && bucket <= 2) return 'house';        // до 250 м²
  if (floors <= 3 && bucket >= 4) return 'industrial';   // від 1 500 м²: склади, ТЦ, цехи
  return 'apartment';
}

export interface Look { wall: RGB; roof: RGB; win: number; seed: number; shops: number }

/** Тип забудови (TYPE): з types.kdt. */
export const typeOf = (oid: number) => appearance?.types?.[oid] ?? 0;
/** Колір даху зі знімків Sentinel-2 або null, якщо дах замалий чи закритий деревами. */
export function measuredRoof(oid: number): RGB | null {
  const i = appearance?.roofs?.[oid] ?? 0;
  return i ? appearance!.roofPalette[i - 1] ?? null : null;
}

const WIN_TYPE: Partial<Record<number, number>> = {
  [TYPE.khrushchovka]: WIN.khrushchovka, [TYPE.panelLow]: WIN.panel, [TYPE.panelHigh]: WIN.panel, [TYPE.tower]: WIN.tower,
  [TYPE.stalinka]: WIN.stalinka, [TYPE.modern]: WIN.modern,
};

/** Клас будівлі для вигляду: з ГІС, а без призначення — за розміром сліду й поверховістю. */
function classOf(oid: number, floors: number): Cls {
  const code = appearance?.codes[oid] ?? 0;
  let cls: Cls = CLASSES[code & 31] ?? 'unknown';
  if (cls === 'unknown') cls = guess(code >> 5, floors);
  if (cls === 'historic' && floors > 8) cls = 'apartment';
  return cls;
}

/**
 * Висота будівлі в 3D-моделі, м: виміряна (OSM height, `h` у тайлі) або за поверховістю — до 2 поверхів 3 м
 * на поверх, від 3 — модель, відкалібрована за виміряними висотами OSM (у meta.json тайлів). Для скатного даху
 * це висота карниза: дах додається зверху (roofs.ts).
 */
export function heightFor(floors: number, h = 0): number {
  if (h > 0) return h;
  const f = Math.max(1, floors || 1);
  const m = appearance?.heightModel;
  if (!m) return f * 3;
  return f >= m.minFloors ? Math.max(m.a + m.b * f, m.mpf * f * 0.85) : m.mpf * f;
}

/** Смуга поверховості для типових форм дахів (як floors_band у build_appearance.py). */
const floorsBand = (f: number) => (f <= 2 ? '1' : f <= 5 ? '2' : f <= 8 ? '3' : '4');

/** Класи без власної статистики в OSM (мало позначених дахів) — типові форми вручну. */
const ROOF_FALLBACK: Partial<Record<Cls, Record<string, number>>> = {
  religious: { gabled: 0.5, hipped: 0.3, pyramidal: 0.2 },
  public: { hipped: 0.5, flat: 0.5 },
  wooden: { gabled: 0.6, hipped: 0.4 },
  metal: { flat: 0.6, gabled: 0.4 },
};

/**
 * Форма даху будівлі: з OpenStreetMap (roof:shape), а якщо її немає — типова для класу й поверховості
 * (частки з будівель того ж класу, позначених в OSM), вибрана стабільно за objectid. Великі сліди (від 4 000 м²)
 * без позначки в OSM — пласкі. Повертає [назва форми, джерело: 'osm' | 'typical'].
 */
export function roofShapeFor(oid: number, floors: number): [string, 'osm' | 'typical'] {
  const own = appearance?.osm.get(oid)?.[2];
  if (own) return [own, 'osm'];
  const code = appearance?.codes[oid] ?? 0;
  if (code >> 5 >= 6) return ['flat', 'typical'];
  const cls = classOf(oid, floors);
  const d = appearance?.roofDefaults[cls];
  const shares = d?.by_floors?.[floorsBand(floors)] ?? d?.all ?? ROOF_FALLBACK[cls];
  if (!shares) return ['flat', 'typical'];
  let u = (hash(oid ^ 0x5bd1e995) % 1000) / 1000;
  let total = 0;
  for (const v of Object.values(shares)) total += v;
  u *= total;
  for (const [k, v] of Object.entries(shares)) {
    if (u < v) return [k, 'typical'];
    u -= v;
  }
  return ['flat', 'typical'];
}

/** Вигляд однієї будівлі. */
export function lookFor(oid: number, floors: number): Look {
  const cls = classOf(oid, floors);
  const type = typeOf(oid);
  const h = hash(oid);
  const walls = WALL_TYPE[type] ?? WALL[cls], roofs = ROOF[cls];
  let wall = walls[h % walls.length];
  let roof = measuredRoof(oid) ?? roofs[(h >>> 8) % roofs.length];
  let win: number = WIN_TYPE[type] ?? WINDOWS[cls];
  if (cls === 'apartment' && !WIN_TYPE[type]) win = floors >= 6 ? WIN.panel : WIN.residential;
  if (cls === 'house' && floors >= 4) win = WIN.residential;
  if (cls === 'office' && floors <= 3) win = WIN.institution;
  if (cls === 'garage' && floors <= 2) win = WIN.none;
  const o = appearance?.osm.get(oid);
  if (o) {
    if (o[0]) wall = o[0];
    if (o[1]) roof = cls === 'religious' ? o[1] : ochre(o[1]);
  }
  wall = appearance?.photoWalls.get(oid) ?? wall;          // фото точніше за назву кольору в OSM
  return { wall, roof, win, seed: (h >>> 16) & 255, shops: appearance?.shops?.[oid] ?? 0 };
}

const CLASS_UK: Record<Cls, string> = {
  unknown: 'не визначено', house: 'садибний будинок', apartment: 'багатоквартирний житловий', historic: 'історична забудова центру',
  office: 'офісна / адміністративна', retail: 'торгівля й послуги', industrial: 'виробнича / склад', garage: 'гараж',
  utility: 'інженерна споруда', school: 'освіта', medical: 'медицина', public: 'громадська / культура', religious: 'культова споруда',
  transport: 'транспорт', wooden: "дерев'яна", metal: 'металева / тимчасова',
};

export const TYPE_UK = ['інша будівля', 'садибна забудова', 'історична забудова', 'сталінка або подібна (3–8 поверхів)', 'хрущовка або подібна (4–5 поверхів)',
  'секційний будинок, 6–10 поверхів', 'секційний будинок, 11–17 поверхів', 'вежа, 11–17 поверхів', 'висотка від 18 поверхів',
  'багатоквартирний будинок', 'виробнича або складська', 'громадська або ділова', 'гараж або господарська'];

/** Пояснення для картки будівлі: як визначено її вигляд у реалістичному режимі. */
export function describeLook(oid: number, floors: number): string | null {
  if (!appearance) return null;
  const known = ((appearance.codes[oid] ?? 0) & 31) !== 0;
  const cls = classOf(oid, floors);
  const t = typeOf(oid);
  const o = appearance.osm.get(oid);
  const roof = o?.[1] ? 'колір даху з OpenStreetMap' : measuredRoof(oid) ? 'колір даху зі знімків Sentinel-2' : 'колір даху типовий';
  const name = t && ![TYPE.apartment, TYPE.public, TYPE.industrial, TYPE.garage].includes(t as any) ? TYPE_UK[t] : CLASS_UK[cls];
  return `${name}${known ? ' (призначення за ГІС Києва, тип за формою і поверховістю)' : ' (оцінка за розміром і поверховістю)'}; ${appearance.photoWalls.has(oid) ? 'колір стін за фотографією' : o?.[0] ? 'колір стін з OpenStreetMap' : 'фасад типовий'}${appearance.shops?.[oid] ? ', вітрини там, де на картах є заклади' : ''}, ${roof}`;
}

let photoNames: Promise<Record<string, string>> | null = null;
/** Сторінка Вікісховища з фото, за яким пофарбовано стіни: там автор і ліцензія. Список (≈130 КБ) — лише на вимогу. */
export async function wallPhoto(oid: number): Promise<string | null> {
  if (!appearance?.photoWalls.has(oid)) return null;
  photoNames ??= fetch(`${import.meta.env.BASE_URL}tiles/buildings/wall-photos.json`).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  const name = (await photoNames)[oid];
  return name ? `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(name)}` : null;
}

const ROOF_UK: Record<string, string> = {
  flat: 'плаский', gabled: 'двосхилий', hipped: 'вальмовий (чотирисхилий)', pyramidal: 'шатровий (пірамідальний)',
  dome: 'купол', onion: 'цибулеподібна баня', skillion: 'односхилий', mansard: 'мансардний', round: 'склепінчастий',
  half_hipped: 'напіввальмовий', gambrel: 'ламаний', saltbox: 'асиметричний двосхилий',
};

/** Назва форми даху українською. */
export const roofName = (shape: string) => ROOF_UK[shape] ?? shape;

/** Пояснення для картки: форма даху в 3D-моделі і звідки вона. */
export function describeRoof(oid: number, floors: number): string | null {
  if (!appearance) return null;
  const [shape, src] = roofShapeFor(oid, floors);
  return `${ROOF_UK[shape] ?? shape}${src === 'osm' ? ' (за OpenStreetMap)' : ' (типовий для класу й поверховості — за дахами, позначеними в OpenStreetMap)'}`;
}

/**
 * Рельєф під будівлею (м, без перебільшення): [основа — найнижча точка землі під контуром, підйом центру над нею].
 * null — даних про рельєф немає.
 */
export function groundFor(oid: number): [number, number] | null {
  const g = appearance?.ground;
  if (!g || 2 * oid + 1 >= g.length) return null;
  const [off, step, extraStep] = appearance!.groundScale;
  return [off + g[2 * oid] * step, g[2 * oid + 1] * extraStep];
}
