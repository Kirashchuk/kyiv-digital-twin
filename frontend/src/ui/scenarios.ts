// Сценарії «що, якщо» (за зразком Virtual Singapore) + аналітика стійкості.
import type * as maplibregl from 'maplibre-gl';
import { api } from '../api';
import { viewBbox } from '../map';
import { state, emit, esc, modeBadge, toast } from '../state';

export function initScenarios(map: maplibregl.Map) {
  const tab = document.getElementById('tab-scenarios')!;
  tab.innerHTML = `
    <div class="card"><h3>Покриття укриттями</h3>
      <p class="hint small">Будівлі у видимій області, що розташовані далі за заданий радіус від найближчого укриття (відстань по прямій). Дані — ГІС Києва.</p>
      <label>Радіус, м <input id="cov-r" type="number" value="500" min="50" max="3000" step="50"/></label>
      <button id="cov-run" class="primary">Аналізувати видиму область</button>
      <button id="cov-clear" class="ghost">Скинути</button><div id="cov-out"></div></div>
    <div class="card"><h3>Підтоплення (рівень води)</h3>
      <p class="hint small">Підсвічує території нижче абсолютної позначки. Модель «ванни» без гідродинаміки; ЦМР — відкриті тайли Terrarium (≈30 м), для рішень потрібна точна ЦМР міста. Позначки рівнів Дніпра в межах Києва потрібно звірити з даними Укргідрометцентру.</p>
      <label><input id="fl-on" type="checkbox"/> увімкнути</label>
      <input id="fl-level" type="range" min="85" max="125" step="0.5" value="96"/> <span id="fl-val">96 м</span></div>
    <div class="card"><h3>Сонце і тіні</h3>
      <p class="hint small">Повзунок «Сонце / тіні» вгорі задає положення сонця на сьогодні; кнопка «Тіні» вмикає тіні від 3D-будівель (на цей час вибір об'єктів призупинено). Сонячний потенціал конкретного даху — у картці будівлі.</p></div>
    <div class="card muted"><h3>Наступні сценарії (каркас)</h3>
      <ul class="small"><li>Транспортний вплив нового об'єкта (потрібні дані АСУДР) — заглушка</li>
      <li>Острів тепла (супутникові LST Landsat/Sentinel-3)</li><li>Пішохідна доступність соціальних об'єктів (OSRM/Valhalla)</li>
      <li>Енергостійкість кварталів при відключеннях (дані ДТЕК/Київтеплоенерго) — заглушка</li></ul></div>`;

  document.getElementById('cov-run')!.addEventListener('click', async () => {
    const out = document.getElementById('cov-out')!;
    if (map.getZoom() < 14) { toast('Наблизьте карту до масштабу 14+'); return; }
    out.textContent = 'Рахую…';
    try {
      const r = await api.shelterCoverage(viewBbox(map), +(document.getElementById('cov-r') as HTMLInputElement).value);
      state.coverage = r;
      state.enabled.delete('buildings');
      out.innerHTML = `<table><tr><th>Будівель</th><td>${r.buildings}</td></tr><tr><th>Поза радіусом</th><td>${r.uncovered} (${Math.round(r.uncovered_share * 100)}%)</td></tr>
        <tr><th>Будівлі</th><td>${modeBadge(r.sources.buildings, r.synthetic)}</td></tr><tr><th>Укриття</th><td>${modeBadge(r.sources.shelters, r.synthetic)}</td></tr></table>
        <p class="hint small">Червоні — далі за радіус. Це не враховує місткість і стан укриттів.</p>`;
      emit();
    } catch (e: any) { out.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  });
  document.getElementById('cov-clear')!.addEventListener('click', () => {
    state.coverage = null; state.enabled.add('buildings'); document.getElementById('cov-out')!.innerHTML = ''; emit();
  });
  const on = document.getElementById('fl-on') as HTMLInputElement;
  const lvl = document.getElementById('fl-level') as HTMLInputElement;
  const upd = () => { document.getElementById('fl-val')!.textContent = `${lvl.value} м`; state.floodLevel = on.checked ? +lvl.value : null; emit(); };
  on.addEventListener('change', upd); lvl.addEventListener('input', upd);
}
