// «Дані» → «Таблиці»: відкриті набори міста, які можна прочитати, відсортувати, знайти на карті й забрати собі.
// Перелік і опис — у панелі, рядки — в аркуші під картою (на телефоні — в самій панелі), точки рядків — на карті.
// Дані готує tools/build_tables.py; постійні адреси CSV і GeoJSON створює збирання (open-data.plugin.ts).
import { plural } from '../access';
import { getJson, loadTable, loadTableIndex, TABLES_DIR as DIR, type TableIndex } from '../open-data';
import { BAND, clearPaint, hexRgb } from '../paint';
import { emit, esc, state, toast } from '../state';
import { cellText, filterRows, kyivToday, sortRows, toCsv, toGeoJson, ukDate, type Cell, type Column, type Table } from '../table';
import { bars } from './charts';

interface PortalItem { title: string; url: string; modified: string; resources: number }
const DOCS = 'https://github.com/Kirashchuk/kyiv-digital-twin/blob/main/docs/OPEN_DATA_API.md';
const TOPIC_ORDER = ['daily', 'transport', 'leisure', 'nature', 'housing', 'education', 'participation'];
/** Кольори точок, коли категорій до чотирьох (ті самі, що в діаграмі поруч); інакше — один колір. */
const KINDS = ['#257de0', '#f47230', '#00b894', '#6a4ce2'];
const CHUNK = 80, TOP = 12;

let index: TableIndex | null = null;
let open: { t: Table; text: string; equal: Record<string, Cell>; inView: boolean; sort: [string, 1 | -1] | null; rows: number[]; shown: number; hot: number | null; colors: Map<Cell, string> } | null = null;

const rowsText = (n: number) => `${n.toLocaleString('uk-UA')} ${plural(n, 'рядок', 'рядки', 'рядків')}`;
const box = () => document.getElementById('data-body')!;
const phone = () => innerWidth <= 760;

