// Дахи 3D-будівель (скатні, а також парапети й надбудови пласких): вибір форми для кожної будівлі тайла (OSM або типова для класу, appearance.ts)
// і розрахунок трикутників у веб-воркерах (roofs-worker.ts). Дахи будуються лише для детальних тайлів:
// на загальному виді міста їх не розгледіти, а розрахунок для 200 тис. будівель коштував би секунди.
import { SHAPE } from './roofs-geometry';
import { heightFor, roofShapeFor } from './appearance';
import type { RoofRequest, RoofResponse } from './roofs-worker';
import { FLAT_DETAILS } from './roof-details';

/** Деталі плаского даху — для будівель від 3 поверхів. */
const DETAILS_MIN_FLOORS = 3;

/**
 * Найменший рівень тайлів з дахами: z14 (тайли 1024 px) — вид з масштабу ~14,5, де будинок — уже кілька пікселів.
 * Тайл z13 у центрі має понад 8 тис. будівель — дахи для нього коштували б сотні мілісекунд і десятки МБ.
 */
export const ROOF_MIN_Z = 14;

export interface TileRoofs {
  polygons: Uint32Array;   // індекс полігона тайла для кожного даху
  heights: Float32Array;   // висота коника над карнизом, м
  positions: Float64Array; // lon, lat, z над карнизом
  normals: Uint8Array;     // нормаль і вид вершини (1 — схил, 2 — фронтон)
  indices: Uint32Array;    // трикутники (індекси вершин дахів тайла)
  starts: Uint32Array;     // перша вершина кожного даху (+ кінець)
}

const workers: Worker[] = [];
const waiting = new Map<number, (r: RoofResponse | null) => void>();
let nextId = 1;
let turn = 0;

function worker(): Worker {
  if (!workers.length) {
    const n = Math.min(2, Math.max(1, (navigator.hardwareConcurrency || 2) - 2));
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL('./roofs-worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<RoofResponse>) => {
        waiting.get(e.data.id)?.(e.data);
        waiting.delete(e.data.id);
      };
      w.onerror = (e) => console.warn('roofs worker', e.message);
      workers.push(w);
    }
  }
  return workers[turn++ % workers.length];
}

/** Найбільша висота даху: не вище ~половини стін і не вище 9 м (низькі будинки — пологіші схили). */
const maxRoofHeight = (wall: number) => Math.min(9, Math.max(1.5, wall * 0.45 + 1));

/**
 * Дахи для бінарного тайла MVT: форма — за objectid і поверховістю, розрахунок — у воркері.
 * null — тайл загального виду, скатних дахів немає або тайл уже не потрібен (signal).
 */
export async function roofsFor(bin: any, z: number, signal?: AbortSignal): Promise<TileRoofs | null> {
  const pg = bin?.polygons;
  if (z < ROOF_MIN_Z || !pg || pg.polygonIndices.value.length < 2) return null;
  const np = pg.numericProps;
  const oids = np.objectid?.value;
  const floors = np.floors?.value;
  const h = np.h?.value;
  // частини будівель OSM (LoD2, tools/parts.py): своя форма даху (код + 1; 0 — не вказано → плаский),
  // своя висота даху й нижня позначка
  const part = np.part?.value, rs = np.rs?.value, rh = np.rh?.value, mh = np.mh?.value;
  if (!oids) return null;
  const starts: ArrayLike<number> = pg.polygonIndices.value;
  const jobs: number[] = [], shapes: number[] = [], maxH: number[] = [], exactH: number[] = [], fl: number[] = [];
  for (let p = 0; p + 1 < starts.length; p++) {
    const v = starts[p];
    const f = (floors && floors[v]) || 1;
    const isPart = !!(part && part[v]);
    let code = isPart ? (rs && rs[v] > 0 ? rs[v] - 1 : 0) : SHAPE[roofShapeFor(oids[v], f)[0]] || 0;
    if (!code && !isPart && f >= DETAILS_MIN_FLOORS) code = FLAT_DETAILS;
    if (!code) continue; // низький плаский дах — лишається верх призми
    const wall = heightFor(f, h ? h[v] : 0) - (mh ? mh[v] : 0);
    const exact = rh && rh[v] > 0 ? rh[v] : 0;
    jobs.push(p); fl.push(Math.min(255, f)); shapes.push(code); maxH.push(exact || maxRoofHeight(wall)); exactH.push(exact);
  }
  if (!jobs.length) return null;
  const req: RoofRequest = {
    id: nextId++,
    positions: Float64Array.from(pg.positions.value),
    size: pg.positions.size,
    polygonStarts: Uint32Array.from(starts),
    ringStarts: Uint32Array.from(pg.primitivePolygonIndices.value),
    jobs: Uint32Array.from(jobs),
    shapes: Uint8Array.from(shapes),
    maxH: Float32Array.from(maxH),
    exactH: Float32Array.from(exactH),
    floors: Uint8Array.from(fl),
  };
  const res = await new Promise<RoofResponse | null>((resolve) => {
    waiting.set(req.id, resolve);
    signal?.addEventListener('abort', () => { waiting.delete(req.id); resolve(null); }, { once: true });
    worker().postMessage(req, [req.positions.buffer, req.polygonStarts.buffer, req.ringStarts.buffer, req.jobs.buffer,
      req.shapes.buffer, req.maxH.buffer, req.exactH.buffer, req.floors.buffer]);
  });
  if (!res || signal?.aborted) return null;
  return { polygons: Uint32Array.from(jobs), heights: res.heights, positions: res.positions, normals: res.normals,
    indices: res.indices, starts: res.starts };
}
