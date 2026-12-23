// Розмітка гри: завдання, інструменти, картка будівлі, смуга показників над картою, підказка біля курсора, звіт.
import { esc } from '../state';
import { folk, capacityOf, dateOf, money, priceOf, titleOf, type Game } from './core';
import { svg } from './icons';
import { districts, game, isLine, isPlot, lensNow, LENSES, services, ui, type Draft } from './mode';
import { MAX_DENSITY, MISSIONS, TOOLS, toolOf, type Tool } from './rules';
import { LAYOUTS } from './shapes';

const n = (v: number, d = 0) => v.toLocaleString('uk-UA', { maximumFractionDigits: d, minimumFractionDigits: 0 });
const pc = (v: number) => `${n(v * 100, 1)} %`;
const plus = (v: number, d = 0) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${n(Math.abs(v), d)}`;
const btn = (act: string, text: string, cls = '', v: string | number = '', extra = '') => `<button data-act="${act}" data-v="${v}" class="${cls}" ${extra}>${text}</button>`;
const priceTag = (t: Tool) => (t.group === 'edit' ? '' : t.id === 'park' ? `${n(t.cost)} млн/га` : t.id === 'path' ? `${n(t.cost)} млн/км` : t.cost ? money(t.cost).replace(' грн', '') : 'забудовник');
const GROUPS: [string, Tool['group'][]][] = [['Змінити наявне', ['edit']], ['Житло', ['home']], ['Послуги', ['service']], ['Простір і рух', ['land']]];

export function panel(): string {
  if (ui.screen === 'loading') return `<h1>Збудуй Київ</h1><p>Завантажую місто: 211 тис. будівель, 13 послуг і пішохідну мережу, близько 5 МБ.</p><div class="g-load"><i style="width:${(ui.loaded / 18) * 100}%"></i></div>`;
  if (ui.screen === 'failed') return '<h1>Збудуй Київ</h1><p class="err">Не вдалося завантажити дані міста. Перевірте з’єднання й відкрийте вкладку ще раз.</p>';
  if (ui.screen === 'missions' || !game) return missions();
  return play(game);
}

function missions() {
  return `<h1>Збудуй Київ</h1>
    <p class="sub">Гра-симуляція на карті справжнього міста. Зносьте, будуйте, прокладайте стежки: платформа одразу перерахує, кому стало ближче до садка, парку чи метро.</p>
    ${ui.saved ? `<div class="g-saved"><b>${esc(MISSIONS.find((m) => m.id === ui.saved!.mission)?.title ?? '')}</b><small>${ui.saved.mission === 'free' ? '' : `${dateOf(ui.saved.month)}, `}рішень: ${ui.saved.projects.length}</small>${btn('resume', 'Продовжити', 'primary')}</div>` : ''}
    <div class="g-missions">${MISSIONS.map((m) => `<button data-act="start" data-v="${m.id}"><b>${m.title}</b><small>${m.district ? `${m.district} район · ${money(m.money)} · ${m.months! / 12} р.` : 'будь-де в місті · без бюджету й строків'}</small><span>${m.text}</span></button>`).join('')}</div>
    ${about()}`;
}
const about = () => `<details><summary>Як це рахується</summary>
  <p>Відстані — пішки вулицями, дворами й вашими стежками, з тими самими нормами ДБН, що в паспорті будинку. Мешканці — оцінка за площею житла.</p>
  <p>Якість життя: послуги в нормі 70 %, зелень у радіусі 300 м 12 %, місця в садках і школах 10 %, щільність 8 %.</p>
  <p>Ціни без посилання на джерело — припущення гри. Затори, розклад транспорту, мережі й ґрунти не враховано. Для рішень потрібен проєкт, а не гра.</p>
  <p><a href="https://github.com/Kirashchuk/kyiv-digital-twin/blob/main/docs/SIMULATION.md" target="_blank" rel="noopener">Модель, числа й джерела</a></p></details>`;

function play(g: Game) {
  const m = g.mission, card = cardHtml(g);
  return `<div class="g-head"><h1>${ui.shared ? 'План, яким поділилися' : m.title}</h1>${btn('menu', 'Завдання', 'link')}</div>
    ${card || `${ui.shared ? '<p class="sub">Це місто з рішеннями іншої людини. Змінюйте його далі: оригінал не постраждає.</p>' : `<p class="sub">${m.text}</p>`}
    ${g.projects.length || !m.hint ? '' : `<p class="hint">${m.hint}</p>`}
    ${goals(g)}`}
    ${m.district ? '' : `<label class="inline">Показники для <select data-set="district"><option value="0">усього Києва</option>${districts().map((d, i) => `<option value="${i + 1}" ${g.district === i + 1 ? 'selected' : ''}>${d} район</option>`).join('')}</select></label>`}
    ${g.projects.length ? `<div class="row g-acts">${btn('report', 'Підсумок')}${btn('undo', 'Скасувати останнє')}${btn('share', 'Поділитися')}</div>` : ''}
    ${GROUPS.map(([title, gr]) => `<h3>${title}</h3><div class="g-tools">${TOOLS.filter((t) => gr.includes(t.group)).map((t) => btn('tool', `${svg(t.id)}<span>${t.title}</span><small>${priceTag(t)}</small>`, ui.tool?.id === t.id ? 'on' : '', t.id, `aria-pressed="${ui.tool?.id === t.id}"`)).join('')}</div>${ui.tool && gr.includes(ui.tool.group) ? toolInfo(ui.tool) : ''}`).join('')}
    <h3>Що показує карта</h3><div class="pills">${LENSES.map(([id, t]) => btn('lens', t, lensNow() === id ? 'on' : '', id)).join('')}</div>
    <label class="inline">Послуга <select data-set="lens"><option value="">не вибрано</option>${services().map((s) => `<option value="svc:${s.id}" ${lensNow() === `svc:${s.id}` ? 'selected' : ''}>${s.title}</option>`).join('')}</select></label>
    ${numbers(g)}
    ${g.projects.length ? `<details open><summary>Ваші рішення: ${g.projects.length}</summary><ul class="g-list">${[...g.projects].reverse().slice(0, 40).map((p) => `<li>${btn('fly', `<b>${titleOf(p.spec)}</b><small>${p.done ? (p.into ? `у нормі ще ${n(p.into)} мешк.` : 'готово') : `до готовності ${p.ready - g.month} міс.`} · ${p.cost ? money(p.cost) : 'без витрат міста'}</small>`, '', p.id)}${btn('remove', '×', 'x', p.id, `aria-label="${g.refundable(p) ? 'Скасувати рішення' : 'Прибрати'}"`)}</li>`).join('')}</ul></details>` : ''}
    ${about()}`;
}

function toolInfo(t: Tool) {
  const quarter = t.id === 'quarter', L = LAYOUTS.find((l) => l.id === ui.layout)!, range = quarter ? [L.floors[0], L.floors[2]] : t.floorsRange;
  const floors = quarter ? Math.min(L.floors[2], Math.max(L.floors[0], ui.floors.quarter ?? L.floors[1])) : ui.floors[t.id] ?? t.floors;
  return `<div class="g-info"><p>${t.note}</p>
    ${quarter ? `<div class="pills">${LAYOUTS.map((l) => btn('layout', l.title, ui.layout === l.id ? 'on' : '', l.id)).join('')}</div>` : ''}
    ${range ? `<label class="range">Поверхів: <b id="g-floors">${floors}</b><input type="range" data-set="floors" min="${range[0]}" max="${range[1]}" value="${floors}"/></label>` : ''}
    ${t.svc && t.svc !== 'stop' ? btn('hint', 'Де найпотрібніше?', 'link') : ''}
    ${t.group === 'edit' ? '' : `<small>${t.months ? `Строк: ${t.months} міс.` : ''} ${t.src ? `Ціна: ${t.src}.` : t.cost ? 'Ціна — припущення гри.' : ''}</small>`}</div>`;
}

function goals(g: Game) {
  if (!g.mission.goals.length || ui.shared) return '';
  const left = g.mission.months! - g.month;
  return `<div class="g-goals">${g.goals().map((q) => `<div class="${q.ok ? 'ok' : ''}"><span>${q.text}</span><b>${q.now}</b><i style="--k:${q.share}"></i></div>`).join('')}
    <small>${g.won !== null ? `Виконано: ${dateOf(g.won)}` : left > 0 ? `Лишилося ${left} міс.` : 'Час вийшов, але грати можна далі'}</small></div>`;
}

/** Показники території: було й стало. */
function numbers(g: Game) {
  const { start: a, now: b } = g, rows = services().map((s) => ({ t: s.title, d: b.within[s.id] - a.within[s.id], v: b.within[s.id] })).sort((p, q) => Math.abs(q.d) - Math.abs(p.d));
  const row = (t: string, v: string, d: number, dd = 1, good = true) => `<tr><th>${t}</th><td>${v}</td><td class="${Math.abs(d) < 0.05 ? 'muted' : (d > 0) === good ? 'up' : 'down'}">${Math.abs(d) < 0.05 ? '—' : plus(d, dd)}</td></tr>`;
  const short = (k: 'kindergarten' | 'school') => b.places[k].have - b.places[k].need;
  return `<details><summary>Показники: ${g.district ? `${districts()[g.district - 1]} район` : 'Київ'}</summary><table class="g-num">
    ${row('Послуг у нормі, з 13', n(b.needs, 2), b.needs - a.needs, 2)}${row('Зелень у радіусі 300 м', `${n(b.green, 1)} %`, b.green - a.green)}${row('Щільність, осіб/га', n(b.density), b.density - a.density, 1, false)}
    ${row('Місць у садках: запас', n(short('kindergarten')), short('kindergarten'), 0)}${row('Місць у школах: запас', n(short('school')), short('school'), 0)}
    ${rows.map((r) => row(r.t, pc(r.v), r.d * 100)).join('')}</table><p class="hint">Частка мешканців, які мають послугу в межах норми пішки, і зміна від початку, в. п. Для запасу місць стартом вважаємо повну забезпеченість за нормою.</p></details>`;
}

function cardHtml(g: Game): string {
  const c = ui.card;
  if (!c) return '';
  if (c.kind === 'project') {
    const p = g.projects.find((q) => q.id === c.id);
    if (!p) return '';
    const s = p.spec, homes = p.homes.reduce((a, h) => a + h.now, 0), cap = s.k === 'home' ? s.blocks.reduce((a, b) => a + capacityOf(b), 0) : p.homes.reduce((a, h) => a + h.cap, 0);
    return `<div class="g-card"><div class="g-head"><h2>${titleOf(s)}</h2>${btn('close', '×', 'x', '', 'aria-label="Закрити"')}</div>
      <p>${p.done ? 'Збудовано.' : `Будується, готово ${dateOf(p.ready)}.`} ${p.cost ? `Коштує місту ${money(p.cost)}.` : 'Місто не витрачає грошей.'}${cap ? ` Живе ${n(homes)} з ${n(cap)}.` : ''}${p.into ? ` Послуга тепер у нормі ще для ${folk(p.into, ['мешканця', 'мешканців', 'мешканців'])}.` : ''}</p>
      ${btn('remove', g.refundable(p) ? 'Скасувати й повернути гроші' : 'Прибрати', '', p.id)}</div>`;
  }
  const { old } = c, clear = priceOf({ k: 'clear', clears: [old] });
  return `<div class="g-card"><div class="g-head"><h2>${esc(c.address ?? c.title)}</h2>${btn('close', '×', 'x', '', 'aria-label="Закрити"')}</div>
    <p>${old.floors} пов., ${n(old.area)} м² у плані${old.people ? `, живе ≈ ${n(old.people)}. Послуг у нормі ${c.met} з 13, якість життя ${n(c.quality)}` : ', нежитлова'}.${old.serves.length ? ` Тут: ${[...new Set(old.serves.map(([s]) => services().find((q) => q.id === s)!.title.toLowerCase()))].join(', ')}.` : ''}</p>
    ${c.lacks.length ? `<p class="small muted">Задалеко: ${c.lacks.join(', ').toLowerCase()}</p>` : ''}
    ${c.protected ? '<p class="hint">Історичну чи культову будівлю гра не чіпає.</p>' : `
    ${old.floors < 25 && old.people ? `<label class="range">Надбудувати до <b id="g-raise">${c.floors}</b> пов., ще ≈ <b id="g-raise-n">${n(((c.floors - old.floors) * old.area) / 40)}</b> мешк.<input type="range" data-set="raise" min="${old.floors + 1}" max="${old.floors + 6}" value="${c.floors}"/></label>` : ''}
    <div class="row">${old.floors < 25 && old.people ? btn('raise', 'Надбудувати') : ''}${btn('demolish', `Знести за ${money(clear.cost)}`)}</div>
    ${c.converts.length ? `<h3>Зробити тут</h3><ul class="g-conv">${c.converts.map((q) => `<li>${btn('convert', `${svg(q.tool.id)}<span>${q.tool.title}</span><small>${money(q.cost)}${q.into ? `, у нормі ще ${n(q.into)}` : ', нікому не ближче'}</small>`, '', q.tool.id)}</li>`).join('')}</ul>` : ''}`}</div>`;
}

// ------------------------------------------------------------------ над картою
const PLAY = '<svg viewBox="0 0 24 24"><path d="M7 5l12 7-12 7z" fill="currentColor"/></svg>', PAUSE = '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14" stroke-width="4"/></svg>';
export function hud(): string {
  const g = game!, q = g.now.quality - g.start.quality, dp = g.now.people - g.start.people, busy = g.projects.filter((p) => !p.done).length;
  const goal = g.mission.goals.length && !ui.shared ? g.goals() : [], done = goal.length ? Math.min(...goal.map((x) => x.share)) : 0;   // найслабша з цілей
  return `${g.instant ? '' : `<div class="g-time">${btn('speed', ui.speed ? PAUSE : PLAY, 'g-play', ui.speed ? 0 : 1, `aria-label="${ui.speed ? 'Пауза' : 'Пустити час'}"`)}${[1, 3].map((s) => btn('speed', `×${s}`, ui.speed === s ? 'on' : '', s)).join('')}<b>${dateOf(g.month)}</b></div>
    <div title="Гроші, якими розпоряджаєтеся, і щомісячні надходження"><small>Бюджет</small><b>${money(g.money)}</b><em>+${n(g.income(), 1)}/міс</em></div>`}
    <div title="Мешканці території"><small>Мешканці</small><b>${n(g.now.people)}</b><em class="${dp > 0 ? 'up' : dp < 0 ? 'down' : ''}">${Math.round(dp) ? plus(dp) : 'без змін'}</em></div>
    <div title="Послуги поруч, зелень, місця в садках і школах, щільність"><small>Якість життя</small><b>${n(g.now.quality, 1)}</b><em class="${q > 0.005 ? 'up' : q < -0.005 ? 'down' : ''}">${Math.abs(q) > 0.005 ? plus(q, 2) : 'без змін'}</em></div>
    ${g.instant ? `<div><small>Вартість</small><b>${money(g.projects.reduce((a, p) => a + p.cost, 0))}</b><em>рішень: ${g.projects.length}</em></div>` : `<div title="Росте, коли людям стає ближче до послуг; падає від знесення й ущільнення"><small>Довіра</small><b>${n(g.trust)}</b><em>${busy ? `будується: ${busy}` : 'зі 100'}</em></div>`}
    ${goal.length ? `<div class="g-goal" title="${esc(goal.map((x) => `${x.text}: ${x.now}`).join('\n'))}"><small>Завдання</small><b>${n(done * 100)} %</b><i style="--k:${done}"></i></div>` : ''}`;
}

const cost = (d: Draft) => (d.spec ? priceOf(d.spec) : { cost: 0, months: 0, moved: 0 });
function facts(d: Draft): string[] {
  const p = cost(d), out: string[] = [];
  if (d.spec) out.push(p.cost ? `${money(p.cost)}${game!.instant || !p.months ? '' : `, ${p.months} міс.`}` : `Без витрат міста${game!.instant || !p.months ? '' : `, ${p.months} міс.`}`);
  if (d.into) out.push(`Увійдуть у норму: ${folk(d.into)}`); else if (d.spec?.k === 'service' && toolOf(d.spec.tool).svc) out.push('Тут послуга вже в нормі або нікого поруч');
  if (d.people) out.push(`Нових мешканців: ≈ ${n(d.people)}`);
  if (d.density) out.push(`Щільність довкола: ${n(d.density[0])} → ${n(d.density[1])} осіб/га${d.density[1] > MAX_DENSITY ? ', понад норму' : ''}`);
  if (d.spec && 'clears' in d.spec && d.spec.clears.length) out.push(`Знести будівель: ${d.spec.clears.length}${p.moved ? `, переселити ${folk(p.moved, ['людину', 'людини', 'людей'])}` : ''}`);
  if (d.spec && 'green' in d.spec && d.spec.k !== 'park' && d.spec.green > 500) out.push(`Зникне зелені: ${n(d.spec.green / 1e4, 2)} га`);
  if (d.note) out.push(d.note);
  return out;
}
export const tip = (d: Draft) => `${d.issue ? `<b class="bad">${d.issue}</b>` : ''}${facts(d).map((t, i) => (i ? `<span>${t}</span>` : `<b>${t}</b>`)).join('')}`;

export function strip(): string {
  const t = ui.tool, d = ui.draft, locked = d?.locked, k = ui.points.length, tap = 'Торкніться';
  const what = locked ? (d!.issue ? `<b class="bad">${d!.issue}</b>` : '') + facts(d!).map((x) => `<span>${x}</span>`).join('')
    : !t || t.id === 'inspect' ? `${tap} будівлі, щоб дізнатися про неї` : t.id === 'demolish' ? `${tap} будівлі, яку знести` : isPlot(t) ? (k < 3 ? `Обведіть ділянку: ставте кути${k ? `, уже ${k}` : ''}` : `${tap} першого кута або «Готово»`)
      : isLine(t) ? (k < 2 ? 'Ставте точки вздовж майбутньої стежки' : ui.touch ? 'Ще точка або «Готово»' : 'Двічі клацніть у кінці або «Готово»') : ui.touch ? 'Торкніться місця на карті' : 'Клацніть, щоб збудувати. R — повернути, Esc — скасувати';
  return `<div class="g-what">${svg(t?.id ?? 'inspect')}<div><b>${t?.title ?? 'Оглянути'}</b><p>${what}</p></div></div><div class="g-btns">
    ${locked ? btn('ok', d!.spec?.k === 'clear' ? 'Знести' : 'Збудувати', 'primary', '', d!.issue ? 'disabled' : '') : k >= (t && isLine(t) ? 2 : 3) ? btn('ok', 'Готово', 'primary') : ''}
    ${t && !isPlot(t) && !isLine(t) && t.size ? btn('rotate', 'Повернути') : ''}${t || d ? btn('cancel', locked || k ? 'Скасувати' : 'Закрити') : ''}${btn('panel', 'Інструменти', 'g-only-phone')}</div>`;
}

export function report(g: Game, place: string, win: boolean): string {
  const s = g.stars(), spent = g.projects.reduce((a, p) => a + p.cost, 0), a = g.start, b = g.now, h = g.history;
  const best = services().map((q) => ({ t: q.title, v: b.within[q.id], d: (b.within[q.id] - a.within[q.id]) * b.people })).filter((q) => Math.abs(q.d) > 20).sort((p, q) => q.d - p.d);
  const lo = Math.min(...h.map((q) => q.quality)), top = Math.max(...h.map((q) => q.quality)), hi = Math.max(top, lo + 0.5), path = h.map((q, i) => `${i ? 'L' : 'M'}${((i / Math.max(1, h.length - 1)) * 300).toFixed(1)} ${(64 - ((q.quality - lo) / (hi - lo)) * 56).toFixed(1)}`).join('');
  return `<div class="g-head"><h1>${win ? `Завдання виконано: ${g.mission.title}` : `Підсумок: ${place}`}</h1>${btn('shut', '×', 'x', '', 'aria-label="Закрити"')}</div>
    ${s ? `<p class="g-stars" aria-label="Зірок: ${s} з 3">${'★'.repeat(s)}<span>${'★'.repeat(3 - s)}</span></p><p class="hint">Перша — за виконання, друга — за довіру громади від 60, третя — за чверть строку в запасі.</p>` : ''}
    <div class="g-sum"><div><small>Якість життя</small><b>${n(a.quality, 1)} → ${n(b.quality, 1)}</b></div><div><small>Мешканці</small><b>${n(a.people)} → ${n(b.people)}</b></div><div><small>${g.instant ? 'Коштувало б' : 'Витрачено'}</small><b>${money(spent)}</b></div></div>
    ${!g.instant && h.length > 3 && top - lo > 0.05 ? `<svg class="g-chart" viewBox="0 0 300 70" preserveAspectRatio="none" role="img" aria-label="Якість життя за час гри"><path d="${path}"/></svg><p class="hint">Якість життя, ${dateOf(h[0].month)} — ${dateOf(g.month)}: від ${n(lo, 1)} до ${n(top, 1)}</p>` : ''}
    ${best.length ? `<table class="g-num">${best.slice(0, 8).map((q) => `<tr><th>${q.t}</th><td>${pc(q.v)}</td><td class="${q.d > 0 ? 'up' : 'down'}">${plus(q.d)} мешк. у нормі</td></tr>`).join('')}</table>` : '<p>Відстані до послуг поки не змінилися.</p>'}
    <div class="row">${g.projects.length ? `${btn('propose', 'Подати як пропозицію', 'primary')}${btn('share', 'Скопіювати посилання')}${btn('file', 'Файл GeoJSON')}` : ''}${btn('shut', 'Грати далі')}${g.mission.goals.length ? btn('restart', 'Спочатку', 'link') : ''}</div>`;
}
