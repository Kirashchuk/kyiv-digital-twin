// «Стратегія → Черговість»: що будувати першим за наявного бюджету (tools/build_invest.ts → access/invest.json).
// Бюджет, правило й вагу напрямів вибирає людина; прихованого зведеного бала немає, усі припущення написано поруч.
import { addressOf, loadInvest, loadPopulation, plural, type Points } from '../access';
import { basements, investCsv, middle, queue, robustness, SURE, totals, TRIES, usual, type Choice, type Invest, type Item, type Kind, type Rule } from '../invest-core';
import { hexRgb, setPaint } from '../paint';
import { growth, type Population } from '../population-core';
import { num, type Profile } from '../profile-core';
import { esc } from '../state';
import { saveCsv } from './profile';

const NAME: Record<string, string> = { shelter: 'Укриття', water: 'Бювети', stop: 'Зупинки', kindergarten: 'Дитячі садки', school: 'Школи', clinic: 'Амбулаторії',
  playground: 'Дитячі майданчики', park: 'Парки й сквери', recycling: 'Роздільний збір' };
/** Напрями на карті: чотири кольори, які розрізняються й між собою, і на тлі забудови. */
const GROUP: { label: string; color: string; ids: string[] }[] = [
  { label: 'Безпека', color: '#b23f16', ids: ['shelter', 'water'] },
  { label: 'Транспорт', color: '#1c6a86', ids: ['stop'] },
  { label: 'Садки, школи, медицина', color: '#6a4ce2', ids: ['kindergarten', 'school', 'clinic'] },
  { label: 'Двір і довкілля', color: '#3f7a43', ids: ['playground', 'park', 'recycling'] },
];
const colorOf = (id: string) => GROUP.find((g) => g.ids.includes(id))!.color;
const BUDGETS = [100e6, 250e6, 500e6, 1e9, 2.5e9, 5e9];
const WEIGHTS: [number, string][] = [[0, 'не враховувати'], [1, 'звичайна'], [2, 'удвічі більша'], [5, 'у п’ять разів більша']];
const LISTED = 12;
const mln = (v: number) => num(v / 1e6, v < 10e6 ? 1 : 0);
const money = (v: number) => (v >= 999.5e6 ? `${num(v / 1e9, Math.round(v / 1e8) % 10 ? 1 : 0)}\u00a0млрд` : `${mln(v)}\u00a0млн`);
const price = (v: number) => (v >= 1e6 ? `${mln(v)}\u00a0млн` : `${num(v / 1000, v < 20_000 ? 1 : 0)}\u00a0тис.`);
const k1 = (n: number) => num(n / 1000, n < 9950 ? 1 : 0);
const places = (n: number) => `${num(n, 0)} ${plural(n, 'місце', 'місця', 'місць')}`;

let choice: Omit<Choice, 'district'> = { budget: 1e9, rule: 'people', weight: {} };
let shown = '';                                  // напрям у списку й на карті; порожньо — усі
let rev = 0;

/** p і k — профіль і вибрана територія (0 — усе місто). */
export async function renderInvest(el: HTMLElement, p: Profile, k: number) {
  el.innerHTML = '<p class="hint">Складаю чергу…</p>';
  const [d, pop] = await Promise.all([loadInvest(), loadPopulation()]);
  if (el.isConnected) draw(el, d, pop, k ? d.districts.indexOf(p.districts[k - 1]) + 1 : 0);
}

