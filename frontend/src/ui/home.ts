// «Мій будинок»: паспорт одного будинку — що з 13 послуг є поруч, чого бракує, з чим порівняти, хто обслуговує.
// Відповідь на питання «чого бракує саме мені» і вхід до планувальника: «де це виправити».
import {
  addressOf, buildingAt, districtNames, districtOf, fmtM, isTall, latOf, loadBase, loadCity, loadDistances, loadNeeds, loadServicePoints, lonOf, managerOf,
  nearestPoint, pct, people, radiusFor, shareCloser, walkMinutes, type Service,
} from '../access';
import { api } from '../api';
import { TYPE_UK, describeLook, describeRoof, groundFor, heightFor, loadAppearance, roofShapeFor } from '../appearance';
import { BAND, hexRgb, paintNeeds, paintService } from '../paint';
import { emit, esc, state, toast } from '../state';
import { openTab } from './tabs';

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
    <p>Введіть адресу або клацніть будинок на карті. Паспорт покаже 13 щоденних потреб: від укриття й бювету до садка, аптеки та парку. Для кожної є відстань, норма і порівняння з містом.</p>
    <button id="home-paint" class="primary">Показати, де чого бракує</button>
    <p class="hint"><span id="home-all"></span>Відстані пораховано по прямій від центру будинку.</p>`;
  document.getElementById('home-paint')!.onclick = () => void paintNeeds();
  void loadCity().then((c) => {
    const el = document.getElementById('home-all'), h = c.needs_met.histogram;
    if (el) el.textContent = `Усі 13 у межах норми мають лише ${pct(h[h.length - 1] / h.reduce((a, b) => a + b, 0))} киян. `;
  }).catch(() => {});
}

/** Паспорт за точкою (результат пошуку адреси). */
export async function showAddress(lon: number, lat: number, label: string) {
  openTab('home');
  const oid = await buildingAt(lon, lat);
  if (oid == null) { toast('Поруч із цією адресою немає будівлі в ГІС Києва'); return; }
  await showBuilding({ oid, lon, lat, label });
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
      <span class="svc-n">${x.norm ? 'норма' : 'орієнтир'} ${r.radius} м · ${r.closer >= 0.5 ? `далі, ніж у ${pct(r.closer)} киян` : `ближче, ніж у ${pct(1 - r.closer)} киян`}</span>
    </button></li>`;
  }).join('')}</ul>${s.filter((x) => x.group === g && x.note).map((x) => `<p class="hint">${esc(x.note!)}</p>`).join('')}`).join('');
}

interface Row { d: number; radius: number; ok: boolean; closer: number; name: string | null; p: [number, number] | null }

export async function showBuilding(ref: BuildingRef) {
  const my = ++seq;
  current = { ref, seq: my };
  openTab('home');
  if (!root().querySelector('.passport')) root().innerHTML = '<p class="hint">Збираю дані про будинок…</p>';
  try {
    const [city, base] = await Promise.all([loadCity(), loadBase()]);
    const { oid } = ref;
    if (!(oid > 0 && oid < base.n && base.x[oid])) throw new Error('Будівлі з таким номером немає в знімку ГІС Києва');
    const lon = lonOf(base, city, oid), lat = latOf(base, city, oid);
    const [dists, needs, points, manager] = await Promise.all([
      Promise.all(city.services.map((s) => loadDistances(s.id))), loadNeeds(), loadServicePoints(), managerOf(oid), loadAppearance()]);
    if (my !== seq) return;
    const tall = isTall(base, oid), residents = base.residents[oid];
    const rows = new Map<string, Row>();
    city.services.forEach((s, i) => {
      const d = dists[i][oid] * 10, radius = radiusFor(s, tall);
      const area = s.id === 'park';                      // до парку відстань міряно до межі, а не до точки з назвою
      const k = area ? -1 : nearestPoint(points[s.id], lon, lat);
      const p = points[s.id];
      rows.set(s.id, { d, radius, ok: d <= radius, closer: shareCloser(s.quantiles_m, d), name: k >= 0 ? p.name(k) || null : null, p: k >= 0 ? [p.lon[k], p.lat[k]] : null });
    });
    const met = [...rows.values()].filter((r) => r.ok).length;
    const lacks = city.services.filter((s) => !rows.get(s.id)!.ok);
    const district = districtNames(city)[districtOf(base, oid) - 1];
    const label = ref.label ?? ([ref.props?.address ?? ref.props?.addr].filter(Boolean)[0] || 'Будівля без адреси в ГІС');
    const type = base.type[oid] ? cap(TYPE_UK[base.type[oid]]) : '';
    const green = base.green[oid];
    const greenShare = shareCloser(city.green_quantiles, green);

    root().innerHTML = `<div class="passport">
      <h1 id="bld-title">${esc(label)}</h1>
      <p class="sub">${[district && `${esc(district)} район`, esc(type)].filter(Boolean).join(' · ')}</p>
      ${residents ? `<div class="score"><b>${met}</b><span>із ${city.services.length} потреб<br/>у межах норми</span>
          <div class="pips" aria-hidden="true">${city.services.map((s) => `<i class="${rows.get(s.id)!.ok ? 'on' : ''}" data-tip="${esc(s.title)}: ${fmtM(rows.get(s.id)!.d)}"></i>`).join('')}</div></div>
        <p class="sub">${needsPhrase(needs[oid] - 1, city.needs_met.histogram)}</p>` : '<p class="hint">Будівля нежитлова за даними ГІС Києва. Відстані показано для довідки.</p>'}
      ${lacks.length ? `<section class="lacks"><h2>Чого бракує</h2>${lacks.map((s) => {
        const r = rows.get(s.id)!;
        return `<div class="lack-item"><div><b>${esc(s.title)}</b> за ${fmtM(r.d)}, ${s.norm ? 'норма' : 'орієнтир'} ${r.radius} м</div>
          ${PLANNABLE(s.id) ? `<button class="link" data-plan="${s.id}">Де це виправити</button>` : ''}</div>`;
      }).join('')}</section>` : residents ? '<p class="allgood">Усі 13 потреб у межах норми.</p>' : ''}
      <div class="row"><button id="b-lines" class="ghost">Показати найближче на карті</button><button id="b-share" class="ghost">Скопіювати посилання</button></div>
      <section><h2>Усе поруч</h2>${servicesHtml(city.services, rows)}</section>
      <section><h2>Про будинок</h2><table>
        ${residents ? tr('Мешканців, оцінка', `≈ ${people(residents)}`) : ''}
        ${tr('Зелень у радіусі 300 м', `${green} % площі, більше, ніж у ${pct(greenShare)} киян`)}
        ${manager ? tr('Обслуговує', esc(manager)) : ''}
        </table><p class="hint">Мешканців оцінено розподілом населення району за площею житла, це не облік.${manager ? ' Організація з Порталу даних Києва; дані можуть відставати.' : ''}</p></section>
      <details id="b-more"><summary>Дані ГІС і 3D-модель</summary><div id="b-details"><p class="hint">Завантажую…</p></div></details>
      <button id="b-propose" class="ghost">Подати пропозицію щодо цього місця</button></div>`;

    state.selected = { oid, lon, lat };
    drawLinks(lon, lat, rows, city.services, lacks.length > 0 ? lacks.map((s) => s.id) : null);
    root().scrollTop = 0;
    bind(ref, lon, lat, rows, city.services, label, lacks, met);
    if (!ref.label && !ref.props?.address && !ref.props?.addr) void fillAddress(oid, my);
    const url = new URL(location.href); url.searchParams.set('b', String(oid)); history.replaceState(null, '', url);
  } catch (e: any) {
    if (my === seq) root().innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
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

/** Лінії від будинку до найближчих об'єктів: усі або лише те, чого бракує. */
function drawLinks(lon: number, lat: number, rows: Map<string, Row>, services: Service[], only: string[] | null) {
  const lines: any[] = [], points: any[] = [{ p: [lon, lat], color: [29, 92, 75], r: 8, label: '' }];
  for (const s of services) {
    const r = rows.get(s.id)!;
    if (!r.p || (only && !only.includes(s.id)) || r.d >= 2550) continue;
    const color = hexRgb(r.ok ? BAND.best : BAND.worst);
    lines.push({ a: [lon, lat], b: r.p, color });
    points.push({ p: r.p, color, r: 5, label: `${s.title}, ${fmtM(r.d)}` });
  }
  state.overlay = { key: `home:${lon}:${lat}:${only?.join() ?? 'all'}`, lines, points };
  emit();
}

function bind(ref: BuildingRef, lon: number, lat: number, rows: Map<string, Row>, services: Service[], label: string, lacks: Service[], met: number) {
  const $ = (id: string) => document.getElementById(id)!;
  root().querySelectorAll<HTMLElement>('[data-plan]').forEach((b) => b.addEventListener('click', () =>
    window.dispatchEvent(new CustomEvent('kdt:plan', { detail: { service: b.dataset.plan, lon, lat } }))));
  root().querySelectorAll<HTMLElement>('[data-svc]').forEach((b) => b.addEventListener('click', () => void paintService(b.dataset.svc!)));
  $('b-lines').onclick = () => {
    drawLinks(lon, lat, rows, services, null);
    window.dispatchEvent(new CustomEvent('kdt:view', { detail: { lon, lat, zoom: 14.9, pitch: 35 } }));
  };
  $('b-share').onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); toast('Посилання на паспорт скопійовано'); } catch { toast(location.href, 8000); }
  };
  $('b-propose').onclick = () => window.dispatchEvent(new CustomEvent('kdt:propose', { detail: {
    lon, lat, about: label,
    body: residentsText(label, met, services.length, lacks.map((s) => `${s.title.toLowerCase()}: ${fmtM(rows.get(s.id)!.d)} за ${s.norm ? 'норми' : 'орієнтира'} ${rows.get(s.id)!.radius} м`)),
  } }));
  const more = $('b-more') as HTMLDetailsElement;
  more.addEventListener('toggle', () => { if (more.open && !more.dataset.ready) { more.dataset.ready = '1'; void details(ref); } });
}

const residentsText = (label: string, met: number, all: number, lacks: string[]) => (lacks.length
  ? `За адресою ${label} у межах норми ${met} із ${all} щоденних потреб. Поза нормою: ${lacks.join('; ')}. Відстані по прямій, дані платформи «Двійник Києва».` : '');

const GIS_ATTR: Record<string, string> = { floors: 'Поверховість', buildst: 'Стан (код ГІС)', buildmater: 'Матеріал (код ГІС)', buildchar: 'Характеристика', groupname: 'Група об’єктів' };
const SRC: Record<string, string> = { gis: 'поверховість з ГІС Києва', osm: 'поверховість з OpenStreetMap', est: 'оцінка: у ГІС і OSM поверховості немає' };

async function details(ref: BuildingRef) {
  const box = document.getElementById('b-details')!;
  let p: any = ref.props ?? {}, geom: any = null;
  try { const r = await api.objectById('buildings', ref.oid); if (r.feature) { p = { ...r.feature.properties, ...ref.props }; geom = r.feature.geometry; } } catch { /* ГІС не відповіла */ }
  const fl = Number(p.floors) || 1;
  const h = Math.round(heightFor(fl, ref.props?.h || 0) * 10) / 10;
  const gr = groundFor(ref.oid);
  box.innerHTML = `<table>
    ${Object.entries(GIS_ATTR).filter(([k]) => p[k] != null && p[k] !== '').map(([k, t]) => tr(t, esc(p[k]))).join('')}
    ${tr('Висота в моделі', `${h} м${roofShapeFor(ref.oid, fl)[0] !== 'flat' ? ' до карниза' : ''}, ${ref.props?.h ? 'виміряна в OpenStreetMap' : SRC[ref.props?.src ?? 'gis']}`)}
    ${tr('Дах', esc(describeRoof(ref.oid, fl) ?? '—'))}
    ${tr('Вигляд', esc(describeLook(ref.oid, fl) ?? '—'))}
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
