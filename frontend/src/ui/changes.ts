// «Стратегія → Зміни»: що змінилося й де. Два джерела минулого: щомісячний запис показників (з грудня 2026 року)
// і супутник, який пам'ятає зелень із 2017 року (tools/build_green_history.py).
import { districtNames, districtOf, loadBase, loadCity, loadGreenChange, loadGreenHistory, loadMonth, people, plural } from '../access';
import { changesCsv, homeTest, monthName, move, nextMonth, tally, type GreenHistory } from '../change-core';
import { BAND, hexRgb, setPaint } from '../paint';
import { num, withUnit, type History, type Indicator, type Month, type Profile } from '../profile-core';
import { esc, toast } from '../state';
import { columns, inkOn, ramp } from './charts';
import { saveCsv } from './profile';

const GOOD = hexRgb(BAND.best), BAD = hexRgb(BAND.worst);
let from = '', to = '';                          // місяці, які порівнюємо
const signed = (v: number, digits = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), digits)}`;
/** Мешканців розподілено за площею житла, тож точніше за сотні не показуємо. */
const round = (n: number) => (n < 100 ? Math.round(n) : Math.round(n / 100) * 100);
const span = ([a, b]: [number, number]) => `${a}–${b}`;

function pair(h: History): [Month, Month] | null {
  const m = h.months;
  if (m.length < 2) return null;
  const find = (id: string) => m.find((x) => x.month === id);
  const b = find(to) ?? m[m.length - 1], a = find(from);
  return [a && a.month < b.month ? a : m.filter((x) => x.month < b.month)[0] ?? m[0], b];
}

export async function renderChanges(el: HTMLElement, p: Profile, h: History, k: number) {
  el.innerHTML = '<p class="hint">Завантажую зміни…</p>';
  let g: GreenHistory;
  try { g = await loadGreenHistory(); } catch (e: any) { el.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  if (!el.isConnected) return;
  const two = pair(h);
  el.innerHTML = two ? monthly(p, h, two, k) + green(g, k) : green(g, k) + waiting(h);
  el.insertAdjacentHTML('beforeend', '<div class="row"><button id="c-csv" class="ghost">Таблиця CSV</button></div>');
  const on = (sel: string, fn: (b: HTMLElement) => void) => el.querySelectorAll<HTMLElement>(sel).forEach((b) => b.addEventListener('click', () => fn(b)));
  on('[data-move]', (b) => void paintMove(p.indicators.find((i) => i.id === b.dataset.move)!, h, two!).then((note) => { document.getElementById('c-note')!.textContent = note(k); }).catch((e) => toast(e.message)));
  on('#c-csv', () => void downloadChanges(p, h));
  on('#c-green', () => void paintGreenChange());
  on('[data-place]', (b) => {
    const s = g.places[+b.dataset.place!];
    void paintGreenChange();
    window.dispatchEvent(new CustomEvent('kdt:view', { detail: { lon: s.lon, lat: s.lat, zoom: 15.2, pitch: 40 } }));
  });
  for (const id of ['c-from', 'c-to']) {
    const s = document.getElementById(id) as HTMLSelectElement | null;
    if (s) s.onchange = () => { if (id === 'c-from') from = s.value; else to = s.value; void renderChanges(el, p, h, k); };
  }
}

async function downloadChanges(p: Profile, h: History) {
  try { saveCsv(changesCsv(p, h, await loadGreenHistory()), `kyiv-zminy-${p.month}.csv`); } catch (e: any) { toast(e.message); }
}

// ------------------------------------------------------------------ зелень, 2017–2026
function green(g: GreenHistory, k: number) {
  const lost = g.lost_ha[k], got = g.gained_ha[k], net = got - lost, who = k ? `${g.districts[k - 1]} район` : 'Київ';
  const years = Object.keys(g.lost_by_year);
  const spots = g.places.map((s, i) => ({ s, i })).filter(({ s }) => !k || s.district === k);
  const list = (kind: 'lost' | 'gained', n: number) => spots.filter(({ s }) => s.kind === kind).slice(0, n).map(({ s, i }) =>
    `<li><button data-place="${i}"><b class="${kind === 'lost' ? 'less' : 'more'}">${kind === 'lost' ? '−' : '+'}${num(s.ha, 1)} га</b><span>${s.near ? `біля ${esc(s.near)}` : `${esc(g.districts[s.district - 1])} район`}<em>${k || !s.near ? '' : `${esc(g.districts[s.district - 1])} район, `}${s.year} рік, у радіусі 500 м живе ≈ ${people(round(s.residents))}</em></span></button></li>`).join('');
  const less = list('lost', k ? 6 : 8), more = list('gained', k ? 4 : 5);
  return `<h2>Зелень: ${span(g.before)} проти ${span(g.after)}</h2>
    <div class="stat"><b>${signed(net, 0)} га</b><span><em>${who}: втрачено ${num(lost, 0)} га зелені, з’явилося ${num(got, 0)} га</em>Біля дому зелені помітно поменшало для ${num(g.residents_less[k], 1)}\u00a0% мешканців, побільшало для ${num(g.residents_more[k], 1)}\u00a0%</span></div>
    <div class="row"><button id="c-green" class="ghost">Показати на карті</button></div>
    <h2>Коли зникала зелень, га</h2>
    ${columns(years.map((y) => ({ label: y, value: g.lost_by_year[y][k], tick: y, tip: `${y}: втрачено ${num(g.lost_by_year[y][k], 1)} га, з’явилося ${num(g.gained_by_year[y][k], 1)} га` })), BAND.worst, 'га')}
    ${less ? `<h2>Де зелені поменшало найбільше</h2><ul class="places">${less}</ul>` : ''}
    ${more ? `<h2>Де побільшало</h2><ul class="places">${more}</ul>` : ''}
    ${k ? '' : `<h2>Райони</h2><table class="diff"><thead><tr><td></td><th scope="col">Втрачено, га</th><th scope="col">З’явилося, га</th><th scope="col">Поменшало<br>біля дому</th></tr></thead><tbody>${
      g.districts.map((n, i) => [n, i + 1] as const).sort((a, b) => g.residents_less[b[1]] - g.residents_less[a[1]]).map(([n, i]) =>
        `<tr><th scope="row">${esc(n)}</th><td>${num(g.lost_ha[i], 0)}</td><td>${num(g.gained_ha[i], 0)}</td><td class="${g.residents_less[i] >= 3 ? 'less' : ''}">${num(g.residents_less[i], 1)}\u00a0%</td></tr>`).join('')}</tbody></table>`}
    <p class="hint">Рахується лише стійка зміна: ділянка була зеленою в кожному з трьох літ ${span(g.before)} і в жодному з трьох літ ${span(g.after)}, або навпаки. Окремі зрубані чи посаджені дерева так не помітити. Супутник бачить зміну, але не її причину: це буває забудова, дорога, пересохла трава чи заростання будмайданчика. Похибка методу для міста до ${num(Math.max(g.noise_ha, 0.1), 1)} га.
    «Помітно» означає від ${g.notable} відсоткових пунктів у радіусі 300 м. У списку лише місця, біля яких живе від ${num(g.near_people, 0)} людей. Джерело: ${esc(g.attribution)}.</p>`;
}

const GREEN_ROWS: [string, string][] = [[BAND.worst, 'менше на 10 пунктів і більше'], [BAND.far, 'менше на 3–9 пунктів'], [BAND.ok, 'більше на 3–9 пунктів'], [BAND.best, 'більше на 10 пунктів і більше']];
/** Перший погляд на карту, коли відкрито «Зміни», і кнопка «Показати на карті». */
export async function paintGreenChange() {
  try {
    const [b, v, g] = await Promise.all([loadBase(), loadGreenChange(), loadGreenHistory()]);
    const [worst, far, ok, best] = GREEN_ROWS.map(([c]) => hexRgb(c));
    setPaint('change:green', (o) => { if (!b.residents[o] || !v[o]) return null; const d = v[o] - 128; return d <= -10 ? worst : d <= -g.notable ? far : d >= 10 ? best : d >= g.notable ? ok : null; },
      `Зелень біля дому: ${span(g.before)} → ${span(g.after)}`, GREEN_ROWS, 'Частка площі в радіусі 300 м. Пофарбовано лише будинки, де зміна помітна');
  } catch (e: any) { toast(e.message); }
}

// ------------------------------------------------------------------ показники, місяць за місяцем
function waiting(h: History) {
  const m = h.months[h.months.length - 1].month;
  return `<h2>Показники двійника за місяцями</h2>
    <p>Перший запис зроблено за ${monthName(m)}. Порівняння всіх показників і карта будинків, де щось змінилося, з’являться тут самі, щойно буде запис за ${monthName(nextMonth(m))}.</p>`;
}

function monthly(p: Profile, h: History, [a, b]: [Month, Month], k: number) {
  const pick = (id: string, cur: string, list: Month[]) => `<select id="${id}" aria-label="${id === 'c-from' ? 'Від місяця' : 'До місяця'}">${list.map((m) => `<option value="${m.month}" ${m.month === cur ? 'selected' : ''}>${monthName(m.month)}</option>`).join('')}</select>`;
  const n = p.districts.length, all = p.indicators.map((i) => ({ i, m: move(i, a, b, k) }));
  const up = all.filter((x) => x.m?.trend === 1).length, down = all.filter((x) => x.m?.trend === -1).length;
  const tip = (i: Indicator, q: number) => {
    const who = q ? p.districts[q - 1] : 'Київ', m = move(i, a, b, q);
    return m ? `${who}: ${i.title.toLowerCase()}, було ${withUnit(i, a.values[i.id][q])}, стало ${withUnit(i, b.values[i.id][q])}` : `${who}: для одного з місяців немає свіжих даних`;
  };
  const cell = (i: Indicator, q: number) => {
    const m = move(i, a, b, q), t = m?.trend ? Math.min(1, 0.25 + Math.abs(m.d) / (i.unit === '%' ? 10 : Math.max(1, a.values[i.id][q]) / 2)) : 0;
    const text = !m ? '?' : m.d === 0 ? '·' : signed(m.d, Math.abs(m.d) >= 10 ? 0 : 1);
    return `<td><button data-move="${i.id}" style="background:${m?.trend ? ramp(t, m.trend > 0 ? GOOD : BAD) : 'none'};color:${inkOn(t)}" data-tip="${esc(tip(i, q))}">${text}</button></td>`;
  };
  const val = (i: Indicator, m: Month) => { const v = m.values[i.id]?.[k]; return v == null ? '' : i.unit === '%' ? withUnit(i, v) : num(v, i.digits); };
  const counts = Object.keys(b.counts ?? {}).filter((s) => a.counts?.[s] && a.counts[s] !== b.counts![s]);
  const title = (s: string) => p.indicators.find((i) => i.paint === `svc:${s}` || i.id === s)?.title;
  const body = k
    ? `<table class="district"><thead><tr><td></td><th scope="col">Було</th><th scope="col">Стало</th><th scope="col">Зміна</th></tr></thead><tbody>${all.map(({ i, m }) =>
      `<tr><th scope="row"><button class="link" data-move="${i.id}">${esc(i.title)}</button>${i.unit === '%' ? '' : `<em>${esc(i.unit)}</em>`}</th><td>${val(i, a)}</td><td>${val(i, b)}</td><td class="${m?.trend === 1 ? 'more' : m?.trend === -1 ? 'less' : ''}">${m ? signed(m.d) : 'немає даних'}</td></tr>`).join('')}</tbody></table>`
    : `<div class="scroll-x"><table class="matrix profile"><thead><tr><td></td><th scope="col"><span>Київ</span></th>${p.districts.map((d) => `<th scope="col"><span>${esc(d)}</span></th>`).join('')}</tr></thead><tbody>${p.indicators.map((i) =>
      `<tr><th scope="row">${esc(i.title)}${i.unit === '%' ? '' : `<em>${esc(i.unit)}</em>`}</th>${Array.from({ length: n + 1 }, (_, q) => cell(i, q)).join('')}</tr>`).join('')}</tbody></table></div>
      <ul class="keys"><li><i style="background:${BAND.best}"></i>стало краще</li><li><i style="background:${BAND.worst}"></i>стало гірше</li><li>· без змін</li><li>? немає свіжих даних</li></ul>`;
  return `<h2>Показники двійника за місяцями</h2>
    <p class="months">${pick('c-from', a.month, h.months.filter((m) => m.month < b.month))} → ${pick('c-to', b.month, h.months.slice(1))}</p>
    <div class="stat"><b>${up} / ${down}</b><span><em>${k ? `${esc(p.districts[k - 1])} район` : 'Київ'}: ${up} ${plural(up, 'показник покращився', 'показники покращилися', 'показників покращилися')}, ${down} ${plural(down, 'погіршився', 'погіршилися', 'погіршилися')}</em>Рахується зміна від одного відсоткового пункту</span></div>
    ${body}
    <p id="c-note" class="hint" role="status">Клацніть показник, щоб побачити на карті будинки, де він змінився.</p>
    ${counts.length ? `<p class="hint">Змінилася кількість об’єктів у джерелах: ${counts.map((s) => `${esc((title(s) ?? SERVICE[s] ?? s).toLowerCase())} ${num(a.counts![s], 0)} → ${num(b.counts![s], 0)}`).join('; ')}. Це може бути і новий об’єкт, і повніший облік.</p>` : ''}
    <p class="hint">Мешканці й будинки в розрахунку не змінюються, тож різниця означає зміну послуг, транспорту або їх обліку в джерелах.</p>`;
}
// послуги, які входять у «щонайменше 10 із 13», але окремого рядка в профілі не мають
const SERVICE: Record<string, string> = { water: 'Бювет', stop: 'Зупинка', pharmacy: 'Аптека', grocery: 'Продуктовий магазин', playground: 'Дитячий майданчик' };

/** Будинки, де показник змінився між двома місяцями; повертає підпис із кількістю мешканців для території. */
async function paintMove(i: Indicator, h: History, [a, b]: [Month, Month]): Promise<(k: number) => string> {
  const test = homeTest(i, h.bits ?? []);
  if (!test) return () => `«${i.title}» рахується лише для району загалом, тож будинків на карті немає.`;
  const [base, c, was, now] = await Promise.all([loadBase(), loadCity(), loadMonth(a.month), loadMonth(b.month)]);
  const before = (o: number) => test(was.bits[o], was.level[o]), after = (o: number) => test(now.bits[o], now.level[o]);
  const names = districtNames(c), good = i.better >= 0;
  const got = hexRgb(good ? BAND.best : BAND.worst), lost = hexRgb(good ? BAND.worst : BAND.best);
  const n = Math.min(base.n, was.bits.length, now.bits.length);
  setPaint(`change:${i.id}:${a.month}:${b.month}`, (o) => { if (o >= n || !base.residents[o]) return null; const x = before(o), y = after(o); return x === y ? null : y ? got : lost; },
    `${i.title}: ${monthName(a.month)} → ${monthName(b.month)}`, [[BAND.best, 'стало краще'], [BAND.worst, 'стало гірше']], 'Пофарбовано лише будинки, де показник змінився');
  const sum = tally(n, base.residents, (o) => districtOf(base, o), before, after, names.length);
  return (k) => `${i.title}: стало краще для ≈ ${people(round(good ? sum.got[k] : sum.lost[k]))}, гірше для ≈ ${people(round(good ? sum.lost[k] : sum.got[k]))}.`;
}