function draw(el: HTMLElement, d: Invest, pop: Population, district: number) {
  const world = usual(d, pop), c: Choice = { ...choice, district }, items = queue(d, world, c), sure = robustness(d, pop, c);
  const rows = totals(d, items), cost = items.reduce((a, x) => a + x.cost, 0), steady = items.filter((x) => sure(x) >= SURE).length;
  if (shown && !rows[d.kinds.findIndex((x) => x.id === shown)].count) shown = '';
  const redraw = () => { const open = [...el.querySelectorAll('details')].map((x) => x.open); draw(el, d, pop, district); el.querySelectorAll('details').forEach((x, i) => { x.open = open[i]; }); };
  const where = district ? `${esc(d.districts[district - 1])} район` : 'Київ';
  el.innerHTML = `<p>Де нові об’єкти наблизять послуги до найбільшої кількості людей, якщо грошей вистачить не на все.</p>
    <div class="fields"><label>Бюджет<select id="i-sum">${BUDGETS.map((b) => `<option value="${b}" ${b === c.budget ? 'selected' : ''}>${money(b)} грн</option>`).join('')}</select></label>
      <label>Правило<select id="i-rule">${([['people', 'Більше людей на гривню'], ['fair', 'Напрямам порівну']] as [Rule, string][]).map(([v, t]) => `<option value="${v}" ${v === c.rule ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
    <div class="stat"><b>${num(items.length, 0)}</b><span><em>${where}: стільки місць у першій черзі, разом ≈\u00a0${money(cost)} грн</em>${num(steady, 0)} з них надійні: лишаються в черзі й за інших цін, прогнозу та ваги напрямів</span></div>
    <table class="district land invest"><thead><tr><td></td><th scope="col">Місць</th><th scope="col">млн грн</th><th scope="col">Стане ближче, тис. людей</th></tr></thead><tbody>
      <tr><th scope="row"><button class="link" data-kind="">Усі напрями</button></th><td>${num(items.length, 0)}</td><td>${mln(cost)}</td><td></td></tr>
      ${rows.map((r) => { const x = d.kinds[r.k]; return `<tr${r.count ? '' : ' class="none"'}><th scope="row"><i style="background:${colorOf(x.id)}"></i>${r.count ? `<button class="link" data-kind="${x.id}" data-tip="${esc(x.about)}">${NAME[x.id]}</button>` : NAME[x.id]}</th><td>${num(r.count, 0)}</td><td>${r.count ? mln(r.cost) : ''}</td><td>${r.count ? k1(r.gain) : ''}</td></tr>`; }).join('')}</tbody></table>
    <p class="hint">Клацніть напрям, щоб побачити його місця. Людей різних напрямів не додаємо: часто це ті самі мешканці.</p>
    ${left(d, world, c, rows[0].count)}
    <h2>${shown ? `${NAME[shown]}: з чого почати` : 'Найкорисніше місце кожного напряму'}</h2>
    <ul class="places" id="i-list"></ul>
    <div class="row">${shown && shown !== 'park' ? '<button id="i-plan" class="ghost">Відкрити в планувальнику</button>' : ''}<button id="i-csv" class="ghost">Уся черга CSV</button></div>
    ${steps(d, world, c)}
    <details><summary>Вага напрямів</summary><p>Що важливіше, вирішує громада й місто, а не розрахунок. Спершу всі напрями рівні.</p>
      <div class="weights">${d.kinds.map((x) => `<label>${NAME[x.id]}<select data-weight="${x.id}">${WEIGHTS.map(([v, t]) => `<option value="${v}" ${v === (c.weight[x.id] ?? 1) ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`).join('')}</div></details>
    ${method(d, pop)}`;

  const visible = shown ? items.filter((x) => d.kinds[x.k].id === shown) : items;
  list(document.getElementById('i-list')!, d, visible, sure);
  el.querySelectorAll<HTMLElement>('[data-kind]').forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.kind === shown)); b.addEventListener('click', () => { shown = b.dataset.kind!; redraw(); }); });
  (document.getElementById('i-sum') as HTMLSelectElement).onchange = (e) => { choice.budget = +(e.target as HTMLSelectElement).value; redraw(); };
  (document.getElementById('i-rule') as HTMLSelectElement).onchange = (e) => { choice.rule = (e.target as HTMLSelectElement).value as Rule; redraw(); };
  el.querySelectorAll<HTMLSelectElement>('[data-weight]').forEach((s) => { s.onchange = () => { choice.weight[s.dataset.weight!] = +s.value; redraw(); }; });
  document.getElementById('i-more')?.addEventListener('click', (e) => { choice.weight.shelter = +(e.target as HTMLElement).dataset.to!; redraw(); });
  document.getElementById('i-csv')!.onclick = () => saveCsv(investCsv(d, items, sure, (id) => NAME[id]), `kyiv-cherhovist-${choice.budget / 1e6}-mln.csv`);
  document.getElementById('i-plan')?.addEventListener('click', () => {
    const s = d.kinds[visible[0].k].sites;
    window.dispatchEvent(new CustomEvent('kdt:plan', { detail: { service: shown, district, sites: visible.slice(0, 10).map((x) => [s.lon[x.i], s.lat[x.i]]) } }));
  });
  paint(d, visible, sure);
}

