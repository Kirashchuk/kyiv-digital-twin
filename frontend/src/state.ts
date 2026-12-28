// Спільний стан застосунку з простою підпискою на зміни.
import type { Catalog, LayerResult, User } from './api';
import { quality } from './quality';

type Listener = () => void;
/** Квадрати на землі (ui/land.ts): at — їхні номери, box — захід, південь, схід, північ. */
export interface Squares { at: number[]; box: (i: number) => [number, number, number, number]; color: (i: number) => [number, number, number]; text: (i: number) => string }

/** Перебільшення рельєфу: у реалістичному вигляді — справжні висоти, в аналітичному — підсилений рельєф. */
export const terrainExaggeration = () => (state.realistic ? 1 : 1.6);

export const state = {
  catalog: null as Catalog | null,
  enabled: new Set<string>(['buildings', 'proposals']),
  results: new Map<string, LayerResult>(),
  sunMinutes: 10 * 60 + 30,
  shadows: localStorage.getItem('kdt.shadows') ? localStorage.getItem('kdt.shadows') !== 'off' : quality().shadows, // вибір людини, інакше — за рівнем графіки
  terrain: false,
  floodLevel: null as number | null,        // абсолютна позначка води, м
  /** Аналіз на карті: колір кожної будівлі за objectid (доступність, тип забудови, планувальник). null — звичайний вигляд. */
  paint: null as null | { key: string; color: (objectid: number) => [number, number, number] | null;
    rows?: [string, string][]; points?: { lon: Float64Array; lat: Float64Array; name: (i: number) => string; n: number; color?: (i: number) => [number, number, number] }; cells?: Squares },
  buildingsMeta: null as any,               // паспорт знімка будівель: дата, висоти, гістограми покриття
  /** Лінії й точки аналізу поверх карти: від будинку до найближчих послуг, місця з планувальника. */
  overlay: null as null | { key: string; lines: { path: number[][]; color: number[]; thin?: boolean }[]; 
    points: { p: number[]; color: number[]; r: number; label: string; big?: boolean }[] },
  /** Рядки відкритої таблиці міста на карті (ui/tables.ts): номер рядка — номер точки; hot — вибраний рядок. */
  rows: null as null | { key: string; at: number[]; lon: (number | null)[]; lat: (number | null)[]; name: (i: number) => string; color: (i: number) => [number, number, number]; hot: number | null },
  cars: localStorage.getItem('kdt.cars') === 'on',    // авто на вулицях: для вигляду, не дані (decor.ts); без вибору людини — немає
  lamps: localStorage.getItem('kdt.decor') !== 'off', // вуличні ліхтарі: теж для вигляду
  realistic: true,                          // реалістичний вигляд: кольори фасадів і дахів, вікна, дерева, денна підкладка
  routeMode: 'all' as string,               // шар маршрутів: усі види або один (tram, trolleybus, bus, minibus, rail)
  routeSel: null as string | null,          // виділений маршрут: «вид:номер», напр. «trolleybus:16»
  user: null as User | null,
  pickMode: null as null | ((lon: number, lat: number) => void),
  selected: null as any,
};

const listeners = new Set<Listener>();
export function onChange(fn: Listener) { listeners.add(fn); }
export function emit() { listeners.forEach((fn) => fn()); }

export function toast(msg: string, ms = 3500) {
  const el = document.getElementById('toast')!;
  el.textContent = msg;
  el.classList.add('show');
  window.setTimeout(() => el.classList.remove('show'), ms);
}

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export function modeBadge(mode?: string, synthetic?: boolean) {
  const m = mode ?? '—';
  const label = m === 'live' ? 'LIVE' : m === 'fallback' ? 'РЕЗЕРВ' : m === 'stub' ? 'ЗАГЛУШКА' : m === 'snapshot' ? 'ЗНІМОК' : m.toUpperCase();
  return `<span class="badge ${m}" title="${synthetic ? 'синтетичні дані, не для аналітики' : 'реальні дані'}">${label}</span>`;
}
