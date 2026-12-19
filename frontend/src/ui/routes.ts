// Панель «Маршрути»: вид транспорту, пошук маршруту, легенда і показники районів; картки маршруту, ділянки, зупинки.
import type { PickingInfo } from '@deck.gl/core';
import {
  DENSITY, MODES, compareGroups, dirLabel, dirStops, ensureRoutes, groupLabel, groupsSummary, modeOf, routeBounds, routes,
  searchRoutes, sharing, terminals, type RouteGroup, type Seg, type Stop,
} from '../routes';
import { state, emit, esc, modeBadge, toast } from '../state';

const num = (v: number) => v.toLocaleString('uk-UA');
const dot = (color: string) => `<span class="mdot" style="background:${color}"></span>`;

export function initRoutesPanel() {
  const root = document.getElementById('routes-panel')!;
  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const chip = t.closest<HTMLElement>('[data-mode]');
    if (chip) {
      state.routeMode = chip.dataset.mode!;
      const sel = state.routeSel ? routes?.groups.get(state.routeSel) : null;
      if (sel && state.routeMode !== 'all' && sel.m !== state.routeMode) state.routeSel = null;
      renderRoutesPanel(); emit(); return;
    }
    const item = t.closest<HTMLElement>('[data-route]');
    if (item) selectRoute(item.dataset.route!);
  });
  root.addEventListener('input', (e) => {
    if ((e.target as HTMLElement).id === 'route-q') renderList();
  });
}

