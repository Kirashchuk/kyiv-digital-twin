// «Стратегія» → «Цілі»: що місто запланувало на рік, що вийшло і де на карті видно відставання (access/goals.json).
// Числа міста й числа двійника вимірюють різне, тож вони стоять поруч, але не змішуються: виконання оцінюється лише за звітом міста.
import { loadGoals, plural } from '../access';
import { along, show, stateOf, STATES, tally, type Goal, type Goals, type State } from '../goals-core';
import { BAND } from '../paint';
import { withUnit, type Indicator, type Profile } from '../profile-core';
import { esc } from '../state';

export const LOOK: Record<State, { label: string; color: string }> = {
  met: { label: 'план виконано', color: BAND.best }, near: { label: 'краще, ніж було, але менше за план', color: BAND.far },
  back: { label: 'не краще, ніж було', color: BAND.worst }, none: { label: 'оцінити не можна', color: '#bbb8ae' },
};
const URGENT: State[] = ['back', 'near', 'met', 'none'];
let chosen = '';                                 // ціль, яку показує карта: лишається після зміни району

export const dot = (s: State) => `<i class="dot" style="background:${LOOK[s].color}"></i>`;

/** p і k — профіль і вибрана територія (0 — усе місто); show малює показник на карті. */
export async function renderGoals(el: HTMLElement, p: Profile, k: number, showOnMap: (i: Indicator) => void) {
  const d = await loadGoals();
  const mapped = d.goals.filter((g) => g.map).sort((a, b) => URGENT.indexOf(stateOf(a)) - URGENT.indexOf(stateOf(b))), all = tally(d.goals), rated = d.goals.length - all.none;
  el.innerHTML = `<p>За ${d.year} рік місто виконало план за <b>${all.met} із ${rated}</b> показників своєї стратегії, які можна оцінити.</p>
    ${bar(all)}
    <ul class="keys">${STATES.map((s) => `<li><i style="background:${LOOK[s].color}"></i>${LOOK[s].label}: ${all[s]}</li>`).join('')}</ul>
    <h2>Цілі, які видно на карті</h2>
    <p class="hint">Місто звітує лише загалом, без районів. Де ціль найдалі, показує двійник за власним виміром.</p>
    ${mapped.map((g) => card(g, p, k, d.year)).join('')}
    <h2>Усі показники стратегії</h2>
    ${d.sections.map(([id, name]) => section(d, id, name)).join('')}
    <p class="hint">Джерела: <a href="${esc(d.report.url)}" target="_blank" rel="noopener">${esc(d.report.title)}</a>; цілі на 2027 рік: <a href="${esc(d.plan.url)}" target="_blank" rel="noopener">${esc(d.plan.title)}</a>. Обидва документи скановані, числа перенесено вручну. Оцінку виконання порахував двійник, а не місто.</p>`;
  const choose = (id: string) => {
    chosen = id;
    showOnMap(p.indicators.find((i) => i.id === id)!);
    el.querySelectorAll('.goal').forEach((c) => c.classList.toggle('on', !!c.querySelector(`[data-goal="${id}"]`)));
  };
  el.querySelectorAll<HTMLElement>('[data-goal]').forEach((b) => b.addEventListener('click', () => choose(b.dataset.goal!)));
  if (el.isConnected) choose(chosen || mapped[0].map!);
}

function bar(n: Record<State, number>) {
  return `<div class="split" role="img" aria-label="${STATES.map((s) => `${LOOK[s].label}: ${n[s]}`).join(', ')}">${STATES.filter((s) => n[s]).map((s) => `<i style="flex:${n[s]};background:${LOOK[s].color}"></i>`).join('')}</div>`;
}

// ------------------------------------------------------------------ ціль на карті
function card(g: Goal, p: Profile, k: number, year: number) {
  const i = p.indicators.find((x) => x.id === g.map)!, s = stateOf(g);
  const pct = (x: number) => `${(Math.max(0, Math.min(1, x)) * 100).toFixed(1)}%`;
  const fact = along(g, g.fact), plan = along(g, g.plan);
  const order = p.districts.map((name, n) => ({ name, v: i.values[n + 1] })).sort((a, b) => (a.v - b.v) * (i.better || 1));
  const where = k
    ? `${esc(p.districts[k - 1])}: <b>${withUnit(i, i.values[k])}</b>, у місті ${withUnit(i, i.values[0])}, місце ${i.rank[k - 1]} із ${p.districts.length}`
    : `Найдалі ${order.slice(0, 2).map((o) => `${esc(o.name)} (${withUnit(i, o.v)})`).join(' і ')}, у місті ${withUnit(i, i.values[0])}`;
  return `<section class="goal"><h3>${esc(g.short!)}</h3><p class="goal-state">${dot(s)}${LOOK[s].label}</p>
    <div class="way" aria-hidden="true">${plan == null ? '' : `<u style="left:${pct(plan)}"></u>`}${fact == null ? '' : `<i style="left:${pct(fact)};background:${LOOK[s].color}"></i>`}</div>
    <dl><div><dt>2023</dt><dd>${show(g, g.base)}</dd></div><div><dt>план ${year}</dt><dd>${show(g, g.plan)}</dd></div><div><dt>факт ${year}</dt><dd><b>${show(g, g.fact)}</b></dd></div><div><dt>ціль 2027</dt><dd>${g.goal ? show(g, g.goal) : '–'}</dd></div></dl>
    <p class="hint">${esc(g.title)}${/^(%|км)$/.test(g.unit) ? '' : `, ${esc(g.unit)}`}</p>
    <p><button class="link" data-goal="${i.id}">${esc(i.title)}</button> на карті. ${where}.</p>
    <p class="hint">${esc(g.why!)}</p></section>`;
}

// ------------------------------------------------------------------ усі показники за напрямами стратегії
function section(d: Goals, id: string, name: string) {
  const rows = d.goals.filter((g) => g.s === id), n = tally(rows), rated = rows.length - n.none;
  return `<details class="goals"><summary><span>${esc(name)}</span><span>${rated ? `${n.met} із ${rated}` : ''}</span>${bar(n)}</summary>
    <table class="district"><thead><tr><td></td><th scope="col">2023</th><th scope="col">План</th><th scope="col">Факт</th><th scope="col">2027</th></tr></thead><tbody>${rows.map((g) => {
    const s = stateOf(g), tip = [LOOK[s].label, g.note, `Звіт, аркуш ${g.page}`].filter(Boolean).join('. ');
    return `<tr data-tip="${esc(tip)}"><th scope="row">${dot(s)}${esc(g.title)}${g.unit === 'так / ні' ? '' : `<em>${esc(g.unit)}</em>`}${g.note ? `<em>${esc(g.note)}</em>` : ''}</th><td>${esc(g.base)}</td><td>${esc(g.plan)}</td><td><b>${esc(g.fact)}</b></td><td>${esc(g.goal ?? '–')}</td></tr>`;
  }).join('')}</tbody></table><p class="hint">${rows.length} ${plural(rows.length, 'показник', 'показники', 'показників')}. Прочерк: значення в документі немає.</p></details>`;
}
