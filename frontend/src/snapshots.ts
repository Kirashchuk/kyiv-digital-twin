// Компактні знімки точкових шарів (tools/build_points.py, формат kdt-points/1): один файл з датою замість
// GeoJSON сторінками з ГІС Києва на кожне відкриття. Однаково в локальній і статичній версіях.
import type { LayerMeta, LayerResult } from './api';

export interface PointSnapshot {
  format: 'kdt-points/1';
  layer: string; title: string; snapshot_at: string; source_name: string | null; source_url: string | null;
  count: number; scale: number;
  x: number[]; y: number[];                     // дельти цілих координат (× scale)
  props: Record<string, any[] | { dict: any[]; idx: number[] } | { delta: number[] }>;
}

const undelta = (d: number[]) => { const out = new Array<number>(d.length); let v = 0; for (let i = 0; i < d.length; i++) out[i] = v += d[i]; return out; };

/** Знімок → GeoJSON FeatureCollection з тими самими властивостями, що й у живого запиту (`_layer`, `_sublayer`). */
export function decodePoints(s: PointSnapshot, layerId: string) {
  if (s.format !== 'kdt-points/1') throw new Error(`невідомий формат знімка: ${s.format}`);
  const k = 1 / s.scale;
  const xs = undelta(s.x), ys = undelta(s.y);
  const cols = Object.entries(s.props).map(([name, c]) => {
    if (Array.isArray(c)) return [name, c] as const;
    if ('delta' in c) return [name, undelta(c.delta)] as const;
    return [name, c.idx.map((i) => c.dict[i])] as const;
  });
  const features = new Array(s.count);
  for (let i = 0; i < s.count; i++) {
    const properties: Record<string, any> = { _layer: layerId, _mode: 'snapshot' }; // _mode — для позначки в картці
    for (const [name, vals] of cols) properties[name] = vals[i];
    features[i] = { type: 'Feature', geometry: { type: 'Point', coordinates: [xs[i] * k, ys[i] * k] }, properties };
  }
  return { type: 'FeatureCollection' as const, features };
}

const cache = new Map<string, Promise<LayerResult>>();

/**
 * Шар зі знімка; один запит на шар за сесію (повторно — з кешу Service Worker). `priority: 'low'` — для фонових
 * завантажень (зв'язки в картці об'єкта), щоб не відбирати канал у видимих шарів і тайлів будівель.
 */
export function loadPointSnapshot(meta: LayerMeta, priority: RequestPriority = 'auto'): Promise<LayerResult> {
  const url = `${import.meta.env.BASE_URL}${meta.snapshot!.url}`;
  let p = cache.get(url);
  if (!p) {
    p = fetch(url, { priority } as RequestInit)
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((s: PointSnapshot): LayerResult => {
        const data = decodePoints(s, meta.id);
        return { layer_id: meta.id, mode_used: 'snapshot', synthetic: false, data,
          source_name: `${meta.source_name} — знімок ${s.snapshot_at.slice(0, 10)}`, source_url: meta.source_url,
          fetched_at: s.snapshot_at, feature_count: data.features.length, error: null };
      })
      .catch((e) => { cache.delete(url); throw e; });
    cache.set(url, p);
  }
  return p;
}

export const isPointSnapshot = (meta?: LayerMeta | null) => meta?.snapshot?.format === 'points';
