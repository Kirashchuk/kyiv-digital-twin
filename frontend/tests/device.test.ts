import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deviceLevel, MIN_SCALE, nextScale, tooSlow } from '../src/device.ts';

test('iPhone отримує повну сцену: Safari каже про 4 ядра й мовчить про пам\'ять', () => {
  assert.equal(deviceLevel(true, undefined, 4), 1);
  assert.equal(deviceLevel(true, undefined, undefined), 1);
});
test('слабкий телефон із відомою пам\'яттю лишається на найпростішому рівні', () => {
  assert.equal(deviceLevel(true, 2, 8), 0);
  assert.equal(deviceLevel(true, 4, 4), 0);
  assert.equal(deviceLevel(true, 8, 8), 1);
});
test('комп\'ютери — як раніше', () => {
  assert.equal(deviceLevel(false, 8, 8), 2);
  assert.equal(deviceLevel(false, undefined, 8), 2);
  assert.equal(deviceLevel(false, 2, 8), 1);
});
test('обмеження 30 кадрів у режимі енергозбереження — не ривки', () => {
  assert.equal(tooSlow(29, false, 30), false);
  assert.equal(tooSlow(29, true, 30), false);
  assert.equal(tooSlow(15, false, 30), true);
  assert.equal(tooSlow(25, false, 60), true);
  assert.equal(tooSlow(35, true, 60), true);
  assert.equal(tooSlow(45, true, 120), false);
});
test('роздільність під час руху знижується, поки кадри не стануть плавними, і не нижче межі', () => {
  // модель відеокарти: 6 мс сталої роботи і 60 мс на повну роздільність
  let s = 1, gap = 0;
  for (let i = 0; i < 6; i++) { gap = Math.max(16.7, 6 + 60 * s * s); s = nextScale(s, gap, 16.7, 0); }
  assert.ok(s === MIN_SCALE && gap < 30, `${s}, ${gap}`);
  assert.equal(nextScale(MIN_SCALE, 200, 16.7, 0), MIN_SCALE);
});
test('плавний рух роздільності не чіпає, а після спокою повертає її поволі', () => {
  assert.equal(nextScale(1, 16.7, 16.7, 0), 1);
  assert.equal(nextScale(0.6, 16.7, 16.7, 3), 0.6);
  assert.equal(nextScale(0.6, 16.7, 16.7, 8), 0.7);
  assert.equal(nextScale(1, 33.4, 33.3, 0), 1);          // 30 кадрів — межа енергозбереження, а не затримка
});
