// Транспорт у реальному часі: плавний рух між оновленнями фіду (кожні 10–15 с).
//
// Кожна одиниця транспорту (id з фіду) займає сталий «слот» — свій індекс у масиві даних шару. Індекси не
// зсуваються між оновленнями, тож перехід deck.gl (transitions.getPosition) веде кожну одиницю від попереднього
// положення до нового рівномірно за весь інтервал оновлення. Ті, що зникли з фіду, гаснуть на місці; коли
// погаслих більше третини, масив ущільнюється (один раз без інтерполяції).
import { ScatterplotLayer } from '@deck.gl/layers';
import type { LayerMeta, LayerResult } from './api';

type RGBA = [number, number, number, number];
export const VEHICLE_COLORS: Record<string, RGBA> = {
  tram: [249, 115, 22, 255], trolleybus: [6, 182, 212, 255], bus: [163, 230, 53, 255], other: [226, 232, 240, 255],
};
export const VEHICLE_KIND_UA: Record<string, string> = { tram: 'Трамвай', trolleybus: 'Тролейбус', bus: 'Автобус', other: 'Транспорт' };

interface Slot { id: string; position: [number, number]; alive: boolean; properties: any }

let slots: Slot[] = [];
let index = new Map<string, number>();
let lastFetched = '';
let data: Slot[] = [];

function update(res: LayerResult) {
  if (res.fetched_at === lastFetched) return;
  lastFetched = res.fetched_at;
  const seen = new Set<number>();
  (res.data?.features ?? []).forEach((f: any, n: number) => {
    const c = f.geometry?.coordinates;
    if (!c) return;
    const id = String(f.properties?.id ?? f.properties?.label ?? `#${n}`);
    let i = index.get(id);
    if (i == null) {
      i = slots.length;
      index.set(id, i);
      slots.push({ id, position: [c[0], c[1]], alive: true, properties: f.properties });
    } else {
      const s = slots[i];
      s.position = [c[0], c[1]]; s.alive = true; s.properties = f.properties;
    }
    seen.add(i);
  });
  let dead = 0;
  slots.forEach((s, i) => { if (!seen.has(i)) { s.alive = false; dead++; } });
  if (slots.length > 50 && dead > slots.length / 3) {
    slots = slots.filter((s) => s.alive);
    index = new Map(slots.map((s, i) => [s.id, i]));
  }
  data = slots.slice(); // нове посилання → deck.gl оновлює атрибути з переходом від попередніх значень
}

export function vehicleLayer(meta: LayerMeta, res: LayerResult) {
  update(res);
  const interval = (meta.refresh_s ?? 15) * 1000;
  return new ScatterplotLayer<Slot>({
    id: meta.id,
    data,
    pickable: true,
    radiusUnits: 'pixels',
    billboard: true,
    parameters: { depthCompare: 'always', depthWriteEnabled: false } as any,
    getRadius: (s) => (s.alive ? 4.5 : 0),
    getPosition: (s) => s.position,
    getFillColor: (s) => VEHICLE_COLORS[s.properties?.kind] ?? VEHICLE_COLORS.other,
    stroked: true,
    lineWidthUnits: 'pixels',
    getLineWidth: 1,
    getLineColor: [255, 255, 255, 255],
    // рівномірний рух за весь інтервал оновлення; поява й зникнення — коротке згасання
    transitions: { getPosition: { duration: interval, easing: (t: number) => t }, getRadius: 600 },
  });
}

/** Підказка: вид, маршрут, бортовий номер, швидкість. */
export function vehicleTooltip(p: any): string {
  const parts = [`${VEHICLE_KIND_UA[p.kind] ?? 'Транспорт'}${p.route ? ` · маршрут ${p.route}` : ''}`];
  if (p.label) parts.push(`борт ${p.label}`);
  if (p.speed_ms != null) parts.push(`${Math.round(p.speed_ms * 3.6)} км/год`);
  return parts.join('\n');
}
