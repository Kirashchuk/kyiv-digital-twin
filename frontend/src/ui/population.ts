// «Стратегія» → «Населення»: скільком людям і чого бракуватиме до 2034 року. Завжди три варіанти: перепису не було з 2001 року.
import { loadPopulation } from '../access';
import { district, growth, populationCsv, shelterGap, VARIANT, type Paths, type Population } from '../population-core';
import { num, type Indicator, type Profile } from '../profile-core';
import { esc } from '../state';
import { saveCsv } from './profile';

const mln = (n: number, d = 2) => `${num(n / 1e6, d)}\u00a0млн`;
const k1 = (n: number) => num(n / 1000, n < 10_000 ? 1 : 0);
const span = ([a, , b]: number[], f: (n: number) => string = k1) => `${f(a)}–${f(b)}`;
const fall = (path: number[]) => Math.round(100 * (1 - growth(path)));
const COLUMNS: [string, string, string, string, 1 | -1 | 0, number][] = [
  ['population', 'Мешканців,<br>тис.', 'Населення на 01.01.2022', 'тис.', 0, 0],
  ['kids', 'У садках,<br>тис.', 'Вихованці комунальних садків, 2024/25', 'тис.', 0, 1],
  ['class', 'Учнів<br>у класі', 'Учнів у класі, 2024/25', 'у середньому', -1, 1],
];

export async function renderPopulation(el: HTMLElement, p: Profile, k: number, showOnMap: (i: Indicator) => void) {
  const d = await loadPopulation();
  if (!el.isConnected) return;
  el.innerHTML = `${k ? one(d, p.districts[k - 1]) : city(d, p)}
    <h2>Райони: де тісно вже зараз</h2>
    <div class="scroll-x"><table class="diff"><thead><tr><td></td>${COLUMNS.map(([id, t, full]) => `<th scope="col"><button class="link" data-col="${id}" data-tip="${esc(`${full}. Показати на карті`)}">${t}</button></th>`).join('')}</tr></thead>
    <tbody>${p.districts.map((n) => ({ n, x: d.districts[n] })).sort((a, b) => b.x.class - a.x.class).map(({ n, x }) =>
      `<tr><th scope="row">${esc(n)}</th><td>${num(x.population / 1000, 0)}</td><td>${num(x.kids / 1000, 1)}</td><td>${n === 'Дніпровський' ? '30–33' : num(x.class, 1)}</td></tr>`).join('')}</tbody></table></div>
    <p class="hint">Населення за статистикою на 01.01.2022, садки й класи за 2024/25 навчальний рік. Прогнозу за районами немає в жодному відкритому джерелі.</p>
    <div class="row"><button id="p-csv" class="ghost">Таблиця CSV</button></div>
    ${method(d)}`;
  const paint = (id: string) => {
    const [, , title, unit, better, digits] = COLUMNS.find((c) => c[0] === id)!;
    const of = (n: string) => { const v = d.districts[n][id as 'population' | 'kids' | 'class']; return id === 'class' ? v : v / 1000; };
    const vals = p.districts.map(of);
    showOnMap({ id: `population-${id}`, dir: '', title, unit, about: '', src: '', digits, better, values: [vals.reduce((a, b) => a + b, 0), ...vals], rank: [] });
  };
  el.querySelectorAll<HTMLElement>('[data-col]').forEach((b) => b.addEventListener('click', () => paint(b.dataset.col!)));
  document.getElementById('p-csv')!.onclick = () => saveCsv(populationCsv(d), `kyiv-naselennia-${d.years[d.years.length - 1]}.csv`);
  paint('class');
}

