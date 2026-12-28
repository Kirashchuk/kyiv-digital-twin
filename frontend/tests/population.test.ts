// Населення до 2034 року: нестача укриттів, частка району і готовий файл access/population.json.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { district, populationCsv, shelterGap, type Population } from '../src/population-core.ts';

const read = (name: string) => JSON.parse(readFileSync(new URL(`../public/access/${name}`, import.meta.url), 'utf8'));
const p: Population = read('population.json');

test('варіанти впорядковані, довжина рядів однакова', () => {
  assert.deepEqual([p.years[0], p.years[p.years.length - 1]], [2026, 2034]);
  for (const x of [p.population, p.kindergarten, p.school]) for (const v of p.variants) assert.equal(x[v].length, p.years.length);
  for (const x of [p.population, p.kindergarten, p.school]) p.years.forEach((y, i) => assert.ok(x.low[i] <= x.mid[i] && x.mid[i] <= x.high[i], String(y)));
});

test('нестача укриттів не буває від’ємною', () => {
  const few = { ...p, shelter: { ...p.shelter, capacity: 9e6 } };
  assert.deepEqual(shelterGap(few, 'mid'), { now: 0, then: 0 });
  assert.equal(shelterGap(p, 'mid').now, p.population.mid[0] - p.shelter.capacity);
});

test('райони ті самі, що у профілі, і разом дають місто', () => {
  assert.deepEqual(Object.keys(p.districts).sort(), [...read('profile.json').districts].sort());
  const sum = Object.keys(p.districts).reduce((s, n) => s + district(p, n).then[1], 0);
  assert.ok(Math.abs(sum - p.population.mid[8]) < 1);
  assert.equal(district(p, 'Дніпровський').pupils, null);
});

test('CSV: дев’ять рядів прогнозу, ряд укриттів і заголовок', () => {
  const rows = populationCsv(p).split('\r\n');
  assert.equal(rows.length, 11);
  assert.ok(rows.every((r) => r.split(';').length === 2 + p.years.length));
});
