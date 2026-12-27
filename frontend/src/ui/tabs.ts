// Перемикання вкладок: бічна смуга зліва (на телефоні — знизу) і панель. Повторний дотик до активної вкладки згортає панель.
/** object — картка об'єкта карти (зупинка, укриття): без власної кнопки, належить до «Шарів». */
export type Tab = 'map' | 'home' | 'strategy' | 'data' | 'plan' | 'part' | 'object' | 'game';
const openers: ((t: Tab) => void)[] = [];
export let activeTab: Tab = 'home';

export function onTab(fn: (t: Tab) => void) { openers.push(fn); }

export function openTab(tab: Tab) {
  const changed = tab !== activeTab;
  activeTab = tab;
  document.body.dataset.tab = tab;
  document.body.classList.remove('collapsed');
  document.querySelectorAll<HTMLElement>('#rail [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === (tab === 'object' ? 'map' : tab))));
  document.querySelectorAll<HTMLElement>('.tab').forEach((s) => { s.hidden = s.id !== `tab-${tab}`; });
  if (changed) document.getElementById('panel-body')!.scrollTop = 0;
  openers.forEach((f) => f(tab));
}

export function initTabs() {
  document.querySelectorAll<HTMLElement>('#rail [data-tab]').forEach((b) => b.addEventListener('click', () => {
    const t = b.dataset.tab as Tab;
    if (t === activeTab && !document.body.classList.contains('collapsed')) document.body.classList.add('collapsed');
    else openTab(t);
  }));
  document.getElementById('obj-back')!.addEventListener('click', () => openTab('map'));
  document.getElementById('panel-toggle')!.addEventListener('click', () => document.body.classList.toggle('collapsed'));
}

/** Скільки карти закриває панель: щоб вибране місце опинялося посередині видимої частини. */
export function mapPadding() {
  const folded = document.body.classList.contains('collapsed');
  if (innerWidth <= 760) return { top: 60, right: 0, left: 0, bottom: folded ? 170 : Math.round(innerHeight * 0.56) + 58 };
  const sheet = document.body.classList.contains('sheet') ? document.getElementById('sheet')?.offsetHeight ?? 0 : 0;   // таблиця під картою
  return { top: 0, right: 0, bottom: sheet, left: folded ? 0 : document.getElementById('panel')!.offsetWidth };
}
