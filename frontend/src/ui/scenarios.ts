// Сценарії «що, якщо» (за зразком Virtual Singapore) + аналітика стійкості.
import type * as maplibregl from 'maplibre-gl';
import { api } from '../api';
import { viewBbox } from '../map';
import { state, emit, esc, modeBadge, toast } from '../state';

/** Частка будівель (від 100 м²) далі за радіус — по місту і районах, з гістограм у meta.json. */
function coverageStats(r: number): string {
  const c = state.buildingsMeta?.coverage;
  if (!c) return '';
  const i = c.radii_m.indexOf(r);
  if (i < 0) return '';
  const pct = (b: number, t: number) => (t ? Math.round((b / t) * 1000) / 10 : 0);
  const rows = Object.entries(c.districts as Record<string, { total: number; beyond: number[] }>)
    .map(([name, d]) => ({ name, total: d.total, beyond: d.beyond[i], p: pct(d.beyond[i], d.total) }))
    .sort((a, b) => b.p - a.p);
  return `<table><tr><th>Київ</th><td><b>${pct(c.city.beyond[i], c.city.total)}%</b> · ${c.city.beyond[i].toLocaleString('uk-UA')} з ${c.city.total.toLocaleString('uk-UA')}</td></tr>
    ${rows.map((d) => `<tr><th>${esc(d.name)}</th><td>${d.p}% · ${d.beyond.toLocaleString('uk-UA')}</td></tr>`).join('')}</table>
    <p class="hint small">Будівлі від ${c.min_area_m2} м² (без гаражів і сараїв). Укриттів: ${c.shelters.toLocaleString('uk-UA')},
    знімок ${String(c.shelters_at).slice(0, 10)}. Не враховано місткість і стан укриттів. ${modeBadge('snapshot', false)}</p>`;
}

export function initScenarios(map: maplibregl.Map) {
  const tab = document.getElementById('tab-scenarios')!;
  tab.innerHTML = `
    <div class="card"><h3>Покриття укриттями — усе місто</h3>
      <p class="hint small">Усі будівлі Києва перефарбовуються: <span style="color:#22c55e">зелені</span> — укриття ближче за радіус,
        <span style="color:#ef4444">червоні</span> — далі. Відстань по прямій від центру будівлі до найближчого укриття ГІС Києва.</p>
      <label>Радіус: <b id="cov-val">500 м</b><input id="cov-range" type="range" min="50" max="1500" step="50" value="500"/></label>
      <button id="cov-city" class="primary">Показати на всьому місті</button>
      <button id="cov-clear" class="ghost">Скинути</button><div id="cov-city-out"></div>
      <details class="small"><summary>Аналіз видимої області наживо (з поточним станом укриттів)</summary>
        <label>Радіус, м <input id="cov-r" type="number" value="500" min="50" max="3000" step="50"/></label>
        <button id="cov-run" class="ghost">Аналізувати видиму область</button><div id="cov-out"></div></details></div>
    <div class="card"><h3>Підтоплення (рівень води)</h3>
      <p class="hint small">Підсвічує території нижче абсолютної позначки. Модель «ванни» без гідродинаміки; ЦМР — відкриті тайли Terrarium (≈30 м), для рішень потрібна точна ЦМР міста. Позначки рівнів Дніпра в межах Києва потрібно звірити з даними Укргідрометцентру.</p>
      <label><input id="fl-on" type="checkbox"/> увімкнути</label>
      <input id="fl-level" type="range" min="85" max="125" step="0.5" value="96"/> <span id="fl-val">96 м</span></div>
    <div class="card"><h3>Сонце і тіні</h3>
      <p class="hint small">Повзунок «Сонце / тіні» вгорі задає положення сонця на сьогодні; кнопка «Тіні» вмикає тіні від 3D-будівель і дерев; об'єкти можна вибирати й з тінями. Сонячний потенціал конкретного даху — у картці будівлі.</p></div>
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
    state.coverage = null; state.coverageRadius = null; state.enabled.add('buildings');
    document.getElementById('cov-out')!.innerHTML = ''; document.getElementById('cov-city-out')!.innerHTML = ''; emit();
  });

  // Усе місто: відстані пораховано під час збирання тайлів, частки — з гістограм у паспорті знімка.
  const range = document.getElementById('cov-range') as HTMLInputElement;
  const cityOut = document.getElementById('cov-city-out')!;
  const showCity = () => {
    const r = +range.value;
    document.getElementById('cov-val')!.textContent = `${r} м`;
    if (state.coverageRadius == null) return;
    state.coverageRadius = r;
    state.coverage = null;
    state.enabled.add('buildings');
    cityOut.innerHTML = coverageStats(r);
    emit();
  };
  range.addEventListener('input', showCity);
  document.getElementById('cov-city')!.addEventListener('click', () => {
    if (!state.buildingsMeta?.coverage) { toast('У знімку будівель немає даних про укриття — перебудуйте тайли'); return; }
    state.coverageRadius = +range.value;
    showCity();
  });
  const on = document.getElementById('fl-on') as HTMLInputElement;
  const lvl = document.getElementById('fl-level') as HTMLInputElement;
  const upd = () => { document.getElementById('fl-val')!.textContent = `${lvl.value} м`; state.floodLevel = on.checked ? +lvl.value : null; emit(); };
  on.addEventListener('change', upd); lvl.addEventListener('input', upd);
}
