// Зміни в часі: порівняння місяців, показник для одного будинку, готові файли access/history.json і green-history.json.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { changesCsv, homeTest, monthName, move, nextMonth, tally, type GreenHistory } from '../src/change-core.ts';
import type { History, Month, Profile } from '../src/profile-core.ts';

const file = (f: string) => readFileSync(new URL(`../public/access/${f}`, import.meta.url));
const profile: Profile = JSON.parse(file('profile.json').toString()), history: History = JSON.parse(file('history.json').toString());
const green: GreenHistory = JSON.parse(file('green-history.json').toString());
const month = (values: Record<string, number[]>, stale: string[] = []): Month => ({ month: '2027-01', date: '', values, stale });

test('краще чи гірше: напрям показника, дрібні зміни, застарілі дані', () => {
  const up = { id: 'a', unit: '%', better: 1 as const }, down = { ...up, better: -1 as const };
  assert.deepEqual(move(up, month({ a: [50] }), month({ a: [52.3] }), 0), { d: 2.3, trend: 1 });
  assert.equal(move(down, month({ a: [50] }), month({ a: [52.3] }), 0)!.trend, -1);
  assert.equal(move(up, month({ a: [50] }), month({ a: [50.9] }), 0)!.trend, 0);
  assert.equal(move({ ...up, better: 0 }, month({ a: [50] }), month({ a: [70] }), 0)!.trend, 0);
  assert.equal(move({ ...up, unit: 'на 1000 осіб' }, month({ a: [10] }), month({ a: [10.6] }), 0)!.trend, 1);
  assert.equal(move(up, month({ a: [50] }), month({ a: [60] }, ['a']), 0), null);
  assert.equal(move(up, month({}), month({ a: [60] }), 0), null);          // показник з'явився пізніше
});

test('назви місяців і наступний місяць', () => {
  assert.equal(monthName('2026-12'), 'грудень 2026');
  assert.deepEqual([nextMonth('2026-12'), nextMonth('2027-01')], ['2027-01', '2027-02']);
});

test('хто здобув і хто втратив', () => {
  const was = [false, true, false, true], now = [false, false, true, true];
  assert.deepEqual(tally(4, [0, 10, 20, 40], (o) => (o < 2 ? 1 : 2), (o) => was[o], (o) => now[o], 2), { got: [20, 0, 20], lost: [10, 10, 0] });
});

test('запис по будинках дає ті самі частки, що й history.json', () => {
  const city = JSON.parse(file('city.json').toString()), n: number = city.objectids, base = gunzipSync(file('base.kdt'));
  for (const m of history.months) {
    const raw = gunzipSync(file(`months/${m.month}.kdt`));
    assert.equal(raw.length, 3 * n);
    for (const i of profile.indicators) {
      const ok = homeTest(i, history.bits!);
      if (!ok || m !== history.months[history.months.length - 1]) continue;   // мешканці в base.kdt — нинішні
      let all = 0, yes = 0;
      for (let o = 1; o < n; o++) { const r = base.readUInt16LE(4 * n + 2 * o); all += r; if (r && ok(raw.readUInt16LE(2 * o), raw[2 * n + o])) yes += r; }
      assert.ok(Math.abs((100 * yes) / all - m.values[i.id][0]) < 0.11, `${i.id}: ${(100 * yes) / all} і ${m.values[i.id][0]}`);
    }
  }
});

test('зелень: суми районів і років сходяться з містом, похибка мала, місця лише біля житла', () => {
  for (const v of [green.lost_ha, green.gained_ha]) assert.ok(Math.abs(v.slice(1).reduce((a, b) => a + b, 0) - v[0]) < 1);
  for (const [by, v] of [[green.lost_by_year, green.lost_ha], [green.gained_by_year, green.gained_ha]] as const) assert.ok(Math.abs(Object.values(by).reduce((a, y) => a + y[0], 0) - v[0]) < 1);
  assert.ok(green.noise_ha < 0.02 * green.lost_ha[0]);
  assert.deepEqual(green.districts, profile.districts);
  for (const s of green.places) assert.ok(s.residents >= green.near_people && s.ha >= 1 && s.district >= 1, s.near ?? '');
  const v = gunzipSync(file('green-change.kdt'));
  assert.equal(v.length, JSON.parse(file('city.json').toString()).objectids);
});

test('CSV: рядок на показник у кожному місяці й чотири рядки про зелень', () => {
  const lines = changesCsv(profile, history, green).split('\r\n');
  assert.equal(lines.length, 1 + 4 + history.months.length * profile.indicators.length);
  assert.ok(lines.every((l) => l.split(';').length === 15), lines[0]);
});
