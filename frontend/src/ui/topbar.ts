// Верхня панель: погода, стан тривоги, сонце/тіні, рельєф, стан джерел.
import { api } from '../api';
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

  const sh = document.getElementById('btn-shadows')!;
  sh.addEventListener('click', () => { state.shadows = !state.shadows; sh.classList.toggle('on', state.shadows); emit(); });

  const terr = document.getElementById('btn-terrain')!;
  terr.addEventListener('click', () => { state.terrain = !state.terrain; terr.classList.toggle('on', state.terrain); emit(); });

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
    ael.innerHTML = `${a.data.active ? 'Повітряна тривога' : 'Тривоги немає'} ${modeBadge(a.mode_used, a.synthetic)}`;
  }
}
