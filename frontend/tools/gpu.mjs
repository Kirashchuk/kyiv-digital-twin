// Де губляться кадри на справжній відеокарті: перше завантаження, обертання, переліт у нове місце, і скільки мілісекунд
// відеокарти забирає кожна частина сцени (карти тіней, будинки, дерева, земля, складання кадру).
//
//   node tools/gpu.mjs [url] [--q=0|1|2] [--size=1800x1000] [--browser=шлях до chrome або msedge] [--software]
//
// Без залежностей: потрібні лише Node 22+ і встановлений Chrome або Edge. Відкриває окремий порожній профіль без
// вікна, власних вкладок і входів людини не торкається, після роботи профіль видаляє.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2), flag = (n) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const url = args.find((a) => !a.startsWith('--')) ?? 'https://kirashchuk.github.io/kyiv-digital-twin/';
const [W, H] = (flag('size') ?? '1800x1000').split('x').map(Number), q = flag('q');
const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
const browser = flag('browser') ?? process.env.CHROME ?? [
  ...roots.flatMap((r) => [join(r, 'Google/Chrome/Application/chrome.exe'), join(r, 'Microsoft/Edge/Application/msedge.exe')]),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium',
].find((p) => existsSync(p));
if (!browser) { console.error('Не знайдено Chrome чи Edge: вкажіть --browser=шлях'); process.exit(1); }

