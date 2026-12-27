// Цілі міста: оцінка виконання і готовий файл access/goals.json.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { along, stateOf, tally, type Goal, type Goals } from '../src/goals-core.ts';
import type { Profile } from '../src/profile-core.ts';

const read = (name: string) => JSON.parse(readFileSync(new URL(`../public/access/${name}`, import.meta.url), 'utf8'));
const goals: Goals = read('goals.json'), profile: Profile = read('profile.json');
const g = (base: string, plan: string, fact: string, more: Partial<Goal> = {}): Goal => ({ s: '1', title: '', unit: '%', page: 1, base, plan, fact, ...more });

test('виконано, наближається, не краще', () => {
  assert.equal(stateOf(g('48', '52', '53')), 'met');
  assert.equal(stateOf(g('25,4', '44,4', '41,2')), 'near');
  assert.equal(stateOf(g('48', '52', '47')), 'back');
  assert.equal(stateOf(g('59', '65', '59')), 'back');             // без змін — теж не краще
});

test('показники, які мають зменшуватися', () => {
  assert.equal(stateOf(g('70,2', '65', '69')), 'near');
  assert.equal(stateOf(g('62,8', '59', '64,2')), 'back');
  assert.equal(stateOf(g('54,4', '<25', '44,3')), 'near');
  assert.equal(stateOf(g('<19', '<17', '<17')), 'met');
});

test('план нижчий за базу, але більше — краще', () => {
  assert.equal(stateOf(g('46,3', '40', '47,6', { better: 1 })), 'met');
  assert.equal(stateOf(g('46,3', '40', '39', { better: 1 })), 'back');
});

test('діапазони, тенденції, так / ні, відсутні дані', () => {
  assert.equal(stateOf(g('<11', '11–12', '11,5', { better: -1 })), 'met');
  assert.equal(stateOf(g('0', '45–50', '46')), 'met');
  assert.equal(stateOf(g('503', 'зростання', '437')), 'back');
  assert.equal(stateOf(g('31,5', 'зменшення', '24,8')), 'met');
  assert.equal(stateOf(g('ні', 'ні', 'ні')), 'none');
  assert.equal(stateOf(g('ні', 'так', 'ні')), 'back');
  assert.equal(stateOf(g('71', 'зростання', '–')), 'none');
});

test('шлях від бази до цілі 2027 року', () => {
  assert.equal(along(g('50', '60', '55', { goal: '70' }), '55'), 0.25);
  assert.equal(along(g('70', '60', '65', { goal: '50' }), '65'), 0.25);
  assert.equal(along(g('15', '15', '15', { goal: '15' }), '15'), null);
});

test('файл цілей: напрями, записи чисел, показники карти', () => {
  const ids = new Set(goals.sections.map(([id]) => id)), n = tally(goals.goals);
  assert.equal(goals.goals.length, 164);
  assert.equal(new Set(goals.goals.map((x) => x.title)).size, 164);
  assert.equal(n.met + n.near + n.back + n.none, 164);
  for (const x of goals.goals) {
    assert.ok(ids.has(x.s) && x.title && x.unit && x.page > 2, x.title);
    for (const v of [x.base, x.plan, x.fact, x.goal ?? '–']) assert.match(v, /^([<>≤≥]?\d+(,\d+)?(–\d+)?|–|так|ні|зростання|зменшення|CCC\+|BBB)$/, `${x.title}: ${v}`);
    if (x.map) assert.ok(profile.indicators.some((i) => i.id === x.map) && x.short && x.why && x.goal, x.title);
  }
});
