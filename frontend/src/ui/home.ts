// «Мій будинок»: паспорт одного будинку — що з 13 послуг є поруч, чого бракує, з чим порівняти, хто обслуговує.
// Показує, як місто працює для одного дому, і це вхід до планувальника: «де це виправити».
import {
  addressOf, byGroup, districtNames, fmtM, homeAt, homeOf, KX, KY, loadCity, loadPaused, loadTransit, loadWalk, pct, people, plural, radiusAt, shareCloser, transitOf, walkMinutes, type Home, type Service,
} from '../access';
import { api } from '../api';
import { TYPE_UK, describeLook, describeRoof, groundFor, heightFor, loadGround, roofShapeFor, wallPhoto } from '../appearance';
import { homeFacts } from '../open-data';
import { BAND, hexRgb, LEVEL_COLOR, paintNeeds, paintService, paintTransit } from '../paint';
import { modeOf } from '../routes';
import { emit, esc, state, toast } from '../state';
import { ukDate, ukDates } from '../table';
import { every, LEVELS, type HomeTransit, type Ride } from '../transit-core';
import { openTab } from './tabs';

/** Усе, що треба друкованій сторінці (ui/print.ts). */
export interface PrintPassport {
  oid: number; lon: number; lat: number; title: string; sub: string; met: number | null; phrase: string; generated: string; about: [string, string][];
  rows: { title: string; group: string; name: string | null; walk: string; limit: string; norm: boolean; ok: boolean; share: number; closer: number }[];
}
export interface BuildingRef { oid: number; lon?: number; lat?: number; label?: string; props?: any }
let current: { ref: BuildingRef; seq: number } | null = null;
let seq = 0;

const root = () => document.getElementById('tab-home')!;
/** Метро й парк на карті не «поставиш»: планувальник працює з рештою послуг. */
const PLANNABLE = (id: string) => id !== 'metro' && id !== 'park';
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function renderHomeIntro() {
  if (current) return;
  root().innerHTML = `<h1>Що є поруч із вашим будинком</h1>
    <p>Введіть адресу або клацніть будинок на карті. Паспорт покаже 13 щоденних потреб: садок, школу, аптеку, магазин, зупинку, парк та інші. Для кожної є відстань, норма і порівняння з містом.</p>
    <button id="home-paint" class="primary">Показати, де чого бракує</button>
    <p class="hint"><span id="home-all"></span>Відстань — скільки йти вулицями, стежками й дворами від центру будинку.</p>`;
  document.getElementById('home-paint')!.onclick = () => void paintNeeds();
  void loadCity().then((c) => {
    const el = document.getElementById('home-all'), h = c.needs_met.histogram;
    if (el) el.textContent = `Усі 13 у межах норми мають лише ${pct(h[h.length - 1] / h.reduce((a, b) => a + b, 0))} киян. `;
  }).catch(() => {});
}

/** Паспорт за точкою (результат пошуку адреси). */
export async function showAddress(lon: number, lat: number, label: string) {
  openTab('home');
  const h = await homeAt(lon, lat).catch(() => null);
  if (!h) { toast('Поруч із цією адресою немає будівлі в ГІС Києва'); return; }
  await showBuilding({ oid: h.oid, lon: h.lon, lat: h.lat, label });
}

