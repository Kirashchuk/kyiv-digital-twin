// Верхня панель: погода, стан тривоги, сонце/тіні, рельєф, стан джерел.
import { api, type Address } from '../api';
import { state, emit, esc, modeBadge } from '../state';

export function initTopbar() {
  const sun = document.getElementById('sun-time') as HTMLInputElement;
  const label = document.getElementById('sun-label')!;
  const now = new Date();
  const kyivNow = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
  const [h, m] = kyivNow.split(':').map(Number);
  state.sunMinutes = h * 60 + m;
  const show = () => { const v = +sun.value; label.textContent = `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`; };
  sun.value = String(state.sunMinutes); show();
  sun.addEventListener('input', () => { state.sunMinutes = +sun.value; show(); emit(); });

  const real = document.getElementById('btn-realism')!;
  real.addEventListener('click', () => { state.realistic = !state.realistic; real.classList.toggle('on', state.realistic); emit(); });

  const sh = document.getElementById('btn-shadows')!;
  sh.addEventListener('click', () => { state.shadows = !state.shadows; sh.classList.toggle('on', state.shadows); emit(); });

  const terr = document.getElementById('btn-terrain')!;
  terr.addEventListener('click', () => { state.terrain = !state.terrain; terr.classList.toggle('on', state.terrain); emit(); });

  initSearch();

  const dlg = document.getElementById('sources-dialog') as HTMLDialogElement;
  document.getElementById('btn-sources')!.addEventListener('click', async () => {
    const body = document.getElementById('sources-body')!;
    body.innerHTML = '<p>Перевіряю джерела…</p>';
    dlg.showModal();
    const rows = await api.sources();
    body.innerHTML = `<h2>Джерела даних</h2><table><tr><th>Шар</th><th>Режим</th><th>Джерело</th></tr>${rows.map((r) =>
      `<tr><td>${esc(r.title ?? r.layer_id)}</td><td>${modeBadge(r.mode_used, r.synthetic)}</td><td>${r.source_url
        ? `<a href="${esc(r.source_url)}" target="_blank" rel="noopener">${esc(r.source_name)}</a>` : esc(r.source_name)}${r.error
        ? `<div class="err">${esc(r.error).slice(0, 160)}</div>` : ''}</td></tr>`).join('')}</table>`;
  });
}

/** Пошук адреси (геокодер ГІС Києва) з перельотом до будинку. */
function initSearch() {
  const input = document.getElementById('search') as HTMLInputElement;
  const list = document.getElementById('search-results') as HTMLUListElement;
  let timer = 0, seq = 0, items: Address[] = [], active = -1;
  const close = () => { list.hidden = true; active = -1; };
  const go = (a: Address) => {
    input.value = a.label; close();
    window.dispatchEvent(new CustomEvent('kdt:fly', { detail: [a.lon, a.lat] }));
  };
  const render = () => {
    list.innerHTML = items.length
      ? items.map((a, i) => `<li data-i="${i}" class="${i === active ? 'active' : ''}">${esc(a.label)}<div class="d">${esc(a.district ?? '')}</div></li>`).join('')
      : '<li class="d">Нічого не знайдено. Приклад: «Хрещатик 22»</li>';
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

export function renderStatusChips() {
  const w = state.results.get('weather');
  const el = document.getElementById('weather')!;
  if (w?.data?.current) {
    const c = w.data.current;
    el.innerHTML = `${Math.round(c.temperature_2m)}°C · вітер ${Math.round(c.wind_speed_10m)} км/год ${modeBadge(w.mode_used, w.synthetic)}`;
  }
  const a = state.results.get('air_alert');
  const ael = document.getElementById('air-alert')!;
  if (a?.data) {
    ael.className = `chip ${a.data.active ? 'alert' : 'calm'}`;
    ael.innerHTML = `${a.data.active ? 'Повітряна тривога' : a.data.partial ? 'Тривога в частині області' : 'Тривоги немає'} ${modeBadge(a.mode_used, a.synthetic)}`;
  }
}
