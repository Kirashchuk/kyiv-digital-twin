// Веб-воркер дахів: для одного тайла будівель рахує трикутники скатних дахів (roofs-geometry.ts), щоб важка
// геометрія (прямий скелет на тисячах контурів) не гальмувала карту. Вхід — контури тайла в градусах і список
// завдань (полігон, форма, найбільша або відома висота даху); вихід — вершини в градусах з висотою над карнизом, нормалі
// й ознаки (схил / фронтон) у форматі атрибутів deck.gl, межі вершин кожного завдання і висота коника.
import { buildRoof, type Pt } from './roofs-geometry';
import { FLAT_DETAILS, flatDetails } from './roof-details';

export interface RoofRequest {
  id: number;
  positions: Float64Array;   // lon, lat (крок — size)
  size: number;
  polygonStarts: Uint32Array; // перша вершина кожного полігона (+ кінець)
  ringStarts: Uint32Array;    // перша вершина кожного кільця (+ кінець)
  jobs: Uint32Array;          // індекси полігонів
  shapes: Uint8Array;         // код форми (ROOF_SHAPES)
  maxH: Float32Array;         // найбільша висота даху, м
  exactH: Float32Array;       // висота даху з OSM (roof:height), м: дах масштабується до неї; 0 — немає
  floors: Uint8Array;         // поверховість (для деталей плаского даху)
}

export interface RoofResponse {
  id: number;
  positions: Float64Array;   // lon, lat, z над карнизом (м)
  normals: Uint8Array;       // nx, ny, nz (0…255 ↔ −1…1), вид: 1 — схил, 2 — фронтон / вертикальна стінка, 3 — верх парапету чи надбудови
  indices: Uint32Array;      // трикутники (індекси вершин даху в межах тайла)
  starts: Uint32Array;       // перша вершина кожного завдання (+ кінець)
  heights: Float32Array;     // висота коника над карнизом, м (0 — дах не вдалося побудувати)
}

const M_PER_DEG_LAT = 110540;

/** Перше кільце, що починається з вершини v (кільця відсортовані). */
function ringAt(starts: Uint32Array, v: number): number {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] < v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

function handle(req: RoofRequest): RoofResponse {
  const { positions: P, size, polygonStarts, ringStarts, jobs, shapes, maxH, exactH } = req;
  const pos: number[] = [];
  const nrm: number[] = [];
  const idx: number[] = [];
  const starts = new Uint32Array(jobs.length + 1);
  const heights = new Float32Array(jobs.length);
  for (let j = 0; j < jobs.length; j++) {
    starts[j] = pos.length / 3;
    const p = jobs[j];
    const v0 = polygonStarts[p], v1 = polygonStarts[p + 1];
    const lon0 = P[v0 * size], lat0 = P[v0 * size + 1];
    const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
    const rings: Pt[][] = [];
    for (let r = ringAt(ringStarts, v0); r < ringStarts.length - 1 && ringStarts[r] < v1; r++) {
      const ring: Pt[] = [];
      for (let v = ringStarts[r]; v < ringStarts[r + 1]; v++) {
        ring.push([(P[v * size] - lon0) * kx, (P[v * size + 1] - lat0) * M_PER_DEG_LAT]);
      }
      rings.push(ring);
    }
    if (shapes[j] === FLAT_DETAILS) {
      let d = null;
      try { d = flatDetails(rings, req.floors[j], Math.round((lon0 + lat0) * 1e6)); } catch { /* складний контур — без деталей */ }
      if (!d) continue;
      const base = pos.length / 3;
      for (const i of d.idx) idx.push(base + i);
      for (let i = 0, v = 0; i < d.pos.length; i += 3, v++) {
        pos.push(lon0 + d.pos[i] / kx, lat0 + d.pos[i + 1] / M_PER_DEG_LAT, d.pos[i + 2]);
        nrm.push(Math.round(d.nrm[i] * 127.5 + 127.5), Math.round(d.nrm[i + 1] * 127.5 + 127.5), Math.round(d.nrm[i + 2] * 127.5 + 127.5), d.kind[v]);
      }
      continue;
    }
    let mesh = null;
    try {
      mesh = buildRoof(rings, { shape: shapes[j], maxHeight: maxH[j] });
    } catch {
      mesh = null; // вироджений контур — лишається пласка покрівля
    }
    if (!mesh) continue;
    // відома висота даху: розтягуємо по вертикалі (нормаль схилу (nx, ny, nz) → (nx, ny, nz / k))
    const k = exactH[j] > 0 && mesh.height > 0.05 ? exactH[j] / mesh.height : 1;
    heights[j] = mesh.height * k;
    const base = pos.length / 3;
    for (const i of mesh.idx) idx.push(base + i);
    const m = mesh.pos, n = mesh.nrm;
    for (let i = 0, v = 0; i < m.length; i += 3, v++) {
      pos.push(lon0 + m[i] / kx, lat0 + m[i + 1] / M_PER_DEG_LAT, m[i + 2] * k);
      const nz = n[i + 2] / k, l = Math.hypot(n[i], n[i + 1], nz) || 1;
      nrm.push(
        Math.round((n[i] / l) * 127.5 + 127.5), Math.round((n[i + 1] / l) * 127.5 + 127.5), Math.round((nz / l) * 127.5 + 127.5),
        mesh.wall[v] ? 2 : 1,
      );
    }
  }
  starts[jobs.length] = pos.length / 3;
  return { id: req.id, positions: new Float64Array(pos), normals: new Uint8Array(nrm), indices: new Uint32Array(idx), starts, heights };
}

self.onmessage = (e: MessageEvent<RoofRequest>) => {
  const res = handle(e.data);
  (self as unknown as Worker).postMessage(res, [res.positions.buffer, res.normals.buffer, res.indices.buffer, res.starts.buffer, res.heights.buffer]);
};
