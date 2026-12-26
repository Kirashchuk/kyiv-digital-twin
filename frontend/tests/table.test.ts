// Таблиці відкритих даних: розбір, відбір, сортування, CSV/GeoJSON і справжні файли з public/open-data.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { derived } from '../open-data.plugin.ts';
import { cellText, decodeTable, filterRows, sortRows, toCsv, toGeoJson, ukDates, type TableFile } from '../src/table.ts';

const DIR = 'public/open-data/';
const file: TableFile = {
  format: 'kdt-table/1', id: 't', title: 'Т', topic: 'daily', about: '', source_name: '', source_url: '', snapshot_at: '', updated_at: null, count: 4, main: 'name', facet: 'kind', sort: null,
  columns: [{ id: 'name', title: 'Назва', type: 'text' }, { id: 'kind', title: 'Тип', type: 'text' }, { id: 'n', title: 'Площа', type: 'num', unit: 'га' }, { id: 'ok', title: 'Є', type: 'flag' }],
  data: { name: ['Сквер «Їжак»', 'Парк; великий', 'Аллея 10', 'Аллея 9'], kind: { dict: ['сквер', 'парк'], idx: [0, 1, 0, 0] }, n: [1.5, null, 3, 20], ok: [1, 0, null, 1] },
  lon: [3050000, null, 3060000, 3070000], lat: [5045000, null, 5046000, 5047000],
};

test('відбір: слова запиту без лапок і апострофів, рівність, межі карти', () => {
  const t = decodeTable(file);
  assert.deepEqual(filterRows(t, { text: 'їжак сквер' }), [0]);
  assert.deepEqual(filterRows(t, { equal: { kind: 'сквер', ok: 1 } }), [0, 3]);
  assert.deepEqual(filterRows(t, { box: [30.55, 50, 31, 51] }), [2, 3]);
});

test('сортування: порожні в кінці в обидва боки, числа в тексті за значенням', () => {
  const t = decodeTable(file), all = [0, 1, 2, 3];
  assert.deepEqual(sortRows(t, all, 'n', 1), [0, 2, 3, 1]);
  assert.deepEqual(sortRows(t, all, 'n', -1), [3, 2, 0, 1]);
  assert.deepEqual(sortRows(t, all, 'name', 1).slice(0, 2), [3, 2]);
});

test('CSV для програм і для Excel, GeoJSON без рядків без координат', () => {
  const t = decodeTable(file);
  assert.equal(toCsv(t).split('\r\n')[2], 'Парк; великий,парк,,ні,,');
  const xl = toCsv(t, [0], true);
  assert.ok(xl.startsWith('\ufeffНазва;Тип;Площа, га;Є;Довгота;Широта'));
  assert.equal(xl.split('\r\n')[1], 'Сквер «Їжак»;сквер;1,5;так;30,5;50,45');
  const g = JSON.parse(toGeoJson(t));
  assert.equal(g.features.length, 3);
  assert.deepEqual(g.features[0].properties, { Назва: 'Сквер «Їжак»', Тип: 'сквер', 'Площа, га': 1.5, Є: true });
});

test('дати: минулі зникають, решта читається коротко', () => {
  const t = decodeTable({ ...file, count: 2, lon: undefined, lat: undefined, columns: [{ id: 'd', title: 'Дати', type: 'dates' }], data: { d: ['2026-12-01', '2026-12-01,2026-12-24,2026-12-26,2027-01-03'] } }, '2026-12-23');
  assert.equal(t.n, 1);
  assert.equal(cellText(t.columns[0], t.col.d[0]), '24, 26 грудня, 3 січня');
  assert.equal(ukDates([]), '');
});

test('справжні таблиці: стовпці однакової довжини, відомі теми, координати в межах міста, без телефонів і пошти', () => {
  const index = JSON.parse(readFileSync(`${DIR}index.json`, 'utf-8'));
  assert.ok(index.tables.length >= 18);
  for (const info of index.tables) {
    const raw = readFileSync(`${DIR}${info.id}.json`, 'utf-8'), f = JSON.parse(raw) as TableFile, t = decodeTable(f, '0000');
    assert.ok(index.topics[f.topic], f.id);
    assert.equal(t.n, info.count, f.id);
    for (const c of f.columns) assert.equal(t.col[c.id].length, t.n, `${f.id}.${c.id}`);
    assert.ok(t.columns.some((c) => c.id === f.main) && (!f.facet || t.columns.some((c) => c.id === f.facet)), f.id);
    t.lon?.forEach((x, i) => { if (x != null) assert.ok(x > 29.9 && x < 31.2 && t.lat![i]! > 50.1 && t.lat![i]! < 50.8, `${f.id}, рядок ${i}`); });
    assert.doesNotMatch(raw, /[\w.+-]+@[\w-]+\.\w|\+?380\d{9}|\b0\d{9}\b|\(0\d\d\)\s?\d{3}/, `${f.id}: телефон або пошта`);
  }
  assert.ok(readdirSync(DIR).includes('homes.json'));
});

test('похідні файли: homes.csv має всі житлові будинки, geojson є лише там, де є карта', () => {
  const homes = derived('public', 'homes.csv')!.trimEnd().split('\r\n');
  assert.ok(homes.length > 50_000 && homes.every((l) => l.split(',').length >= 23));
  const at = homes[0].split(',').indexOf('transit_level_0_6');
  assert.ok(at > 0 && homes.slice(1).every((l) => /^[0-6]$/.test(l.split(',').at(at - homes[0].split(',').length)!)));
  const districts = derived('public', 'districts.csv')!.trimEnd().split('\r\n').map((l) => l.split(','));
  assert.equal(districts.length, 11);
  for (const d of districts.slice(1)) assert.ok(Math.abs(d.slice(-7).reduce((s, v) => s + Number(v), 0) - 1) < 0.005, d[0]);   // частки рівнів 0–6
  assert.equal(derived('public', 'tariffs.geojson'), null);
  assert.ok(JSON.parse(derived('public', 'toilets.geojson')!).features.length > 30);
  assert.equal(derived('public', 'homes.geojson'), null);
});
