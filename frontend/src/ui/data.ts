// «Дані»: місто в числах — чого бракує районам, коли бувають тривоги, яка забудова, скільки зелені, який транспорт.
// Кожна діаграма пов'язана з картою: клік фарбує будинки за тим самим показником. Числа — з public/access/city.json.
import { districtNames, fmt, loadCity, loadPaused, loadTransit, pct, people, plural, radiusText, type City, type Service } from '../access';
import { BAND, LEVEL_COLOR, TYPE_GROUPS, hexRgb, paintFloors, paintGreen, paintNeeds, paintService, paintTransit, paintTypes } from '../paint';
import { ensureRoutes, routes } from '../routes';
import { esc, state } from '../state';
import { LEVELS, type TransitCity } from '../transit-core';
import { bars, columns, inkOn, ramp } from './charts';
import { closeTable, showTables } from './tables';
import { onTab } from './tabs';

const TOPICS: [string, string][] = [['access', 'Доступність'], ['tables', 'Таблиці'], ['transport', 'Транспорт'], ['nature', 'Довкілля'], ['housing', 'Забудова'], ['safety', 'Безпека']];
const LACK = hexRgb(BAND.worst), GREEN = '#3f7a43', SEQ = BAND.best;
const MONTHS = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];
const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
const DAY = ['понеділок', 'вівторок', 'середу', 'четвер', 'п’ятницю', 'суботу', 'неділю'];
const CITY = [[30.38, 50.37], [30.69, 50.53]];
let topic = 'access', district = '';
let table: string | undefined;                 // таблиця з посилання ?t=…
let city: City | null = null;

const root = () => document.getElementById('tab-data')!;
const body = () => document.getElementById('data-body')!;
const lack = (s: Service, d?: string) => 1 - (d ? s.districts[d].within : s.within);

onTab((t) => { if (t !== 'data') closeTable(); });

/** Посилання на таблицю: ?t=parking. */
export function openTableLink(id: string) { topic = 'tables'; table = id; }

