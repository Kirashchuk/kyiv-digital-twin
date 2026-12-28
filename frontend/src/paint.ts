// Аналіз на карті: фарбує будинки за даними (state.paint) і показує легенду. Кольори — дві гілки від норми:
// синя в межах норми, помаранчева поза нею; їх розрізняють і люди з порушенням сприйняття кольорів.
import { districtOf, loadBase, loadCity, loadDistances, loadNeeds, loadServicePoints, loadTransitLevels, radiusFor, radiusText, type Points } from './access';
import { groups, num, type Indicator } from './profile-core';
import { emit, state, type Squares } from './state';

type RGB = [number, number, number];
export const hexRgb = (h: string): RGB => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };

export const BAND = { best: '#1c6a86', ok: '#a6cfdc', far: '#ee9c5c', worst: '#b23f16' } as const;
export const GREEN_STEPS = ['#efe9d8', '#d3dcb4', '#a9c386', '#74a25f', '#3f7a43'];
const GREEN_AT = [20, 35, 50, 65];
/** Групи типів забудови для карти й діаграми: коди типів (city.json types), назва, колір. */
export const TYPE_GROUPS: { codes: number[]; label: string; color: string }[] = [
  { codes: [1], label: 'Садибна забудова', color: '#257de0' },
  { codes: [2], label: 'Історична забудова', color: '#f47230' },
  { codes: [3], label: 'Сталінки та подібні, 3–8 поверхів', color: '#00b894' },
  { codes: [4], label: 'Хрущовки та подібні, 4–5 поверхів', color: '#f2a600' },
  { codes: [5], label: 'Секційні будинки, 6–10 поверхів', color: '#ee7fac' },
  { codes: [6, 7], label: 'Секційні й вежі, 11–17 поверхів', color: '#008a17' },
  { codes: [8], label: 'Від 18 поверхів', color: '#6a4ce2' },
  { codes: [9], label: 'Інші багатоквартирні', color: '#a8a49a' },
];
export const FLOOR_LEGEND: [string, string][] = [['#ded9ce', 'до 5'], ['#cdbea0', '6–11'], ['#b29268', '12–19'], ['#8b603e', 'від 20']];

let legend: { title: string; rows: [string, string][]; note?: string } | null = null;

export function setPaint(key: string, color: (oid: number) => RGB | null, title: string, rows: [string, string][], note?: string, points?: Points, cells?: Squares) {
  state.paint = { key, color, rows, points, cells };
  legend = { title, rows, note };
  state.enabled.add('buildings');
  renderLegend();
  emit();
}

export function clearPaint() {
  if (!state.paint && state.realistic) return;
  state.paint = null; state.realistic = true; legend = null;
  renderLegend();
  window.dispatchEvent(new CustomEvent('kdt:paint-cleared'));
  emit();
}

function renderLegend() {
  const el = document.getElementById('legend')!;
  const l = legend;
  el.hidden = !l;
  document.body.classList.toggle('analytic', !!l);
  if (!l) return;
  el.innerHTML = `<div class="lg-head"><b>${l.title}</b><button id="lg-close" title="Повернути звичайний вигляд" aria-label="Прибрати фарбування">×</button></div>
    <ul>${l.rows.map(([c, t]) => `<li><i style="background:${c}"></i>${t}</li>`).join('')}</ul>${state.paint?.points?.color ? '' : '<p class="far-only">Кружок: квартал 300 м, розмір за кількістю мешканців, колір за більшістю</p>'}${l.note ? `<p>${l.note}</p>` : ''}`;
  document.getElementById('lg-close')!.onclick = clearPaint;
}

/** Відстань до послуги відносно норми. */
export async function paintService(id: string) {
  const [c, b, d, pts] = await Promise.all([loadCity(), loadBase(), loadDistances(id), loadServicePoints()]);
  const s = c.services.find((x) => x.id === id)!;
  const col = { best: hexRgb(BAND.best), ok: hexRgb(BAND.ok), far: hexRgb(BAND.far), worst: hexRgb(BAND.worst) };
  const lo = s.near[0], same = lo === s.near[1];
  setPaint(`svc:${id}`, (o) => {
    if (!b.residents[o]) return null;
    const m = d[o] * 10, r = radiusFor(s, b, o);
    return m <= r / 2 ? col.best : m <= r ? col.ok : m <= 2 * r ? col.far : col.worst;
  }, `${s.title}: скільки йти від будинку`, [
    [BAND.best, same ? `до ${lo / 2} м` : 'до половини норми'], [BAND.ok, same ? `до ${lo} м — у межах ${s.norm ? 'норми' : 'орієнтира'}` : `у межах норми: ${radiusText(s)}`],
    [BAND.far, same ? `до ${2 * lo} м` : 'до двох норм'], [BAND.worst, 'ще далі'],
  ], s.norm ?? 'Радіус — орієнтир платформи, а не вимога норм', id === 'park' ? undefined : pts[id]);
}

