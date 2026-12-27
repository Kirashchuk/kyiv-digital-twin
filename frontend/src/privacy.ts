// Телефони й пошта у вільному тексті міських реєстрів: прибираємо до показу. Правила — як у backend/app/privacy.py.
const PHONE = /(?<!\d)(?:\+?38)?[\s(-]*0[\s(-]*\d{2}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)|(?<![\d-])\d{3}-\d{2}-\d{2}(?![\d-])/g;
const EMAIL = /[\p{L}\d_.+-]+@[\p{L}\d_-]+\.[\p{L}\d_.-]+/gu;

/** Значення без контактів; якщо, крім них, нічого не було — null. Решту значень не змінює. */
export function stripContacts(v: unknown): unknown {
  if (typeof v !== 'string' || (v.search(PHONE) < 0 && v.search(EMAIL) < 0)) return v;
  const s = v.replace(/<[^<>]*>/g, ' ').replace(PHONE, ' ').replace(EMAIL, ' ').replace(/\s+/g, ' ').replace(/^[ ;,.:]+|[ ;,.:]+$/g, '');
  return /[\p{L}\d]/u.test(s) ? s : null;
}

export const cleanProps = (p: Record<string, any> | null | undefined): Record<string, any> =>
  Object.fromEntries(Object.entries(p ?? {}).map(([k, v]) => [k, stripContacts(v)]));
