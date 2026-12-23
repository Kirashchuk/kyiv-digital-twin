// Наскрізна перевірка головного шляху: адреса → паспорт будинку (і його сторінка для друку) → де бракує → таблиці міста →
// підказані місця → готове обґрунтування, і бюджет трафіку: скільки даних коштує перше відкриття й один паспорт на телефоні.
//
//   node tools/scenario_check.mjs [url] [--ci] [--shot=файл.png]
//
// --ci — без відеокарти (програмне малювання, найлегша графіка): так перевірка йде перед кожною публікацією.
// CHROME=/шлях — інший браузер. Код виходу 1 — якщо якийсь крок не спрацював.
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const ci = args.includes('--ci');
const base = (args.find((a) => !a.startsWith('--')) ?? 'http://localhost:5173/').replace(/[?#].*$/, '');
const software = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const b = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }),
  args: ci || process.env.CHROME ? software : ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'],
});
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'ЗБІЙ'} ${name}${info ? `: ${info}` : ''}`); if (!ok) failed++; };

/** Сторінка й лічильник власного трафіку: текстові файли рахуються стисненими, як їх віддає GitHub Pages. */
async function open(options, query) {
  const ctx = await b.newContext({ ...options, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const traffic = { kb: 0 };
  page.on('pageerror', (e) => check('помилка сторінки', false, e.message));
  page.on('requestfinished', async (r) => {
    if (!r.url().startsWith(base)) return;
    try {
      const { pathname } = new URL(r.url()), size = (await r.sizes()).responseBodySize;
      traffic.kb += (/\.(m?js|css|json|html)$|\/$/.test(pathname) ? gzipSync(await (await r.response()).body()).length : size) / 1024;
    } catch { /* сторінку закрито */ }
  });
  await page.goto(`${base}${query}`);
  await page.waitForFunction(() => window.__kdt?.deck?.overlay?._deck?.layerManager?.getLayers().find((l) => l.id === 'buildings')?.isLoaded, null, { timeout: 120_000, polling: 500 });
  return { page, traffic, close: () => ctx.close() };
}
const text = (page, sel) => page.evaluate((s) => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() ?? '', sel);
const STEP = 60_000;

// ------------------------------------------------------------------ комп'ютер: головний шлях
{
  const { page, close } = await open({ viewport: ci ? { width: 1000, height: 640 } : { width: 1440, height: 900 } }, ci ? '?q=0&aa=0' : '');

  // 1) адреса → паспорт. Геокодер — сервер міста: якщо він мовчить, це не збій сайту, і паспорт відкривається з карти
  await page.fill('#search', 'Хрещатик 22');
  const found = await page.waitForSelector('#search-results li[data-i]', { timeout: 30_000 }).then(() => true, () => false);
  if (found) await page.keyboard.press('Enter');
  else {
    console.log('увага: геокодер ГІС Києва не відповів');
    await page.goto(`${base}?b=100000${ci ? '&q=0&aa=0' : ''}`);
  }
  await page.waitForSelector('.passport .svc-row', { timeout: STEP }).catch(() => {});
  check('паспорт будинку', await page.locator('.passport .svc-row').count() === 13, `${await text(page, '#bld-title')}, послуг: ${await page.locator('.svc-row').count()}`);
  await page.click('#b-lines', { timeout: STEP }).catch(() => {});
  const ways = await page.waitForFunction(() => window.__kdt.state.overlay?.lines.filter((l) => l.path.length > 2).length, null, { timeout: STEP }).then((h) => h.jsonValue(), () => 0);
  check('шляхи пішохідною мережею', ways > 0, `${ways}`);
  await page.click('#b-print', { timeout: STEP }).catch(() => {});
  await page.waitForSelector('#p-go:not([disabled])', { timeout: STEP }).catch(() => {});
  const sheet = await page.evaluate(() => { const a = document.querySelector('.a4'); return a && { over: a.scrollHeight - a.clientHeight, rows: a.querySelectorAll('.p-needs tbody tr').length, map: !!a.querySelector('.p-map img'), qr: !!a.querySelector('.qr') }; });
  check('паспорт на одну сторінку', !!sheet && sheet.over <= 0 && sheet.rows === 13 && sheet.map && sheet.qr, JSON.stringify(sheet));
  await page.click('#p-close', { timeout: STEP }).catch(() => {});

  // 2) дані: райони × послуги
  await page.click('#rail [data-tab=data]');
  await page.waitForSelector('[data-cell]', { timeout: STEP }).catch(() => {});
  check('матриця районів', await page.locator('[data-cell]').count() === 130);

  // 3) таблиці міста: відкрити, знайти, побачити на карті
  await page.click('[data-topic=tables]', { timeout: STEP }).catch(() => {});
  await page.click('[data-table=culture]', { timeout: STEP }).catch(() => {});
  await page.waitForSelector('#sheet tbody tr', { timeout: STEP }).catch(() => {});
  const all = await page.evaluate(() => window.__kdt.state.rows?.at.length ?? 0);
  await page.fill('#sheet input[type=search]', 'бібліотека', { timeout: STEP }).catch(() => {});
  const some = await page.waitForFunction((n) => { const k = window.__kdt.state.rows?.at.length ?? 0; return k && k < n && k; }, all, { timeout: 15_000 }).then((h) => h.jsonValue(), () => 0);
  check('таблиця міста: рядки, пошук, точки на карті', all > 100 && some > 10 && some < all, `${some} з ${all}`);

  // 4) планувальник: п'ять місць і обґрунтування
  await page.click('#rail [data-tab=plan]');
  await page.click('#pl-auto', { timeout: STEP }).catch(() => {});
  await page.waitForSelector('.sites li', { timeout: STEP }).catch(() => {});
  check('підказані місця', await page.locator('.sites li').count() === 5, await text(page, '#tab-plan .stat'));
  await page.click('#pl-prop', { timeout: STEP }).catch(() => {});
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some((t) => t.value.includes('Далі за норму')), null, { timeout: STEP }).catch(() => {});
  const body = await page.evaluate(() => [...document.querySelectorAll('textarea')].map((t) => t.value).find((v) => v.includes('Далі за норму')) ?? '');
  check('обґрунтування пропозиції', body.length > 100, body.slice(0, 160));
  if (flag('shot')) await page.screenshot({ path: flag('shot'), timeout: STEP });
  await close();
}

// ------------------------------------------------------------------ телефон: бюджет трафіку
{
  const { page, traffic, close } = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: ci ? 1 : 3, isMobile: true, hasTouch: true }, '#15.2/50.4525/30.5165/-20/57');
  await page.waitForTimeout(6000);
  check('перше відкриття на телефоні ≤ 2,3 МБ', traffic.kb <= 2300, `${Math.round(traffic.kb)} КБ без підкладки`);
  const start = traffic.kb;
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('kdt:passport', { detail: 100000 })));
  await page.waitForSelector('.passport .svc-row', { timeout: STEP }).catch(() => {});
  await page.waitForTimeout(1500);
  check('паспорт на телефоні ≤ 300 КБ', await page.locator('.passport .svc-row').count() === 13 && traffic.kb - start <= 300, `${Math.round(traffic.kb - start)} КБ`);
  await close();
}
await b.close();
process.exit(failed ? 1 : 0);