export async function openData() {
  if (city) { if (!state.paint) show(topic); return; }
  root().innerHTML = '<p class="hint">Завантажую дані…</p>';
  try { city = await loadCity(); } catch (e: any) { root().innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  root().innerHTML = `<h1>Місто в даних</h1>
    <div class="pills" role="tablist">${TOPICS.map(([id, t]) => `<button role="tab" data-topic="${id}">${t}</button>`).join('')}</div><div id="data-body"></div>`;
  root().querySelectorAll<HTMLElement>('[data-topic]').forEach((b) => b.addEventListener('click', () => show(b.dataset.topic!)));
  show(topic);
  if (topic !== 'tables') window.dispatchEvent(new CustomEvent('kdt:fit', { detail: CITY }));
}

function show(id: string) {
  topic = id;
  root().querySelectorAll<HTMLElement>('[data-topic]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.topic === id)));
  if (id === 'tables') { void showTables(table); table = undefined; return; }
  closeTable(true);
  ({ access, safety, housing, nature, transport } as Record<string, () => void>)[id]();
  // тема одразу на карті: місто перефарбовується за головним показником теми
  void ({ access: paintNeeds, safety: () => paintService('shelter'), housing: paintTypes, nature: paintGreen, transport: () => paintTransit() } as Record<string, () => Promise<void>>)[id]();
}

function on(sel: string, fn: (el: HTMLElement) => void) { body().querySelectorAll<HTMLElement>(sel).forEach((e) => e.addEventListener('click', () => fn(e))); }

// ------------------------------------------------------------------ доступність
function access() {
  const c = city!;
  const names = districtNames(c);
  const rows = [...c.services].sort((a, b) => lack(b, district) - lack(a, district));
  const residents = district ? c.districts[district].population : c.population;
  const all13 = c.needs_met.histogram[13] / c.needs_met.histogram.reduce((a, b) => a + b, 0);
  body().innerHTML = `
    <label class="inline">Територія<select id="d-dist"><option value="">Увесь Київ</option>${names.map((n) => `<option ${n === district ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
    <div class="stat"><b>${district ? c.districts[district].needs_median : c.needs_met.median} із 13</b><span>послуг у межах норми (медіана для мешканців ${district ? `району). Населення району: ${people(residents)}` : `Києва). Усі 13 мають лише ${pct(all13)}`}</span></div>
    <h2>Скільком людям бракує послуги поруч</h2>
    <div class="bars marked">${bars(rows.map((s) => ({ id: s.id, label: s.title, value: lack(s, district || undefined), text: pct(lack(s, district || undefined)),
      tip: `${s.title}: ${people(lack(s, district || undefined) * residents)} мають послугу далі за норму пішки (${radiusText(s)}). ${s.norm ?? 'Орієнтир платформи'}.${district ? ` У середньому по місту ${pct(lack(s))}.` : ` По прямій поза нормою було б лише ${pct(1 - s.within_straight)}.`}` })), BAND.worst, 1)}</div>
    <p class="hint">Клацніть рядок, щоб побачити на карті, які саме будинки поза нормою.</p>
    <h2>Де бракує найбільше</h2>
    ${matrix(c, names)}
    <div class="row"><button id="d-needs" class="ghost">Пофарбувати місто за кількістю послуг</button><button id="d-csv" class="ghost">Таблиця CSV</button></div>
    <p class="hint">Відстані пішохідною мережею, а не по прямій. ${esc(c.population_note)} Мешканців розподілено за площею житла.</p>`;
  (document.getElementById('d-dist') as HTMLSelectElement).onchange = (e) => {
    district = (e.target as HTMLSelectElement).value; access();
    const b = district ? c.districts[district].bounds : null;
    window.dispatchEvent(new CustomEvent('kdt:fit', { detail: b ? [[b[0], b[1]], [b[2], b[3]]] : CITY }));
  };
  on('.bar[data-id]', (b) => void paintService(b.dataset.id!));
  on('[data-cell]', (b) => {
    const [id, k] = b.dataset.cell!.split(':');
    void paintService(id);
    const d = c.districts[names[+k]].bounds;
    window.dispatchEvent(new CustomEvent('kdt:fit', { detail: [[d[0], d[1]], [d[2], d[3]]] }));
  });
  document.getElementById('d-needs')!.onclick = () => void paintNeeds();
  document.getElementById('d-csv')!.onclick = () => download(c, names);
}

/** Райони × послуги: частка мешканців поза нормою. Таблиця — і діаграма, і числа. */
function matrix(c: City, names: string[]) {
  const rows = [...c.services].sort((a, b) => lack(b) - lack(a));
  const top = 0.75;
  return `<div class="scroll-x"><table class="matrix"><thead><tr><td></td>${names.map((n) => `<th scope="col"><span>${esc(n)}</span></th>`).join('')}</tr></thead>
    <tbody>${rows.map((s) => `<tr><th scope="row">${esc(s.title)}</th>${names.map((n, k) => {
      const v = lack(s, n), t = Math.min(1, v / top);
      return `<td><button data-cell="${s.id}:${k}" style="background:${ramp(t, LACK)};color:${inkOn(t)}" data-tip="${esc(`${n}, ${s.title.toLowerCase()}: поза нормою ${pct(v, 1)}, половина живе ближче ніж за ${s.districts[n].median_m} м пішки`)}">${Math.round(v * 100)}</button></td>`;
    }).join('')}</tr>`).join('')}</tbody></table></div><p class="hint">Відсоток мешканців району, для яких послуга далі за норму.</p>`;
}

function download(c: City, names: string[]) {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const n1 = (v: number) => (v * 100).toFixed(1).replace('.', ',');
  const lines = [['Послуга', 'Норма для нижчих будинків, м', 'Норма для вищих будинків, м', 'Вищі будинки: від скількох поверхів', 'Документ', 'Джерело', 'Об’єктів', 'Київ, % поза нормою пішки', 'Київ, % поза нормою по прямій', ...names.map((n) => `${n}, % поза нормою`), ...names.map((n) => `${n}, медіана пішки, м`)].map(q).join(';'),
    ...c.services.map((s) => [q(s.title), s.near[0], s.near[1], s.near[0] === s.near[1] ? '' : s.tall_from, q(s.norm ?? 'орієнтир платформи'), q(s.src), s.count, n1(lack(s)), n1(1 - s.within_straight), ...names.map((n) => n1(lack(s, n))), ...names.map((n) => s.districts[n].median_m)].join(';'))];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff', lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = `kyiv-dostupnist-${c.generated_at.slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ------------------------------------------------------------------ безпека
function safety() {
  const c = city!, a = c.alerts, names = districtNames(c);
  const sh = c.services.find((s) => s.id === 'shelter')!;
  const shelterRows = [...names].sort((x, y) => lack(sh, y) - lack(sh, x));
  let alerts = '<p class="hint">Немає даних про тривоги.</p>';
  if (a) {
    const months = Object.entries(a.months);
    const flat = a.weekday_hour_min.flat();
    const max = Math.max(...flat), at = flat.indexOf(max);
    const hours = Array.from({ length: 24 }, (_, h) => a.weekday_hour_min.reduce((s, r) => s + r[h], 0));
    const sum = hours.reduce((x, y) => x + y, 0);
    const night = [22, 23, 0, 1, 2, 3, 4, 5].reduce((s, h) => s + hours[h], 0) / sum;
    alerts = `<div class="stat"><b>${fmt(a.hours)}</b><span>${plural(a.hours, 'година', 'години', 'годин')} повітряної тривоги в Києві від лютого 2022 до ${a.until.split('-').reverse().join('.')}. Усього ${fmt(a.count)} ${plural(a.count, 'тривога', 'тривоги', 'тривог')}</span></div>
      <h2>Години тривоги за місяцями</h2>
      ${columns(months.map(([m, [n, h]]) => ({ label: m, value: h, tick: m.endsWith('-01') ? m.slice(0, 4) : undefined,
        tip: `${MONTHS[+m.slice(5) - 1]} ${m.slice(0, 4)}: ${h.toLocaleString('uk-UA')} год, ${n} ${plural(n, 'тривога', 'тривоги', 'тривог')}` })), BAND.worst, 'год')}
      <h2>Коли тривога найчастіша</h2>
      <div class="heat" role="img" aria-label="Хвилини тривоги за днем тижня й годиною">${a.weekday_hour_min.map((r, d) => `<span class="hd">${DAYS[d]}</span>${r.map((v, h) =>
        `<i style="background:${ramp(v / max, LACK)}" data-tip="${DAYS[d]}, ${h}:00–${h + 1}:00: ${fmt(v / 60)} год за весь час"></i>`).join('')}`).join('')}
        <span></span>${Array.from({ length: 24 }, (_, h) => `<em>${h % 6 === 0 ? h : ''}</em>`).join('')}</div>
      <p class="hint">Найбільше тривоги припало на ${DAY[Math.floor(at / 24)]} з ${at % 24}:00 до ${(at % 24) + 1}:00. На час із 22:00 до 6:00 припадає ${pct(night)} усіх годин, тож укриття потрібне передусім біля дому.</p>`;
  }
  const reg = c.shelters;
  body().innerHTML = `${alerts}
    <h2>Скільки укриттів відкриті вночі</h2>
    <div class="stat"><b>${fmt(reg.open)}</b><span>із ${fmt(reg.total)} укриттів у реєстрі міста діючі й відкриті для всіх цілодобово. Ще ${fmt(reg.pupils_only)} приймають лише учнів і працівників закладу</span></div>
    <h2>Хто живе задалеко від цілодобового укриття</h2>
    ${bars(shelterRows.map((n) => ({ label: n, value: lack(sh, n), text: pct(lack(sh, n), 1), tip: `${n}: ${people(lack(sh, n) * c.districts[n].population)} далі за норму, половина живе ближче ніж за ${sh.districts[n].median_m} м пішки` })), BAND.worst)}
    <div class="row"><button id="d-sh" class="primary">Показати на карті</button><button id="d-shp" class="ghost">Де додати укриття</button></div>
    <p class="hint">Норма пішки ${radiusText(sh)} (${esc(sh.norm!)}). Місткість і стан укриттів не враховано.</p>`;
  document.getElementById('d-sh')!.onclick = () => void paintService('shelter');
  document.getElementById('d-shp')!.onclick = () => window.dispatchEvent(new CustomEvent('kdt:plan', { detail: { service: 'shelter' } }));
}

// ------------------------------------------------------------------ забудова
function housing() {
  const c = city!;
  const total = c.type_counts.reduce((s, [, r]) => s + r, 0);
  const g = TYPE_GROUPS.map((t) => ({ ...t, n: t.codes.reduce((s, k) => s + c.type_counts[k][0], 0), r: t.codes.reduce((s, k) => s + c.type_counts[k][1], 0) }));
  const high = c.floors.filter((f) => f[0] >= 6).reduce((s, f) => s + f[3], 0), highN = c.floors.filter((f) => f[0] >= 6).reduce((s, f) => s + f[2], 0), nAll = c.floors.reduce((s, f) => s + f[2], 0);
  body().innerHTML = `<div class="stat"><b>${pct(high / total)}</b><span>киян живуть у будинках від 6 поверхів, хоча це лише ${pct(highN / nAll)} житлових будинків</span></div>
    <h2>Де живуть люди: тип забудови</h2>
    ${bars(g.map((t) => ({ label: t.label, value: t.r / total, text: pct(t.r / total), color: t.color, tip: `${t.label}: ${people(t.r)}, ${fmt(t.n)} ${plural(t.n, 'будинок', 'будинки', 'будинків')}` })), SEQ)}
    <div class="row"><button id="d-types" class="primary">Показати типи на карті</button></div>
    <h2>Поверховість</h2>
    ${bars(c.floors.map(([lo, hi, n, r]) => ({ label: hi >= 60 ? `від ${lo}` : `${lo}–${hi}`, value: r, text: `${fmt(r / 1000)} тис.`, tip: `${lo}–${hi} поверхів: ${people(r)}, ${fmt(n)} ${plural(n, 'будинок', 'будинки', 'будинків')}` })), SEQ)}
    <div class="row"><button id="d-floors" class="ghost">Показати поверховість на карті</button></div>
    <p class="hint">Тип визначено за формою, розміром і поверховістю будинку: року побудови у відкритих даних немає. Мешканців оцінено.</p>`;
  document.getElementById('d-types')!.onclick = () => void paintTypes();
  document.getElementById('d-floors')!.onclick = paintFloors;
}

// ------------------------------------------------------------------ довкілля
function nature() {
  const c = city!, names = districtNames(c);
  const park = c.services.find((s) => s.id === 'park')!, q = c.green_quantiles;
  const byGreen = [...names].sort((a, b) => c.districts[b].green_median - c.districts[a].green_median);
  const low = q.findIndex((v) => v >= 30) / (q.length - 1);
  const air = state.results.get('air_quality');
  body().innerHTML = `<div class="stat"><b>${q[10]} %</b><span>площі в радіусі 300 м від дому вкрито зеленню (медіана для киян). Менше 30 % має приблизно ${pct(low)} мешканців</span></div>
    <h2>Зелень біля дому за районами</h2>
    ${bars(byGreen.map((n) => ({ label: n, value: c.districts[n].green_median, text: `${c.districts[n].green_median} %`, tip: `${n}: медіана ${c.districts[n].green_median} % площі в радіусі 300 м від будинку` })), GREEN, 100)}
    <div class="row"><button id="d-green" class="primary">Показати на карті</button></div>
    <h2>Парк чи ліс від 1 га далі за 300 м</h2>
    ${bars([...names].sort((a, b) => lack(park, b) - lack(park, a)).map((n) => ({ label: n, value: lack(park, n), text: pct(lack(park, n)), tip: `${n}: ${people(lack(park, n) * c.districts[n].population)} без парку поруч` })), BAND.worst, 1)}
    <div class="row"><button id="d-park" class="ghost">Показати на карті</button>${air ? '' : '<button id="d-air" class="ghost">Якість повітря зараз</button>'}</div>
    <p class="hint">Зелень виміряно за знімками Sentinel-2 (contains modified Copernicus Sentinel data 2026), крок 10 м: дерева, кущі й трава разом. 300 м до парку і 30 % крон радить правило 3-30-300; тут рахується вся зелень, а не лише крони.</p>`;
  document.getElementById('d-green')!.onclick = () => void paintGreen();
  document.getElementById('d-park')!.onclick = () => void paintService('park');
  document.getElementById('d-air')?.addEventListener('click', () => window.dispatchEvent(new CustomEvent('kdt:layer', { detail: 'air_quality' })));
}

// ------------------------------------------------------------------ транспорт
const total = (a: number[]) => a.reduce((s, v) => s + v, 0);
/** Частка мешканців на рівнях від lo до hi. */
const share = (a: number[], lo: number, hi: number) => total(a.slice(lo, hi + 1)) / total(a);

/** Транспортна доступність кожної будівлі, зведена по місту й районах (tools/build_transit.py). */
function levels(t: TransitCity, paused: Record<string, string>, names: string[]) {
  const el = document.getElementById('d-tr');
  if (!el) return;
  const r = t.residents, all = total(r.levels), good = (n: string) => share(t.districts[n].levels, 4, 6), worse = (n: string) => t.districts[n].worse_no_power / total(t.districts[n].levels);
  const since = paused.tram && paused.trolleybus ? [paused.tram, paused.trolleybus].sort()[1].split('-').reverse().join('.') : null;
  el.innerHTML = `${since ? `<p class="note">Більшості трамваїв і тролейбусів зараз немає в ГІС міста (помічено ${since}), найімовірніше вони стоять. Без них добру доступність мають ${pct(share(r.levels_no_power, 4, 6))} киян. <button id="d-now" class="link">Показати на карті</button></p>` : ''}
    <div class="stat"><b>${pct(share(r.levels, 4, 6))}</b><span>киян живуть там, де за звичайного розкладу транспортна доступність добра, від 4 із 6. У ${pct(share(r.levels, 0, 1))} вона дуже слабка або її немає</span></div>
    <h2>Скільки киян на кожному рівні</h2>
    ${bars(LEVELS.map((name, l) => ({ label: `${l}, ${name}`, value: r.levels[l], text: pct(r.levels[l] / all), color: LEVEL_COLOR[l], tip: `Рівень ${l}, ${name}: ${people(r.levels[l])}` })).reverse(), SEQ)}
    <div class="row"><button id="d-lv" class="primary">Показати на карті</button></div>
    <h2>Де доступність добра</h2>
    ${bars([...names].sort((a, b) => good(b) - good(a)).map((n) => ({ label: n, value: good(n), text: pct(good(n)), tip: `${n}: рівень 4–6 у ${pct(good(n))} мешканців, рівень 0–1 у ${pct(share(t.districts[n].levels, 0, 1))}` })), SEQ, 1)}
    <h2>Без трамваїв і тролейбусів</h2>
    <p>Коли електротранспорт стоїть, а місто пускає автобуси-замінники, гірший рівень отримують ${people(Math.round(r.worse_no_power / 1000) * 1000)}. Частка мешканців району:</p>
    ${bars([...names].sort((a, b) => worse(b) - worse(a)).map((n) => ({ label: n, value: worse(n), text: pct(worse(n)), tip: `${n}: нижчий рівень матимуть ${people(t.districts[n].worse_no_power)}` })), BAND.worst, 1)}
    <div class="row"><button id="d-off" class="ghost">Показати цей випадок на карті</button></div>
    <p class="hint">Рівень 0–6 рахується за лондонською методикою PTAL для будня з ${t.window[0]}:00 до ${t.window[1]}:00: скільки йти до зупинки, як довго чекати й скільки маршрутів поруч. Розклад КП «Київпастранс» на ${t.day.split('-').reverse().join('.')}, для маршруток середина оголошеного інтервалу. Це оцінка за розкладом, а не за справжнім рухом.</p>`;
  document.getElementById('d-lv')!.onclick = () => void paintTransit();
  document.getElementById('d-off')!.onclick = () => void paintTransit(true);
  document.getElementById('d-now')?.addEventListener('click', () => void paintTransit(true));
}

function transport() {
  const c = city!, names = districtNames(c);
  const metro = c.services.find((s) => s.id === 'metro')!, stop = c.services.find((s) => s.id === 'stop')!;
  body().innerHTML = `<div id="d-tr"><p class="hint">Завантажую транспортну доступність…</p></div>
    <h2>Метро й зупинки поруч</h2>
    <div class="stat"><b>${pct(metro.within)}</b><span>киян живуть не далі за кілометр від метро. Зупинка наземного транспорту в межах норми є у ${pct(stop.within, 1)}</span></div>
    <h2>Метро в межах 1 км</h2>
    ${bars([...names].sort((a, b) => metro.districts[b].within - metro.districts[a].within).map((n) => ({ label: n, value: metro.districts[n].within, text: pct(metro.districts[n].within), tip: `${n}: медіанна відстань до метро ${metro.districts[n].median_m >= 2550 ? 'понад 2,5 км' : `${metro.districts[n].median_m} м`}` })), SEQ, 1)}
    <div class="row"><button id="d-metro" class="ghost">Показати на карті</button><button id="d-routes" class="ghost">Мережа маршрутів</button></div>
    <h2>Скільки маршрутів у районі</h2><div id="d-rt"><p class="hint">Завантажую маршрути…</p></div>`;
  void Promise.all([loadTransit(), loadPaused()]).then(([t, p]) => levels(t, p, names)).catch(() => { const el = document.getElementById('d-tr'); if (el) el.innerHTML = '<p class="err">Не вдалося завантажити транспортну доступність</p>'; });
  document.getElementById('d-metro')!.onclick = () => void paintService('metro');
  document.getElementById('d-routes')!.onclick = () => window.dispatchEvent(new CustomEvent('kdt:layer', { detail: 'routes' }));
  const meta = state.catalog?.layers.find((l) => l.id === 'routes');
  if (!meta) return;
  void ensureRoutes(meta).then(() => {
    const el = document.getElementById('d-rt');
    if (!el || !routes) return;
    const d = Object.entries(routes.districts).sort((a, b) => b[1].routes - a[1].routes);
    el.innerHTML = bars(d.map(([n, r]) => ({ label: n, value: r.routes, text: String(r.routes), tip: `${n}: ${r.routes} маршрутів, ${r.stops} зупинок${r.stops_per_km2 ? `, ${r.stops_per_km2.toLocaleString('uk-UA')} на км²` : ''}` })), SEQ)
      + `<p class="hint">Маршрути, що мають хоча б одну зупинку в районі. Знімок ГІС Києва ${esc(routes.snapshot_at.slice(0, 10).split('-').reverse().join('.'))}.</p>`;
  }).catch(() => { const el = document.getElementById('d-rt'); if (el) el.innerHTML = '<p class="err">Не вдалося завантажити маршрути</p>'; });
}
