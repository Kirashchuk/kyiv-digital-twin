// Транспортна доступність: формули індексу на простих прикладах і збіг паспорта з картою (access/transit.kdt).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { every, homeTransit, indexOf, levelOf, readTransitCell, rideValue, WHEN, type Ride, type TransitCity } from '../src/transit-core.ts';

const ACCESS = new URL('../public/access/', import.meta.url);
const kdt = (f: string) => new Uint8Array(gunzipSync(readFileSync(new URL(f, ACCESS))));
const city: TransitCity = JSON.parse(readFileSync(new URL('transit.json', ACCESS), 'utf-8'));
const ride = (m: string, value: number): Ride => ({ m, n: '1', when: 0, stop: '', lon: 0, lat: 0, d: 0, perHour: 1, value });

test('внесок маршруту: пішки, половина інтервалу й запас', () => {
  assert.equal(rideValue(city, 'bus', 400, 6), 30 / (5 + 5 + 2));               // автобус кожні 10 хв за 400 м
  assert.equal(rideValue(city, 'metro', 400, 20), 30 / (5 + 1.5 + 0.75));       // метро кожні 3 хв за ті самі 400 м
});

test('у групі найкращий маршрут повністю, решта наполовину; тролейбус і маршрутка — та сама група, що й автобус', () => {
  assert.equal(indexOf(city, [ride('bus', 3), ride('trolleybus', 2), ride('minibus', 1)]), 3 + 1 + 0.5);
  assert.equal(indexOf(city, [ride('bus', 3), ride('metro', 5), ride('tram', 2)]), 10);
});

test('межі рівнів', () => {
  assert.deepEqual([0, 0.1, 5, 5.1, 10, 15, 20, 25, 25.1, 60].map((v) => levelOf(city, v)), [0, 1, 1, 2, 2, 3, 4, 5, 6, 6]);
});

test('інтервал словами', () => {
  assert.deepEqual([20, 4, 1, 0.5].map(every), ['кожні 3 хв', 'кожні 15 хв', 'раз на годину', 'раз на 2 год']);
});

test('паспорт показує той самий рівень, що й карта', () => {
  const levels = kdt('transit.kdt'), n = levels.length / 2;
  let seen = 0, substitutes = 0;
  for (const f of readdirSync(new URL('transit/', ACCESS)).filter((_, i) => i % 12 === 0)) {
    const cell = readTransitCell(kdt(`transit/${f}`));
    for (let i = 0; i < cell.oid.length; i += 3) {
      const oid = cell.oid[i], h = homeTransit(city, cell, oid)!;
      assert.deepEqual([h.level + 1, h.noPower.level + 1], [levels[oid], levels[n + oid]], `будівля ${oid}`);
      assert.equal(new Set(h.rides.map((r) => `${r.m}:${r.n}`)).size, h.rides.length);        // кожен маршрут — один раз
      substitutes += h.rides.filter((r) => r.when === WHEN.outage).length;                    // замінники з оригіналом не складаються
      seen++;
    }
  }
  assert.ok(seen > 3000 && substitutes === 0, `${seen}`);
});
