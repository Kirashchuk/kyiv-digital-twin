// Територія для розвитку: рішення для квадрата, обмеження, таблиця й готові файли access/land.json, land.kdt.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { KINDS, landCsv, limitsOf, readCells, reserveOf, roundHa, verdict, type Cells, type Land } from '../src/land-core.ts';

const file = (f: string) => readFileSync(new URL(`../public/access/${f}`, import.meta.url));
const land: Land = JSON.parse(file('land.json').toString()), cells = readCells(new Uint8Array(gunzipSync(file('land.kdt'))), land.grid);
const one = (v: Partial<Record<keyof Cells, number>>): Cells => ({ n: 1, ...Object.fromEntries(['district', 'closed', 'industry', 'garages', 'vacant', 'free', 'level', 'flags'].map((k) => [k, Uint8Array.of(v[k as keyof Cells] ?? (k === 'district' ? 1 : 0))])) }) as Cells;

test('рішення для квадрата: обмеження важливіші за транспорт, дрібний резерв не рахується', () => {
  assert.equal(verdict(one({ industry: 60, free: 55, level: 5 }), 0, 4), 'ready');
  assert.equal(verdict(one({ industry: 60, free: 55, level: 3 }), 0, 4), 'later');
  assert.equal(verdict(one({ vacant: 60, free: 20, level: 6 }), 0, 4), 'limited');
  assert.equal(verdict(one({ garages: 10, free: 10, level: 6 }), 0, 4), null);
  assert.equal(verdict(one({ garages: 10, free: 10, level: 6, closed: 70 }), 0, 4), 'closed');
  assert.equal(verdict(one({ industry: 90, free: 90, level: 6, district: 0 }), 0, 4), null);       // за межею міста
});

test('назви обмежень і округлення', () => {
  assert.deepEqual(limitsOf(0), []);
  assert.deepEqual(limitsOf(5), ['берегова смуга', 'поруч промзона']);
  assert.deepEqual([6237.8, 293.1, 3.04].map(roundHa), [6240, 293, 3]);
});

test('готові файли узгоджені: класи складають місто, квадрати дають ті самі гектари', () => {
  const sum = (v: number[][]) => v.reduce((s, x) => s + x[0], 0);
  assert.ok(Math.abs(sum([...Object.values(land.classes), land.total.all]) - land.city_ha[0]) < 2);
  for (const r of [land.total, ...KINDS.map((k) => land.reserve[k])]) for (let i = 0; i <= 10; i++) assert.ok(r.ready[i] <= r.free[i] && r.free[i] <= r.all[i]);
  const ha = land.grid.cell_m ** 2 / 1e6;
  let all = 0;
  for (let i = 0; i < cells.n; i++) all += reserveOf(cells, i) * ha;
  assert.ok(Math.abs(all / land.total.all[0] - 1) < 0.02, String(all));
  assert.ok(land.range.free[0] <= land.total.free[0] && land.total.free[0] <= land.range.free[1]);
  assert.ok(land.range.ready[0] <= land.total.ready[0] && land.total.ready[0] <= land.range.ready[1]);
});

test('таблиця: рядок на показник, 12 стовпців', () => {
  const rows = landCsv(land).split('\r\n');
  assert.ok(rows.every((r) => r.split(';').length === 12), 'стовпці');
  assert.equal(rows.length, 2 + 5 + 12 + 4 + 4);
});
