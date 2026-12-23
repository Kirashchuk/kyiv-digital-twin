// Вкладка «Карта»: вигляд будинків і шари міста. Шари внутрішніх систем міста, до яких ще немає доступу (синтетичні
// дані), винесено окремо: їх не сплутати зі справжніми.
import { STATIC, type LayerMeta } from '../api';
import { clearPaint, paintFloors, paintGreen, paintNeeds, paintTypes } from '../paint';
import { state, emit, esc } from '../state';

const VIEWS: [string, string, string][] = [
  ['real', 'Реалістичний', 'Кольори дахів зі супутника, фасади за типом будинку'],
  ['needs', 'Чого бракує', 'Скільки з 13 щоденних послуг є поруч'],
  ['types', 'Тип забудови', 'Садибна, історична, панельна, нова'],
  ['floors', 'Поверховість', 'За даними ГІС Києва й OpenStreetMap'],
  ['green', 'Зелень поруч', 'Частка зелені в радіусі 300 м, Sentinel-2'],
];
const RUN: Record<string, () => void> = { real: clearPaint, needs: () => void paintNeeds(), types: () => void paintTypes(), floors: paintFloors, green: () => void paintGreen() };
const currentView = () => (state.paint ? state.paint.key : state.realistic ? 'real' : 'floors');

/** Назви шарів для людини: у каталозі вони описують джерело, а не зміст. */
const NAMES: Record<string, string> = {
  buildings: 'Будівлі у 3D', shelters: 'Укриття', heating_points: 'Пункти незламності', metro_lines: 'Лінії метро', stops: 'Зупинки',
  routes: 'Маршрути', vehicles: 'Транспорт наживо', property_lease: 'Комунальне майно в оренду', playgrounds: 'Дитячі й спортивні майданчики',
  air_quality: 'Якість повітря', districts: 'Межі районів',
};
const COLORS: Record<string, string> = { districts: '#66706b', metro_lines: '#c2314f', routes: '#7a5230', vehicles: '#d08a1c', property_lease: '#4d8f5b', air_quality: '#50ccaa', buildings: '#cfc8b9' };

/** Чи має шар справжнє джерело в цій версії. */
const isStub = (l: LayerMeta) => l.mode === 'stub' || state.results.get(l.id)?.synthetic === true || (STATIC && l.id === 'vehicles' && !import.meta.env.VITE_REALTIME_PROXY);

function freshness(l: LayerMeta) {
  const r = state.results.get(l.id);
  if (!r) return '';
  if (r.mode_used === 'snapshot') return `знімок ${String(r.fetched_at).slice(0, 10).split('-').reverse().join('.')}`;
  return r.mode_used === 'live' ? 'наживо' : r.mode_used === 'fallback' ? 'джерело не відповіло' : '';
}

export function renderLayersPanel(onToggle: (id: string, on: boolean) => void) {
  const root = document.getElementById('layers')!;
  const cat = state.catalog!;
  const usable = cat.layers.filter((l) => !['attribute', 'status', 'catalog'].includes(l.style?.kind));
  const item = (l: LayerMeta) => {
    const r = state.results.get(l.id);
    return `<label class="layer" title="${esc(l.source_name)}"><input type="checkbox" data-id="${l.id}" ${state.enabled.has(l.id) ? 'checked' : ''}/>
      <i style="background:${COLORS[l.id] ?? l.style?.color ?? '#999'}"></i><span class="name">${esc(NAMES[l.id] ?? l.title)}<small>${freshness(l)}</small></span>
      ${r?.feature_count != null ? `<span class="count">${r.feature_count.toLocaleString('uk-UA')}</span>` : ''}</label>`;
  };
  const open = root.querySelector('details')?.open;
  const stubs = usable.filter(isStub), real = usable.filter((l) => !isStub(l));
  root.innerHTML = `<h2>Вигляд будинків</h2><div class="views">${VIEWS.map(([id, t, d]) =>
    `<button data-view="${id}" class="${currentView() === id ? 'on' : ''}"><b>${t}</b><small>${d}</small></button>`).join('')}</div>
    <h2>Шари</h2>${[...cat.domains].sort((a, b) => Number(a.id === 'resilience') - Number(b.id === 'resilience')).map((d) => {
      const items = real.filter((l) => l.domain === d.id);
      return items.length ? `<div class="domain"><h3>${esc(d.title)}</h3>${items.map(item).join('')}</div>` : '';
    }).join('')}
    ${stubs.length ? `<details ${open ? 'open' : ''}><summary>Чекають на дані міста, ${stubs.length}</summary><p class="hint">Ці системи міста ще закриті. Шари показують вигадані дані, щоб було видно, як вони працюватимуть.</p>${stubs.map(item).join('')}</details>` : ''}`;
  root.querySelectorAll<HTMLElement>('[data-view]').forEach((b) => b.addEventListener('click', () => RUN[b.dataset.view!]()));
  root.querySelectorAll<HTMLInputElement>('input[type=checkbox]').forEach((cb) =>
    cb.addEventListener('change', () => {
      const id = cb.dataset.id!;
      cb.checked ? state.enabled.add(id) : state.enabled.delete(id);
      onToggle(id, cb.checked);
      emit();
    }));
}

/** Позначити поточний вигляд без перемальовування всієї панелі. */
export function syncViews() {
  document.querySelectorAll<HTMLElement>('#layers [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === currentView()));
}
