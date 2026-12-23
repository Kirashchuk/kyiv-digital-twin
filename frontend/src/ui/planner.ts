// «Планувальник»: де поставити новий садок, аптеку чи укриття, щоб допомогти якнайбільшій кількості людей.
// Вибрати послугу → побачити, хто поза нормою → поставити точку на карті або взяти підказку → забрати обґрунтування.
import {
  addressOf, byGroup, homeAt, KX, KY, districtNames, districtOf, fmt, latOf, loadBase, loadCity, loadDistances, loadServicePoints, loadWalk, lonOf, pct, people, plural,
  radiusFor, radiusText,
  type Base, type City, type Points, type Service,
} from '../access';
import { groundFor, loadGround } from '../appearance';
import { BAND, hexRgb, setPaint } from '../paint';
import { greedy, Reach, type Demand, type Site } from '../planner-core';
import { emit, esc, state, toast } from '../state';
import type { WalkNet } from '../walk-core';
import { activeTab, onTab, openTab } from './tabs';

/** Метро — це не точка на карті, а лінія; парк потребує ділянки від 1 га: їх планувальник не «ставить». */
const EXCLUDED = new Set(['metro', 'park']);
const FIXED = '#6a4ce2';   // будинки, яким допоможуть нові точки
const SERVED = '#cddde2';  // у кого все гаразд — тихий колір: увага на тих, кому бракує
const MAX_SITES = 10;

let city: City, base: Base, points: Record<string, Points>;
let service: Service, dist: Uint8Array;
let district = 0;                       // 0 — усе місто, інакше номер району
let custom: number | null = null;       // власний радіус замість норми, м
let demand: Demand;
let reach: Reach;                       // попит на пішохідній мережі
let net: WalkNet;
let busy = '';                          // що саме рахується (підпис на кнопці)
let total = 0;                          // мешканців у вибраній території
let placing = false;
let near: Uint8Array | null = null;     // клітинки 100 м, де є забудова
interface PlanSite { lon: number; lat: number; gain: number; auto: boolean; near?: string }
let sites: PlanSite[] = [];
let rev = 0;
let starting: Promise<void> | null = null;

const root = () => document.getElementById('plan-main')!;
const X = (lon: number) => (lon - city.bbox[0]) * KX, Y = (lat: number) => (lat - city.bbox[1]) * KY;
const lonAt = (x: number) => city.bbox[0] + x / KX, latAt = (y: number) => city.bbox[1] + y / KY;
const radius = (oid: number) => custom ?? radiusFor(service, base, oid);

export function initPlanner() {
  onTab((t) => { if (t === 'plan') void start(); else if (placing) stopPlacing(); });
  window.addEventListener('kdt:plan', (e: any) => void openPlan(e.detail));
  window.addEventListener('kdt:paint-cleared', () => { if (activeTab === 'plan') { state.overlay = null; } });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && placing) { stopPlacing(); render(); } });
}

