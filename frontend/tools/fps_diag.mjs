// Що забирає кадри: FPS під час обертання з вимиканням по черзі освітлення, будівель і підкладки.
//   node tools/fps_diag.mjs [url#вид]
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'http://localhost:5173/#14/50.4475/30.5196/-18/55';
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(url);
await page.waitForFunction(() => {
  const l = window.__kdt?.deck?.overlay?._deck?.layerManager?.getLayers().find((x) => x.id === 'buildings');
  return l?.isLoaded;
}, null, { timeout: 60_000 });
await page.waitForTimeout(1500);

const fps = () => page.evaluate(async () => {
  const map = window.__kdt.map;
  let frames = 0, run = true;
  const tick = () => { frames++; if (run) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  const start = performance.now();
  await new Promise((res) => { map.once('moveend', res); map.easeTo({ bearing: map.getBearing() + 60, duration: 3000, easing: (t) => t }); });
  run = false;
  const deck = window.__kdt.deck.overlay._deck;
  const m = deck.metrics ?? {};
  const pick = (k) => (m[k] != null ? Math.round(m[k] * 10) / 10 : undefined);
  return { fps: Math.round(frames / ((performance.now() - start) / 1000)), deckLayers: deck.layerManager.getLayers().length,
    cpuMs: pick('cpuTimePerFrame'), gpuMs: pick('gpuTimePerFrame'), updAttrMs: pick('updateAttributesTime'), setPropsMs: pick('setPropsTime') };
});
const out = {};
out.full = await fps();
out.full_again = await fps(); // тайли вже в пам'яті
await page.evaluate(() => { const o = window.__kdt.deck.overlay; o.setProps({ effects: [] }); });
out.no_lighting = await fps();
await page.evaluate(() => {
  const o = window.__kdt.deck.overlay;
  const layers = o._deck.props.layers;
  o.setProps({ layers: layers.filter((l) => l.id !== 'buildings') });
});
out.no_buildings = await fps();
await page.evaluate(() => {
  const m = window.__kdt.map;
  for (const l of m.getStyle().layers) m.setLayoutProperty(l.id, 'visibility', 'none');
});
out.no_buildings_no_basemap = await fps();
console.log(JSON.stringify(out, null, 1));
await browser.close();