function servicesHtml(s: Service[], rows: Map<string, Row>) {
  const groups = [...new Set(s.map((x) => x.group))];
  return groups.map((g) => `<h3>${esc(g)}</h3><ul class="svc">${s.filter((x) => x.group === g).map((x) => {
    const r = rows.get(x.id)!;
    const max = Math.max(r.radius * 2, 1);
    return `<li><button type="button" class="svc-row${r.ok ? '' : ' lack'}" data-svc="${x.id}" data-tip="Показати на всьому місті: ${esc(x.title.toLowerCase())}">
      <span class="svc-t">${esc(x.title)}${r.name ? `<small>${esc(r.name)}</small>` : ''}</span>
      <span class="svc-d">${fmtM(r.d)}<small>≈ ${walkMinutes(r.d)} хв</small></span>
      <span class="svc-bar"><i style="width:${Math.min(100, (r.d / max) * 100)}%;background:${r.ok ? BAND.best : BAND.worst}"></i><u style="left:${(r.radius / max) * 100}%"></u></span>
      <span class="svc-n">${x.norm ? 'норма' : 'орієнтир'} ${fmtM(r.radius)}${asCrow(x, r)} · ${r.closer >= 0.5 ? `далі, ніж у ${pct(r.closer)} киян` : `ближче, ніж у ${pct(1 - r.closer)} киян`}</span>
    </button></li>`;
  }).join('')}</ul>${s.filter((x) => x.group === g && x.note).map((x) => `<p class="hint">${esc(x.note!)}</p>`).join('')}`).join('');
}

interface Row { d: number; straight: number; radius: number; ok: boolean; closer: number; name: string | null; p: [number, number] | null }
/** Документ задає радіус і не каже, як міряти: якщо по прямій послуга ще в ньому, чесно сказати про це. */
const asCrow = (s: Service, r: Row) => (s.radius_norm && !r.ok && r.straight <= r.radius ? `, по прямій ${fmtM(r.straight)}` : '');

