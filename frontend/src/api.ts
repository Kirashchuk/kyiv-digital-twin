// Тонкий клієнт до API-шлюзу. Інтерфейс ніколи не звертається до зовнішніх API напряму.
import { staticApi } from './static/backend';

export type Mode = 'live' | 'stub' | 'fallback' | 'skipped' | 'snapshot';
/** Статична збірка (GitHub Pages) працює без API-шлюзу. */
export const STATIC = import.meta.env.VITE_STATIC === '1';

export interface LayerMeta {
  id: string; title: string; domain: string; connector: string; mode: string;
  tiled?: boolean; min_zoom?: number; refresh_s?: number;
  vector_tiles?: { url: string; meta?: string; format?: 'pmtiles' | 'xyz'; tile_size?: number; minzoom: number; maxzoom: number };
  /** Готовий знімок у frontend/public (однаковий для локальної і статичної версій): маршрути або точковий шар
   *  (format: points — компактний знімок tools/build_points.py). */
  snapshot?: { url: string; format?: 'points' };
  style: Record<string, any>; source_name: string; source_url: string | null;
}
export interface Catalog { domains: { id: string; title: string }[]; layers: LayerMeta[] }
export interface LayerResult<T = any> {
  layer_id: string; mode_used: Mode; synthetic: boolean; source_name: string;
  source_url: string | null; fetched_at: string; feature_count: number | null; error: string | null; data: T;
}
export interface Address { label: string; district: string | null; full: string; lon: number; lat: number }
export interface User { uid: string; alias: string; role: 'resident' | 'official'; provider: string; verified: boolean }
/** sandbox — навчальний сервер замість справжнього «Київ Цифровий». */
export interface Provider { id: 'kyiv_digital' | 'dev'; title: string; available: boolean; sandbox?: boolean; note?: string | null }

const TOKEN_KEY = 'kdt.token';
export const auth = {
  get token() { return localStorage.getItem(TOKEN_KEY); },
  set token(v: string | null) { v ? localStorage.setItem(TOKEN_KEY, v) : localStorage.removeItem(TOKEN_KEY); },
};

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  const r = await fetch(path, { ...init, headers: { ...headers, ...(init.headers as any) } });
  if (!r.ok) {
    let msg = r.statusText;
    try { const j = await r.json(); msg = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail); } catch { /* */ }
    throw new Error(`${r.status}: ${msg}`);
  }
  return r.json();
}

const serverApi = {
  catalog: () => req<Catalog>('/api/catalog'),
  layer: (id: string, bbox?: number[], signal?: AbortSignal) =>
    req<LayerResult>(`/api/layers/${id}${bbox ? `?bbox=${bbox.join(',')}` : ''}`, { signal }),
  tile: (id: string, z: number, x: number, y: number) => req<LayerResult>(`/api/tiles/${id}/${z}/${x}/${y}`),
  sources: () => req<any[]>('/api/sources/status'),
  geocode: (q: string) => req<{ mode_used: Mode; results: Address[]; error?: string }>(`/api/geocode?q=${encodeURIComponent(q)}`),
  objectById: (layer: string, objectid: number) =>
    req<{ mode_used: Mode; feature: any | null; error: string | null }>(`/api/objects/${layer}/${objectid}`),
  twinObject: (layer: string, properties: any, lon: number, lat: number) =>
    req<any>('/api/twin/object', { method: 'POST', body: JSON.stringify({ layer, properties, lon, lat }) }),
  solar: (body: any) => req<any>('/api/simulations/solar', { method: 'POST', body: JSON.stringify(body) }),
  shelterCoverage: (bbox: number[], threshold: number) =>
    req<any>(`/api/simulations/shelter-coverage?bbox=${bbox.join(',')}&threshold_m=${threshold}`),
  providers: () => req<Provider[]>('/api/auth/providers'),
  /** Сесія після повернення зі сторінки входу міста (?login=ok): сервер віддає її один раз. */
  session: () => req<{ token: string; user: User }>('/api/auth/session', { method: 'POST' }),
  devLogin: (alias: string, role: string) =>
    req<{ token: string; user: User }>('/api/auth/dev/login', { method: 'POST', body: JSON.stringify({ alias, role }) }),
  /** Лише для статичної версії: на сервері навчальний вхід іде справжнім шляхом (backend/app/sandbox_idp.py). */
  sandboxLogin: (_profile: string): Promise<{ token: string; user: User }> => Promise.reject(new Error('Навчальний вхід — через сервер')),
  me: () => req<User>('/api/auth/me'),
  proposals: () => req<any>('/api/proposals'),
  statuses: () => req<string[]>('/api/proposals/statuses'),
  createProposal: (p: any) => req<any>('/api/proposals', { method: 'POST', body: JSON.stringify(p) }),
  vote: (id: number) => req<any>(`/api/proposals/${id}/vote`, { method: 'POST' }),
  decide: (id: number, d: any) => req<any>(`/api/proposals/${id}/decision`, { method: 'POST', body: JSON.stringify(d) }),
};

export const api: typeof serverApi = STATIC ? (staticApi as unknown as typeof serverApi) : serverApi;
