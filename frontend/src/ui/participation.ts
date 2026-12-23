// «Участь»: пропозиція з готовим обґрунтуванням із планувальника чи паспорта будинку → офіційний канал міста
// або карта двійника; голоси і відкритий журнал рішень з обов'язковим поясненням.
import { api, auth, STATIC } from '../api';
import { state, emit, esc, toast } from '../state';
import { finishLogin, isSandbox, openLogin as login } from './login';
import { openTab } from './tabs';

const CATEGORIES = ['благоустрій і зелені зони', 'транспорт', 'освіта і соцсфера', 'ЖКГ та енергетика', 'доступність (МГН)', 'безпека та укриття', 'інше'];
const DRAFT_KEY = 'kdt.draft';             // чернетка на час входу через місто: браузер іде зі сторінки й повертається
let draft: Draft | null = null;
interface Draft { lon: number; lat: number; about?: string; layer?: string; title?: string; body?: string; category?: string; link?: string }

export async function initAuth(reload: () => Promise<void>) {
  const back = await finishLogin();
  if (back) {
    try { draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null'); } catch { draft = null; }
    openTab('part');
  }
  sessionStorage.removeItem(DRAFT_KEY);
  if (auth.token && !state.user) {
    try { state.user = await api.me(); } catch { auth.token = null; }
  }
  renderAuthBox(reload);
}

function renderAuthBox(reload: () => Promise<void>) {
  const box = document.getElementById('auth-box');
  if (!box) return;
  if (state.user) {
    box.innerHTML = `<span>${esc(state.user.alias)}${state.user.role === 'official' ? ', посадовець' : ''}${badge(state.user.provider)}</span> <button id="btn-logout" class="link">Вийти</button>`;
    document.getElementById('btn-logout')!.onclick = () => { auth.token = null; state.user = null; renderProposals(reload); };
  } else {
    box.innerHTML = '<button id="btn-login" class="ghost">Увійти, щоб голосувати й подавати</button>';
    document.getElementById('btn-login')!.onclick = () => void openLogin(reload);
  }
}

async function openLogin(reload: () => Promise<void>): Promise<boolean> {
  const ok = await login(() => { if (draft) sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); });
  if (ok) renderProposals(reload);
  return ok;
}

/** Чим підтверджено людину: містом, навчальним сервером або нічим. */
const badge = (provider?: string | null) => (provider === 'kyiv_digital' ? ' <span class="proof">підтверджено містом</span>' : isSandbox(provider) ? ' <span class="proof test">пілотний вхід</span>' : '');

export function initParticipation(reload: () => Promise<void>) {
  window.addEventListener('kdt:propose', (e: any) => openProposalForm(e.detail, reload));
  renderProposals(reload);
}

const scenarioContext = () => ({
  enabled_layers: [...state.enabled], flood_level_m: state.floodLevel, sun_minutes: state.sunMinutes, analysis: state.paint?.key ?? null,
});

function openProposalForm(ctx: Draft, reload: () => Promise<void>) {
  draft = ctx;
  openTab('part');
  renderProposals(reload);
  document.getElementById('pf-title')?.focus();
}

