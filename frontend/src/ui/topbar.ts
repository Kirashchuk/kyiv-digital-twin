// Спільне для всіх вкладок: пошук адреси, світло (час, пора року, тіні, рельєф), погода, джерела даних.
import { api, type Address } from '../api';
import { state, emit, esc, modeBadge } from '../state';
import { chooseQuality, qualityChoice } from '../quality';
import { setSunDay } from '../sun';

export function initTopbar(onAddress: (a: Address) => void) {
  initLight();
  initSearch(onAddress);
  const dlg = document.getElementById('sources-dialog') as HTMLDialogElement;
  document.getElementById('btn-sources')!.addEventListener('click', async () => {
    const body = document.getElementById('sources-body')!;
    body.innerHTML = '<p>Перевіряю джерела…</p>';
    dlg.showModal();
    const rows = await api.sources();
    body.innerHTML = `<h1>Звідки дані</h1><p>Лише відкриті джерела. Доступність послуг, забудову й зелень пораховано на їхній основі, методику описано в
      <a href="https://github.com/Kirashchuk/kyiv-digital-twin/blob/main/docs/DATA_SOURCES.md" target="_blank" rel="noopener">репозиторії</a>.</p>
      <table>${rows.map((r) => `<tr><th>${esc(r.title ?? r.layer_id)}</th><td>${r.source_url
        ? `<a href="${esc(r.source_url)}" target="_blank" rel="noopener">${esc(r.source_name)}</a>` : esc(r.source_name)} ${modeBadge(r.mode_used, r.synthetic)}${r.error
        ? `<div class="err">${esc(r.error).slice(0, 160)}</div>` : ''}</td></tr>`).join('')}
      <tr><th>Кольори дахів, зелень, колір землі</th><td>contains modified Copernicus Sentinel data 2026</td></tr>
      <tr><th>Садки, школи, лікарні, аптеки, магазини</th><td>© учасники OpenStreetMap (ODbL), через OpenFreeMap</td></tr></table>`;
  });
}

function initLight() {
  const sun = document.getElementById('sun-time') as HTMLInputElement;
  const label = document.getElementById('sun-label')!;
  const pop = document.getElementById('light-pop')!, btn = document.getElementById('btn-light')!;
  const presets = [...document.querySelectorAll<HTMLElement>('#light-presets button')];
  const show = () => {
    const v = +sun.value;
    label.textContent = `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
    presets.forEach((b) => b.classList.toggle('on', b.dataset.min === sun.value));
  };
  const set = (min: number) => { state.sunMinutes = min; sun.value = String(min); show(); emit(); };
  sun.value = String(state.sunMinutes); show();
  sun.addEventListener('input', () => { state.sunMinutes = +sun.value; show(); emit(); });
  const day = document.getElementById('sun-day') as HTMLSelectElement;
  day.addEventListener('change', () => { setSunDay(day.value === 'today' ? null : day.value.split('-').map(Number) as [number, number]); emit(); });
  presets.forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.min !== 'now') { set(+b.dataset.min!); return; }
    // київський час, де б не відкрили сторінку
    const [h, m] = new Date().toLocaleTimeString('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hour12: false }).split(':').map(Number);
    day.value = 'today'; setSunDay(null);
    set((h % 24) * 60 + m);
  }));
  const toggle = (open: boolean) => { pop.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', () => toggle(!!pop.hidden));
  document.addEventListener('pointerdown', (e) => { if (!pop.hidden && !(e.target as HTMLElement).closest('#light')) toggle(false); });
  for (const [id, key, name] of [['btn-lamps', 'kdt.decor', 'lamps'], ['btn-cars', 'kdt.cars', 'cars']] as const) {
    const box = document.getElementById(id) as HTMLInputElement;
    box.checked = state[name];
    box.addEventListener('change', () => { state[name] = box.checked; localStorage.setItem(key, box.checked ? 'on' : 'off'); emit(); });
  }
  const sh = document.getElementById('btn-shadows') as HTMLInputElement;
  sh.checked = state.shadows;
  sh.addEventListener('change', () => { state.shadows = sh.checked; localStorage.setItem('kdt.shadows', sh.checked ? 'on' : 'off'); emit(); });
  const gfx = document.getElementById('graphics') as HTMLSelectElement;
  gfx.value = qualityChoice();
  gfx.addEventListener('change', () => { chooseQuality(gfx.value); window.dispatchEvent(new CustomEvent('kdt:quality')); sh.checked = state.shadows; });
  const terr = document.getElementById('btn-terrain') as HTMLInputElement;
  terr.addEventListener('change', () => { state.terrain = terr.checked; emit(); });
}

/** Пошук адреси (геокодер ГІС Києва): переліт до будинку й одразу його паспорт. */
function initSearch(onAddress: (a: Address) => void) {
  const input = document.getElementById('search') as HTMLInputElement;
  const list = document.getElementById('search-results') as HTMLUListElement;
  let timer = 0, seq = 0, items: Address[] = [], active = -1;
  const close = () => { list.hidden = true; active = -1; };
  const go = (a: Address) => {
    input.value = a.label; close(); input.blur();
    window.dispatchEvent(new CustomEvent('kdt:fly', { detail: [a.lon, a.lat] }));
    onAddress(a);
  };
  const render = () => {
    list.innerHTML = items.length
      ? items.map((a, i) => `<li data-i="${i}" class="${i === active ? 'active' : ''}">${esc(a.label)}<div class="d">${esc(a.district ?? '')}</div></li>`).join('')
      : '<li class="d">Нічого не знайдено. Спробуйте так: Хрещатик 22</li>';
    list.hidden = false;
  };
  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 3) { close(); return; }
    timer = window.setTimeout(async () => {
      const my = ++seq;
      try {
        const r = await api.geocode(q);
        if (my !== seq) return; // прийшла відповідь на старіший запит
        items = r.results; active = -1; render();
      } catch { /* мережа — тихо */ }
    }, 300);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; render(); e.preventDefault();
    } else if (e.key === 'Enter') { go(items[Math.max(0, active)]); e.preventDefault(); } else if (e.key === 'Escape') close();
  });
  list.addEventListener('mousedown', (e) => {
    const li = (e.target as HTMLElement).closest('li[data-i]') as HTMLElement | null;
    if (li) go(items[+li.dataset.i!]);
  });
  input.addEventListener('blur', () => window.setTimeout(close, 150));
}

/** Погода й тривога — лише зі справжніх джерел: вигадана тривога на карті міста неприпустима. */
export function renderStatusChips() {
  const w = state.results.get('weather');
  const el = document.getElementById('weather')!;
  el.hidden = !w?.data?.current || w.synthetic;
  if (!el.hidden) el.textContent = `${Math.round(w!.data.current.temperature_2m)} °C, вітер ${Math.round(w!.data.current.wind_speed_10m)} км/год`;
  const a = state.results.get('air_alert');
  const ael = document.getElementById('air-alert')!;
  ael.hidden = !a?.data || a.synthetic || !(a.data.active || a.data.partial);
  if (!ael.hidden) { ael.className = 'chip alert'; ael.textContent = a!.data.active ? 'Повітряна тривога' : 'Тривога в частині області'; }
}
