// Вимірювання швидкодії 3D-шару будівель у справжньому браузері (Chrome або Edge через playwright-core).
//
//   node tools/perf.mjs [url] [--headed] [--browser=chrome|msedge] [--no-repeat]
//   CHROME_PATH=/шлях/до/chromium node tools/perf.mjs …   (Linux, CI)
//
// Для кожного виду — окремий «холодний» профіль без кешу: час до готовності шару будівель, кількість запитів
// і обсяг даних будівель з мережі, FPS під час рівномірного обертання карти на 120° за 4 с. Потім — повторне
// відкриття того самого виду в тому ж профілі (кеш браузера / Service Worker): скільки ще йде з мережі.
// Розуміє нові тайли (buildings.pmtiles, /tiles/buildings/…) і старі GeoJSON-тайли (/api/tiles/buildings/…
// або прямі запити до ArcGIS Адреси_полі/0) — тож можна порівняти з попередніми версіями.
import { mkdirSync, writeFileSync } from 'node:fs';

// Запити, які робить сам Service Worker, Playwright показує лише з цим прапорцем.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1';
const { chromium } = await import('playwright-core');

const args = process.argv.slice(2);
const url = (args.find((a) => !a.startsWith('--')) ?? 'http://localhost:5173/').replace(/#.*$/, '');
const headed = args.includes('--headed');
const repeat = !args.includes('--no-repeat');
const channel = (args.find((a) => a.startsWith('--browser=')) ?? '--browser=chrome').split('=')[1];

const VIEWS = [
  { name: 'Усе місто, z12.3', hash: '#12.3/50.4501/30.5234/-18/55' },
  { name: 'Центр, z14', hash: '#14/50.4475/30.5196/-18/55' },
  { name: 'Троєщина, z15', hash: '#15/50.5135/30.6040/-18/55' },
];
const SERVICE = encodeURIComponent('Адреси_полі');
const isBuildings = (u) =>
  u.includes('buildings.pmtiles')
  || (u.includes('/tiles/buildings/') && !u.endsWith('meta.json'))
  || u.includes('/api/tiles/buildings/')
  || (u.includes(SERVICE) && u.includes('/FeatureServer/0/query') && !u.includes('objectid%3D'));

/**
 * Відкриває вид (navigate) і чекає готовності шару будівель. Рахує лише байти, що прийшли з мережі:
 * відповіді сторінці від Service Worker не рахуються, а запити, які SW робить у мережу, — рахуються.
 */
async function measureLoad(page, navigate) {
  const ctx = page.context();
  const reqs = new Map();
  let t0 = 0, first = null, last = null, bytes = 0, count = 0, cached = 0;
  const onReq = (r) => { if (isBuildings(r.url())) reqs.set(r, 'pending'); };
  const onDone = async (r) => {
    if (!reqs.has(r)) return;
    reqs.set(r, 'done');
    const fromSwToNet = !!r.serviceWorker();
    const resp = await r.response().catch(() => null);
    if (!fromSwToNet) { const t = performance.now() - t0; first ??= t; last = t; }
    if (!fromSwToNet && resp?.fromServiceWorker()) { cached++; return; }
    count++;
    try { bytes += (await r.sizes()).responseBodySize; } catch { /* */ }
  };
  const onFail = (r) => { if (reqs.has(r)) reqs.set(r, 'failed'); };
  ctx.on('request', onReq); ctx.on('requestfinished', onDone); ctx.on('requestfailed', onFail);
  t0 = performance.now();
  await navigate();
  const deadline = Date.now() + 60_000;
  let quietSince = Date.now(), seen = 0, readyAt = null;
  while (Date.now() < deadline) {
    await page.waitForTimeout(200);
    const st = await page.evaluate(() => {
      const d = window.__kdt?.deck?.overlay?._deck;
      if (!d) return null;
      const l = d.layerManager?.getLayers().find((x) => x.id === 'buildings');
      return l ? { loaded: l.isLoaded, tiles: l.state?.tileset?.selectedTiles?.length ?? 0 } : { loaded: false, tiles: 0 };
    }).catch(() => null);
    if (st?.loaded && st.tiles > 0) { readyAt = performance.now() - t0; break; }
    const pending = [...reqs.values()].filter((s) => s === 'pending').length;
    if (reqs.size !== seen || pending) { seen = reqs.size; quietSince = Date.now(); }
    if (st === null && Date.now() - quietSince > 1500 && (count > 0 || performance.now() - t0 > 45_000)) break;
  }
  await page.waitForTimeout(400); // дочитати розміри відповідей
  ctx.off('request', onReq); ctx.off('requestfinished', onDone); ctx.off('requestfailed', onFail);
  // запити SW теж із served-from-cache не рахуються як «з кешу» — cached = відповіді сторінці від SW мінус мережеві
  return { count, cached: Math.max(0, cached - count), kb: Math.round(bytes / 1024), first, ready: readyAt ?? last };
}
const s = (ms) => (ms != null ? +(ms / 1000).toFixed(2) : null);

// CHROME_PATH — шлях до іншого Chromium (Linux, CI); інакше встановлений Chrome або Edge за --browser.
const exe = process.env.CHROME_PATH;
const browser = await chromium.launch({
  ...(exe ? { executablePath: exe } : { channel }), headless: !headed,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])],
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
  const cold = await measureLoad(page, () => page.goto(url + v.hash, { waitUntil: 'domcontentloaded' }));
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
  let warm = null;
  if (repeat) {
    await page.goto('about:blank');
    warm = await measureLoad(page, () => page.goto(url + v.hash, { waitUntil: 'domcontentloaded' }));
  }
  results.push({
    view: v.name, requests: cold.count, net_kb: cold.kb, first_s: s(cold.first), ready_s: s(cold.ready), fps,
    ...(warm ? { repeat_ready_s: s(warm.ready), repeat_net_kb: warm.kb, repeat_from_cache: warm.cached } : {}),
    screenshot: shot,
  });
  await ctx.close();
}
await browser.close();

console.log(`URL: ${url}\nБраузер: ${channel}${headed ? ' (з вікном)' : ' (headless)'}; GPU: ${renderer}`);
console.table(results);
const out = `perf-out/perf-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(out, JSON.stringify({ url, channel, headed, renderer, results }, null, 1));
console.log(`Збережено: ${out}`);