async function start() {
  starting ??= (async () => {
    root().innerHTML = '<p class="hint">Завантажую дані про доступність…</p>';
    [city, base, points, net] = await Promise.all([loadCity(), loadBase(), loadServicePoints(), loadWalk()]);
    service = city.services.find((s) => s.id === 'kindergarten')!;
  })();
  try { await starting; } catch (e: any) { starting = null; root().innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  await select(service.id, true);
}

/** Відкрити планувальник із паспорта будинку або з посилання. */
export async function openPlan(d: { service?: string; district?: number; lon?: number; lat?: number; sites?: [number, number][]; radius?: number | null }) {
  openTab('plan');
  await start();
  if (d.lon != null) { const h = await homeAt(d.lon, d.lat!); district = h ? h.level & 63 : 0; }
  if (d.district != null) district = d.district;
  custom = d.radius ?? null;
  sites = (d.sites ?? []).slice(0, MAX_SITES).map(([lon, lat]) => ({ lon, lat, gain: 0, auto: false }));
  await select(d.service && !EXCLUDED.has(d.service) && city.services.some((s) => s.id === d.service) ? d.service : service.id, true);
  if (d.lon != null) window.dispatchEvent(new CustomEvent('kdt:view', { detail: { lon: d.lon, lat: d.lat, zoom: 14.2, pitch: 30 } }));
  else if (district) flyDistrict();
}

async function select(id: string, keep = false) {
  service = city.services.find((s) => s.id === id)!;
  dist = await loadDistances(id);
  if (!keep) { sites = []; custom = null; }
  await recount();
}

/** Попит: житлові будинки вибраної території, для яких послуга далі за радіус. */
async function recount() {
  const oid: number[] = [];
  total = 0;
  for (let o = 1; o < base.n; o++) {
    if (!base.residents[o] || (district && districtOf(base, o) !== district)) continue;
    total += base.residents[o];
    if (dist[o] * 10 > radius(o)) oid.push(o);
  }
  const n = oid.length;
  demand = { oid: Int32Array.from(oid), x: new Float64Array(n), y: new Float64Array(n), w: new Float64Array(n), r: new Float64Array(n), n };
  oid.forEach((o, i) => {
    demand.x[i] = X(lonOf(base, city, o)); demand.y[i] = Y(latOf(base, city, o));
    demand.w[i] = base.residents[o]; demand.r[i] = radius(o);
  });
  reach = new Reach(net, demand);
  settle();
  if (sites.length) await ready();
}

/** Прив'язати попит до мережі (раз на вибір послуги, району чи норми); false — вибір уже змінився. */
let prepared: { reach: Reach; done: Promise<boolean> } | null = null;
async function ready(): Promise<boolean> {
  const r = reach;
  if (prepared?.reach !== r) prepared = { reach: r, done: r.prepare(() => reach === r) };
  const first = !linked.has(r);
  const ok = await prepared.done;
  if (ok && first) { linked.add(r); settle(); }
  return ok && reach === r;
}
const linked = new WeakSet<Reach>();

/** Внесок кожної точки в порядку розміщення, колір будинків і числа панелі. */
function settle() {
  const done = new Uint8Array(demand.n);
  for (const s of linked.has(reach) ? sites : []) {
    const r = reach.from(X(s.lon), Y(s.lat), done);
    s.gain = r.gain;
    // орієнтир — адреса найбільшого з будинків, яким точка допоможе
    let top = -1;
    for (const i of r.covered) { done[i] = 1; if (top < 0 || demand.w[i] > demand.w[top]) top = i; }
    if (top >= 0 && !s.near) void addressOf(demand.oid[top]).then((a) => { if (a && sites.includes(s)) { s.near = a; render(); } });
  }
  const helped = new Set<number>();
  for (let i = 0; i < demand.n; i++) if (done[i]) helped.add(demand.oid[i]);
  const ok = hexRgb(SERVED), far = hexRgb(BAND.far), worst = hexRgb(BAND.worst), fixed = hexRgb(FIXED);
  const d = dist, k = district;
  setPaint(`plan:${++rev}`, (o) => {
    if (!base.residents[o] || (k && districtOf(base, o) !== k)) return null;
    if (helped.has(o)) return fixed;
    const m = d[o] * 10, r = radius(o);
    return m <= r ? ok : m <= 2 * r ? far : worst;
  }, `${service.title}: хто поза нормою`, [
    ...(sites.length ? [[FIXED, 'допоможуть нові точки'] as [string, string]] : []),
    [SERVED, 'у межах норми'], [BAND.far, 'до двох норм'], [BAND.worst, 'ще далі'],
  ], undefined, points[service.id]);
  draw();
  render();
}

function draw() {
  const pts: any[] = [];
  sites.forEach((s, i) => pts.push({ p: [s.lon, s.lat], color: hexRgb(FIXED), r: 11, label: `${i + 1}`, big: true }));
  // куди від точки можна дійти в межах норми: вулиці, стежки й двори замість кола
  const r = custom ?? service.near[1], color = [...hexRgb(FIXED), 95];
  const lines = sites.flatMap((s) => net && reach.streets(X(s.lon), Y(s.lat), r).map(([x0, y0, x1, y1]) => ({ path: [[lonAt(x0), latAt(y0)], [lonAt(x1), latAt(y1)]], color, thin: true })));
  state.overlay = { key: `plan:${rev}`, lines, points: pts };
  emit();
}

const beyond = () => { let s = 0; for (let i = 0; i < demand.n; i++) s += demand.w[i]; return s; };

function render() {
  const out = beyond(), gain = sites.reduce((a, s) => a + s.gain, 0);
  const names = districtNames(city);
  const place = district ? `${names[district - 1]} район` : 'Київ';
  root().innerHTML = `<h1>Де поставити новий об'єкт</h1>
    <div class="fields">
      <label>Чого бракує<select id="pl-svc">${byGroup(city.services).filter((s) => !EXCLUDED.has(s.id)).map((s) =>
        `<option value="${s.id}" ${s === service ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select></label>
      <label>Де<select id="pl-dist"><option value="0">Увесь Київ</option>${names.map((n, i) =>
        `<option value="${i + 1}" ${district === i + 1 ? 'selected' : ''}>${esc(n)} район</option>`).join('')}</select></label></div>
    <label class="range">Не далі, ніж пішки: <b id="pl-rv">${custom ? `${custom} м` : radiusText(service)}</b>
      <input id="pl-r" type="range" min="100" max="1500" step="50" value="${custom ?? service.near[1]}"/>
      <span class="hint">${custom ? '<button id="pl-norm" class="link">Повернути норму</button>' : service.norm ? esc(service.norm) : 'Орієнтир платформи, у нормах відстані немає'}</span></label>
    <div class="stat"><b>${fmt(out - gain)}</b><span>${plural(out - gain, 'мешканець', 'мешканці', 'мешканців')} живуть далі, ${pct((out - gain) / Math.max(1, total), 1)} (${esc(place)})
      ${gain ? `<em>було ${fmt(out)}, нові точки допоможуть ${people(gain)}</em>` : ''}</span></div>
    <div class="row"><button id="pl-put" class="${placing ? 'on' : 'primary'}">${placing ? 'Клацніть на карті. Готово' : 'Поставити точку'}</button>
      <button id="pl-auto" class="ghost" ${out - gain < 1 || busy ? 'disabled' : ''}>${busy || 'Підказати 5 місць'}</button></div>
    ${sites.length ? `<ol class="sites">${sites.map((s, i) => `<li><button class="site" data-i="${i}" data-tip="Показати на карті"><b>${i + 1}</b><span>+${people(s.gain)}<small>${s.near ? `біля ${esc(s.near)}` : s.auto ? 'підказане місце' : 'поставлено вручну'}</small></span></button>
        <button class="x" data-x="${i}" aria-label="Прибрати точку ${i + 1}">×</button></li>`).join('')}</ol>
      <div class="row"><button id="pl-prop" class="primary">Оформити пропозицію</button><button id="pl-copy" class="ghost">Копіювати обґрунтування</button>
        <button id="pl-share" class="ghost">Посилання</button><button id="pl-clear" class="ghost">Очистити</button></div>` : ''}
    <p class="hint">Підказка показує центр зони, де новий об'єкт охопить найбільше людей, яким зараз далеко, а не готову ділянку. Лінії довкола точки — куди від неї можна дійти в межах норми. Власність, мережі й місткість потрібно перевіряти окремо.${service.note ? ` ${esc(service.note)}` : ''}${service.id === 'shelter' ? ' У реєстрі міста можуть бути не всі укриття, зокрема паркінги нових житлових комплексів.' : ''}</p>`;
  const $ = (id: string) => document.getElementById(id);
  ($('pl-svc') as HTMLSelectElement).onchange = (e) => void select((e.target as HTMLSelectElement).value);
  ($('pl-dist') as HTMLSelectElement).onchange = (e) => { district = +(e.target as HTMLSelectElement).value; sites = []; void recount(); flyDistrict(); };
  const range = $('pl-r') as HTMLInputElement;
  range.oninput = () => { $('pl-rv')!.textContent = `${range.value} м`; };
  range.onchange = () => { custom = +range.value; void recount(); };
  $('pl-norm')?.addEventListener('click', () => { custom = null; void recount(); });
  $('pl-put')!.onclick = () => { if (placing) stopPlacing(); else startPlacing(); render(); };
  $('pl-auto')!.onclick = () => void suggest();
  $('pl-clear')?.addEventListener('click', () => { sites = []; settle(); });
  $('pl-copy')?.addEventListener('click', () => void copy(justification(), 'Обґрунтування скопійовано'));
  $('pl-share')?.addEventListener('click', () => void copy(shareUrl(), 'Посилання на план скопійовано'));
  $('pl-prop')?.addEventListener('click', () => {
    const s = sites[0];
    window.dispatchEvent(new CustomEvent('kdt:propose', { detail: { lon: s.lon, lat: s.lat, title: `${service.title}: нове місце${district ? `, ${names[district - 1]} район` : ''}`, body: justification(), link: shareUrl() } }));
  });
  root().querySelectorAll<HTMLElement>('[data-x]').forEach((b) => b.addEventListener('click', () => { sites.splice(+b.dataset.x!, 1); settle(); }));
  root().querySelectorAll<HTMLElement>('.site').forEach((b) => b.addEventListener('click', () => {
    const s = sites[+b.dataset.i!];
    window.dispatchEvent(new CustomEvent('kdt:view', { detail: { lon: s.lon, lat: s.lat, zoom: 14.6, pitch: 45 } }));
  }));
}

function startPlacing() {
  placing = true;
  document.body.classList.add('placing');
  const pick = (lon: number, lat: number) => {
    if (!placing) return;
    if (sites.length < MAX_SITES) sites.push({ lon, lat, gain: 0, auto: false }); else toast(`У плані до ${MAX_SITES} точок`);
    state.pickMode = pick;               // одна кнопка — кілька точок поспіль
    settle();
    if (!linked.has(reach)) void ready();
  };
  state.pickMode = pick;
}
function stopPlacing() { placing = false; state.pickMode = null; document.body.classList.remove('placing'); }

/** Клітинки 100 м, поруч із якими є будь-яка будівля: точку не радимо посеред Дніпра чи лісу. */
function builtUp(): (x: number, y: number) => boolean {
  const W = 640;
  if (!near) {
    near = new Uint8Array(W * W);
    for (let o = 1; o < base.n; o++) {
      if (!base.x[o]) continue;
      near[Math.floor(Y(latOf(base, city, o)) / 100) * W + Math.floor(X(lonOf(base, city, o)) / 100)] = 1;
    }
  }
  return (x, y) => near![Math.floor(y / 100) * W + Math.floor(x / 100)] === 1;
}

async function suggest() {
  const r = reach;
  busy = 'Шукаю місця…'; render();
  let found: Site[] | null = null;
  try {
    if (await ready()) {
      const done = new Uint8Array(demand.n);
      for (const s of sites) for (const i of r.from(X(s.lon), Y(s.lat), done).covered) done[i] = 1;
      found = await greedy(r, Math.min(5, MAX_SITES - sites.length), builtUp(), done, () => reach === r);
    }
  } finally { busy = ''; }
  if (!found || reach !== r) { render(); return; }         // поки рахували, вибрали інше
  sites.push(...found.map((f) => ({ lon: lonAt(f.x), lat: latAt(f.y), gain: f.gain, auto: true })));
  if (!found.length) toast('Усім тут уже недалеко');
  settle();
  if (found.length) fit(sites.map((s) => [s.lon, s.lat]));
}

function fit(p: number[][]) {
  const lo = [Math.min(...p.map((v) => v[0])) - 0.012, Math.min(...p.map((v) => v[1])) - 0.008];
  const hi = [Math.max(...p.map((v) => v[0])) + 0.012, Math.max(...p.map((v) => v[1])) + 0.008];
  window.dispatchEvent(new CustomEvent('kdt:fit', { detail: [lo, hi] }));
}
function flyDistrict() {
  const b = district ? city.districts[districtNames(city)[district - 1]].bounds : [30.38, 50.37, 30.69, 50.53];
  window.dispatchEvent(new CustomEvent('kdt:fit', { detail: [[b[0], b[1]], [b[2], b[3]]] }));
}

function justification() {
  const out = beyond(), gain = sites.reduce((a, s) => a + s.gain, 0);
  const where = district ? `${districtNames(city)[district - 1]} район` : 'Київ';
  const r = custom ? `${custom} м` : radiusText(service);
  return [
    `${service.title}, ${where}. Далі за норму (${r}${service.norm && !custom ? `, ${service.norm}` : ', орієнтир'}) пішки живуть приблизно ${people(out)}, це ${pct(out / Math.max(1, total), 1)} населення території.`,
    `Запропоновані точки (${sites.length}) наблизять послугу для ${people(gain)}:`,
    ...sites.map((s, i) => `${i + 1}) ${s.near ? `біля ${s.near} ` : ''}(${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}): +${people(s.gain)}`),
    `Дані: ${service.src}, населення районів розподілено за площею житла. Відстань пішки вулицями, стежками й дворами за OpenStreetMap${service.radius_norm ? '; сам документ не визначає, як міряти радіус обслуговування' : ''}. Мешканців оцінено, це не облік.`,
  ].join('\n');
}

function shareUrl() {
  const u = new URL(location.href);
  u.search = ''; u.searchParams.set('plan', service.id);
  if (district) u.searchParams.set('d', String(district));
  if (custom) u.searchParams.set('r', String(custom));
  if (sites.length) u.searchParams.set('p', sites.map((s) => `${s.lon.toFixed(5)},${s.lat.toFixed(5)}`).join(';'));
  return u.href;
}
async function copy(text: string, ok: string) { try { await navigator.clipboard.writeText(text); toast(ok); } catch { toast('Браузер не дав скопіювати текст'); } }

/** ?plan=shelter&d=3&r=500&p=lon,lat;lon,lat */
export function planFromUrl(q: URLSearchParams) {
  if (!q.get('plan')) return null;
  const pts = (q.get('p') ?? '').split(';').map((s) => s.split(',').map(Number) as [number, number])
    .filter(([a, b]) => a > 30.2 && a < 30.9 && b > 50.2 && b < 50.6);
  const d = +(q.get('d') ?? 0), r = +(q.get('r') ?? 0);
  return { service: q.get('plan')!, district: d >= 0 && d <= 10 ? d : 0, radius: r >= 100 && r <= 1500 ? r : null, sites: pts };
}

// ------------------------------------------------------------------ рівень води
/** Підняття води: скільки мешканців живе в будинках, чия земля нижча за позначку (без захисних дамб і гідродинаміки). */
export function initFlood() {
  const on = document.getElementById('fl-on') as HTMLInputElement, lvl = document.getElementById('fl-level') as HTMLInputElement;
  const out = document.getElementById('fl-out')!;
  const upd = async () => {
    document.getElementById('fl-val')!.textContent = `${lvl.value.replace('.', ',')} м`;
    state.floodLevel = on.checked ? +lvl.value : null; emit();
    if (!on.checked) { out.textContent = ''; return; }
    const [b] = await Promise.all([loadBase(), loadGround()]);
    let r = 0, n = 0;
    for (let o = 1; o < b.n; o++) { if (!b.residents[o]) continue; const g = groundFor(o); if (g && g[0] < +lvl.value) { r += b.residents[o]; n++; } }
    out.textContent = `Нижче позначки стоять ${fmt(n)} ${plural(n, 'житловий будинок', 'житлові будинки', 'житлових будинків')}, у них ≈ ${people(r)}.`;
  };
  on.addEventListener('change', () => void upd()); lvl.addEventListener('input', () => void upd());
}

