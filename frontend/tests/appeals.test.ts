// Звернення до 1551: зведення, порівняння зі стратегією і готовий файл access/appeals.json.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { goalsOf, lastYear, louder, match, OTHER, rows, type Appeals } from '../src/appeals-core.ts';
import type { Goal, Goals } from '../src/goals-core.ts';

const read = (name: string) => JSON.parse(readFileSync(new URL(`../public/access/${name}`, import.meta.url), 'utf8'));
const a: Appeals = read('appeals.json'), goals: Goals = read('goals.json'), city = read('city.json');
const residents = a.districts.map((d) => city.districts[d].population);

const small: Appeals = {
  source: { title: '', url: '' }, districts: ['А', 'Б'],
  themes: [{ id: 'x', title: 'Ікс', goals: ['є'] }, { id: 'y', title: 'Ігрек', goals: [] }],
  contents: [[0, 'що'], [1, 'де']],
  months: [{ month: '2026-01', all: 100, themes: { x: [0, 30, 10], y: [15, 5, 0], other: [40, 0, 0] }, contents: [[0, 40], [1, 20]] }],
};
const goal = (plan: string, fact: string): Goal => ({ s: '1', title: 'є', unit: '%', page: 1, base: '10', plan, fact });

test('частота на 1000 мешканців, місто — без звернень із невідомим районом', () => {
  const [x, y] = rows(small, [1000, 2000]);
  assert.deepEqual(x.rate, [40 / 3, 30, 5]);
  assert.equal(x.share, 0.4);
  assert.deepEqual(x.top, [['що', 40]]);
  assert.equal(y.rate, null);                                    // район відомий лише для чверті
  assert.deepEqual(louder([x, y], 1).map((r) => r.theme.id), ['x']);
  assert.deepEqual(louder([x, y], 2), []);
});

test('частки тем без показника, з виконаним і невиконаним планом', () => {
  const all = rows(small, [1000, 2000]);
  assert.deepEqual(match(all, [goal('20', '25')]), { none: 0.2, met: 0.4, behind: 0 });
  assert.deepEqual(match(all, [goal('20', '15')]), { none: 0.2, met: 0, behind: 0.4 });
});

test('файл: кожен показник теми є серед цілей, суми місяців сходяться', () => {
  for (const t of a.themes) assert.equal(goalsOf(t, goals.goals).length, t.goals.length, t.title);
  assert.equal(lastYear(a).length, 12);
  assert.deepEqual(Object.keys(a.months[0].themes), [...a.themes.map((t) => t.id), OTHER]);
  for (const m of a.months) {
    assert.equal(Object.values(m.themes).flat().reduce((s, n) => s + n, 0), m.all, m.month);
    for (const v of Object.values(m.themes)) assert.equal(v.length, a.districts.length + 1);
  }
  const all = rows(a, residents);
  assert.ok(all.filter((r) => r.rate).length >= 12);
  assert.ok(all[0].share < 0.5 && all[0].count > 100_000);
});
