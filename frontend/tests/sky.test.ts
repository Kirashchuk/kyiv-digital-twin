// Небо й сонце сцени (render/sky.ts): чи освітлення лишається схожим на справжнє о будь-якій порі.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeSky, type V3 } from '../src/render/sky.ts';

const lum = (c: V3) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const sky = (deg: number) => computeSky(Math.sin((deg * Math.PI) / 180));

test('частка розсіяного світла — як за ясного неба', () => {
  // за виміряного ясного неба: ≈ 35 % при висоті сонця 13°, ≈ 20 % при 30°, ≈ 12 % при 60°
  for (const [deg, lo, hi] of [[13, 0.27, 0.45], [30, 0.13, 0.26], [60, 0.08, 0.18]]) {
    const s = sky(deg), direct = lum(s.sun) * Math.sin((deg * Math.PI) / 180), share = lum(s.up) / (lum(s.up) + direct);
    assert.ok(share > lo && share < hi, `${deg}°: ${share.toFixed(2)}`);
  }
});

test('удень небо синє, а сонце біля обрію червоніє', () => {
  const noon = sky(50), low = sky(3);
  assert.ok(noon.up[2] > noon.up[0] * 1.3, 'тіні вдень холодні');
  assert.ok(noon.sun[0] / noon.sun[2] < 1.6, 'полуденне сонце майже біле');
  assert.ok(low.sun[0] / low.sun[2] > 4, 'низьке сонце тепле');
});

test('перехід від дня до ночі плавний, без зламів і нечислових значень', () => {
  let prev = Infinity;
  for (let deg = 60; deg >= -20; deg -= 2) {
    const s = sky(deg);
    assert.ok([...s.lut, ...s.sun, ...s.up, ...s.toSun, ...s.away, s.exposure].every((v) => Number.isFinite(v) && v >= 0), `${deg}°`);
    const light = lum(s.sun) * Math.max(0, Math.sin((deg * Math.PI) / 180)) + lum(s.up), seen = light * s.exposure;
    assert.ok(light <= prev * 1.001, `світлішає з заходом сонця: ${deg}°`);
    prev = light;
    assert.ok(seen < 8, `${deg}°: кадр пересвічено (${seen.toFixed(2)})`);
  }
  assert.ok(lum(sky(-20).sun) === 0 && lum(sky(-20).up) > 0, 'уночі сонця немає, лишається слабке небо');
});
