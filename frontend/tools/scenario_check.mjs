// Наскрізна перевірка головного шляху: адреса → паспорт будинку → де бракує → підказані місця → готове обґрунтування.
// node tools/scenario_check.mjs [url]   (код виходу 1 — якщо якийсь крок не спрацював)
import { chromium } from 'playwright-core';

const base = (process.argv[2] ?? 'http://localhost:5173/').replace(/[?#].*$/, '');
const launch = process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }
  : { channel: 'chrome', args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] };
const b = await chromium.launch(launch);
const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok ' : 'ЗБІЙ'} ${name}${info ? `: ${info}` : ''}`); if (!ok) failed++; };
page.on('pageerror', (e) => check('помилка сторінки', false, e.message));
const text = (sel) => page.evaluate((s) => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() ?? '', sel);

await page.goto(base);
await page.waitForFunction(() => window.__kdt?.deck, null, { timeout: 60_000 });

// 1) адреса → паспорт
await page.fill('#search', 'Хрещатик 22');
await page.waitForSelector('#search-results li[data-i]', { timeout: 20_000 }).catch(() => {});
await page.keyboard.press('Enter');
await page.waitForSelector('.passport .svc-row', { timeout: 30_000 }).catch(() => {});
check('паспорт будинку', await page.locator('.passport .svc-row').count() === 13, `${await text('#bld-title')}, послуг: ${await page.locator('.svc-row').count()}`);

// 2) дані: райони × послуги
await page.click('#rail [data-tab=data]');
await page.waitForSelector('[data-cell]', { timeout: 20_000 }).catch(() => {});
check('матриця районів', await page.locator('[data-cell]').count() === 130);

// 3) планувальник: п'ять місць і обґрунтування
await page.click('#rail [data-tab=plan]');
await page.click('#pl-auto', { timeout: 20_000 }).catch(() => {});
await page.waitForSelector('.sites li', { timeout: 20_000 }).catch(() => {});
check('підказані місця', await page.locator('.sites li').count() === 5, await text('#tab-plan .stat'));
await page.click('#pl-prop').catch(() => {});
await page.waitForTimeout(1000);
const body = await page.evaluate(() => [...document.querySelectorAll('textarea')].map((t) => t.value).find((v) => v.includes('Поза радіусом')) ?? '');
check('обґрунтування пропозиції', body.length > 100, body.slice(0, 160));

if (process.argv[3]) await page.screenshot({ path: process.argv[3] });
await b.close();
process.exit(failed ? 1 : 0);
