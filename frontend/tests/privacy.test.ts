// Телефони й пошта з реєстрів не доходять до карток (ті самі випадки, що в backend/tests/test_privacy.py).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanProps, stripContacts } from '../src/privacy.ts';

test('сам контакт стає порожнім значенням', () => {
  for (const t of ['  123-45-67', '044-123-45-67', ' (044) 1234567', '0441234567', '+380 44 123 45 67',
    '<a href="tel:0441234567">0441234567</a>', 'info@example.com']) assert.equal(stripContacts(t), null, t);
});

test('решта тексту й звичайні значення лишаються', () => {
  assert.equal(stripContacts('ТОВ «Приклад», info@example.com'), 'ТОВ «Приклад»');
  for (const v of ['Відсутній', 'вул. Садова, 12-14', '2026-12-27T07:44:12+00:00', 'ПП Код 12345678', null, 1234567]) assert.equal(stripContacts(v), v);
  assert.deepEqual(cleanProps({ objectid: 1, invalid: '123-45-67' }), { objectid: 1, invalid: null });
  assert.deepEqual(cleanProps(null), {});
});
