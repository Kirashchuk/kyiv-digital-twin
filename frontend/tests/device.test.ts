import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deviceLevel, tooSlow } from '../src/device.ts';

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