export async function paintNeeds() {
  const [b, n] = await Promise.all([loadBase(), loadNeeds()]);
  const cols = [BAND.worst, BAND.far, '#f0dcb4', BAND.ok, BAND.best].map(hexRgb);
  setPaint('needs', (o) => { if (!b.residents[o]) return null; const v = n[o] - 1; return cols[v >= 13 ? 4 : v >= 11 ? 3 : v >= 9 ? 2 : v >= 7 ? 1 : 0]; },
    'Скільки з 13 послуг поруч', [[BAND.best, 'усі 13'], [BAND.ok, '11–12'], ['#f0dcb4', '9–10'], [BAND.far, '7–8'], [BAND.worst, 'до 6']]);
}

/** Кольори рівнів транспортної доступності 0–6: на карті, у паспорті й на діаграмах. */
export const LEVEL_COLOR = [BAND.worst, BAND.worst, BAND.far, '#f0dcb4', BAND.ok, BAND.best, BAND.best];

/** Рівень транспортної доступності; фарбує всі будівлі, а не лише житлові: на роботу й у лікарню теж треба доїхати. */
export async function paintTransit(noPower = false) {
  const l = await loadTransitLevels(), v = noPower ? l.noPower : l.level, cols = LEVEL_COLOR.map(hexRgb);
  setPaint(noPower ? 'transit:off' : 'transit', (o) => (v[o] ? cols[v[o] - 1] : null), noPower ? 'Доступність без трамваїв і тролейбусів' : 'Транспортна доступність будівель', [
    [BAND.best, '5–6, дуже добра'], [BAND.ok, '4, добра'], ['#f0dcb4', '3, середня'], [BAND.far, '2, слабка'], [BAND.worst, '0–1, дуже слабка або немає'],
  ], 'Скільки маршрутів поруч, як далеко до зупинки і як часто вони їздять у будень із 7:00 до 9:00');
}

export async function paintTypes() {
  const b = await loadBase();
  const by = new Map<number, RGB>();
  for (const g of TYPE_GROUPS) for (const c of g.codes) by.set(c, hexRgb(g.color));
  setPaint('types', (o) => by.get(b.type[o]) ?? null, 'Тип житлової забудови', TYPE_GROUPS.map((g) => [g.color, g.label]),
    'Оцінка за формою, розміром і поверховістю: року побудови у відкритих даних немає');
}

export async function paintGreen() {
  const b = await loadBase();
  const cols = GREEN_STEPS.map(hexRgb);
  setPaint('green', (o) => { if (!b.residents[o]) return null; const v = b.green[o]; let i = 0; while (i < 4 && v >= GREEN_AT[i]) i++; return cols[i]; },
    'Зелень у радіусі 300 м від будинку', [[GREEN_STEPS[0], 'менше 20 % площі'], [GREEN_STEPS[1], '20–35 %'], [GREEN_STEPS[2], '35–50 %'], [GREEN_STEPS[3], '50–65 %'], [GREEN_STEPS[4], 'понад 65 %']],
    'Дерева, кущі й трава на знімках Sentinel-2');
}

export function paintFloors() {
  state.paint = null; state.realistic = false;
  legend = { title: 'Поверховість', rows: FLOOR_LEGEND };
  renderLegend();
  emit();
}

/** Лише один район (решта — тло): для порівняння районів. */
export async function paintDistrict(k: number, title: string) {
  const b = await loadBase();
  const on = hexRgb(BAND.ok);
  setPaint(`district:${k}`, (o) => (districtOf(b, o) === k && b.residents[o] ? on : null), title, [[BAND.ok, 'житлові будинки району']]);
}

const VALUE_STEPS = ['#e9e3d3', '#c3d8d8', '#8fbcc6', '#4d92a6', '#1c5a73'];
/** Райони за значенням показника: темніше — більше. Без «добре» й «погано», бо частина показників лише описує місто. */
export async function paintDistricts(i: Indicator, city: string[], order: string[]) {
  const b = await loadBase();
  const vals = i.values.slice(1), g = groups(vals), cols = VALUE_STEPS.map(hexRgb);
  const at = city.map((n) => cols[g[order.indexOf(n)]] ?? null);      // номер району в base.kdt → колір
  setPaint(`profile:${i.id}`, (o) => at[districtOf(b, o) - 1] ?? null, `${i.title}, ${i.unit}`, VALUE_STEPS.flatMap((c, s): [string, string][] => {
    const own = vals.filter((_, n) => g[n] === s).sort((x, y) => x - y);
    return own.length ? [[c, [...new Set([own[0], own[own.length - 1]].map((v) => num(v, i.digits)))].join('–')]] : [];
  }), 'Колір однаковий для всього району: середнє значення');
}
