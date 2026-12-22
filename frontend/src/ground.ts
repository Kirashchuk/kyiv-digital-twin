// Зелень зі знімків Sentinel-2 (tiles/green/{x}/{y}.png, z13, tools/build_satellite.py): клас пікселя ≈ 12 м —
// 0 немає, 1 трава, 2 окремі дерева, 3 густі крони. Тайли вантажаться довкола центру виду і лишаються в пам'яті.
const Z = 13;
const N = 2 ** Z;
const cache = new Map<string, Uint8Array | null | 'loading'>();

const tileX = (lon: number) => ((lon + 180) / 360) * N;
const tileY = (lat: number) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * N;

async function loadTile(x: number, y: number) {
  const key = `${x}/${y}`;
  if (cache.has(key)) return false;
  cache.set(key, 'loading');
  try {
    const r = await fetch(`${import.meta.env.BASE_URL}tiles/green/${key}.png`);
    if (!r.ok) { cache.set(key, null); return false; }   // поза містом або без зелені
    const img = await createImageBitmap(await r.blob());
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, 256, 256).data;
    const out = new Uint8Array(65536);
    for (let i = 0; i < 65536; i++) out[i] = Math.round(px[i * 4] / 85);
    cache.set(key, out);
    return true;
  } catch { cache.set(key, null); return false; }
}

/** Довантажує тайли зелені в радіусі (м) від точки; true — з'явилися нові дані. */
export async function ensureGreen(lon: number, lat: number, radius: number): Promise<boolean> {
  const d = radius / 3110;                                  // сторона тайла z13 на широті Києва, м
  const x = tileX(lon), y = tileY(lat);
  const jobs: Promise<boolean>[] = [];
  for (let i = Math.floor(x - d); i <= Math.floor(x + d); i++) for (let j = Math.floor(y - d); j <= Math.floor(y + d); j++) jobs.push(loadTile(i, j));
  return (await Promise.all(jobs)).some(Boolean);
}

/** Клас зелені в точці. */
export function greenAt(lon: number, lat: number): number {
  const x = tileX(lon), y = tileY(lat), ix = Math.floor(x), iy = Math.floor(y);
  const t = cache.get(`${ix}/${iy}`);
  if (!t || t === 'loading') return 0;
  return t[Math.floor((y - iy) * 256) * 256 + Math.floor((x - ix) * 256)];
}
