// «Стратегія → Де рости»: де місто може рости, а де ні (tools/build_land.py → access/land.json, land.kdt).
// Промзони показано лише частками у квадратах 250 м, без назв і контурів; закриті об'єкти зараховано до зайнятих земель.
import { loadLand, loadLandCells, people } from '../access';
import { KINDS, landCsv, LIMITS, limitsOf, reserveOf, roundHa, verdict, type Kind, type Land, type Verdict } from '../land-core';
import { BAND, hexRgb, setPaint } from '../paint';
import { num, type Profile } from '../profile-core';
import { esc, toast } from '../state';
import { saveCsv } from './profile';

const LOOK: Record<Verdict, { color: string; label: string }> = {
  ready: { color: BAND.best, label: 'резерв: обмежень не виявлено, транспорт добрий' },
  later: { color: BAND.ok, label: 'резерв, але спершу потрібен транспорт' },
  limited: { color: BAND.far, label: 'резерв з обмеженнями' },
  closed: { color: '#a9c386', label: 'не можна: вода, заповідне, ліс, парк' },
};
const KIND: Record<Kind, { title: string; about: string }> = {
  industry: { title: 'Промзони', about: 'Діючі й колишні підприємства, склади. Частина працює й має працювати далі' },
  garages: { title: 'Гаражі', about: 'Гаражні кооперативи' },
  vacant: { title: 'Вільні ділянки', about: 'Луки, пустища й поля від 1 га без будівель. Значна частина лежить біля води, на околицях' },
};
const SHARE: [string, string, number][] = [['#c3d8d8', 'до чверті площі', 5], ['#4d92a6', 'від чверті до половини', 25], ['#1c5a73', 'понад половину', 50]];
const PLAN = 'https://kyivgenplan.grad.gov.ua/wp-content/uploads/2014/11/%D0%9E%D0%A1%D0%9D%D0%9E%D0%92%D0%9D%D0%86-%D0%9F%D0%9E%D0%9B%D0%9E%D0%96%D0%95%D0%9D%D0%9D%D0%AF-%D0%BF%D1%80%D0%BE%D0%B5%D0%BA%D1%82%D1%83-%D0%93%D0%95%D0%9D%D0%9F%D0%9B%D0%90%D0%9D%D0%A3-10.03.2020.pdf';
const PLAN_RESERVE = 5906;                       // га, проєкт Генплану, табл. 3.2, «Всього»
const ha = (v: number) => { const r = roundHa(v); return num(r, r < 10 && r % 1 ? 1 : 0); };
const round = (n: number) => Math.round(n / 1000) * 1000;
const pct = (a: number, b: number) => { const v = (100 * a) / Math.max(b, 1e-9); return `${num(v, v < 10 ? 1 : 0)}\u00a0%`; };
let mode: 'all' | Kind = 'all';