/** Перелік таблиць або та, що вже відкрита. */
export async function showTables(id?: string) {
  if (id || open) { await openTable(id ?? open!.t.id); return; }
  clearPaint();
  box().innerHTML = '<p class="hint">Завантажую перелік…</p>';
  try { index = await loadTableIndex(); } catch (e: any) { box().innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  const today = kyivToday(), list = index!.tables.filter((t) => !t.until || t.until >= today), total = list.reduce((s, t) => s + t.count, 0);
  box().innerHTML = `<p>${list.length} ${plural(list.length, 'таблиця', 'таблиці', 'таблиць')} міста, ${rowsText(total)}. Кожну можна відсортувати, знайти на карті й завантажити.</p>
    ${TOPIC_ORDER.map((k) => { const l = list.filter((t) => t.topic === k);
      return l.length ? `<h3>${esc(index!.topics[k])}</h3>${l.map((t) => `<button class="tbl" data-table="${t.id}"><b>${esc(t.title)}</b><span>${rowsText(t.count)}${t.updated_at ? `, оновлено ${ukDate(t.updated_at)}` : ''}${t.map ? '' : ', без карти'}</span></button>`).join('')}` : ''; }).join('')}
    <h3>Розрахунки двійника</h3>
    <a class="tbl" href="${DIR}homes.csv" download="kyiv-homes.csv"><b>Кожен житловий будинок і 13 послуг, CSV</b><span>Скільки метрів пішки до садка, школи, аптеки, парку й решти, рівень транспортної доступності, зелень, оцінка мешканців</span></a>
    <a class="tbl" href="${DIR}districts.csv" download="kyiv-districts.csv"><b>Райони і 13 послуг, CSV</b><span>Частка мешканців у межах норми, медіанна відстань, рівні транспортної доступності</span></a>
    <details id="t-api"><summary>Для програм і дослідників</summary>
      <p>Таблиці мають постійні адреси, ключ не потрібен. Уночі вони оновлюються самі. У Google Таблицях досить формули:</p>
      <pre>=IMPORTDATA("${esc(new URL(`${DIR}parking.csv`, location.href).href)}")</pre>
      <p>Замість <code>parking</code> можна поставити назву будь-якої таблиці, замість <code>.csv</code> — <code>.geojson</code> для QGIS або <code>.json</code>. Повний перелік: <a href="${DIR}index.json" target="_blank" rel="noopener">index.json</a>, опис форматів: <a href="${DOCS}" target="_blank" rel="noopener">документація</a>.</p></details>
    <details id="t-portal"><summary>Усі набори порталу міста</summary><div></div></details>`;
  box().querySelectorAll<HTMLElement>('[data-table]').forEach((b) => b.addEventListener('click', () => void openTable(b.dataset.table!)));
  const portal = document.getElementById('t-portal') as HTMLDetailsElement;
  portal.addEventListener('toggle', () => { if (portal.open && !portal.dataset.ready) { portal.dataset.ready = '1'; void portalList(portal.querySelector('div')!); } });
}

/** Каталог Порталу даних Києва: що ще є, із пошуком і посиланнями на першоджерело. */
async function portalList(el: HTMLElement) {
  try {
    const items: PortalItem[] = (await getJson(`${import.meta.env.BASE_URL}static-data/layer_open_data_catalog.json`)).data.items;
    el.innerHTML = `<input type="search" placeholder="Знайти серед ${items.length}: тарифи, школи, дороги" aria-label="Пошук набору"/><ul class="portal"></ul>`;
    const ul = el.querySelector('ul')!, input = el.querySelector('input')!;
    const draw = () => {
      const q = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      const hit = items.filter((i) => q.every((w) => i.title.toLowerCase().includes(w)));
      ul.innerHTML = hit.map((i) => `<li><a href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i.title)}</a><small>${i.resources} ${plural(i.resources, 'файл', 'файли', 'файлів')}, змінено ${ukDate(i.modified.slice(0, 10))}</small></li>`).join('') || '<li>Нічого не знайдено</li>';
    };
    input.addEventListener('input', draw);
    draw();
  } catch (e: any) { el.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

export async function openTable(id: string) {
  clearPaint();
  if (open?.t.id !== id) {
    box().innerHTML = '<p class="hint">Завантажую таблицю…</p>';
    let t: Table;
    try { t = await loadTable(id); } catch (e: any) { box().innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
    const colors = new Map<Cell, string>();
    const kinds = t.facet && t.lon ? counts(t.col[t.facet]) : [];
    if (kinds.length <= KINDS.length) [...kinds].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'uk')).forEach(([k], i) => colors.set(k, KINDS[i]));
    open = { t, text: '', equal: {}, inView: false, sort: t.sort, rows: [], shown: CHUNK, hot: null, colors };
    fit(t, Array.from({ length: t.n }, (_, i) => i));
  }
  const url = new URL(location.href);
  if (url.searchParams.get('t') !== id) { url.searchParams.delete('b'); url.searchParams.set('t', id); history.replaceState(null, '', url); }
  drawPanel();
  drawSheet();
  update();
}

/** Сховати аркуш і точки; forget — забути таблицю (назад до переліку), інакше вона чекає повернення на вкладку. */
export function closeTable(forget = false) {
  document.getElementById('sheet')?.remove();
  document.body.classList.remove('sheet');
  if (forget) {
    open = null;
    document.getElementById('tab-data')!.classList.remove('one');
    const url = new URL(location.href);
    if (url.searchParams.has('t')) { url.searchParams.delete('t'); history.replaceState(null, '', url); }
  }
  if (state.rows) { state.rows = null; emit(); }
}

function counts(col: Cell[], rows?: number[]): [Cell, number][] {
  const m = new Map<Cell, number>();
  if (rows) for (const i of rows) m.set(col[i], (m.get(col[i]) ?? 0) + 1); else for (const v of col) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]);
}

function fit(t: Table, rows: number[]) {
  const at = rows.filter((i) => t.lon?.[i] != null);
  if (!at.length) return;
  const xs = at.map((i) => t.lon![i]!).sort((a, b) => a - b), ys = at.map((i) => t.lat![i]!).sort((a, b) => a - b);
  const q = (a: number[], p: number) => a[Math.round((a.length - 1) * p)];     // без поодиноких далеких точок
  queueMicrotask(() => window.dispatchEvent(new CustomEvent('kdt:fit', { detail: [[q(xs, 0.02), q(ys, 0.02)], [q(xs, 0.98), q(ys, 0.98)]] })));
}