// ------------------------------------------------------------------ усе місто
function city(d: Population, p: Profile) {
  const near = p.indicators.find((i) => i.id === 'kindergarten')!.values[0];
  const end = d.years[d.years.length - 1], gap = shelterGap(d, 'mid'), low = shelterGap(d, 'low'), high = shelterGap(d, 'high'), kg = d.kindergarten;
  const n = d.population;
  return `<p>До ${end} року Києву найбільше бракуватиме місць в укриттях. Дітей у садках і школах меншатиме, бо з 2022 року народжується майже вдвічі менше, ніж до 2020-го.</p>
    <h2>Мешканці: ${mln(n.mid[0], 1)} зараз, ${num(n.low[n.low.length - 1] / 1e6, 1)}–${mln(n.high[n.high.length - 1], 1)} у ${end} році</h2>
    ${fan(d.years, n, { unit: 'млн', scale: 1e6, digits: 2, line: { value: d.shelter.capacity, label: `місць в укриттях ${mln(d.shelter.capacity)}` } })}
    <p>Скільки людей живе в місті сьогодні, точно не знає ніхто: оцінки розходяться від ${mln(n.low[0], 2)} до ${mln(n.high[0], 1)}. Ця різниця більша за всі очікувані зміни до ${end} року, тож перше, що потрібно місту, це підрахунок мешканців.</p>
    <h2>Укриття: бракує близько ${mln(gap.now, 1)} місць</h2>
    <p>За ціллю «місце для кожного» зараз бракує від ${num(low.now / 1e6, 1)} до ${mln(high.now, 1)} місць залежно від того, скільки людей у місті. У ${end} році, якщо нових укриттів не буде, бракуватиме від ${num(low.then / 1e6, 1)} до ${mln(high.then, 1)}. Щоб закрити середню нестачу за вісім років, треба додавати близько ${num(Math.round(gap.then / 8000 / 10) * 10, 0)}\u00a0тис. місць щороку.</p>
    <h2>Садки: місць загалом вистачить</h2>
    ${fan([...Object.keys(kg.past).map(Number), ...d.years], kg, { unit: 'тис.', scale: 1000, digits: 1, past: Object.values(kg.past), line: { value: kg.capacity, label: `місць для дітей в укриттях садків ≈ ${k1(kg.capacity)} тис.` } })}
    <p>У ${end} році комунальні садки відвідуватимуть ${span([kg.low[8], 0, kg.high[8]])}\u00a0тис. дітей, зараз ${num(kg.mid[0] / 1000, 1)}\u00a0тис. Верхня межа означає, що місто досягло своєї цілі охоплення, 55\u00a0%. Нестача лишається місцевою: садок у межах норми пішки має лише ${num(near, 1)}\u00a0% мешканців.</p>
    <h2>Школи: учнів поменшає на ${fall(d.school.high)}–${fall(d.school.low)}\u00a0%</h2>
    ${fan(d.years, d.school, { unit: 'тис.', scale: 1000, digits: 0 })}
    <p>До перших класів комунальних шкіл 2026 року прийшло ${num(d.school.first_grade / 1000, 1)}\u00a0тис. дітей, а з 2028 року підуть народжені під час великої війни. Відкритих даних про місткість шкіл немає, тому видно лише зміну кількості учнів.</p>`;
}

// ------------------------------------------------------------------ один район
function one(d: Population, name: string) {
  const x = d.districts[name], f = district(d, name), end = d.years[d.years.length - 1];
  const row = (t: string, a: string, b: string) => `<tr><th scope="row">${t}</th><td>${a}</td><td>${b}</td></tr>`;
  return `<h2>${esc(name)}: орієнтир до ${end} року</h2>
    <table class="diff"><thead><tr><td></td><th scope="col">Зараз</th><th scope="col">${end}</th></tr></thead><tbody>
    ${row('Мешканці, тис.', span(f.now), span(f.then))}
    ${row('Діти в комунальних садках, тис.', num(x.kids / 1000, 1), span(f.kids))}
    ${row('Учні комунальних шкіл, тис.', x.pupils == null ? 'немає даних' : num(x.pupils / 1000, 1), f.pupils ? span(f.pupils) : 'немає даних')}</tbody></table>
    ${x.shelter_pct == null ? '' : `<p>Місць в укриттях вистачає на ${x.shelter_pct}\u00a0% мешканців, у місті на ${num((100 * d.shelter.capacity) / d.population.city_claim, 0)}\u00a0%. Це розрахунок міста від ${mln(d.population.city_claim, 1)} мешканців.</p>`}
    <p class="hint">Розрахунок припускає, що частка району в місті не зміниться. Він не знає про нові квартали, тож для районів, які забудовуються, занижує майбутні потреби. Діти й учні «зараз» за 2024/25 навчальний рік.</p>`;
}

