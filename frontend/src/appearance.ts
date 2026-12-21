// Реалістичний вигляд будівель з відкритих даних: клас будівлі (призначення й матеріал з ГІС Києва,
// tools/build_appearance.py) + поверховість + розмір → колір фасаду, колір даху і тип вікон для шейдера.
// Справжні кольори з OpenStreetMap (building:colour, roof:colour), якщо вони є, мають пріоритет.

type RGB = [number, number, number];

/** Порядок = код класу в appearance.bin (синхронно з backend/tools/build_appearance.py). */
export const CLASSES = [
  'unknown', 'house', 'apartment', 'historic', 'office', 'retail', 'industrial', 'garage',
  'utility', 'school', 'medical', 'public', 'religious', 'transport', 'wooden', 'metal',
] as const;
type Cls = (typeof CLASSES)[number];

/** Тип вікон для шейдера фасаду (building-layer.ts). */
export const WIN = { none: 0, residential: 1, house: 2, historic: 3, office: 4, retail: 5, industrial: 6, institution: 7, religious: 8, panel: 9 } as const;

const hex = (h: string): RGB => { const n = parseInt(h, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const pal = (s: string): RGB[] => s.split(' ').map(hex);

// Палітри підібрані під типову київську забудову: світлі панелі й силікатна цегла спальних районів,
// вохра, крем і пастель історичного центру, червоні й коричневі дахи приватного сектору, бітум пласких дахів.
const WALL: Record<Cls, RGB[]> = {
  unknown: pal('dcd8ce d6cdbd e4d9c3 cfc8bb'),
  apartment: pal('e9e6df dcd8ce d6cdbd e4d9c3 cfc8bb c9c4ba e0d2b8 d8c6a8 bfb3a1 e6e1d6 b9bcbf a8735c'),
  historic: pal('e8d6a8 e2c9a0 efe4cc d9c4a2 c9b48d ead2c0 d7dcc8 c4cfd1 e6c3b0 cdb89a f0e8d8 b8c7b3 dcc48e'),
  house: pal('e6dccb d8c7aa c9b08c efe8da b9a48a d3c2a2 a56b52 cfd3d1 e2d0b0 bfa587 f1ede4'),
  office: pal('9aa3ab b8bec4 7d8790 c7c9c8 d9d6cf 8f9aa3'),
  retail: pal('d9d4c8 c7c2b6 b7bcc2 e2ddd2 a9adb2'),
  industrial: pal('b9b6ae a9a7a1 c4c1b8 9ea3a6 b0a597 8e9aa3 c8cbcc'),
  garage: pal('a8a49c b5afa3 9c9890 c0bab0 8f8b84'),
  utility: pal('c4bfb4 b0aca3 d0cbc0'),
  school: pal('e6dfcf d8cdb6 efe9dc d6c3a3 c9d2c6'),
  medical: pal('eeece6 e4e2da dcdfe0'),
  public: pal('e8dcc0 dccfb5 efe7d6 c9c2b4'),
  religious: pal('f2efe6 f4f1e8 e9e1cf a9c4dc'),
  transport: pal('c9c6be b8bcc0 d6d2c8'),
  wooden: pal('8d6a48 7b5c3f 9a7653 6f5640 a3825f'),
  metal: pal('a7adb3 9ca3aa b8bdc1 7f95a8'),
};
const ROOF: Record<Cls, RGB[]> = {
  unknown: pal('8a8c8e 7f8184 939392'),
  apartment: pal('8a8c8e 7f8184 939392 76797c 9a978f 6f7275'),
  historic: pal('7d8a8e 8c918f 9a6a55 75807a 6b7781 a2a6a6 8e5f4c'),
  house: pal('9c4a35 a8573e 7c4535 6e747b 5e6875 8c3a30 52705c 7f8083 b0613f 474f5c'),
  office: pal('8c9095 7a7e83 9b9fa3'),
  retail: pal('9fa2a6 8b8e92 afb1b2'),
  industrial: pal('909294 7f8285 a5a7aa 8e8a82 6f7276'),
  garage: pal('7a7c7e 848688 6c6e70 8f8b83'),
  utility: pal('7c7e80 8a8c8e'),
  school: pal('7d8084 8a8d90'),
  medical: pal('83868a'),
  public: pal('7b8487 6f7579'),
  religious: pal('c9a43a d4af37 c9a43a 5c9a86 3e6f9e'),
  transport: pal('8a8d90 7b7e82'),
  wooden: pal('6a5646 7b7e80 5b5f64 8a4a3c'),
  metal: pal('a3a8ad 9196a0'),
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
  counts: Record<string, number>;
  osmCount: number;
}

let pending: Promise<Appearance | null> | null = null;
export let appearance: Appearance | null = null;

/** Класи будівель (207 КБ) і кольори з OSM; без них будівлі отримують вигляд за поверховістю й розміром. */
export function loadAppearance(): Promise<Appearance | null> {
  pending ??= (async () => {
    const base = `${import.meta.env.BASE_URL}tiles/buildings/`;
    try {
      const [bin, meta, ground, tiles] = await Promise.all([
        fetch(`${base}appearance.bin`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(r.status))),
        fetch(`${base}appearance.json`).then((r): Promise<any> => (r.ok ? r.json() : Promise.resolve({}))),
        fetch(`${base}ground.bin`).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null),
        fetch(`${base}meta.json`).then((r): Promise<any> => (r.ok ? r.json() : Promise.resolve({}))).catch(() => ({})),
      ]);
      const osm = new Map<number, [RGB | null, RGB | null, string]>();
      for (const [k, v] of Object.entries<string>(meta.osm ?? {})) {
        const [w, r, s] = v.split(',');
        osm.set(+k, [w ? hex(w) : null, r ? hex(r) : null, s ?? '']);
      }
      const g = meta.ground ?? {};
      const hm = tiles.heights?.model;
      appearance = { codes: new Uint8Array(bin), osm, counts: meta.class_counts ?? {}, osmCount: osm.size,
        roofDefaults: meta.roof_defaults ?? {},
        heightModel: hm?.a != null ? { a: hm.a, b: hm.b, minFloors: hm.min_floors ?? 3, mpf: hm.below_m_per_floor ?? 3 } : null,
        ground: ground ? new Uint8Array(ground) : null, groundScale: [g.offset_m ?? 80, g.step_m ?? 0.5, g.extra_step_m ?? 0.25] };
    } catch (e) {
      console.warn('appearance', e);
      appearance = null;
    }
    return appearance;
  })();
  return pending;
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

export interface Look { wall: RGB; roof: RGB; win: number; seed: number }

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
  const h = hash(oid);
  const walls = WALL[cls], roofs = ROOF[cls];
  let wall = walls[h % walls.length];
  let roof = roofs[(h >>> 8) % roofs.length];
  let win: number = WINDOWS[cls];
  if (cls === 'apartment' && floors >= 9) win = WIN.panel;
  if (cls === 'house' && floors >= 4) win = WIN.residential;
  if (cls === 'office' && floors <= 3) win = WIN.institution;
  const o = appearance?.osm.get(oid);
  if (o) {
    if (o[0]) wall = o[0];
    if (o[1]) roof = o[1];
  }
  return { wall, roof, win, seed: (h >>> 16) & 255 };
}

const CLASS_UK: Record<Cls, string> = {
  unknown: 'не визначено', house: 'садибний будинок', apartment: 'багатоквартирний житловий', historic: 'історична забудова центру',
  office: 'офісна / адміністративна', retail: 'торгівля й послуги', industrial: 'виробнича / склад', garage: 'гараж',
  utility: 'інженерна споруда', school: 'освіта', medical: 'медицина', public: 'громадська / культура', religious: 'культова споруда',
  transport: 'транспорт', wooden: "дерев'яна", metal: 'металева / тимчасова',
};

/** Пояснення для картки будівлі: як визначено її вигляд у реалістичному режимі. */
export function describeLook(oid: number, floors: number): string | null {
  if (!appearance) return null;
  const code = appearance.codes[oid] ?? 0;
  let cls: Cls = CLASSES[code & 31] ?? 'unknown';
  const known = cls !== 'unknown';
  if (!known) cls = guess(code >> 5, floors);
  const osm = appearance.osm.has(oid) ? ' · кольори з OpenStreetMap' : '';
  return `${CLASS_UK[cls]}${known ? ' (за ГІС Києва)' : ' (оцінка за розміром і поверховістю)'}${osm}`;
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