/** Чому в черзі немає укриттів і що це змінить: рівна вага не означає рівної важливості. */
function left(d: Invest, world: ReturnType<typeof usual>, c: Choice, shelters: number) {
  if (shelters || c.rule !== 'people' || c.weight.shelter === 0) return '';
  const to = WEIGHTS.map(([w]) => w).find((w) => w > (c.weight.shelter ?? 1) && queue(d, world, { ...c, weight: { ...c.weight, shelter: w } }).some((x) => x.k === 0));
  return `<p class="note"><b>Укриттів у цій черзі немає.</b> Місце в укритті коштує ≈\u00a0${price(middle(d.kinds[0].cost))} грн на людину, а майданчик чи контейнери біля дому в багато разів менше. За рівної ваги дешеве перемагає. Якщо захист життя важливіший, це треба задати прямо.
    ${to ? `<button id="i-more" class="ghost" data-to="${to}">Вага укриттів: ${WEIGHTS.find(([w]) => w === to)![1]}</button>` : ''}</p>`;
}

// ------------------------------------------------------------------ список місць
function list(ul: HTMLElement, d: Invest, items: Item[], sure: (x: Item) => number) {
  const top = shown ? items.slice(0, LISTED) : d.kinds.map((_, k) => items.find((x) => x.k === k)).filter((x) => x != null);
  ul.innerHTML = top.map((x, j) => {
    const kind = d.kinds[x.k], s = kind.sites, share = sure(x), n = basements(kind, x.gain);
    const facts = [`≈\u00a0${price(x.cost)} грн`, n > 1 ? `${n} ${plural(n, 'підвал', 'підвали', 'підвалів')}` : '', s.land ? (s.land[x.i] ? 'поруч є резерв землі' : 'вільної землі поруч не видно') : '',
      share >= SURE ? 'надійно' : `спірно: лишається в ${num(100 * share, 0)}\u00a0% перевірок`].filter(Boolean).join(', ');
    return `<li><button data-site="${j}"><b>${k1(x.gain)}\u00a0тис.</b><span>${shown ? '' : `${NAME[kind.id]}: `}<span data-at="${j}">${esc(d.districts[s.district[x.i] - 1])} район</span><em>${facts}</em></span></button></li>`;
  }).join('') + (shown && items.length > top.length ? `<li class="hint">Ще ${places(items.length - top.length)} на карті й у таблиці CSV.</li>` : '');
  top.forEach((x, j) => {
    const s = d.kinds[x.k].sites;
    ul.querySelector<HTMLElement>(`[data-site="${j}"]`)!.onclick = () => window.dispatchEvent(new CustomEvent('kdt:view', { detail: { lon: s.lon[x.i], lat: s.lat[x.i], zoom: 14.6, pitch: 45 } }));
    void addressOf(s.oid[x.i]).then((a) => { const at = ul.querySelector(`[data-at="${j}"]`); if (a && at) at.textContent = `біля ${a}, ${d.districts[s.district[x.i] - 1]} район`; });
  });
}

