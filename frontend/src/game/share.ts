// Партія назовні: пам'ять браузера, посилання (стиснений список рішень), файл GeoJSON для ГІС і текст для пропозиції.
import { dateOf, money, priceOf, titleOf, whereOf, type Game, type Saved } from './core';
import { toLL } from './frame';
import type { XY } from './world';

const KEY = 'kdt.game';
export type Packed = Saved & { o: [number, number] };
export const store = (g: Game, o: [number, number]) => { try { localStorage.setItem(KEY, JSON.stringify(pack(g, o))); } catch { /* пам'ять браузера повна або вимкнена */ } };
export const stored = (): Packed | null => { try { const s = JSON.parse(localStorage.getItem(KEY) ?? 'null'); return s?.v === 1 && s.projects?.length ? s : null; } catch { return null; } };
export const forget = () => localStorage.removeItem(KEY);

/** Координати — з точністю 10 см. */
export function pack(g: Game, o: [number, number]): Packed {
  return JSON.parse(JSON.stringify({ ...g.save(), o }, (k, v) => (typeof v === 'number' && k !== 'o' && !Number.isInteger(v) ? Math.round(v * 10) / 10 : Array.isArray(v) && k === 'o' ? v.map(String) : v)));
}
/** Якщо знімок будівель оновився і відлік координат зсунувся, рішення лишаються на своїх місцях. */
export function unpack(s: Packed, now: [number, number], KX: number, KY: number): Saved {
  const dx = (Number(s.o[0]) - now[0]) * KX, dy = (Number(s.o[1]) - now[1]) * KY;
  if (Math.hypot(dx, dy) < 0.1) return s;
  const move = (v: any): any => (Array.isArray(v) ? (v.length === 2 && v.every((n) => typeof n === 'number') ? [v[0] + dx, v[1] + dy] : v.map(move)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, q]) => [k, move(q)])) : v);
  return { ...s, projects: s.projects.map(([spec, ...rest]) => [move(spec), ...rest]) as Saved['projects'] };
}

const through = async (b: BlobPart, s: CompressionStream | DecompressionStream) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(s as any)).arrayBuffer());
export async function encode(s: Packed): Promise<string> {
  const z = await through(JSON.stringify(s), new CompressionStream('deflate-raw'));
  let t = '';
  for (const b of z) t += String.fromCharCode(b);
  return btoa(t).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function decode(t: string): Promise<Packed | null> {
  try {
    const raw = atob(t.replace(/-/g, '+').replace(/_/g, '/')), s = JSON.parse(new TextDecoder().decode(await through(Uint8Array.from(raw, (c) => c.charCodeAt(0)), new DecompressionStream('deflate-raw'))));
    return s?.v === 1 && Array.isArray(s.projects) ? s : null;
  } catch { return null; }
}

export function geojson(g: Game) {
  const ring = (r: XY[]) => [[...r, r[0]].map(toLL)];
  return { type: 'FeatureCollection', features: g.projects.map((p) => {
    const s = p.spec, { cost, months, moved } = priceOf(s);
    const geometry = s.k === 'home' ? { type: 'MultiPolygon', coordinates: s.blocks.map((b) => ring(b.ring)) } : s.k === 'park' ? { type: 'Polygon', coordinates: ring(s.ring) }
      : s.k === 'path' ? { type: 'LineString', coordinates: s.line.map(toLL) } : { type: 'Point', coordinates: toLL(whereOf(s)) };
    return { type: 'Feature', geometry, properties: { рішення: titleOf(s), вартість_млн_грн: Math.round(cost * 10) / 10, строк_міс: months, переселено: Math.round(moved),
      поверхів: s.k === 'home' ? s.blocks[0].floors : s.k === 'raise' ? s.floors : undefined, знесено_будівель: 'clears' in s ? s.clears.length : undefined, початок: dateOf(p.at), збудовано: p.done } };
  }) };
}
export function planText(g: Game, place: string): string {
  const spent = g.projects.reduce((a, p) => a + p.cost, 0), n = (v: number, d = 0) => v.toLocaleString('uk-UA', { maximumFractionDigits: d });
  return [`План для місця: ${place}. Складено на цифровому двійнику Києва.`, '', ...g.projects.slice(0, 25).map((p, i) => `${i + 1}. ${titleOf(p.spec)}${p.into ? `: послуга в межах норми ще для ${n(p.into)} мешканців` : ''}`),
    ...(g.projects.length > 25 ? [`… і ще ${g.projects.length - 25}`] : []), '', `Орієнтовна вартість для міста: ${money(spent)}.`,
    `Послуг у межах норми на мешканця: було ${n(g.start.needs, 2)}, стане ${n(g.now.needs, 2)} з ${g.world.src.services.length}.`,
    `Мешканців: було ${n(g.start.people)}, стане ${n(g.now.people)}.`].join('\n');
}