/** p і k — профіль і вибрана територія (0 — усе місто). */
export async function renderLand(el: HTMLElement, p: Profile, k: number) {
  el.innerHTML = '<p class="hint">Завантажую території…</p>';
  const d = await loadLand();
  if (!el.isConnected) return;
  const t = d.total, all = t.all[k], city = d.city_ha[k], c = d.classes, closed = c.water[k] + c.nature[k] + c.green[k], who = k ? `${esc(p.districts[k - 1])} район` : 'Київ';
  const parts: [string, string, number][] = [[LOOK.closed.color, 'не можна: вода, заповідне, ліси, парки', closed], ['#d6d1c4', 'зайнято', c.used[k]], ['#8f8a7c', 'уже будується', c.building[k]], [BAND.best, 'можливий резерв', all]];
  const cells = (r: { all: number[]; free: number[]; ready: number[] }, i: number) => `<td>${ha(r.all[i])}</td><td>${ha(r.free[i])}</td><td><b>${ha(r.ready[i])}</b></td>`;
  const head = (first: string) => `<thead><tr><td>${first}</td><th scope="col">Усього</th><th scope="col">Без обмежень</th><th scope="col">І добрий транспорт</th></tr></thead>`;
  const near = (m: string) => people(round(d.near_industry[m][k]));
  el.innerHTML = `<p>${who} має ≈\u00a0<b>${ha(all)}\u00a0га</b> можливого резерву для розвитку поза зеленню й житлом: ${pct(all, city)} площі. На ${ha(t.free[k])}\u00a0га обмежень не виявлено, але добрий громадський транспорт є лише на <b>${ha(t.ready[k])}\u00a0га</b> з них.</p>
    <div class="split" role="img" aria-label="${esc(parts.map(([, n, v]) => `${n} ${pct(v, city)}`).join(', '))}">${parts.map(([color, n, v]) => `<i style="width:${((100 * v) / city).toFixed(2)}%;background:${color}" data-tip="${esc(`${n}: ${ha(v)} га, ${pct(v, city)}`)}"></i>`).join('')}</div>
    <ul class="keys">${parts.map(([color, n, v]) => `<li><i style="background:${color}"></i>${n}: ${pct(v, city)}</li>`).join('')}</ul>
    <h2>З чого складається резерв, га</h2>
    <table class="district land">${head('')}<tbody>
      <tr><th scope="row"><button class="link" data-land="all">Разом</button></th>${cells(t, k)}</tr>
      ${KINDS.map((x) => `<tr><th scope="row"><button class="link" data-land="${x}" data-tip="${esc(KIND[x].about)}">${KIND[x].title}</button></th>${cells(d.reserve[x], k)}</tr>`).join('')}</tbody></table>
    <p class="hint">Клацніть рядок, щоб побачити його на карті. «Добрий транспорт» означає рівень ${d.rules.good_level}–6 із 6 біля найближчої будівлі.</p>
    <h2>Що стримує</h2>
    <ul class="match">${LIMITS.map(([, id]) => [d.limits[id][k], limitText(d)[id]] as const).filter(([v]) => v >= 0.5).sort((a, b) => b[0] - a[0]).map(([v, text]) => `<li><b>${ha(v)}\u00a0га</b> ${text}</li>`).join('')}</ul>
    <h2>Хто живе біля промзон</h2>
    <p>Не далі за 100 м від промзони живе ≈\u00a0<b>${near('100')}</b>, не далі за 300 м ≈\u00a0${near('300')}. Оновлення промзон змінює не лише саму територію, а й умови для цих людей.</p>
    ${k ? '' : `<h2>Райони, га</h2><table class="district land">${head('')}<tbody>${p.districts.map((n) => [n, d.districts.indexOf(n) + 1] as const).sort((a, b) => t.all[b[1]] - t.all[a[1]]).map(([n, i]) =>
      `<tr><th scope="row">${esc(n)}</th>${cells(t, i)}</tr>`).join('')}</tbody></table>`}
    <h2>Чого це не показує</h2>
    <p>Резерв тут означає лише, що відкриті дані не забороняють забудову. Функціонального зонування, власників ділянок, мереж, меж історичних ареалів і рівня паводків у відкритих даних не знайдено. Перед рішенням кожну ділянку треба перевіряти.</p>
    ${k ? '' : `<p class="hint">Для звірки: <a href="${PLAN}" target="_blank" rel="noopener">проєкт Генплану 2020 року</a> називає ${num(PLAN_RESERVE, 0)}\u00a0га внутрішнього резерву, але складає його інакше, зокрема з лісопарків. Наша оцінка залежить від припущень: без обмежень ${ha(d.range.free[0])}–${ha(d.range.free[1])}\u00a0га, з добрим транспортом ${ha(d.range.ready[0])}–${ha(d.range.ready[1])}\u00a0га.</p>`}
    <p class="hint">Квадрати на карті мають сторону ${d.grid.cell_m} м; назв підприємств немає. Об’єкти, які під час війни не показують, зараховано до зайнятих земель. Джерела: ГІС Києва, «Київзеленбуд», © учасники OpenStreetMap через Overture Maps (${esc(d.overture)}).</p>
    <div class="row"><button id="l-csv" class="ghost">Таблиця CSV</button></div>`;
  const mark = () => el.querySelectorAll<HTMLElement>('[data-land]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.land === mode)));
  el.querySelectorAll<HTMLElement>('[data-land]').forEach((b) => b.addEventListener('click', () => { mode = b.dataset.land as typeof mode; mark(); void paintLand(); }));
  document.getElementById('l-csv')!.onclick = () => saveCsv(landCsv(d), `kyiv-terytorii-${d.generated_at.slice(0, 10)}.csv`);
  mark();
}

const limitText = (d: Land): Record<keyof Land['limits'], string> => ({
  shore: `біля води: смуга ${d.rules.shores.small}–${d.rules.shores.large} м за ст. 88 Водного кодексу. У місті її межі уточнює містобудівна документація`,
  heritage: `на території пам’яток і за ${d.rules.around_monument} м від них`,
  sanitary: `гаражів і вільних ділянок ближче ${d.rules.away_industry} м до промзони. Справжній відступ від 50 до 1000 м залежить від класу підприємства, а він невідомий`,
  cemetery: `ближче ${d.rules.away_cemetery} м до кладовищ. Це орієнтир платформи`,
});

/** Квадрати на карті: усі рішення разом або один вид резерву. */
export async function paintLand() {
  try {
    const [d, c] = await Promise.all([loadLand(), loadLandCells()]);
    const rgb = Object.fromEntries(Object.entries(LOOK).map(([v, l]) => [v, hexRgb(l.color)])) as Record<Verdict, [number, number, number]>;
    const steps = SHARE.map(([color, , from]) => [hexRgb(color), from] as const).reverse(), only = mode === 'all' ? null : c[mode];
    const color = (i: number) => { if (only) return steps.find(([, from]) => only[i] >= from)?.[0] ?? null; const v = verdict(c, i, d.rules.good_level); return v && rgb[v]; };
    const [w, s] = d.grid.origin, [dx, dy] = d.grid.step, area = d.grid.cell_m ** 2 / 1e6;      // га на 1 %
    const at: number[] = [];
    for (let i = 0; i < c.n; i++) if (color(i)) at.push(i);
    const text = (i: number) => {
      const r = reserveOf(c, i);
      if (r < 5) return LOOK.closed.label[0].toUpperCase() + LOOK.closed.label.slice(1);
      const kinds = KINDS.filter((x) => c[x][i] >= 5).map((x) => `${KIND[x].title.toLowerCase()} ${ha(c[x][i] * area)} га`).join(', ');
      const lim = limitsOf(c.flags[i]);
      return `Резерв: ${kinds}\nТранспорт поруч: рівень ${c.level[i]} із 6${lim.length ? `\nПеревірити: ${lim.join(', ')}` : ''}`;
    };
    setPaint(`land:${mode}`, () => null, only ? `${KIND[mode as Kind].title}: частка площі квадрата` : 'Де місто може рости', only ? SHARE.map(([a, b]) => [a, b]) : Object.values(LOOK).map((l) => [l.color, l.label]),
      only ? undefined : 'Без кольору: зайнято. Це підстава для перевірки, а не дозвіл на забудову',
      undefined, { at, text, color: (i) => color(i)!, box: (i) => { const x = w + (i % d.grid.nx) * dx, y = s + Math.floor(i / d.grid.nx) * dy; return [x, y, x + dx, y + dy]; } });
  } catch (e: any) { toast(e.message); }
}