function formHtml(d: Draft) {
  return `<section class="form"><h2>Нова пропозиція</h2>
    <p class="hint">${d.about ? `${esc(d.about)}. ` : ''}Точка: ${d.lat.toFixed(5)}, ${d.lon.toFixed(5)}</p>
    <label>Назва <input id="pf-title" maxlength="160" value="${esc(d.title ?? '')}"/></label>
    <label>Категорія <select id="pf-cat">${CATEGORIES.map((c) => `<option${c === d.category ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
    <label>Опис і обґрунтування <textarea id="pf-body" rows="9" maxlength="4000">${esc([d.body, d.link && `План на карті: ${d.link}`].filter(Boolean).join('\n'))}</textarea></label>
    <div class="row"><button id="pf-copy" class="primary">Скопіювати текст</button><button id="pf-send" class="ghost">Зберегти на карті</button><button id="pf-cancel" class="link">Скасувати</button></div>
    <p class="hint">Щоб місто розглянуло пропозицію офіційно, вставте текст у <a href="https://petition.kyivcity.gov.ua/" target="_blank" rel="noopener">електронну петицію</a>
      або звернення до <a href="https://1551.gov.ua/" target="_blank" rel="noopener">контактного центру 1551</a>.${STATIC ? ' «Зберегти на карті» лишає запис тільки у вашому браузері.' : ''}</p></section>`;
}

function bindForm(d: Draft, reload: () => Promise<void>) {
  const val = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
  document.getElementById('pf-cancel')!.onclick = () => { draft = null; renderProposals(reload); };
  document.getElementById('pf-copy')!.onclick = async () => {
    try { await navigator.clipboard.writeText(`${val('pf-title')}\n\n${val('pf-body')}`.trim()); toast('Текст скопійовано'); } catch { toast('Браузер не дав скопіювати текст'); }
  };
  document.getElementById('pf-send')!.onclick = async () => {
    draft = { ...d, title: val('pf-title'), body: val('pf-body'), category: val('pf-cat'), link: undefined };   // вхід перемалює панель — текст не губиться
    const category = val('pf-cat');
    if (!state.user && !(await openLogin(reload))) return;
    try {
      await api.createProposal({ title: draft.title, body: draft.body, category, lon: d.lon, lat: d.lat,
        scenario: { ...scenarioContext(), about: d.about ?? null }, layers: [...state.enabled] });
      draft = null;
      toast('Пропозицію збережено. Вона вже на карті.');
      await reload();
    } catch (e: any) { toast(e.message); }
  };
}

export function renderProposals(reload: () => Promise<void>) {
  const tab = document.getElementById('tab-part')!;
  const feats: any[] = state.results.get('proposals')?.data?.features ?? [];
  const isOfficial = state.user?.role === 'official';
  tab.innerHTML = `<h1>Участь мешканців</h1>
    <p>Мешканці й місто дивляться на ті самі дані. Пропозиція має точку на карті та розрахунок, скільком людям вона допоможе, а рішення щодо неї має пояснення.</p>
    <div class="row"><button id="btn-new-prop" class="primary">Нова пропозиція</button><button id="btn-by-data" class="ghost">Почати з даних</button></div>
    <div id="auth-box"></div>
    <div id="proposal-form">${draft ? formHtml(draft) : ''}</div>
    <h2>Пропозиції на карті <span class="count">${feats.length}</span></h2>
    ${feats.sort((a, b) => b.properties.votes - a.properties.votes).map((f) => {
      const p = f.properties;
      return `<article class="prop" data-id="${p.id}"><div class="prop-head"><b>${esc(p.title)}</b><span class="st st-${esc(p.status).replace(/\s/g, '_')}">${esc(p.status)}</span></div>
        <p class="hint">${esc(p.category)}, ${esc(p.author_alias ?? 'анонімно')}${badge(p.author_provider)}, ${new Date(p.created_at).toLocaleDateString('uk-UA')}</p>
        <p class="pre">${esc(p.body)}</p>
        <details><summary>Журнал розгляду, ${p.history.length}</summary><ol>${p.history.map((h: any) =>
          `<li>${new Date(h.at).toLocaleString('uk-UA')}: <b>${esc(h.status)}</b> (${esc(h.actor)})${h.justification ? `. ${esc(h.justification)}` : ''}</li>`).join('')}</ol></details>
        <div class="row"><button class="ghost vote">Підтримати, ${p.votes}</button>${p.votes_verified ? `<span class="hint">з них підтверджено містом: ${p.votes_verified}</span>` : ''}<button class="ghost fly">На карті</button></div>
        ${isOfficial ? `<div class="decide"><label>Рішення <select>${['на розгляді', 'враховано', 'частково враховано', 'відхилено'].map((s) => `<option>${s}</option>`).join('')}</select></label>
          <label>Підрозділ <input class="actor" placeholder="ДЖКІ"/></label><label>Обґрунтування, обов'язкове <textarea rows="2"></textarea></label><button class="primary dec">Зафіксувати рішення</button></div>` : ''}
      </article>`;
    }).join('') || '<p class="hint">Пропозицій ще немає.</p>'}`;
  renderAuthBox(reload);
  if (draft) bindForm(draft, reload);

  document.getElementById('btn-new-prop')!.onclick = () => {
    toast('Клацніть на карті місце, якого стосується пропозиція');
    document.body.classList.add('placing');
    state.pickMode = (lon, lat) => { document.body.classList.remove('placing'); openProposalForm({ lon, lat }, reload); };
  };
  document.getElementById('btn-by-data')!.onclick = () => window.dispatchEvent(new CustomEvent('kdt:plan', { detail: {} }));
  tab.querySelectorAll<HTMLElement>('.prop').forEach((el) => {
    const id = +el.dataset.id!;
    const f = feats.find((x) => x.properties.id === id);
    el.querySelector<HTMLButtonElement>('.vote')!.onclick = async () => {
      if (!state.user && !(await openLogin(reload))) return;
      try { await api.vote(id); await reload(); } catch (e: any) { toast(e.message); }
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