export async function showBuilding(ref: BuildingRef) {
  const my = ++seq;
  current = { ref, seq: my };
  openTab('home');
  if (!root().querySelector('.passport')) root().innerHTML = '<p class="hint">Збираю дані про будинок…</p>';
  try {
    const { oid } = ref;
    const [city, home] = await Promise.all([loadCity(), homeOf(oid, ref.lon, ref.lat)]);
    if (my !== seq) return;
    if (!home) throw new Error('Будівлі з таким номером немає в знімку ГІС Києва');
    const { lon, lat, residents, manager, green } = home;
    const rows = new Map<string, Row>();
    city.services.forEach((s, i) => {
      const r = home.rows[i], radius = radiusAt(s, home.level);
      rows.set(s.id, { ...r, radius, ok: r.d <= radius, closer: shareCloser(s.quantiles_m, r.d) });
    });
    const met = [...rows.values()].filter((r) => r.ok).length;
    const lacks = byGroup(city.services).filter((s) => !rows.get(s.id)!.ok);
    const district = districtNames(city)[(home.level & 63) - 1];
    const label = ref.label ?? ([ref.props?.address ?? ref.props?.addr].filter(Boolean)[0] || 'Будівля без адреси в ГІС');
    const type = home.type ? cap(TYPE_UK[home.type]) : '';
    const greenShare = shareCloser(city.green_quantiles, green);

    root().innerHTML = `<div class="passport">
      <h1 id="bld-title">${esc(label)}</h1>
      <p class="sub">${[district && `${esc(district)} район`, esc(type)].filter(Boolean).join(' · ')}</p>
      ${residents ? `<div class="score"><b>${met}</b><span>із ${city.services.length} потреб<br/>у межах норми</span>
          <div class="pips" aria-hidden="true">${byGroup(city.services).map((s) => `<i class="${rows.get(s.id)!.ok ? 'on' : ''}" data-tip="${esc(s.title)}: ${fmtM(rows.get(s.id)!.d)}"></i>`).join('')}</div></div>
        <p class="sub">${needsPhrase(home.needs - 1, city.needs_met.histogram)}</p>` : '<p class="hint">Будівля нежитлова за даними ГІС Києва. Відстані показано для довідки.</p>'}
      ${lacks.length ? `<section class="lacks"><h2>Чого бракує</h2>${lacks.map((s) => {
        const r = rows.get(s.id)!;
        return `<div class="lack-item"><div><b>${esc(s.title)}</b> за ${fmtM(r.d)}${asCrow(s, r)}, ${s.norm ? 'норма' : 'орієнтир'} ${fmtM(r.radius)}</div>
          ${PLANNABLE(s.id) ? `<button class="link" data-plan="${s.id}">Де це виправити</button>` : ''}</div>`;
      }).join('')}</section>` : residents ? '<p class="allgood">Усі 13 потреб у межах норми.</p>' : ''}
      <div class="row"><button id="b-lines" class="ghost">Показати найближче на карті</button><button id="b-print" class="ghost">На одну сторінку</button><button id="b-share" class="ghost">Скопіювати посилання</button></div>
      <section id="b-transit"><h2>Чим звідси виїхати</h2><p class="hint">Рахую маршрути поруч…</p></section>
      <section><h2>Усе поруч</h2>${servicesHtml(byGroup(city.services), rows)}</section>
      <section><h2>Про будинок</h2><table>
        ${residents ? tr('Мешканців, оцінка', `≈ ${people(residents)}`) : ''}
        ${tr('Зелень у радіусі 300 м', `${green} % площі, більше, ніж у ${pct(greenShare)} киян`)}
        ${manager ? tr('Обслуговує', esc(manager)) : ''}
        </table><p class="hint">Мешканців оцінено розподілом населення району за площею житла, це не облік.${manager ? ' Організація з Порталу даних Києва; дані можуть відставати.' : ''}</p></section>
      <section id="b-facts"></section>
      <details id="b-more"><summary>Дані ГІС і 3D-модель</summary><div id="b-details"><p class="hint">Завантажую…</p></div></details>
      <button id="b-propose" class="ghost">Подати пропозицію щодо цього місця</button></div>`;

    state.selected = { oid, lon, lat };
    drawLinks(lon, lat, rows, city.services, lacks.length > 0 ? lacks.map((s) => s.id) : null);
    root().scrollTop = 0;
    void homeFactRows(oid, lon, lat).then((f) => { const el = document.getElementById('b-facts'); if (el && my === seq && f.length) el.innerHTML = `<h2>У таблицях міста</h2><table>${f.map(([k, v]) => tr(k, esc(v))).join('')}</table>`; });
    void showTransit(home, my);
    bind(ref, lon, lat, rows, city.services, label, lacks, met, async () => ({
      oid, lon, lat, title: document.getElementById('bld-title')?.textContent ?? label, sub: [district && `${district} район`, type].filter(Boolean).join(' · '), met: residents ? met : null,
      phrase: residents ? needsPhrase(home.needs - 1, city.needs_met.histogram) : 'Будівля нежитлова за даними ГІС Києва.', generated: city.generated_at.slice(0, 10),
      rows: byGroup(city.services).map((s) => { const r = rows.get(s.id)!; return { title: s.title, group: s.group, name: r.name, walk: r.d >= 2550 ? fmtM(r.d) : `${fmtM(r.d)}, ≈ ${walkMinutes(r.d)} хв`, limit: fmtM(r.radius), norm: !!s.norm, ok: r.ok, share: r.d / (2 * r.radius), closer: r.closer }; }),
      about: [...(residents ? [['Мешканців, оцінка', `≈ ${people(residents)}`]] : []), ['Зелень у радіусі 300 м', `${green} % площі, більше, ніж у ${pct(greenShare)} киян`], ...(manager ? [['Обслуговує', manager]] : []), ...transitRow(await transitOf(home), await noElectric())] as [string, string][],
    }));
    if (!ref.label && !ref.props?.address && !ref.props?.addr) void fillAddress(oid, my);
    const url = new URL(location.href); url.searchParams.set('b', String(oid)); history.replaceState(null, '', url);
  } catch (e: any) {
    if (my === seq) root().innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}

/** Факти про будинок із таблиць міста: назва й значення; порожньо, якщо таблиці недоступні. */
export async function homeFactRows(oid: number, lon: number, lat: number): Promise<[string, string][]> {
  try {
    const f = await homeFacts(oid, lon, lat), out: [string, string][] = [];
    // Ті самі роботи кілька років поспіль — один рядок; пояснення в дужках у паспорті зайві
    const works = new Map<string, { years: string[]; text: string }>();
    for (const [year, raw] of f.energy) {
      const text = (raw ?? '').replace(/[\s/]*\([^()]*\)/g, '').trim(), key = text.toLowerCase();
      const w = works.get(key);
      if (w) w.years.unshift(year); else works.set(key, { years: [year], text: /^\p{Lu}\p{Lu}/u.test(text) ? text : text.charAt(0).toLowerCase() + text.slice(1) });
    }
    for (const { years, text } of works.values()) out.push([`Енергоефективність, ${years.join(', ')}`, text ? `співфінансування міста: ${text}` : 'співфінансування міста']);
    if (f.trees) out.push(['Дерева за актами', `${f.trees[0]} ${plural(f.trees[0], 'дерево', 'дерева', 'дерев')} дозволено зрізати за цією адресою, останній акт ${ukDate(f.trees[1])}`]);
    if (f.fair) out.push(['Найближчий ярмарок', `${ukDates(f.fair.dates.slice(0, 4))}, ${f.fair.name}, ${fmtM(Math.round(f.fair.m / 10) * 10)} по прямій`]);
    return out;
  } catch { return []; }
}

// ------------------------------------------------------------------ транспорт
const RIDES_SHOWN = 6;
const rideName = (r: Ride) => (r.m === 'metro' ? `Метро ${r.n}` : r.m === 'rail' ? r.n : `${modeOf(r.m).label} ${r.n}`);
const rideColor = (r: Ride) => (r.m === 'metro' ? METRO[r.n] ?? BAND.best : modeOf(r.m).color);
const METRO: Record<string, string> = { М1: '#d8232a', М2: '#1b6fb5', М3: '#2e8b45' };     // кольори ліній на схемі метро
const routesWord = (n: number) => `${n} ${plural(n, 'маршрут', 'маршрути', 'маршрутів')}`;

const rideHtml = (r: Ride) => `<li><span class="svc-t"><i class="mdot" style="background:${rideColor(r)}"></i>${esc(rideName(r))}<small>${r.m === 'metro' ? `вхід «${esc(r.stop)}»` : esc(r.stop)}, ${fmtM(r.d)}</small></span><span class="svc-d">${every(r.perHour)}</span></li>`;

/** Чи стоїть зараз увесь наземний електротранспорт. */
const noElectric = async () => { const p = await loadPaused(); return !!(p.tram && p.trolleybus); };
/** Чи змінює щось для будинку зупинка електротранспорту. */
const electricMatters = (t: HomeTransit) => t.noPower.index < t.index - 0.005;

/** Рядок для друкованої сторінки. */
const transitRow = (t: HomeTransit | null, off: boolean): [string, string][] => (t ? [['Транспорт, 7:00–9:00', `рівень ${t.level} із 6, ${LEVELS[t.level]}; поруч ${routesWord(t.rides.length)}${off && electricMatters(t) ? `; поки трамваї й тролейбуси стоять, рівень ${t.noPower.level}` : ''}`]] : []);

/** Рівень транспортної доступності й маршрути, з яких він складається. */
async function showTransit(home: Home, my: number) {
  const t = await transitOf(home), box = document.getElementById('b-transit');
  if (!box || my !== seq) return;
  if (!t) { box.remove(); return; }
  const c = await loadTransit(), off = await noElectric(), better = shareCloser(c.index_quantiles, t.index), all = c.residents.levels.reduce((a, b) => a + b, 0);
  const compare = !t.level ? `Так само живуть ${pct(c.residents.levels[0] / all)} киян` : better >= 0.5 ? `Краще, ніж у ${pct(better)} киян` : `Гірше, ніж у ${pct(1 - better)} киян`;
  const dark = off || !electricMatters(t) ? '' : t.noPower.level < t.level ? `Без трамваїв і тролейбусів рівень упав би до ${t.noPower.level}.` : 'Без трамваїв і тролейбусів рівень лишився б тим самим.';
  const n = Math.max(1, Math.round(t.rides.reduce((s, r) => s + r.perHour, 0)));
  const [top, rest] = [t.rides.slice(0, RIDES_SHOWN), t.rides.slice(RIDES_SHOWN)];
  box.innerHTML = `<h2>Чим звідси виїхати</h2>
    <div class="score lvl"><b>${t.level}</b><span>із 6, доступність ${LEVELS[t.level]}<br/>${compare}</span>
      <div class="pips" role="img" aria-label="Рівень ${t.level} із 6">${[1, 2, 3, 4, 5, 6].map((l) => `<i style="background:${l <= t.level ? LEVEL_COLOR[t.level] : '#e9e6dd'}"></i>`).join('')}</div></div>
    ${off && electricMatters(t) ? `<p class="note">Більшості трамваїв і тролейбусів зараз немає в ГІС міста, найімовірніше вони стоять. ${t.noPower.level < t.level ? `Без них рівень ${t.noPower.level}.` : 'Рівень без них той самий.'} Нижче звичайний розклад.</p>` : ''}
    ${t.rides.length ? `<p class="sub">Поруч ${routesWord(t.rides.length)}, у будень із 7:00 до 9:00 разом ≈ ${n} ${plural(n, 'рейс', 'рейси', 'рейсів')} на годину в один бік. ${dark}</p>
      <ul class="svc rides">${top.map(rideHtml).join('')}</ul>${rest.length ? `<details><summary>Ще ${routesWord(rest.length)}</summary><ul class="svc rides">${rest.map(rideHtml).join('')}</ul></details>` : ''}`
      : `<p class="sub">У межах ${c.reach_m.bus} м пішки немає зупинки з рейсами вранці, а в межах ${c.reach_m.metro} м — метро чи електрички. ${dark}</p>`}
    <div class="row">${t.rides.length ? '<button id="b-stops" class="ghost">Показати зупинки</button>' : ''}<button id="b-tr-city" class="ghost">Порівняти з містом</button></div>
    <p class="hint">Рівень за лондонською методикою PTAL: скільки йти до зупинки й чекати, по всіх маршрутах поруч. Розклад на ${ukDate(c.day)}; для маршруток узято середину оголошеного інтервалу. Чи їде маршрут туди, куди треба, рівень не показує.</p>`;
  document.getElementById('b-stops')?.addEventListener('click', () => drawStops(home, t.rides));
  document.getElementById('b-tr-city')!.onclick = () => void paintTransit();
}

/** Зупинки, з яких найшвидше виїхати: лінія від будинку й підпис із маршрутами. */
function drawStops(home: Home, rides: Ride[]) {
  const at = new Map<string, Ride[]>();
  for (const r of rides) { const k = `${r.lon}:${r.lat}`; at.set(k, [...(at.get(k) ?? []), r]); }
  const from: [number, number] = [home.lon, home.lat], lines: any[] = [], points: any[] = [{ p: from, color: [29, 92, 75], r: 8, label: '' }];
  for (const g of at.values()) {
    const color = hexRgb(rideColor(g[0])), stop = g[0].stop, names = g.map((r) => (r.m === 'rail' ? 'Електричка' : r.n));
    lines.push({ path: [from, [g[0].lon, g[0].lat]], color });
    points.push({ p: [g[0].lon, g[0].lat], color, r: 5, label: `${names.slice(0, 5).join(', ')}${names.length > 5 ? '…' : ''}: ${stop.length > 26 ? `${stop.slice(0, 25).trimEnd()}…` : stop}` });
  }
  state.overlay = { key: `home:${home.lon}:${home.lat}:stops`, lines, points };
  emit();
  window.dispatchEvent(new CustomEvent('kdt:view', { detail: { lon: home.lon, lat: home.lat, zoom: 15.2, pitch: 35 } }));
}

const tr = (k: string, v: string) => `<tr><th>${k}</th><td>${v}</td></tr>`;

function needsPhrase(met: number, histogram: number[]) {
  const total = histogram.reduce((a, b) => a + b, 0);
  const worse = histogram.slice(0, met).reduce((a, b) => a + b, 0) / total;
  const better = histogram.slice(met + 1).reduce((a, b) => a + b, 0) / total;
  return better > worse ? `Більше послуг поруч мають ${pct(better)} киян.` : `Менше послуг поруч мають ${pct(worse)} киян.`;
}

async function fillAddress(oid: number, my: number) {
  const a = await addressOf(oid);
  if (a && my === seq) document.getElementById('bld-title')!.textContent = a;
}

/** Лінії від будинку до найближчих об'єктів: усі або лише те, чого бракує. way — справжній шлях замість прямої. */
function drawLinks(lon: number, lat: number, rows: Map<string, Row>, services: Service[], only: string[] | null, way?: (p: [number, number]) => [number, number][]) {
  const lines: any[] = [], points: any[] = [{ p: [lon, lat], color: [29, 92, 75], r: 8, label: '' }];
  for (const s of services) {
    const r = rows.get(s.id)!;
    if (!r.p || (only && !only.includes(s.id)) || r.d >= 2550) continue;
    const color = hexRgb(r.ok ? BAND.best : BAND.worst);
    lines.push({ path: way ? way(r.p) : [[lon, lat], r.p], color });
    points.push({ p: r.p, color, r: 5, label: `${s.title}, ${fmtM(r.d)}` });
  }
  state.overlay = { key: `home:${lon}:${lat}:${only?.join() ?? 'all'}:${way ? 'way' : ''}`, lines, points };
  emit();
}

/** Справжні шляхи мережею замість прямих ліній. */
async function wayFrom(lon: number, lat: number) {
  const [c, net] = await Promise.all([loadCity(), loadWalk()]);
  const X = (p: number) => (p - c.bbox[0]) * KX, Y = (p: number) => (p - c.bbox[1]) * KY;
  const s = net.snap(X(lon), Y(lat));
  net.explore(s, 3000);
  return (p: [number, number]) => net.path(s, net.snap(X(p[0]), Y(p[1]))).map(([x, y]) => [c.bbox[0] + x / KX, c.bbox[1] + y / KY] as [number, number]);
}

function bind(ref: BuildingRef, lon: number, lat: number, rows: Map<string, Row>, services: Service[], label: string, lacks: Service[], met: number, paper: () => Promise<PrintPassport>) {
  const $ = (id: string) => document.getElementById(id)!;
  $('b-print').onclick = async () => {
    drawLinks(lon, lat, rows, services, null);
    void (await import('./print')).openPrint(await paper());
  };
  root().querySelectorAll<HTMLElement>('[data-plan]').forEach((b) => b.addEventListener('click', () =>
    window.dispatchEvent(new CustomEvent('kdt:plan', { detail: { service: b.dataset.plan, lon, lat } }))));
  root().querySelectorAll<HTMLElement>('[data-svc]').forEach((b) => b.addEventListener('click', () => void paintService(b.dataset.svc!)));
  $('b-lines').onclick = () => {
    const my = seq;
    drawLinks(lon, lat, rows, services, null);
    void wayFrom(lon, lat).then((way) => { if (my === seq && state.overlay?.key.startsWith('home:')) drawLinks(lon, lat, rows, services, null, way); })
      .catch(() => { /* без мережі лишаються прямі лінії */ });
    window.dispatchEvent(new CustomEvent('kdt:view', { detail: { lon, lat, zoom: 14.9, pitch: 35 } }));
  };
  $('b-share').onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); toast('Посилання на паспорт скопійовано'); } catch { toast(location.href, 8000); }
  };
  $('b-propose').onclick = () => window.dispatchEvent(new CustomEvent('kdt:propose', { detail: {
    lon, lat, about: label,
    body: residentsText(label, met, services.length, lacks.map((s) => `${s.title.toLowerCase()}: ${fmtM(rows.get(s.id)!.d)}${asCrow(s, rows.get(s.id)!)} за ${s.norm ? 'норми' : 'орієнтира'} ${fmtM(rows.get(s.id)!.radius)}`)),
  } }));
  const more = $('b-more') as HTMLDetailsElement;
  more.addEventListener('toggle', () => { if (more.open && !more.dataset.ready) { more.dataset.ready = '1'; void details(ref); } });
}