const profile = mkdtempSync(join(tmpdir(), 'kdt-gpu-'));
const proc = spawn(browser, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, `--window-size=${W},${H}`, '--no-first-run', '--no-default-browser-check',
  '--ignore-gpu-blocklist', '--enable-webgl-developer-extensions', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  ...(args.includes('--software') ? ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--enable-gpu']),
  'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const endpoint = await new Promise((res, rej) => {
  let out = '';
  proc.stderr.on('data', (d) => { out += d; const m = out.match(/ws:\/\/\S+/); if (m) res(m[0]); });
  proc.on('exit', () => rej(new Error(`браузер закрився: ${out.slice(-400)}`)));
});
const base = endpoint.replace(/^ws/, 'http').replace(/\/devtools.*/, '');
const target = (await (await fetch(`${base}/json`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res) => (ws.onopen = res));
let id = 0; const waiting = new Map();
ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); } };
const send = (method, params = {}) => new Promise((res, rej) => { waiting.set(++id, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
const run = async (fn, ...a) => {
  const r = await send('Runtime.evaluate', { expression: `(${fn})(${a.map((v) => JSON.stringify(v)).join()})`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Те, що працює всередині сторінки: проміжки між кадрами й час відеокарти за частинами сцени. */
function inPage() {
  // у браузері без вікна сайт вимикає підбір графіки під швидкість — а міряти треба те, що бачить людина
  Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
  const T = (window.__gpu = { gaps: [], tasks: [], marks: {}, gpu: new Map(), on: false });
  let last = performance.now();
  const tick = (t) => { T.gaps.push([Math.round(t), Math.round((t - last) * 10) / 10]); last = t; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  new PerformanceObserver((l) => l.getEntries().forEach((e) => T.tasks.push([Math.round(e.startTime), Math.round(e.duration)]))).observe({ type: 'longtask', buffered: true });
  const loaded = () => { const k = window.__kdt; return !!k?.deck && k.map.areTilesLoaded() && !!k.deck.overlay._deck?.layerManager?.getLayers().find((l) => l.id === 'buildings')?.isLoaded; };
  T.loaded = loaded;
  const iv = setInterval(() => { const m = T.marks; if (window.__kdt?.map) m.map ??= Math.round(performance.now()); if (window.__kdt?.deck) m.deck ??= Math.round(performance.now()); if (loaded()) { m.loaded ??= Math.round(performance.now()); clearInterval(iv); } }, 20);
  const open = [];
  T.timers = () => {
    const s = window.__kdt.deck.scene, gl = s.gl, ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    if (!ext) return false;
    const timed = (key, fn) => {
      if (!T.on || gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY)) return fn();
      const query = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      try { return fn(); } finally { gl.endQuery(ext.TIME_ELAPSED_EXT); open.push([key, query]); }
    };
    const NAMES = { 2: 'сцена', 3: 'тіні', 4: 'висоти' }, full = s.full.bind(s), draw = s.pass.draw.bind(s.pass);
    let where = 'екран', first = '';
    s.full = (name, ...a) => timed(`${where === 'екран' ? '' : where}крок ${name}`, () => full(name, ...a));
    s.pass.draw = (o, t, f) => { where = `${NAMES[s.pass.mode]} ${t.width}: `; const c = (T.passes ??= {}); c[where] = (c[where] ?? 0) + 1; try { draw(o, t, f); } finally { where = 'екран'; } };
    const seen = new WeakSet();
    T.hook = () => { for (const l of window.__kdt.deck.overlay._deck.layerManager.getLayers()) {
      const own = !l.isComposite && l.id !== 'composite' && !seen.has(l) && l.draw;
      if (!own) continue;
      seen.add(l); const d = l.draw.bind(l), key = l.id.replace(/-?\d.*$/, '').replace(/-solid.*/, '');
      l.draw = (o) => timed(`${where === 'екран' ? 'екран: ' : where}${key}`, () => d(o));
    } };
    const poll = () => {
      T.hook();
      for (let i = open.length - 1; i >= 0; i--) { const [k, query] = open[i]; if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) continue;
        if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) { const v = T.gpu.get(k) ?? [0, 0]; v[0] += gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6; v[1]++; T.gpu.set(k, v); }
        gl.deleteQuery(query); open.splice(i, 1); }
      setTimeout(poll, 60);
    };
    poll();
    return true;
  };
}
const summary = (gaps) => {
  const g = gaps.map((x) => x[1]).sort((a, b) => a - b), at = (p) => g[Math.min(g.length - 1, Math.floor(g.length * p))] ?? 0, sum = g.reduce((a, b) => a + b, 0);
  return { fps: Math.round((g.length / sum) * 1000), p50: at(0.5), p95: at(0.95), max: g.at(-1), over50: g.filter((v) => v > 50).length, frames: g.length };
};
const start = () => run(() => { const T = window.__gpu; T.gaps.length = 0; T.tasks.length = 0; T.gpu.clear(); T.passes = {}; });
const stop = async () => run(() => { const T = window.__gpu; return { gaps: T.gaps.slice(1), tasks: T.tasks.slice(), passes: T.passes, gpu: [...T.gpu].map(([k, [ms, n]]) => [k, Math.round(ms * 10) / 10, n]) }; });
const still = () => run(() => new Promise((res) => { const t0 = performance.now(), f = () => { const s = window.__kdt.deck.scene; if ((window.__gpu.loaded() && (!s?.active || s.samples >= 8)) || performance.now() - t0 > 40000) res(); else setTimeout(f, 100); }; setTimeout(f, 900); }));
const print = (name, r, frames = summary(r.gaps)) => {
  console.log(`\n${name}: ${frames.fps} к/с, кадр ${frames.p50} мс (95 % — до ${frames.p95}, найдовший ${frames.max}), довших за 50 мс: ${frames.over50} із ${frames.frames}; довгі задачі: ${r.tasks.map((t) => t[1]).join(' ') || 'немає'}`);
  if (Object.keys(r.passes ?? {}).length) console.log('  проходів:', Object.entries(r.passes).map(([k, n]) => `${k.replace(': ', '')} ×${n}`).join(', '));
};

try {
  await send('Page.enable'); await send('Runtime.enable'); await send('Profiler.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${inPage})()` });
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  const view = '#16.4/50.4492/30.5225/-20/52', page = `${url.replace(/[?#].*$/, '')}${q ? `?q=${q}` : ''}${view}`;
  // 1) перше відкриття без кешу
  await send('Profiler.start');
  await send('Page.navigate', { url: page });
  for (let i = 0; i < 240 && !(await run(() => !!window.__gpu?.marks.loaded).catch(() => false)); i++) await sleep(250);
  await sleep(4000);
  const { profile: prof } = await send('Profiler.stop');
  const first = await stop();
  const info = await run(() => { const s = window.__kdt.deck.scene, d = s.gl.getExtension('WEBGL_debug_renderer_info'); return { gpu: s.gl.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : s.gl.RENDERER), cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory, dpr: devicePixelRatio, scene: s.active, aa: window.__kdt.deck.antialias, marks: window.__gpu.marks }; });
  console.log(JSON.stringify(info));
  print('Перше відкриття', first);
  console.log('  провали, мс (момент: тривалість):', first.gaps.filter((g) => g[1] > 80).map(([t, d]) => `${Math.round(t - d)}: ${Math.round(d)}`).join(', ') || 'немає');
  const by = new Map(prof.nodes.map((n) => [n.id, n])), self = new Map();
  prof.samples.forEach((s, i) => { const c = by.get(s).callFrame, k = `${c.functionName || '(anon)'} ${c.url.split('/').pop()}:${c.lineNumber}:${c.columnNumber}`; self.set(k, (self.get(k) ?? 0) + prof.timeDeltas[i] / 1000); });
  console.log('  код сторінки, мс:', [...self].filter(([k]) => !/^\((idle|root)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${k} ${v.toFixed(0)}`).join('; '));

  // 2) рух: обертання на завантаженому місці, переліт у нове, наближення
  const timers = await run(() => window.__gpu.timers());
  if (!timers) console.log('Час відеокарти цей браузер не показує.');
  const turn = () => run(() => new Promise((res) => { const { map } = window.__kdt; map.once('moveend', () => res()); map.easeTo({ bearing: map.getBearing() + 60, duration: 3000, easing: (t) => t }); }));
  const go = (center, zoom, duration) => run((center, zoom, duration) => new Promise((res) => { const { map } = window.__kdt; map.once('moveend', () => res()); map.easeTo({ center, zoom, duration, easing: (t) => t }); }), center, zoom, duration);
  const measure = async (name, fn) => { await still(); await start(); await fn(); print(name, await stop()); };
  await measure('Обертання', turn);
  await measure('Переліт у нове місце, 3 с, і 3 с після нього', async () => { await go([30.545, 50.437], 16.4, 3000); await sleep(3000); });
  await measure('Віддалення до z14,5 і 3 с після нього', async () => { await go([30.5225, 50.4492], 14.5, 2500); await sleep(3000); });
  await go([30.5225, 50.4492], 16.4, 300);
  // 3) час відеокарти за частинами: окремо, бо самі виміри трохи сповільнюють кадр
  if (timers) for (const [name, fn] of [['під час обертання', turn], ['нерухомий кадр', async () => { await run(() => { window.__kdt.deck.scene.constructor.version++; window.__kdt.map.triggerRepaint(); }); await sleep(3500); }]]) {
    await still(); await start(); await run(() => { window.__gpu.on = true; });
    await fn(); await run(() => { window.__gpu.on = false; }); await sleep(800);
    const r = await stop();
    console.log(`\nВідеокарта, ${name}: мс за один раз × разів`);
    for (const [k, ms, n] of r.gpu.sort((a, b) => b[1] - a[1]).slice(0, 24)) console.log(`  ${(ms / n).toFixed(2).padStart(7)} × ${String(n).padStart(4)}  ${k}`);
  }
  // 4) що дає вимкнення частин: частота кадрів під час обертання
  for (const [name, change] of [['без авто й ліхтарів', { decor: false, cars: false, lamps: false }], ['ще й без тіней', { shadows: false }], ['простий вигляд за поверховістю', { realistic: false }]]) {
    await run((c) => { const k = window.__kdt; Object.assign(k.state, c); k.emit(); }, change);
    await measure(`Обертання ${name}`, turn);
  }
  console.log('\nПісля вимірів:', JSON.stringify(await run(() => ({ scale: window.__kdt.deck.scene.scale, aa: window.__kdt.deck.antialias, storage: { ...localStorage } }))));
} finally {
  ws.close(); proc.kill(); await sleep(1200);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 }); } catch { console.log(`Тимчасовий профіль лишився: ${profile}`); }
}
process.exit(0);
