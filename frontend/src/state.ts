// Спільний стан застосунку з простою підпискою на зміни.
import type { Catalog, LayerResult, User } from './api';

type Listener = () => void;

/** Перебільшення рельєфу: у реалістичному вигляді — справжні висоти, в аналітичному — підсилений рельєф. */
export const terrainExaggeration = () => (state.realistic ? 1 : 1.6);

export const state = {
  catalog: null as Catalog | null,
  enabled: new Set<string>(['districts', 'buildings', 'shelters', 'metro_lines', 'metro_stations', 'proposals']),
  results: new Map<string, LayerResult>(),
  sunMinutes: 12 * 60,
  shadows: false,                          // тіні від будівель (deck.gl 9.4: під час тіней вибір об'єктів вимкнено)
  terrain: false,
  floodLevel: null as number | null,        // абсолютна позначка води, м
  coverage: null as any,                    // результат аналізу покриття укриттями (видима область, API)
  coverageRadius: null as number | null,    // сценарій на все місто: будівлі далі за радіус, м (дані з тайлів)
  buildingsMeta: null as any,               // паспорт знімка будівель: дата, висоти, гістограми покриття
  buildingColor: 'floors' as 'floors' | 'coverage',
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