// ------------------------------------------------------------------ діаграма: минуле, середній варіант і смуга між нижнім та верхнім
interface FanOptions { unit: string; scale: number; digits: number; past?: number[]; line?: { value: number; label: string } }
function fan(years: number[], v: Paths, o: FanOptions) {
  const W = 440, H = 190, L = 34, R = 44, T = 14, B = 22, past = o.past ?? [];
  const all = [...past, ...v.low, ...v.high, ...(o.line ? [o.line.value] : [])], steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];
  const top = Math.max(...all) / o.scale, step = steps.find((s) => top / s <= 5)!, max = Math.ceil(top / step) * step;
  const x = (i: number) => L + ((W - L - R) * i) / (years.length - 1), y = (n: number) => T + (H - T - B) * (1 - n / o.scale / max);
  const at = (i: number) => i + past.length, pt = (i: number, n: number) => `${x(i).toFixed(1)},${y(n).toFixed(1)}`;
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step), end = v.mid.length - 1;
  const text = (n: number) => num(n / o.scale, o.digits);
  const tip = (i: number) => (i < past.length ? `${years[i]}: ${text(past[i])} ${o.unit}` : `${years[i]}: ${text(v.mid[i - past.length])} ${o.unit}${v.low[i - past.length] === v.high[i - past.length] ? '' : `, від ${text(v.low[i - past.length])} до ${text(v.high[i - past.length])}`}`);
  const w = (W - L - R) / (years.length - 1), ends = [v.high[end], v.mid[end], v.low[end]].map((n) => y(n) + 4);
  ends[1] = Math.max(ends[1], ends[0] + 12); ends[2] = Math.max(ends[2], ends[1] + 12);
  return `<svg class="fan" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${tip(0)}; ${tip(years.length - 1)}`)}">
    ${ticks.map((t) => `<line class="grid-line" x1="${L}" x2="${W - R}" y1="${y(t * o.scale)}" y2="${y(t * o.scale)}"/><text x="${L - 6}" y="${y(t * o.scale) + 4}" text-anchor="end">${num(t, step < 1 ? 1 : 0)}</text>`).join('')}
    <polygon class="band" points="${[...v.high.map((n, i) => pt(at(i), n)), ...v.low.map((n, i) => pt(at(i), n)).reverse()].join(' ')}"/>
    <polyline class="mid" points="${[...past.map((n, i) => pt(i, n)), ...v.mid.map((n, i) => pt(at(i), n))].join(' ')}"/>
    ${o.line ? `<line class="limit" x1="${L}" x2="${W - R}" y1="${y(o.line.value)}" y2="${y(o.line.value)}"/><text class="limit-t" x="${W - R}" y="${y(o.line.value) - 5}" text-anchor="end">${esc(o.line.label)}</text>` : ''}
    <circle class="dot" cx="${x(years.length - 1)}" cy="${y(v.mid[end])}" r="4"/>
    ${[v.high[end], v.mid[end], v.low[end]].map((n, i) => `<text class="${i === 1 ? 'main' : ''}" x="${W - R + 8}" y="${ends[i]}">${text(n)}</text>`).join('')}
    ${years.map((t, i) => ((years.length - 1 - i) % 2 ? '' : `<text x="${x(i)}" y="${H - 5}" text-anchor="middle">${t}</text>`)).join('')}
    ${years.map((_, i) => `<rect class="hit" x="${x(i) - w / 2}" y="${T}" width="${w}" height="${H - T - B}" data-tip="${esc(tip(i))}"/>`).join('')}</svg>
    <p class="hint">${o.unit === 'млн' ? 'Мільйони мешканців' : 'Тисячі дітей'}. Лінія: середній варіант, смуга: від нижнього до верхнього.</p>`;
}

// ------------------------------------------------------------------ звідки числа
function method(d: Population) {
  const c = d.population.checks, err = Object.entries(d.kindergarten.check).map(([y, e]) => `${num(Math.abs(e), 1)}\u00a0% для ${y} року`).join(' і ');
  return `<details><summary>Як пораховано</summary>
    <p><b>Скільки людей зараз.</b> Нижня оцінка ${mln(d.population.low[0])} це статистика на початок 2022 року. Верхню, ${mln(d.population.city_claim, 1)}, місто бере, коли рахує забезпеченість укриттями. Середню виведено з двох непрямих ознак: кількості учнів (${mln(c.pupils)}) і кількості смертей (${mln(c.deaths)}).</p>
    <p><b>Що буде далі.</b> До населення щороку додаються народження й міграція, віднімаються смерті. Темпи взято з прогнозу KSE Institute для України за трьома варіантами: ${d.variants.map((v) => VARIANT[v]).join(', ')}. Приплив з інших областей узято середній за 2009–2018 роки.</p>
    <p><b>Садки.</b> Комунальні садки відвідує близько ${num(100 * d.kindergarten.rate, 0)}\u00a0% дітей, народжених у Києві 2–5 років тому. Правило, виведене лише з 2023 і 2024 років, помилилося на ${err}.</p>
    <p><b>Школи.</b> Першокласників рахуємо від народжених шість років тому: ${num(100 * d.school.stay.low, 0)}\u00a0% у нижньому варіанті, як 2026 року, і ${num(100 * d.school.stay.high, 0)}\u00a0% у верхньому, як у старших класах зараз. Окремої перевірки на минулих роках немає, тож це найслабша частина розрахунку. Припущення, що до 10-го класу йде 60\u00a0% дев’ятикласників, майже не впливає на підсумок.</p>
    <p><b>Чого не враховано.</b> Наступу чи масової евакуації, нової забудови за районами, приватних садків і шкіл. Місткість укриттів рахує місто; поряд воно звітує про 94\u00a0% забезпеченості, але від якого населення, не пояснює.</p>
    <p>Модель склав Claude (ШІ), демографи її ще не перевіряли.</p>
    <h3>Джерела</h3><ul>${d.sources.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a></li>`).join('')}</ul></details>`;
}