const residentsText = (label: string, met: number, all: number, lacks: string[]) => (lacks.length
  ? `За адресою ${label} у межах норми ${met} із ${all} щоденних потреб. Поза нормою: ${lacks.join('; ')}. Відстані пішки вулицями й дворами, дані платформи «Двійник Києва».` : '');

const GIS_ATTR: Record<string, string> = { floors: 'Поверховість', buildst: 'Стан (код ГІС)', buildmater: 'Матеріал (код ГІС)', buildchar: 'Характеристика', groupname: 'Група об’єктів' };
const SRC: Record<string, string> = { gis: 'поверховість з ГІС Києва', osm: 'поверховість з OpenStreetMap', est: 'оцінка: у ГІС і OSM поверховості немає' };

async function details(ref: BuildingRef) {
  const box = document.getElementById('b-details')!;
  let p: any = ref.props ?? {}, geom: any = null;
  try { const r = await api.objectById('buildings', ref.oid); if (r.feature) { p = { ...r.feature.properties, ...ref.props }; geom = r.feature.geometry; } } catch { /* ГІС не відповіла */ }
  const [photo] = await Promise.all([wallPhoto(ref.oid), loadGround()]);
  const fl = Number(p.floors) || 1;
  const h = Math.round(heightFor(fl, ref.props?.h || 0) * 10) / 10;
  const gr = groundFor(ref.oid);
  box.innerHTML = `<table>
    ${Object.entries(GIS_ATTR).filter(([k]) => p[k] != null && p[k] !== '').map(([k, t]) => tr(t, esc(p[k]))).join('')}
    ${tr('Висота в моделі', `${h} м${roofShapeFor(ref.oid, fl)[0] !== 'flat' ? ' до карниза' : ''}, ${ref.props?.h ? 'виміряна в OpenStreetMap' : SRC[ref.props?.src ?? 'gis']}`)}
    ${tr('Дах', esc(describeRoof(ref.oid, fl) ?? '—'))}
    ${tr('Вигляд', esc(describeLook(ref.oid, fl) ?? '—'))}
    ${photo ? tr('Фото', `<a href="${esc(photo)}" target="_blank" rel="noopener">на Вікісховищі</a>, автор і ліцензія на сторінці фото`) : ''}
    ${gr ? tr('Висота землі', `${Math.round(gr[0] + gr[1])} м над рівнем моря`) : ''}</table>
    ${geom && ['Polygon', 'MultiPolygon'].includes(geom.type) ? '<button id="b-solar" class="ghost">Оцінити сонячну станцію на даху</button><div id="solar-out"></div>' : ''}`;
  document.getElementById('b-solar')?.addEventListener('click', async () => {
    const out = document.getElementById('solar-out')!;
    try {
      const r = await api.solar({ geometry: geom, today_radiation_mj_m2: null });
      out.innerHTML = `<table>${tr('Площа даху', `${r.roof_area_m2} м²`)}${tr('Придатна площа', `${r.usable_area_m2} м²`)}
        ${tr('Потужність станції', `≈ ${r.installed_kwp_estimate} кВт`)}${tr('Виробіток за рік', `≈ ${r.annual_kwh_estimate.toLocaleString('uk-UA')} кВт·год`)}</table><p class="hint">${esc(r.note)}</p>`;
    } catch (e: any) { out.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  });
}
