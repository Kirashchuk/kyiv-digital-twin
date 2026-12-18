// Знімок екрана заданого виду й стан шарів будівель: node tools/shot.mjs <url#hash> <out.png>
import { chromium } from 'playwright-core';

const [url = 'http://localhost:5173/#16/50.4475/30.5196/-18/60', out = 'perf-out/shot.png'] = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('console', (m) => { if (m.type() === 'error') console.log('console.error:', m.text().slice(0, 300)); });
page.on('pageerror', (e) => console.log('pageerror:', e.message));
page.on('response', (r) => { if (r.status() >= 400) console.log(`HTTP ${r.status()}: ${r.url().slice(0, 160)}`); });
await page.goto(url);
await page.waitForFunction(() => window.__kdt, null, { timeout: 60_000 });
if (process.env.SUN) { // хвилини від півночі за Києвом, напр. SUN=780 → 13:00
  await page.evaluate((v) => {
    const s = document.querySelector('header input[type=range], .topbar input[type=range], input[type=range]');
    s.value = v; s.dispatchEvent(new Event('input', { bubbles: true }));
  }, process.env.SUN);
}
await page.waitForTimeout(Number(process.env.WAIT ?? 8000));
const info = await page.evaluate(() => {
  const d = window.__kdt.deck.overlay._deck;
  const ls = d.layerManager.getLayers().filter((l) => l.id.startsWith('buildings'));
  const geo = ls.filter((l) => l.constructor.layerName === 'GeoJsonLayer');
  const feats = geo.reduce((s, l) => s + (l.props.data?.polygons?.globalFeatureIds ? new Set(l.props.data.polygons.featureIds.value).size : 0), 0);
  return { layers: ls.length, geoTiles: geo.length, extruded: geo[0]?.props.extruded, coord: geo[0]?.props.coordinateSystem, featuresApprox: feats,
    zoom: window.__kdt.map.getZoom().toFixed(2) };
});
console.log(JSON.stringify(info));
if (process.env.CLICK) { // CLICK=x,y — клік по карті й вміст картки об'єкта
  const [x, y] = process.env.CLICK.split(',').map(Number);
  await page.mouse.click(x, y);
  await page.waitForSelector('#tab-object h2', { timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(1500);
  console.log(JSON.stringify(await page.evaluate(() => ({
    title: document.querySelector('#tab-object h2')?.textContent,
    cls: document.querySelector('#tab-object .cls')?.textContent,
    attrs: [...document.querySelectorAll('#tab-object table')[0]?.querySelectorAll('tr') ?? []].map((r) => r.textContent.trim()).slice(0, 8),
    solar: !!document.getElementById('btn-solar'),
  }))));
}
await page.screenshot({ path: out });
await browser.close();
