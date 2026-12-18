// Участь мешканців: вхід (заглушка під «Київ Цифровий»), пропозиції на карті, голосування,
// публічний журнал рішень міста з обов'язковим обґрунтуванням.
import { api, auth, STATIC } from '../api';
import { state, emit, esc, toast } from '../state';

const CATEGORIES = ['безпека та укриття', 'транспорт', 'благоустрій і зелені зони', 'ЖКГ та енергетика', 'освіта і соцсфера', 'доступність (МГН)', 'інше'];

export async function initAuth(reload: () => Promise<void>) {
  if (auth.token) {
    try { state.user = await api.me(); } catch { auth.token = null; }
  }
  renderAuthBox(reload);
}

function renderAuthBox(reload: () => Promise<void>) {
  const box = document.getElementById('auth-box')!;
  if (state.user) {
    box.innerHTML = `<span class="chip">${esc(state.user.alias)} · ${state.user.role === 'official' ? 'посадовець' : 'мешканець'}</span>
      <button id="btn-logout" class="ghost">Вийти</button>`;
    document.getElementById('btn-logout')!.onclick = () => { auth.token = null; state.user = null; renderAuthBox(reload); renderProposals(reload); };
  } else {
    box.innerHTML = '<button id="btn-login" class="primary">Увійти</button>';
    document.getElementById('btn-login')!.onclick = () => openLogin(reload);
  }
}

async function openLogin(reload: () => Promise<void>) {
  const providers = await api.providers();
  const dlg = document.createElement('dialog');
  dlg.className = 'login';
  dlg.innerHTML = `<h2>Вхід</h2>${providers.map((p) => p.id === 'kyiv_digital'
    ? `<button class="kd" ${p.available ? '' : 'disabled'}>Увійти через «Київ Цифровий»</button>${p.available ? '' : `<p class="hint small">${esc(p.note)}</p>`}`
    : `<hr/><p class="hint small">Тестовий вхід (заглушка). Платформа зберігає лише псевдонім і знеособлений ідентифікатор.${STATIC ? ' У демо-версії все зберігається тільки у вашому браузері.' : ''}</p>
       <label>Псевдонім <input id="lg-alias" maxlength="40" placeholder="напр. Оболонь_мешканка"/></label>
       <label>Роль <select id="lg-role"><option value="resident">мешканець</option><option value="official">посадовець (для демо розгляду)</option></select></label>
       <button id="lg-go" class="primary">Увійти</button>`).join('')}
    <form method="dialog"><button class="ghost">Скасувати</button></form>`;
  document.body.appendChild(dlg);
  dlg.showModal();
  dlg.addEventListener('close', () => dlg.remove());
  dlg.querySelector<HTMLButtonElement>('.kd')?.addEventListener('click', () => toast('Перенаправлення на «Київ Цифровий» запрацює після налаштування OIDC'));
  dlg.querySelector<HTMLButtonElement>('#lg-go')!.onclick = async () => {
    const alias = (dlg.querySelector('#lg-alias') as HTMLInputElement).value.trim();
    if (alias.length < 2) { toast('Вкажіть псевдонім'); return; }
    let r;
    try { r = await api.devLogin(alias, (dlg.querySelector('#lg-role') as HTMLSelectElement).value); } catch (e: any) { toast(e.message); return; }
    auth.token = r.token; state.user = r.user;
    dlg.close(); renderAuthBox(reload); renderProposals(reload);
  };
}

export function initParticipation(reload: () => Promise<void>) {
  window.addEventListener('kdt:propose', (e: any) => openProposalForm(e.detail, reload));
  renderProposals(reload);
}

function scenarioContext() {
  return {
    enabled_layers: [...state.enabled],
    flood_level_m: state.floodLevel,
    shelter_coverage: state.coverage ? { threshold_m: state.coverage.threshold_m, uncovered_share: state.coverage.uncovered_share } : null,
    sun_minutes: state.sunMinutes,
  };
}