/** Панель видно, лише коли шар «Маршрути» увімкнено. */
export function renderRoutesPanel() {
  const root = document.getElementById('routes-panel')!;
  const on = state.enabled.has('routes');
  root.hidden = !on;
  if (!on || !routes) return;
  if (!root.dataset.ready) {
    root.dataset.ready = '1';
    window.setTimeout(() => root.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    root.innerHTML = `<h2>Маршрути</h2>
      <div id="route-modes" class="mode-chips"></div>
      <input id="route-q" type="search" placeholder="Номер або зупинка: 16, Либідська" autocomplete="off" aria-label="Пошук маршруту"/>
      <ul id="route-list" class="route-list"></ul>
      <div id="route-legend" class="route-legend"></div>
      <details class="small"><summary>Зупинки й маршрути за районами</summary><div id="route-districts"></div></details>
      <p class="hint small">Знімок ${esc(routes.snapshot_at.slice(0, 10))}: ${num(routes.totals.routes)} маршрутів,
        ${num(routes.totals.stops)} зупинок, ${num(routes.totals.segments)} ділянок між зупинками. ${modeBadge('snapshot', false)}
        <br/>Оновити: <code>python -m tools.build_routes</code></p>`;
    renderDistricts();
  }
  const m = state.routeMode;
  document.getElementById('route-modes')!.innerHTML =
    `<button data-mode="all" class="${m === 'all' ? 'on' : ''}">Усі <span class="count">${routes.totals.routes}</span></button>`
    + MODES.map((x) => `<button data-mode="${x.id}" class="${m === x.id ? 'on' : ''}">${dot(x.color)}${x.label}
      <span class="count">${routes!.modes[x.id]?.routes ?? 0}</span></button>`).join('');
  document.getElementById('route-legend')!.innerHTML = m === 'all'
    ? `<div class="small muted">Маршрутів на ділянці між зупинками</div><div class="ramp">${DENSITY.map((d) =>
      `<span><i style="background:${d.color};height:${d.width}px"></i>${d.label}</span>`).join('')}</div>`
    : `<div class="small muted">${dot(modeOf(m).color)}${esc(modeOf(m).title)}: товщина — кількість маршрутів на ділянці
      (${DENSITY.map((d) => d.label).join(', ')})</div>`;
  renderList();
}

function renderList() {
  const list = document.getElementById('route-list');
  if (!list || !routes) return;
  const q = (document.getElementById('route-q') as HTMLInputElement).value;
  const found = searchRoutes(q, state.routeMode);
  list.innerHTML = found.length
    ? found.map(({ group: g, via }) => `<li data-route="${esc(g.key)}" class="${g.key === state.routeSel ? 'active' : ''}">
        ${dot(modeOf(g.m).color)}<b>${esc(groupLabel(g))}</b><div class="d">${esc(via ? `через «${via}»` : terminals(g))}</div></li>`).join('')
    : q.trim() ? '<li class="d">Не знайдено. Приклад: «16» або «Либідська»</li>' : '';
}

function renderDistricts() {
  const d = routes!.districts;
  const rows = Object.entries(d).sort((a, b) => (b[1].stops_per_km2 ?? 0) - (a[1].stops_per_km2 ?? 0));
  document.getElementById('route-districts')!.innerHTML = `<table class="num">
    <tr><th>Район</th><td>зуп.</td><td>на км²</td><td>на 10 тис.</td><td>маршр.</td></tr>
    ${rows.map(([name, r]) => `<tr><th>${esc(name)}</th><td>${r.stops}</td><td>${r.stops_per_km2 ?? '—'}</td>
      <td>${r.stops_per_10k ?? '—'}</td><td>${r.routes}</td></tr>`).join('')}</table>
    <p class="hint small">Зупинки, через які йде хоча б один маршрут; «маршр.» — маршрути, що мають зупинку в районі.
    Площа й населення — з ГІС Києва (Святошинський — без населення). Без метро.</p>`;
}

/** Виділити маршрут: обидва напрямки на карті, картка праворуч, переліт до маршруту. */
export async function selectRoute(key: string, fly = true) {
  await ensureRoutes();
  const g = routes!.groups.get(key);
  if (!g) return;
  if (!state.enabled.has('routes')) state.enabled.add('routes');
  if (state.routeMode !== 'all' && state.routeMode !== g.m) state.routeMode = g.m;
  state.routeSel = key;
  if (fly) window.dispatchEvent(new CustomEvent('kdt:fit', { detail: routeBounds(g) }));
  renderRoutesPanel();
  showRouteCard(g);
  emit();
}

function clearSelection() {
  state.routeSel = null;
  renderRoutesPanel(); emit();
  document.getElementById('tab-object')!.innerHTML = '<p class="hint">Виділення маршруту знято.</p>';
}

function openObjectTab() {
  document.querySelector<HTMLButtonElement>('[data-tab=object]')!.click();
  return document.getElementById('tab-object')!;
}

const routeButtons = (keys: Iterable<string>) => [...keys].map((k) => routes!.groups.get(k)!).filter(Boolean)
  .sort(compareGroups)
  .map((g) => `<button class="rbtn" data-route="${esc(g.key)}">${dot(modeOf(g.m).color)}${esc(g.m === 'rail' ? groupLabel(g) : `${modeOf(g.m).label} ${g.n}`)}</button>`)
  .join('');

function bindRouteButtons(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>('[data-route]').forEach((b) => b.addEventListener('click', () => selectRoute(b.dataset.route!)));
}

function showRouteCard(g: RouteGroup) {
  const tab = openObjectTab();
  const mode = modeOf(g.m);
  const r = routes!;
  const dirs = g.dirs.map((d) => {
    const st = dirStops(d), sh = sharing(d);
    const pct = (v: number) => `${Math.round(v * 100)}%`;
    return `<tr><th>${esc(d.d)}</th><td>${esc(dirLabel(d))}<div class="small muted">${d.km.toLocaleString('uk-UA')} км ·
      ${st.length} зупинок</div><div class="small muted">спільно з іншими маршрутами ${pct(sh.any)} довжини
      (з ${g.m === 'rail' ? 'електричками' : 'маршрутами того ж виду'} ${pct(sh.same)}), у середньому ще
      ${sh.others.toLocaleString('uk-UA', { maximumFractionDigits: 1 })} маршр. на ділянці</div></td></tr>`;
  }).join('');
  const stopsList = g.dirs.map((d) => `<details class="small"><summary>Зупинки: ${esc(d.d.toLowerCase())} напрямок</summary><ol class="stops">
      ${dirStops(d).map((s) => `<li data-stop="${s.idx}">${esc(s.name || s.code)}${s.groups.size > 1
        ? ` <span class="muted">· ще ${s.groups.size - 1}</span>` : ''}</li>`).join('')}</ol></details>`).join('');
  tab.innerHTML = `<div class="obj-head"><div class="cls">${dot(mode.color)}Маршрут · ${esc(mode.title)}</div>
      <h2>${esc(groupLabel(g))}</h2>
      <div class="prov">Дані: ${modeBadge('snapshot', false)} <a href="${esc(r.source_url)}" target="_blank" rel="noopener">${esc(r.source)}</a>,
        знімок ${esc(r.snapshot_at.slice(0, 10))}</div></div>
    <h3>Напрямки</h3><table>${dirs}</table>
    ${stopsList}
    <p class="hint small">Дублювання рахується за ділянками між тими самими зупинками (усі наземні види, без метро):
      маршрути паралельними вулицями або з різними зупинками спільними не вважаються.</p>
    <button id="route-fit" class="ghost">Показати весь маршрут</button>
    <button id="route-clear" class="ghost">Зняти виділення</button>
    <button id="route-propose" class="ghost">Запропонувати зміну маршруту</button>`;
  document.getElementById('route-fit')!.addEventListener('click', () =>
    window.dispatchEvent(new CustomEvent('kdt:fit', { detail: routeBounds(g) })));
  document.getElementById('route-clear')!.addEventListener('click', clearSelection);
  document.getElementById('route-propose')!.addEventListener('click', () => {
    const st = dirStops(g.dirs[0]).filter((s) => s.pos);
    const mid = st[Math.floor(st.length / 2)]?.pos ?? [30.5234, 50.4501];
    window.dispatchEvent(new CustomEvent('kdt:propose', { detail: { lon: mid[0], lat: mid[1], about: `Маршрут: ${groupLabel(g)}`, layer: 'routes' } }));
  });
  tab.querySelectorAll<HTMLElement>('[data-stop]').forEach((li) => li.addEventListener('click', () => {
    const s = r.stops[+li.dataset.stop!];
    if (s.pos) window.dispatchEvent(new CustomEvent('kdt:fly', { detail: s.pos }));
  }));
}

function showSegmentCard(seg: Seg) {
  const tab = openObjectTab();
  const s = routes!.stops;
  tab.innerHTML = `<div class="obj-head"><div class="cls">Ділянка маршрутної мережі</div>
      <h2>${esc(s[seg.a].name)} → ${esc(s[seg.b].name)}</h2>
      <div class="prov">Дані: ${modeBadge('snapshot', false)} ${esc(routes!.source)}</div></div>
    <table><tr><th>Довжина</th><td>${num(Math.round(seg.len))} м</td></tr>
      <tr><th>Маршрутів</th><td>${seg.groups.length}</td></tr>
      <tr><th>Зупинки (коди ГІС)</th><td>${esc(s[seg.a].code)} → ${esc(s[seg.b].code)}</td></tr></table>
    <h3>Маршрути на ділянці</h3><div class="rbtns">${routeButtons(seg.groups)}</div>`;
  bindRouteButtons(tab);
}

function showStopCard(stop: Stop) {
  const tab = openObjectTab();
  tab.innerHTML = `<div class="obj-head"><div class="cls">Зупинка</div><h2>${esc(stop.name || stop.code)}</h2>
      <div class="prov">Дані: ${modeBadge('snapshot', false)} ${esc(routes!.source)}</div></div>
    <table><tr><th>Код ГІС</th><td>${esc(stop.code)}</td></tr><tr><th>Маршрутів</th><td>${stop.groups.size}</td></tr></table>
    <h3>Маршрути через зупинку</h3><div class="rbtns">${routeButtons(stop.groups)}</div>`;
  bindRouteButtons(tab);
}

/** Клік по шару маршрутів: ділянка мережі, лінія чи зупинка виділеного маршруту. */
export function showRoutePick(info: PickingInfo) {
  const id = info.layer?.id ?? '';
  const o: any = info.object;
  if (!routes || !o) return;
  if (id === 'routes-stops') showStopCard(o as Stop);
  else if (id === 'routes-sel' && state.routeSel) showRouteCard(routes.groups.get(state.routeSel)!);
  else if (o.seg) showSegmentCard(o.seg as Seg);
}

/** Для картки зупинки з живого шару «Зупинки»: маршрути за кодом зупинки (code1) зі знімка. */
export async function appendStopRoutes(container: HTMLElement, code: string | undefined) {
  if (!code) return;
  try { await ensureRoutes(); } catch { return; }
  const idx = routes!.byCode.get(code);
  const stop = idx != null ? routes!.stops[idx] : null;
  const box = document.createElement('div');
  box.innerHTML = stop && stop.groups.size
    ? `<h3>Маршрути через зупинку · ${stop.groups.size} ${modeBadge('snapshot', false)}</h3>
       <p class="small muted">${esc(groupsSummary(stop.groups))}</p><div class="rbtns">${routeButtons(stop.groups)}</div>`
    : `<h3>Маршрути через зупинку</h3><p class="small muted">У знімку маршрутів ця зупинка не використовується.</p>`;
  container.querySelector('.obj-head')?.after(box);
  bindRouteButtons(box);
}

export function routesLoadError(e: unknown) {
  console.warn('routes', e);
  toast('Не вдалося завантажити знімок маршрутів');
}
