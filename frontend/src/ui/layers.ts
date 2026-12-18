// Панель шарів, згрупованих за доменами міського управління.
import { state, emit, esc, modeBadge } from '../state';

export function renderLayersPanel(onToggle: (id: string, on: boolean) => void) {
  const root = document.getElementById('layers')!;
  const cat = state.catalog!;
  root.innerHTML = cat.domains.map((d) => {
    const items = cat.layers.filter((l) => l.domain === d.id && !['attribute'].includes(l.style?.kind));
    if (!items.length) return '';
    return `<div class="domain"><h3>${esc(d.title)}</h3>${items.map((l) => {
      const r = state.results.get(l.id);
      const mode = r?.mode_used ?? (l.mode === 'stub' ? 'stub' : l.tiled ? 'tiled' : '');
      const count = r?.feature_count != null ? `<span class="count">${r.feature_count.toLocaleString('uk-UA')}</span>` : '';
      return `<label class="layer" title="${esc(l.source_name)}">
        <input type="checkbox" data-id="${l.id}" ${state.enabled.has(l.id) ? 'checked' : ''}/>
        <span class="name">${esc(l.title)}</span>${count}${mode ? modeBadge(mode, r?.synthetic) : ''}</label>`;
    }).join('')}</div>`;
  }).join('') + `<p class="hint small">LIVE — реальні відкриті API; ЗАГЛУШКА — синтетичні дані для внутрішніх систем КМДА, доступу до яких ще немає; РЕЗЕРВ — реальне джерело не відповіло.</p>`;
  root.querySelectorAll<HTMLInputElement>('input[type=checkbox]').forEach((cb) =>
    cb.addEventListener('change', () => {
      const id = cb.dataset.id!;
      cb.checked ? state.enabled.add(id) : state.enabled.delete(id);
      onToggle(id, cb.checked);
      emit();
    }));
}
