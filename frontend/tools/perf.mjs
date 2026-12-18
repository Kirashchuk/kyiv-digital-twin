// Вимірювання швидкодії 3D-шару будівель у справжньому браузері (Chrome або Edge через playwright-core).
//
//   node tools/perf.mjs [url] [--headed] [--browser=chrome|msedge]
//
// Для кожного виду — окремий «холодний» профіль без кешу: час до першого й останнього тайла будівель,
// кількість запитів і обсяг даних будівель, FPS під час рівномірного обертання карти на 120° за 4 с.
// Розуміє і нові векторні тайли (/tiles/buildings/…), і старі GeoJSON-тайли (/api/tiles/buildings/…
// або прямі запити до ArcGIS Адреси_полі/0) — тож можна порівняти з попередньою версією.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const url = (args.find((a) => !a.startsWith('--')) ?? 'http://localhost:5173/').replace(/#.*$/, '');
const headed = args.includes('--headed');
const channel = (args.find((a) => a.startsWith('--browser=')) ?? '--browser=chrome').split('=')[1];

const VIEWS = [
  { name: 'Усе місто, z12.3', hash: '#12.3/50.4501/30.5234/-18/55' },
  { name: 'Центр, z14', hash: '#14/50.4475/30.5196/-18/55' },
  { name: 'Троєщина, z15', hash: '#15/50.5135/30.6040/-18/55' },
];
const SERVICE = encodeURIComponent('Адреси_полі');
const isBuildings = (u) =>
  u.includes('/tiles/buildings/') && !u.endsWith('meta.json')
  || u.includes('/api/tiles/buildings/')
  || (u.includes(SERVICE) && u.includes('/FeatureServer/0/query') && !u.includes('objectid%3D'));

const browser = await chromium.launch({
  channel, headless: !headed,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--use-angle=d3d11'],
});
const results = [];
let renderer = null;

// Розігрів: перший контекст платить за старт GPU-процесу браузера — не зараховуємо його жодному виду.
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(url + '#10/50.45/30.52/0/0', { waitUntil: 'load' }).catch(() => {});
  await page.waitForTimeout(3000);
  await ctx.close();
}

for (const v of VIEWS) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const reqs = new Map();
  let t0 = 0, first = null, last = null, bytes = 0, count = 0, errors = 0;
  page.on('request', (r) => { if (isBuildings(r.url())) reqs.set(r, 'pending'); });
  page.on('requestfinished', async (r) => {
    if (!reqs.has(r)) return;
    reqs.set(r, 'done');
    const t = performance.now() - t0;
    first ??= t; last = t; count++;
    try { bytes += (await r.sizes()).responseBodySize; } catch { /* */ }
  });
  page.on('requestfailed', (r) => { if (reqs.has(r)) { reqs.set(r, 'failed'); errors++; } });

  t0 = performance.now();
  await page.goto(url + v.hash, { waitUntil: 'domcontentloaded' });
  // Нова версія: чекаємо, поки шар будівель deck.gl скаже «усі тайли виду завантажені».
  // Стара (без window.__kdt): поки тайли перестануть приходити (1,5 с тиші). Максимум 60 с.
  const deadline = Date.now() + 60_000;
  let quietSince = Date.now(), seen = 0, readyAt = null;
  while (Date.now() < deadline) {
    await page.waitForTimeout(200);
    const state = await page.evaluate(() => {
      const d = window.__kdt?.deck?.overlay?._deck;
      if (!d) return null;
      const l = d.layerManager?.getLayers().find((x) => x.id === 'buildings');
      return l ? { loaded: l.isLoaded, tiles: l.state?.tileset?.selectedTiles?.length ?? 0 } : { loaded: false, tiles: 0 };
    }).catch(() => null);
    if (state?.loaded && state.tiles > 0) { readyAt = performance.now() - t0; break; }
    const pending = [...reqs.values()].filter((s) => s === 'pending').length;
    if (reqs.size !== seen || pending) { seen = reqs.size; quietSince = Date.now(); }
    if (state === null && Date.now() - quietSince > 1500 && (count > 0 || performance.now() - t0 > 45_000)) break;
  }
  await page.waitForTimeout(300); // дочитати розміри відповідей
  const loaded = { count, bytes, first, last: readyAt ?? last, errors }; // до обертання (воно довантажує нові тайли)
  renderer ??= await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'невідомо';
  });
  const fps = await page.evaluate(async () => {
    const map = window.__kdt?.map;
    if (!map) return null;
    let frames = 0, run = true;
    const tick = () => { frames++; if (run) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    const start = performance.now();
    await new Promise((res) => { map.once('moveend', res); map.easeTo({ bearing: map.getBearing() + 120, duration: 4000, easing: (t) => t }); });
    run = false;
    return Math.round(frames / ((performance.now() - start) / 1000));
  });
  mkdirSync('perf-out', { recursive: true });
  const shot = `perf-out/${VIEWS.indexOf(v) + 1}.png`;
  await page.screenshot({ path: shot });
  results.push({
    view: v.name, building_requests: loaded.count, failed: loaded.errors,
    building_kb: Math.round(loaded.bytes / 1024),
    first_tile_s: loaded.first != null ? +(loaded.first / 1000).toFixed(2) : null,
    ready_s: loaded.last != null ? +(loaded.last / 1000).toFixed(2) : null,
    fps_rotate: fps, rotate_extra_kb: Math.round((bytes - loaded.bytes) / 1024), screenshot: shot,
  });
  await ctx.close();
}
await browser.close();

console.log(`URL: ${url}\nБраузер: ${channel}${headed ? ' (з вікном)' : ' (headless)'}; GPU: ${renderer}`);
console.table(results);
const out = `perf-out/perf-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(out, JSON.stringify({ url, channel, headed, renderer, results }, null, 1));
console.log(`Збережено: ${out}`);
