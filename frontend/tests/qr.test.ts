import assert from 'node:assert/strict';
import { test } from 'node:test';
import { qrMatrix, qrSvg } from '../src/qr.ts';

// Матрицю «HELLO» і посилання двійника прочитав сторонній декодер (OpenCV); відбиток стереже від випадкових змін.
const print = (m: boolean[][]) => { let h = 2166136261; for (const r of m) for (const c of r) h = Math.imul(h ^ (c ? 49 : 48), 16777619) >>> 0; return h; };

test('QR: розмір за довжиною тексту, кутові мітки, межа довжини', () => {
  assert.equal(qrMatrix('HELLO').length, 21);
  assert.equal(qrMatrix('https://kirashchuk.github.io/kyiv-digital-twin/?b=100000').length, 33);
  const m = qrMatrix('x'.repeat(152));
  assert.equal(m.length, 49);
  assert.deepEqual(m[0].slice(0, 8), [true, true, true, true, true, true, true, false]);
  assert.throws(() => qrMatrix('x'.repeat(153)));
  assert.match(qrSvg('HELLO'), /viewBox="0 0 29 29"/);
});

test('QR: перевірені декодером матриці не змінилися', () => {
  assert.equal(print(qrMatrix('HELLO')), 490106217);
  assert.equal(print(qrMatrix('https://kirashchuk.github.io/kyiv-digital-twin/?b=100000')), 2978894596);
});