// ------------------------------------------------------------------ панель: опис, діаграма, вибраний рядок
function drawPanel() {
  const { t } = open!;
  document.getElementById('tab-data')!.classList.add('one');       // на телефоні заголовок і теми поступаються місцем таблиці
  box().innerHTML = `<button class="link" id="t-back">Усі таблиці</button>
    <h1>${esc(t.title)}</h1><p>${esc(t.about)}</p>
    <div id="t-row"></div><div id="t-here"></div><div id="t-chart"></div>
    <div class="row"><button id="t-csv" class="primary">CSV для Excel</button>${t.lon ? '<button id="t-geo">GeoJSON</button>' : ''}<button id="t-link">Адреса для програм</button></div>
    <p class="hint">Завантажується те, що відібрано. Джерело: <a href="${esc(t.source_url)}" target="_blank" rel="noopener">${esc(t.source_name)}</a>${t.updated_at ? `, дані від ${ukDate(t.updated_at)}` : ''}, знімок ${ukDate(t.snapshot_at.slice(0, 10))}.</p>`;
  const $ = (id: string) => document.getElementById(id);
  $('t-back')!.onclick = () => { closeTable(true); void showTables(); };
  $('t-csv')!.onclick = () => save(`kyiv-${t.id}.csv`, 'text/csv;charset=utf-8', toCsv(t, open!.rows, true));
  $('t-geo')?.addEventListener('click', () => save(`kyiv-${t.id}.geojson`, 'application/geo+json', toGeoJson(t, open!.rows)));
  $('t-link')!.onclick = async () => {
    const url = new URL(`${DIR}${t.id}.csv`, location.href).href;
    try { await navigator.clipboard.writeText(url); toast('Постійну адресу CSV скопійовано'); } catch { toast(url, 8000); }
  };
}

