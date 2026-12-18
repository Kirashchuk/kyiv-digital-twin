// Перевірка сценарію «покриття укриттями — усе місто» і пошуку адреси: node tools/scenario_check.mjs [url]
import { chromium } from 'playwright-core';

const base = (process.argv[2] ?? 'http://localhost:5173/').replace(/#.*$/, '');
const b = await chromium.launch({ channel: 'chrome', args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => console.log('pageerror:', e.message));
await page.goto(`${base}#11.6/50.45/30.52/0/40`);
await page.waitForFunction(() => window.__kdt?.deck?.overlay?._deck?.layerManager?.getLayers().find((x) => x.id === 'buildings')?.isLoaded, null, { timeout: 60000 });

// 1) сценарій на все місто, радіус 500 м
await page.click('[data-tab=scenarios]');
await page.click('#cov-city');
await page.waitForTimeout(2500);
const stats = await page.evaluate(() => [...document.querySelectorAll('#cov-city-out tr')].slice(0, 5).map((r) => r.textContent.replace(/\s+/g, ' ').trim()));
console.log('coverage 500 m:', JSON.stringify(stats));
await page.screenshot({ path: 'perf-out/coverage-city.png' });

// 2) пошук адреси
await page.fill('#search', 'Хрещатик 22');
await page.waitForSelector('#search-results li[data-i]', { timeout: 20000 }).catch(() => {});
const found = await page.evaluate(() => [...document.querySelectorAll('#search-results li')].slice(0, 3).map((l) => l.textContent.trim()));
console.log('search:', JSON.stringify(found));
await page.keyboard.press('Enter');
await page.waitForTimeout(4000);
console.log('map after search:', await page.evaluate(() => { const m = window.__kdt.map; const c = m.getCenter(); return `${c.lat.toFixed(5)},${c.lng.toFixed(5)} z${m.getZoom().toFixed(1)}`; }));
await page.screenshot({ path: 'perf-out/search.png' });
await b.close();
