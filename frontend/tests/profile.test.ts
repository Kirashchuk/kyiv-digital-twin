// Стратегічний профіль: порівняння району з містом і готовий файл access/profile.json.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { edge, groups, short, sides, toCsv, type Indicator, type Profile } from '../src/profile-core.ts';

const make = (id: string, better: 1 | -1 | 0, values: number[]): Indicator =>
  ({ id, better, values, dir: 'a', title: id, unit: '%', about: '', src: '', digits: 1, rank: [] });
const profile: Profile = JSON.parse(readFileSync(new URL('../public/access/profile.json', import.meta.url), 'utf8'));

test('краще й гірше залежить від напряму показника', () => {
  assert.ok(edge(make('up', 1, [50, 60, 40]), 1) > 0);
  assert.ok(edge(make('down', -1, [50, 60, 40]), 1) < 0);
  assert.equal(edge(make('text', 0, [50, 60, 40]), 1) + 0, 0);
  assert.equal(edge(make('same', 1, [50, 50, 50]), 1), 0);       // усі райони однакові: не NaN
});

test('сильні й слабкі сторони: без описових показників і дрібних відмінностей', () => {
  const all = [make('a', 1, [50, 70, 40]), make('b', -1, [50, 70, 40]), make('c', 0, [50, 90, 10]), make('d', 1, [50, 50.1, 80])];
  const { strong, weak } = sides(all, 1);
  assert.deepEqual([strong.map((i) => i.id), weak.map((i) => i.id)], [['a'], ['b']]);
});

test('групи для карти: порівну районів, однакові значення разом', () => {
  assert.deepEqual(groups([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
  assert.deepEqual(groups([5, 5, 5, 5, 5]), [0, 0, 0, 0, 0]);
});

test('готовий профіль: кожен район має помітні сторони, числа вміщаються в клітинку', () => {
  profile.districts.forEach((name, n) => {
    const { strong, weak } = sides(profile.indicators, n + 1);
    assert.ok(strong.length + weak.length >= 3, name);
    assert.ok(!strong.some((i) => weak.includes(i)), name);
  });
  for (const i of profile.indicators) for (const v of i.values) assert.ok(short(i, v).length <= 4, `${i.id} ${v}`);
});

test('CSV: рядок на показник, стовпець на район', () => {
  const lines = toCsv(profile).split('\r\n');
  assert.equal(lines.length, 1 + profile.indicators.length);
  assert.equal(lines[0].split(';').length, 8 + profile.districts.length);
});