function save(name: string, type: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function drawChart() {
  const { t, equal, colors } = open!;
  const el = document.getElementById('t-chart');
  if (!el) return;
  const parts: string[] = [], share: string[] = [];
  const f = t.columns.find((c) => c.id === t.facet);
  if (f) {
    const { [f.id]: _own, ...rest } = equal;                                     // діаграма показує всі категорії, навіть коли одну вибрано
    const base = filterRows(t, { text: open!.text, equal: rest }), c = counts(t.col[f.id], base), all = c.filter(([k]) => k != null);
    const top = all.slice(0, TOP), more = all.slice(TOP).reduce((s, [, n]) => s + n, 0);
    if (all.length > 1 || equal[f.id] != null) parts.push(`<h2>${esc(f.title)}</h2>${bars([...top.map(([k, n]) => ({ id: `${f.id}\t${k}`, label: String(k), value: n, text: n.toLocaleString('uk-UA'),
      color: equal[f.id] != null && equal[f.id] !== k ? '#cfcbc0' : colors.get(k), tip: `${k}: ${rowsText(n)}. Клацніть, щоб ${equal[f.id] === k ? 'показати всі' : 'лишити тільки ці'}` })),
    ...(more ? [{ label: `ще ${all.length - TOP}`, value: more, text: more.toLocaleString('uk-UA'), color: '#cfcbc0' }] : [])], BAND.best)}`);
  }
  const flags = t.columns.filter((c) => c.type === 'flag');
  if (flags.length > 1) {
    const has = flags.map((c) => {
      const { [c.id]: _own, ...rest } = equal, v = filterRows(t, { text: open!.text, equal: rest }).map((i) => t.col[c.id][i]).filter((x) => x != null), yes = v.filter(Boolean).length;
      return { c, yes, of: v.length };
    }).filter((s) => s.of);
    share.push(`<h2>Скільки мають</h2>${bars(has.sort((a, b) => b.yes / b.of - a.yes / a.of).map(({ c, yes, of }) => ({ id: `${c.id}\t1`, label: c.title, value: yes / of, text: `${Math.round((yes / of) * 100)} %`,
      color: equal[c.id] != null ? '#1c2321' : undefined, tip: `${c.hint ?? c.title}: ${yes.toLocaleString('uk-UA')} із ${of.toLocaleString('uk-UA')}` })), BAND.best, 1)}`);
  }
  if (flags.length > 3) parts.unshift(...share); else parts.push(...share);   // багато ознак — вони й головні
  if (parts.length) parts.push('<p class="hint">Клацніть смугу, щоб відібрати рядки в таблиці й на карті.</p>');
  el.innerHTML = parts.join('');
  el.querySelectorAll<HTMLElement>('.bar[data-id]').forEach((b) => b.addEventListener('click', () => {
    const [k, raw] = b.dataset.id!.split('\t'), v: Cell = t.columns.find((c) => c.id === k)!.type === 'flag' ? 1 : raw;
    if (open!.equal[k] === v) delete open!.equal[k]; else open!.equal[k] = v;
    update();
  }));
}

/** Вибраний рядок повністю: довгі тексти, посилання, а для опитувань — усі відповіді на питання. */
function drawRow() {
  const el = document.getElementById('t-row');
  if (!el) return;
  const { t, hot } = open!;
  if (hot == null) { el.innerHTML = ''; return; }
  const rows = t.columns.filter((c) => c.id !== t.main && t.col[c.id][hot] != null).map((c) => `<tr><th>${esc(c.title)}</th><td>${cellHtml(c, t.col[c.id][hot])}${c.unit ? ` ${esc(c.unit)}` : ''}</td></tr>`);
  const b = t.building?.[hot];
  const poll = t.id === 'polls' ? bars(t.col.name.flatMap((q, i) => (q === t.col.name[hot] && t.col.since[i] === t.col.since[hot]
    ? [{ label: String(t.col.answer[i]), value: Number(t.col.share[i]), text: `${Number(t.col.share[i]).toLocaleString('uk-UA')} %`, tip: `${t.col.answer[i]}: ${Number(t.col.votes[i]).toLocaleString('uk-UA')} голосів` }] : [])), BAND.best) : '';
  el.innerHTML = `<section class="picked"><div class="lg-head"><b>${esc(t.col[t.main][hot])}</b><button class="x" id="t-unpick" aria-label="Прибрати вибір">×</button></div>
    ${poll || `<table>${rows.join('')}</table>`}${b ? '<button id="t-home" class="link">Паспорт цього будинку</button>' : ''}</section>`;
  document.getElementById('t-unpick')!.onclick = () => pick(null);
  document.getElementById('t-home')?.addEventListener('click', () => window.dispatchEvent(new CustomEvent('kdt:passport', { detail: b })));
}

const cellHtml = (c: Column, v: Cell) => (c.type === 'url' && v ? `<a href="${esc(v)}" target="_blank" rel="noopener">відкрити</a>`
  : c.type === 'flag' && v != null ? `<span class="${v ? 'yes' : 'no'}">${v ? 'так' : 'ні'}</span>` : esc(cellText(c, v)));

// ------------------------------------------------------------------ аркуш із рядками
function drawSheet() {
  const { t, text, inView } = open!;
  document.getElementById('sheet')?.remove();
  const el = document.createElement('section');
  el.id = 'sheet';
  el.setAttribute('aria-label', t.title);
  el.innerHTML = `<header><input type="search" placeholder="Знайти в таблиці" aria-label="Знайти в таблиці" value="${esc(text)}"/>
      ${t.lon ? `<label class="check"><input type="checkbox" ${inView ? 'checked' : ''}/> Лише видиме на карті</label>` : ''}<span class="count" role="status"></span><button class="x" aria-label="Сховати таблицю">×</button></header>
    <div class="grid"><table><thead><tr>${t.columns.map((c) => `<th scope="col" class="${c.type}"><button data-sort="${c.id}"${c.hint ? ` data-tip="${esc(c.hint)}"` : ''}>${esc(c.unit ? `${c.title}, ${c.unit}` : c.title)}</button></th>`).join('')}</tr></thead><tbody></tbody></table></div>`;
  if (phone()) document.getElementById('t-here')!.appendChild(el); else document.body.appendChild(el);
  document.body.classList.toggle('sheet', !phone());
  let wait = 0;
  el.querySelector<HTMLInputElement>('input[type=search]')!.addEventListener('input', (e) => { open!.text = (e.target as HTMLInputElement).value; clearTimeout(wait); wait = window.setTimeout(update, 160); });
  el.querySelector<HTMLInputElement>('input[type=checkbox]')?.addEventListener('change', (e) => { open!.inView = (e.target as HTMLInputElement).checked; update(); });
  el.querySelector('header .x')!.addEventListener('click', () => { closeTable(true); void showTables(); });
  el.querySelectorAll<HTMLElement>('[data-sort]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.sort!, s = open!.sort, first = ['num', 'flag'].includes(t.columns.find((c) => c.id === k)!.type) ? -1 : 1;
    open!.sort = s?.[0] === k ? [k, -s[1] as 1 | -1] : [k, first];
    update();
  }));
  const grid = el.querySelector<HTMLElement>('.grid')!;
  grid.addEventListener('scroll', () => { if (open && open.shown < open.rows.length && grid.scrollTop + grid.clientHeight > grid.scrollHeight - 300) { open.shown += CHUNK; drawRows(true); } });
  el.querySelector('tbody')!.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('a')) return;
    const tr = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
    if (tr) pick(Number(tr.dataset.i), true);
  });
  el.querySelector('tbody')!.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') (e.target as HTMLElement).closest<HTMLElement>('[data-i]')?.click(); });
}