/** Черга як послідовність: що з'являється з кожним більшим бюджетом. */
function steps(d: Invest, world: ReturnType<typeof usual>, c: Choice) {
  const all = BUDGETS.map((budget) => totals(d, queue(d, world, { ...c, budget })));
  return `<h2>Що додає більший бюджет</h2><div class="scroll-x"><table class="diff steps"><thead><tr><td>Місць у черзі, коли є</td>${BUDGETS.map((b) => `<th scope="col">${money(b).replace('\u00a0', '<br>')}</th>`).join('')}</tr></thead>
    <tbody>${d.kinds.map((x, k) => `<tr><th scope="row">${NAME[x.id]}</th>${all.map((r, j) => `<td class="${BUDGETS[j] === c.budget ? 'on' : ''}">${r[k].count || '·'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function paint(d: Invest, items: Item[], sure: (x: Item) => number) {
  const at = (f: (x: Item) => number) => Float64Array.from(items, f), site = (x: Item) => d.kinds[x.k].sites;
  const rgb = d.kinds.map((x) => hexRgb(colorOf(x.id)));
  const points: Points & { color: (i: number) => [number, number, number] } = { n: items.length, lon: at((x) => site(x).lon[x.i]), lat: at((x) => site(x).lat[x.i]), color: (i) => rgb[items[i].k],
    name: (i) => { const x = items[i]; return `${NAME[d.kinds[x.k].id]}: стане ближче ≈ ${k1(x.gain)} тис. людей\n≈ ${price(x.cost)} грн${sure(x) >= SURE ? '' : ', місце спірне'}`; } };
  const used = GROUP.filter((g) => items.some((x) => g.ids.includes(d.kinds[x.k].id)));
  setPaint(`invest:${shown || 'all'}:${++rev}`, () => null, shown ? `${NAME[shown]}: перша черга` : 'Перша черга вкладень', used.map((g) => [g.color, shown ? NAME[shown] : g.label]),
    'Точка показує центр зони, де об’єкт потрібен, а не готову ділянку', points);
}

// ------------------------------------------------------------------ звідки числа
function method(d: Invest, pop: Population) {
  const fall = (x: Kind) => num(100 * (1 - growth(pop[x.change!].mid)), 0), by = (id: string) => d.kinds.find((x) => x.id === id)!;
  const share = num((100 * choice.budget) / d.budget.capital, 0);
  return `<details><summary>Як пораховано</summary>
    <p><b>Місця.</b> Для кожного напряму двійник шукає точки, від яких пішки в межах норми живе найбільше людей, що зараз мають цю послугу задалеко. Кожна наступна точка рахує лише тих, кому не допомогли попередні. До уваги береться до ${d.max_sites} місць на напрям, кожне для щонайменше ${d.min_gain} людей.</p>
    <p><b>Черга.</b> Кількість людей множиться на вагу напряму й на зміну потреби до 2034 року, а потім ділиться на ціну. Місця беруться за спаданням, доки вистачає бюджету; що не вміщається, пропускається. За правилом «порівну» гроші щоразу отримує напрям, який поки має найменше.</p>
    <p><b>Потреба до 2034 року.</b> За середнім прогнозом дітей у комунальних садках поменшає на ${fall(by('kindergarten'))}\u00a0%, учнів на ${fall(by('school'))}\u00a0%, тож нові садки й школи опускаються в черзі. Числа людей у таблиці при цьому сьогоднішні.</p>
    <p><b>Стійкість.</b> Черга складається ${TRIES} разів: ціни випадкові між нижньою й верхньою, прогноз між нижнім і верхнім, вага кожного напряму від половини до подвійної. «Надійно» означає, що місце лишилося щонайменше у ${num(100 * SURE, 0)}\u00a0% перевірок.</p>
    <p><b>Бюджет.</b> ${money(choice.budget)} грн це ${share === '0' ? 'менше 1' : share}\u00a0% капітальних видатків міста на ${d.budget.year} рік, ${money(d.budget.capital)} грн (<a href="${esc(d.budget.url)}" target="_blank" rel="noopener">${esc(d.budget.title)}</a>).</p>
    <p><b>Чого не враховано.</b> Витрат на утримання, персонал і землю, мереж, власності, вільних місць у наявних школах і садках. Парк пропонується лише там, де видно вільну ділянку від 1 га. Житла, економіки, тепла й метро тут немає: для них не знайдено відкритих цін або це не одна точка на карті. Воєнні й енергетичні об’єкти не розглядаються.</p>
    <p>Модель склав Claude (ШІ), фахівці з бюджету її ще не перевіряли. Ціни взято з окремих прикладів, тож сума показує порядок, а не кошторис.</p></details>
    <details><summary>Ціни й джерела</summary><ul class="prices">${d.kinds.map((x) => `<li><b>${NAME[x.id]}: ${price(x.cost[0])}–${price(x.cost[1])} грн${x.per === 'person' ? ' за місце' : ''}</b>${esc(x.about)}. У розрахунку ${price(middle(x.cost))}. ${x.note ? esc(x.note) : ''}
      ${x.sources.map(([t, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)}</a>`).join('; ')}</li>`).join('')}</ul>
      <p class="hint">Середня ціна береться між крайніми на шкалі відношень. Ціни зібрано ${d.prices_at.split('-').reverse().join('.')}, на зростання цін їх не перераховано.</p></details>`;
}
