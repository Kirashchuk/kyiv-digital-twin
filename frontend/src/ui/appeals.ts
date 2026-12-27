// «Стратегія» → «Звернення»: на що скаржаться кияни до 1551 і чи має місто про це показник (access/appeals.json).
// Лише суми за місяцями, темами й районами: адрес у даних платформи немає.
import { loadAppeals, loadCity, loadGoals } from '../access';
import { goalsOf, lastYear, louder, match, OTHER, rows, type Row } from '../appeals-core';
import { stateOf, type Goal } from '../goals-core';
import { num, type Indicator, type Profile } from '../profile-core';
import { esc } from '../state';
import { dot, LOOK } from './goals';

const NAMES = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень', 'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень'];
const monthName = (m: string) => `${NAMES[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
const pct = (x: number) => `${num(100 * x, x < 0.1 ? 1 : 0)}\u00a0%`;
const count = (n: number) => (n >= 10_000 ? `${num(n / 1000, 0)}\u00a0тис.` : num(n, 0));
const rate = (v: number) => num(v, v < 10 ? 1 : 0);
const NETWORK = ['power', 'heat', 'hot', 'cold'];
let opened = '';                                 // відкрита тема: лишається після зміни району

/** p і k — профіль і вибрана територія (0 — усе місто); show фарбує райони за частотою звернень. */
export async function renderAppeals(el: HTMLElement, p: Profile, k: number, showOnMap: (i: Indicator) => void) {
  const [a, goals, city] = await Promise.all([loadAppeals(), loadGoals(), loadCity()]);
  const all = rows(a, a.districts.map((d) => city.districts[d].population)), year = lastYear(a);
  const total = year.reduce((s, m) => s + m.all, 0), rest = year.reduce((s, m) => s + m.themes[OTHER].reduce((x, y) => x + y, 0), 0);
  const network = all.filter((r) => NETWORK.includes(r.theme.id)).reduce((s, r) => s + r.share, 0), m = match(all, goals.goals);
  opened ||= all.find((r) => r.rate)!.theme.id;
  const more = k ? louder(all, k) : [];
  el.innerHTML = `<p>За рік кияни звернулися до 1551 <b>${num(total / 1e6, 2)}\u00a0млн</b> разів, і ${pct(network)} звернень про світло, тепло й воду. Стратегія міста рахує прокладені мережі та їх зношеність, але самих перебоїв не рахує.</p>
    ${k ? `<p>${esc(p.districts[k - 1])}: ${more.length ? `теми, частіші, ніж у місті загалом: ${more.map((r) => `${esc(low(r.theme.title))} (<b>${rate(r.rate![k])}</b>, у місті ${rate(r.rate![0])})`).join(', ')}. Числа тут і нижче на 1000 мешканців за рік.` : 'помітних відмінностей від міста немає.'}</p>` : ''}
    <h2>Чи має місто показник про це</h2>
    <ul class="match"><li><b>${pct(m.none)}</b> звернень у темах, для яких показника в стратегії немає</li><li><b>${pct(m.behind)}</b> у темах, де план ${goals.year} року виконано не за всіма показниками</li><li><b>${pct(m.met)}</b> у темах, де план виконано</li></ul>
    <h2>Теми від найчастішої</h2>
    ${all.map((r) => theme(r, k, p, goals.goals, year.map((x) => x.month), all[0].count)).join('')}
    <p class="hint">Період: ${monthName(year[0].month)} – ${monthName(year[year.length - 1].month)}. До тем не віднесено ${pct(rest / total)} звернень: подяки, загальні питання, рідкісні теми. Звернень про наслідки обстрілів тут немає.</p>
    <p class="hint">Число звернень показує, де люди частіше пишуть, а не де стан гірший: одну аварію можуть повідомити багато мешканців. Теми зі стратегією зіставив двійник, а не місто.</p>
    <p class="hint">Джерело: <a href="${esc(a.source.url)}" target="_blank" rel="noopener">${esc(a.source.title)}</a>, відкриті дані. Платформа зберігає лише суми за районами, без адрес.</p>`;
  const paint = (id: string) => {
    const r = all.find((x) => x.theme.id === id)!;
    if (r.rate) showOnMap({ id: `appeals-${id}`, dir: '', title: `Звернення: ${low(r.theme.title)}`, unit: 'на 1000 мешканців за рік', about: '', src: a.source.title, digits: r.rate[0] < 10 ? 1 : 0, better: -1, values: r.rate, rank: [] });
  };
  el.querySelectorAll<HTMLDetailsElement>('[data-theme]').forEach((d) => d.addEventListener('toggle', () => {
    if (d.open && d.dataset.theme !== opened) { opened = d.dataset.theme!; paint(opened); }
  }));
  if (el.isConnected) paint(opened);
}

const low = (s: string) => s[0].toLowerCase() + s.slice(1);

function theme(r: Row, k: number, p: Profile, goals: Goal[], months: string[], most: number) {
  const g = goalsOf(r.theme, goals), peak = Math.max(...r.months);
  const value = !k ? count(r.count) : r.rate ? rate(r.rate[k]) : '–';
  const order = r.rate && p.districts.map((name, n) => ({ name, v: r.rate![n + 1] })).sort((x, y) => y.v - x.v);
  return `<details class="goals theme" name="appeal-theme" data-theme="${r.theme.id}" ${r.theme.id === opened ? 'open' : ''}><summary><span>${esc(r.theme.title)}</span><span>${value}</span>
      <div class="load" aria-hidden="true"><i style="width:${(100 * r.count / most).toFixed(1)}%"></i></div></summary>
    <p>${count(r.count)} звернень за рік, ${pct(r.share)} від усіх. ${order ? `Найчастіше ${order.slice(0, 2).map((o) => `${esc(o.name)} (${rate(o.v)})`).join(' і ')}, у місті ${rate(r.rate![0])} на 1000 мешканців.` : 'Район у цих зверненнях здебільшого не вказано, тож на карті їх немає.'}</p>
    <div class="monthly" role="img" aria-label="${esc(r.months.map((n, i) => `${monthName(months[i])}: ${n}`).join(', '))}">${r.months.map((n, i) => `<i style="height:${Math.max(2, 100 * n / peak).toFixed(0)}%" data-tip="${esc(`${monthName(months[i])}: ${num(n, 0)}`)}"></i>`).join('')}</div>
    <p class="ends"><span>${monthName(months[0])}</span><span>${monthName(months[months.length - 1])}</span></p>
    <p class="hint">Найчастіше: ${r.top.map(([t, n]) => `${esc(low(t).replace(/хвп/gi, 'холодної води').replace(/гвп/gi, 'гарячої води'))} (${count(n)})`).join('; ')}.</p>
    <h3>Що про це у стратегії міста</h3>
    ${g.length ? g.map((x) => `<p>${dot(stateOf(x))}${esc(x.title)}: ${LOOK[stateOf(x)].label}.</p>`).join('') : '<p>Показника немає.</p>'}
    ${r.theme.note ? `<p class="hint">${esc(r.theme.note)}</p>` : ''}</details>`;
}