function drawRows(append = false) {
  const { t, rows, hot } = open!, body = document.querySelector('#sheet tbody');
  if (!body) return;
  const html = rows.slice(append ? body.childElementCount : 0, open!.shown).map((i) => `<tr data-i="${i}" tabindex="0"${i === hot ? ' class="hot"' : ''}>${t.columns.map((c) => `<td class="${c.type}">${cellHtml(c, t.col[c.id][i])}</td>`).join('')}</tr>`).join('');
  if (append) body.insertAdjacentHTML('beforeend', html); else body.innerHTML = html || `<tr><td colspan="${t.columns.length}">${t.n ? 'За цим запитом рядків немає' : 'Зараз у джерелі немає жодного рядка'}</td></tr>`;
}

/** Після зміни відбору чи сортування: рядки, лічильник, діаграма й точки на карті. */
function update() {
  if (!open) return;
  const { t } = open, m = (window as any).__kdt?.map;
  const b = open.inView && m ? m.getBounds() : null;
  open.rows = filterRows(t, { text: open.text, equal: open.equal, box: b ? [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] : null });
  if (open.sort) open.rows = sortRows(t, open.rows, ...open.sort);
  open.shown = CHUNK;
  const sheet = document.getElementById('sheet');
  if (sheet) {
    sheet.querySelector('.count')!.textContent = open.rows.length === t.n ? rowsText(t.n) : `${open.rows.length.toLocaleString('uk-UA')} із ${rowsText(t.n)}`;
    sheet.querySelectorAll<HTMLElement>('[data-sort]').forEach((x) => { const on = open!.sort?.[0] === x.dataset.sort; x.parentElement!.setAttribute('aria-sort', on ? (open!.sort![1] > 0 ? 'ascending' : 'descending') : 'none'); });
    sheet.querySelector('.grid')!.scrollTop = 0;
  }
  drawRows();
  drawChart();
  drawRow();
  points();
}

function points() {
  const { t, rows, hot, colors } = open!;
  if (!t.lon) { if (state.rows) { state.rows = null; emit(); } return; }
  const one = hexRgb('#c2451e'), by = new Map([...colors].map(([k, c]) => [k, hexRgb(c)])), facet = t.facet ? t.col[t.facet] : null;
  const at = rows.filter((i) => t.lon![i] != null);
  if (hot != null && t.lon[hot] != null) { const k = at.indexOf(hot); if (k >= 0) at.splice(k, 1); at.push(hot); }   // вибрана точка — поверх решти
  state.rows = { key: `${t.id}:${at.length}:${at[0]}:${at[at.length - 2]}:${open!.text}:${JSON.stringify(open!.equal)}`, at, lon: t.lon, lat: t.lat!, hot, color: (i) => (facet && by.get(facet[i])) || one, name: tip(t) };
  emit();
}

/** Підказка точки: назва і перші три заповнені поля. */
const tip = (t: Table) => (i: number) => [t.col[t.main][i], ...t.columns.filter((c) => c.id !== t.main && c.type !== 'url' && c.id !== 'district' && t.col[c.id][i] != null).slice(0, 3)
  .map((c) => `${c.title}: ${cellText(c, t.col[c.id][i])}${c.unit ? ` ${c.unit}` : ''}`)].join('\n');

function pick(i: number | null, fly = false) {
  if (!open) return;
  open.hot = i;
  document.querySelectorAll('#sheet tr.hot').forEach((r) => r.classList.remove('hot'));
  if (i != null) {
    const at = open.rows.indexOf(i);
    if (at >= open.shown) { open.shown = at + CHUNK; drawRows(true); }
    const tr = document.querySelector<HTMLElement>(`#sheet [data-i="${i}"]`);
    tr?.classList.add('hot');
    if (!fly) tr?.scrollIntoView({ block: 'center' });
    const { lon, lat } = open.t;
    if (fly && lon?.[i] != null) window.dispatchEvent(new CustomEvent('kdt:view', { detail: { lon: lon[i], lat: lat![i], zoom: 16.2, pitch: 50 } }));
  }
  drawRow();
  if (i != null) document.getElementById('panel-body')!.scrollTop = 0;
  points();
}

window.addEventListener('kdt:row', (e: any) => pick(e.detail));
let moved = 0;
export function onMapMoved() { if (open?.inView && state.rows) { clearTimeout(moved); moved = window.setTimeout(update, 120); } }
