// «Стратегія»: профіль міста й 10 районів за шістьма напрямами (tools/build_profile.py → access/profile.json).
// Порівняння йде із середнім по місту: цілей міста тут поки немає. Описові показники (щільність, промземлі) не оцінюються.
import { districtNames, loadCity, loadHistory, loadProfile, plural, type City } from '../access';
import { BAND, hexRgb, paintDistricts, paintGreen, paintNeeds, paintService, paintTransit, paintTypes } from '../paint';
import { edge, notable, num, short, sides, toCsv, withUnit, type History, type Indicator, type Profile } from '../profile-core';
import { esc, state, toast } from '../state';
import { inkOn, ramp } from './charts';

const GOOD = hexRgb(BAND.best), BAD = hexRgb(BAND.worst);
const CITY = [[30.38, 50.37], [30.69, 50.53]];
const MONTHS = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
let p: Profile | null = null, city: City, past: History;
let k = 0;                                       // 0 — місто, далі номер району
let link: string | null = null;

const root = () => document.getElementById('tab-strategy')!;
const day = (iso: string) => iso.slice(0, 10).split('-').reverse().join('.');

/** Посилання на профіль: ?s=Оболонський, порожнє — усе місто. */
export function openProfileLink(name: string) { link = name; }

export async function openStrategy() {
  if (p && link == null) { if (!state.paint) start(); return; }
  if (!p) {
    root().innerHTML = '<p class="hint">Завантажую профіль…</p>';
    try { [p, city, past] = await Promise.all([loadProfile(), loadCity(), loadHistory()]); } catch (e: any) { root().innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  }
  if (link != null) { k = p.districts.indexOf(link) + 1; link = null; }
  render(); fit(); start();
}

/** Перший погляд на карту: загальна забезпеченість послугами. */
const start = () => show(p!.indicators.find((i) => i.id === 'many')!);

function fit() {
  const b = k ? city.districts[p!.districts[k - 1]].bounds : null;
  window.dispatchEvent(new CustomEvent('kdt:fit', { detail: b ? [[b[0], b[1]], [b[2], b[3]]] : CITY }));
}

function show(i: Indicator) {
  const [kind, arg] = (i.paint ?? '').split(':');
  if (kind === 'svc') void paintService(arg);
  else if (kind === 'transit') void paintTransit(arg === 'off');
  else if (kind === 'needs') void paintNeeds();
  else if (kind === 'types') void paintTypes();
  else if (kind === 'green') void paintGreen();
  else void paintDistricts(i, districtNames(city), p!.districts);
}

const pick = (n: number) => { k = n; render(); fit(); document.getElementById('panel-body')!.scrollTop = 0; };

function render() {
  const d = p!;
  root().innerHTML = `<h1>Стратегічний профіль</h1>
    <label class="inline">Територія<select id="s-dist"><option value="0">Усі райони</option>${d.districts.map((n, i) => `<option value="${i + 1}" ${i + 1 === k ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
    ${k ? one(d) : all(d)}
    <div class="row"><button id="s-csv" class="ghost">Таблиця CSV</button><button id="s-link" class="ghost">Скопіювати посилання</button></div>
    ${saved()}
    <p class="hint">Мешканці й будинки станом на ${day(d.dates.buildings)}, розклад транспорту на ${day(d.dates.transit)}. ${esc(d.population_note)} Мешканців розподілено за площею житла, тож усі частки є оцінкою.</p>`;
  (document.getElementById('s-dist') as HTMLSelectElement).onchange = (e) => pick(+(e.target as HTMLSelectElement).value);
  root().querySelectorAll<HTMLElement>('[data-ind]').forEach((b) => b.addEventListener('click', () => show(d.indicators.find((i) => i.id === b.dataset.ind)!)));
  root().querySelectorAll<HTMLElement>('[data-to]').forEach((b) => b.addEventListener('click', () => pick(+b.dataset.to!)));
  document.getElementById('s-csv')!.onclick = download;
  document.getElementById('s-link')!.onclick = async () => {
    const u = new URL(location.href);
    u.search = `?s=${k ? encodeURIComponent(d.districts[k - 1]) : ''}`; u.hash = '';
    try { await navigator.clipboard.writeText(u.href); toast('Посилання на профіль скопійовано'); } catch { toast(u.href, 8000); }
  };
}

function saved() {
  const m = past.months, first = m[0].date;
  return `<p class="hint">Показники зберігаються щомісяця: ${m.length} ${plural(m.length, 'запис', 'записи', 'записів')}, перший від ${+first.slice(8)} ${MONTHS[+first.slice(5, 7) - 1]} ${first.slice(0, 4)}.${p!.stale.length
    ? ` Без свіжих даних цього місяця: ${p!.stale.map((id) => esc(p!.indicators.find((i) => i.id === id)!.title.toLowerCase())).join(', ')}.` : ''}</p>`;
}

// ------------------------------------------------------------------ усі райони
function all(d: Profile) {
  const cell = (i: Indicator, n: number) => {
    const e = n ? edge(i, n) : 0, t = Math.min(1, Math.abs(e) / 2);
    const vals = i.values.slice(1), lo = Math.min(...vals), grey = n && !i.better ? (i.values[n] - lo) / (Math.max(...vals) - lo || 1) : 0;
    const bg = !n ? 'none' : i.better ? ramp(t, e > 0 ? GOOD : BAD) : ramp(grey * 0.5, [120, 118, 110]);
    const who = n ? d.districts[n - 1] : 'Київ';
    const tip = `${who}: ${i.title.toLowerCase()} ${withUnit(i, i.values[n])}${n ? `, у місті ${withUnit(i, i.values[0])}${i.better ? `. Місце ${i.rank[n - 1]} із ${d.districts.length}` : ''}` : ''}`;
    return `<td><button data-ind="${i.id}" data-k="${n}" style="background:${bg};color:${i.better && n ? inkOn(t) : 'var(--ink)'}" data-tip="${esc(tip)}">${short(i, i.values[n])}</button></td>`;
  };
  return `<p>Чим райони відрізняються від міста загалом. Клацніть назву району, щоб відкрити його профіль, або число, щоб побачити показник на карті.</p>
    <div class="scroll-x"><table class="matrix profile"><thead><tr><td></td><th scope="col"><span>Київ</span></th>${d.districts.map((n, i) => `<th scope="col"><button class="link" data-to="${i + 1}"><span>${esc(n)}</span></button></th>`).join('')}</tr></thead>
    ${d.directions.map(([id, name]) => `<tbody><tr class="dir"><th colspan="${d.districts.length + 2}" scope="rowgroup">${esc(name)}</th></tr>${d.indicators.filter((i) => i.dir === id).map((i) =>
      `<tr><th scope="row" data-tip="${esc(`${i.about}. Джерело: ${i.src}`)}">${esc(i.title)}${i.unit === '%' ? '' : `<em>${esc(i.unit)}</em>`}</th>${i.values.map((_, n) => cell(i, n)).join('')}</tr>`).join('')}</tbody>`).join('')}</table></div>
    <ul class="keys"><li><i style="background:${BAND.best}"></i>краще, ніж у місті</li><li><i style="background:${BAND.worst}"></i>гірше</li><li><i style="background:#bbb8ae"></i>опис без оцінки</li></ul>
    <p class="hint">Без позначки одиниці це відсоток. Порівняння показує місце району серед інших, а не виконання цілей міста.</p>`;
}

// ------------------------------------------------------------------ один район
function one(d: Profile) {
  const { strong, weak } = sides(d.indicators, k);
  const side = (title: string, rows: Indicator[], none: string) => `<section><h2>${title}</h2>${rows.length ? `<ul>${rows.map((i) =>
    `<li><button class="link" data-ind="${i.id}">${esc(i.title)}</button><span>${withUnit(i, i.values[k])}, у місті ${withUnit(i, i.values[0])}</span></li>`).join('')}</ul>` : `<p>${none}</p>`}</section>`;
  const val = (i: Indicator, n: number) => (i.unit === '%' ? withUnit(i, i.values[n]) : num(i.values[n], i.digits));
  const row = (i: Indicator) => {
    const color = !notable(i, k) ? '' : ` style="color:${edge(i, k) > 0 ? BAND.best : BAND.worst}"`;
    return `<tr><th scope="row"><button class="link" data-ind="${i.id}" data-tip="${esc(`${i.about}. Джерело: ${i.src}`)}">${esc(i.title)}</button>${i.unit === '%' ? '' : `<em>${esc(i.unit)}</em>`}</th><td><b${color}>${val(i, k)}</b></td><td>${val(i, 0)}</td><td>${i.better ? i.rank[k - 1] : ''}</td></tr>`;
  };
  return `<div class="sides">${side('Сильні сторони', strong, 'Помітних переваг над містом немає.')}${side('Слабкі сторони', weak, 'Помітних відставань від міста немає.')}</div>
    <table class="district"><thead><tr><td></td><th scope="col">Район</th><th scope="col">Київ</th><th scope="col">Місце</th></tr></thead>
    ${d.directions.map(([id, name]) => `<tbody><tr class="dir"><th colspan="4" scope="rowgroup">${esc(name)}</th></tr>${d.indicators.filter((i) => i.dir === id).map(row).join('')}</tbody>`).join('')}</table>
    <p class="hint">Місце серед ${d.districts.length} районів, перше найкраще. Описові показники місця не мають. Клацніть показник, щоб побачити його на карті.</p>
    <div class="row"><button class="ghost" data-to="0">Порівняти всі райони</button></div>`;
}

function download() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff', toCsv(p!)], { type: 'text/csv;charset=utf-8' }));
  a.download = `kyiv-profil-${p!.month}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