function openProposalForm(ctx: { lon: number; lat: number; about?: string; layer?: string }, reload: () => Promise<void>) {
  if (!state.user) { toast('Щоб подати пропозицію, увійдіть'); return; }
  document.querySelector<HTMLButtonElement>('[data-tab=participation]')!.click();
  const host = document.getElementById('proposal-form')!;
  host.innerHTML = `<div class="card"><h3>Нова пропозиція</h3>
    <p class="hint small">Точка: ${ctx.lon.toFixed(5)}, ${ctx.lat.toFixed(5)}${ctx.about ? ` · ${esc(ctx.about)}` : ''}</p>
    <label>Назва <input id="pf-title" maxlength="160"/></label>
    <label>Категорія <select id="pf-cat">${CATEGORIES.map((c) => `<option>${c}</option>`).join('')}</select></label>
    <label>Опис і обґрунтування <textarea id="pf-body" rows="5" maxlength="4000"></textarea></label>
    <label><input id="pf-scn" type="checkbox" checked/> додати поточний сценарій карти (увімкнені шари, рівень води, аналіз укриттів)</label>
    <button id="pf-send" class="primary">Подати</button> <button id="pf-cancel" class="ghost">Скасувати</button></div>`;
  document.getElementById('pf-cancel')!.onclick = () => { host.innerHTML = ''; };
  document.getElementById('pf-send')!.onclick = async () => {
    try {
      await api.createProposal({
        title: (document.getElementById('pf-title') as HTMLInputElement).value,
        body: (document.getElementById('pf-body') as HTMLTextAreaElement).value,
        category: (document.getElementById('pf-cat') as HTMLSelectElement).value,
        lon: ctx.lon, lat: ctx.lat,
        scenario: (document.getElementById('pf-scn') as HTMLInputElement).checked ? { ...scenarioContext(), about: ctx.about ?? null } : null,
        layers: [...state.enabled],
      });
      host.innerHTML = '';
      toast('Пропозицію подано. Статус розгляду видно всім.');
      await reload();
    } catch (e: any) { toast(e.message); }
  };
}

export function renderProposals(reload: () => Promise<void>) {
  const tab = document.getElementById('tab-participation')!;
  const res = state.results.get('proposals');
  const feats: any[] = res?.data?.features ?? [];
  const isOfficial = state.user?.role === 'official';
  tab.innerHTML = `
    <div class="card"><p class="small">Мешканці бачать ті самі дані, що й місто, пропонують зміни прямо на карті та простежують, як місто їх розглянуло. Кожне рішення містить обґрунтування.</p>
      <button id="btn-new-prop" class="primary">+ Пропозиція на карті</button></div>
    <div id="proposal-form"></div>
    <h3>Пропозиції (${feats.length})</h3>
    ${feats.sort((a, b) => b.properties.votes - a.properties.votes).map((f) => {
      const p = f.properties;
      return `<div class="prop" data-id="${p.id}"><div class="prop-head"><b>${esc(p.title)}</b><span class="st st-${esc(p.status).replace(/\s/g, '_')}">${esc(p.status)}</span></div>
        <div class="small muted">${esc(p.category)} · ${esc(p.author_alias ?? 'анонімно')} · ${new Date(p.created_at).toLocaleDateString('uk-UA')}</div>
        <p class="small">${esc(p.body)}</p>
        <details><summary class="small">Журнал розгляду (${p.history.length})</summary><ol class="small">${p.history.map((h: any) =>
          `<li>${new Date(h.at).toLocaleString('uk-UA')} — <b>${esc(h.status)}</b> (${esc(h.actor)})${h.justification ? `: ${esc(h.justification)}` : ''}</li>`).join('')}</ol></details>
        <button class="ghost vote">▲ ${p.votes}</button> <button class="ghost fly">На карті</button>
        ${isOfficial ? `<div class="decide"><select>${['на розгляді', 'враховано', 'частково враховано', 'відхилено'].map((s) => `<option>${s}</option>`).join('')}</select>
          <input class="actor" placeholder="підрозділ (напр. ДЖКІ)"/><textarea rows="2" placeholder="обґрунтування рішення (обов'язково)"></textarea><button class="primary dec">Зафіксувати рішення</button></div>` : ''}
      </div>`;
    }).join('') || '<p class="hint">Пропозицій ще немає.</p>'}`;

  document.getElementById('btn-new-prop')!.onclick = () => {
    if (!state.user) { toast('Щоб подати пропозицію, увійдіть'); return; }
    toast('Клацніть на карті, де стосується пропозиція');
    state.pickMode = (lon, lat) => openProposalForm({ lon, lat }, reload);
  };
  tab.querySelectorAll<HTMLElement>('.prop').forEach((el) => {
    const id = +el.dataset.id!;
    const f = feats.find((x) => x.properties.id === id);
    el.querySelector<HTMLButtonElement>('.vote')!.onclick = async () => {
      if (!state.user) { toast('Щоб голосувати, увійдіть'); return; }
      await api.vote(id); await reload();
    };
    el.querySelector<HTMLButtonElement>('.fly')!.onclick = () => window.dispatchEvent(new CustomEvent('kdt:fly', { detail: f.geometry.coordinates }));
    el.querySelector<HTMLButtonElement>('.dec')?.addEventListener('click', async () => {
      try {
        await api.decide(id, {
          status: el.querySelector<HTMLSelectElement>('.decide select')!.value,
          actor: el.querySelector<HTMLInputElement>('.decide .actor')!.value,
          justification: el.querySelector<HTMLTextAreaElement>('.decide textarea')!.value,
        });
        await reload();
      } catch (e: any) { toast(e.message); }
    });
  });
  emit();
}
