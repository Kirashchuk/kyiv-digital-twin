// Дрібні діаграми панелі «Дані» — HTML без бібліотек. Кожна позначка має підказку (data-tip) і підпис або таблицю поруч.
import { esc } from '../state';

/** Одна підказка на весь застосунок: будь-який елемент з data-tip. */
export function initTips() {
  const tip = document.createElement('div');
  tip.id = 'tip'; tip.setAttribute('role', 'status');
  document.body.appendChild(tip);
  const show = (el: HTMLElement, x: number, y: number) => {
    tip.textContent = el.dataset.tip!;
    tip.classList.add('show');
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = `${Math.min(innerWidth - w - 8, Math.max(8, x + 12))}px`;
    tip.style.top = `${y + 18 + h > innerHeight ? y - h - 10 : y + 18}px`;
  };
  const hide = () => tip.classList.remove('show');
  document.addEventListener('pointermove', (e) => {
    const el = (e.target as HTMLElement).closest?.<HTMLElement>('[data-tip]');
    if (el) show(el, e.clientX, e.clientY); else hide();
  });
  document.addEventListener('focusin', (e) => {
    const el = (e.target as HTMLElement).closest?.<HTMLElement>('[data-tip]');
    if (el) { const r = el.getBoundingClientRect(); show(el, r.left, r.bottom); }
  });
  document.addEventListener('focusout', hide);
}

export interface Bar { label: string; value: number; text: string; tip?: string; color?: string; id?: string }

/** Горизонтальні смуги з підписом і значенням; id робить рядок кнопкою. */
export function bars(rows: Bar[], color: string, max = Math.max(...rows.map((r) => r.value), 1e-9)) {
  return `<div class="bars">${rows.map((r) => {
    const tag = r.id ? 'button' : 'div';
    return `<${tag} class="bar"${r.id ? ` data-id="${esc(r.id)}" type="button"` : ''}${r.tip ? ` data-tip="${esc(r.tip)}"` : ''}>
      <span class="bl">${esc(r.label)}</span><span class="bt"><i style="width:${((r.value / max) * 100).toFixed(1)}%;background:${r.color ?? color}"></i></span>
      <span class="bv">${esc(r.text)}</span></${tag}>`;
  }).join('')}</div>`;
}

/** Стовпчики за часом (місяці): підписи осі — рідкі, найбільше значення підписано. */
export function columns(rows: { label: string; value: number; tip: string; tick?: string }[], color: string, unit: string) {
  const max = Math.max(...rows.map((r) => r.value));
  const top = rows.findIndex((r) => r.value === max);
  return `<div class="cols" role="img" aria-label="Стовпчикова діаграма, найбільше значення ${max.toLocaleString('uk-UA')} ${esc(unit)}">
    <div class="cols-plot">${rows.map((r, i) => `<span class="col" data-tip="${esc(r.tip)}"><i style="height:${((r.value / max) * 100).toFixed(1)}%;background:${color}"></i>${i === top
      ? `<b>${Math.round(max).toLocaleString('uk-UA')} ${esc(unit)}</b>` : ''}</span>`).join('')}</div>
    <div class="cols-axis">${rows.map((r) => `<span>${r.tick ? `<em>${esc(r.tick)}</em>` : ''}</span>`).join('')}</div></div>`;
}

const mix = (a: number[], b: number[], t: number) => `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`;
/** Послідовна шкала одного тону від тла до кольору. */
export const ramp = (t: number, to: number[], from = [247, 244, 236]) => mix(from, to, Math.min(1, Math.max(0, t)));
/** Чорнило на клітинці: біле на темній. */
export const inkOn = (t: number) => (t > 0.78 ? '#fff' : 'var(--ink)');
