// Наскрізна перевірка головного шляху: адреса → паспорт будинку (транспорт поруч, сторінка для друку) → де бракує → транспортна доступність міста → таблиці міста →
// підказані місця → готове обґрунтування → пілотний вхід і збережена пропозиція;
// гри (новий об'єкт і знесення змінюють показники й карту, а поза грою місто лишається справжнім);
// і бюджет трафіку: скільки даних коштує перше відкриття й один паспорт на телефоні;
// повна сцена (світло, тіні, дерева, авто): чи збираються шейдери, чи складається кадр удень і вночі, чи вона поступається аналітичному вигляду.
//
//   node tools/scenario_check.mjs [url] [--ci] [--shot=файл.png] [--only=main|game|phone|scene]
//
// --ci — без відеокарти (програмне малювання, найлегша графіка): так перевірка йде перед кожною публікацією.
// CHROME=/шлях — інший браузер. Код виходу 1 — якщо якийсь крок не спрацював.
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const ci = args.includes('--ci');
const base = (args.find((a) => !a.startsWith('--')) ?? 'http://localhost:5173/').replace(/[?#].*$/, '');
const only = flag('only'), part = (name) => !only || only === name;
const software = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const b = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }),
  args: ci || process.env.CHROME ? software : ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'],
});
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'ЗБІЙ'} ${name}${info ? `: ${info}` : ''}`); if (!ok) failed++; };

/** Сторінка й лічильник власного трафіку: текстові файли рахуються стисненими, як їх віддає GitHub Pages. */
async function open(options, query, init) {
  const ctx = await b.newContext({ ...options, serviceWorkers: 'block' });
  if (init) await ctx.addInitScript(init);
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
if (part('main')) {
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
  await page.waitForSelector('#b-stops', { timeout: STEP }).catch(() => {});
  const ride = await page.evaluate(() => ({ level: document.querySelector('.lvl b')?.textContent, rides: document.querySelectorAll('#b-transit .rides li').length }));
  check('транспортна доступність будинку', /^[1-6]$/.test(ride.level ?? '') && ride.rides > 0, `рівень ${ride.level}, маршрутів ${ride.rides}`);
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

  await page.click('[data-topic=transport]', { timeout: STEP }).catch(() => {});
  await page.waitForSelector('#d-lv', { timeout: STEP }).catch(() => {});
  check('транспортна доступність на карті', await page.waitForFunction(() => window.__kdt.state.paint?.key === 'transit' && document.querySelectorAll('#d-tr .bar').length === 27, null, { timeout: STEP }).then(() => true, () => false), await text(page, '#d-tr .stat'));

  // стратегічний профіль: 18 показників × (місто + 10 районів), профіль району, показник району на карті
  await page.click('#rail [data-tab=strategy]', { timeout: STEP }).catch(() => {});
  await page.waitForSelector('#tab-strategy [data-k]', { timeout: STEP }).catch(() => {});
  check('стратегічний профіль: усі райони', await page.locator('#tab-strategy [data-k]').count() === 18 * 11, `${await page.locator('#tab-strategy [data-k]').count()}`);
  await page.click('#tab-strategy [data-ind=density]', { timeout: STEP }).catch(() => {});
  check('показник районів на карті', await page.waitForFunction(() => window.__kdt.state.paint?.key === 'profile:density', null, { timeout: STEP }).then(() => true, () => false), await text(page, '#legend b'));
  await page.selectOption('#s-dist', { label: 'Оболонський' }, { timeout: STEP }).catch(() => {});
  check('профіль району', await page.locator('.district tbody tr:not(.dir)').count() === 18 && await page.locator('.sides li').count() > 0, await text(page, '.sides'));
  // цілі міста: картки з картою й усі показники стратегії
  await page.click('#tab-strategy [data-view=goals]', { timeout: STEP }).catch(() => {});
  await page.waitForSelector('.goal', { timeout: STEP }).catch(() => {});
  check('цілі міста', await page.locator('.goal').count() === 8 && await page.locator('.goals tbody tr').count() === 164, await text(page, '#s-body p'));
  await page.click('#tab-strategy [data-goal=recycling]', { timeout: STEP }).catch(() => {});
  check('ціль на карті', await page.waitForFunction(() => window.__kdt.state.paint?.key === 'svc:recycling', null, { timeout: STEP }).then(() => true, () => false), await text(page, '#legend b'));
  // звернення до 1551: теми й частота за районами на карті
  await page.click('#tab-strategy [data-view=appeals]', { timeout: STEP }).catch(() => {});
  await page.waitForSelector('.theme', { timeout: STEP }).catch(() => {});
  await page.click('[data-theme=lift] summary', { timeout: STEP }).catch(() => {});
  check('звернення на карті', await page.waitForFunction(() => window.__kdt.state.paint?.key === 'profile:appeals-lift', null, { timeout: STEP }).then(() => true, () => false) && await page.locator('.theme').count() === 21, await text(page, '#legend b'));
  // населення до 2034 року: три діаграми, таблиця районів, наповненість класів на карті
  await page.click('#tab-strategy [data-view=population]', { timeout: STEP }).catch(() => {});
  await page.waitForSelector('#s-body .diff', { timeout: STEP }).catch(() => {});
  check('населення району до 2034 року', await page.waitForFunction(() => window.__kdt.state.paint?.key === 'profile:population-class', null, { timeout: STEP }).then(() => true, () => false)
    && await page.locator('#s-body .diff').count() === 2 && await page.locator('#s-body [data-col]').count() === 3, await text(page, '#s-body h2'));
  await page.click('#tab-strategy [data-view=changes]', { timeout: STEP }).catch(() => {});
  await page.waitForSelector('#s-body .places li', { timeout: STEP }).catch(() => {});
  check('зміни в часі: зелень району й карта', await page.waitForFunction(() => window.__kdt.state.paint?.key === 'change:green', null, { timeout: STEP }).then(() => true, () => false)
    && await page.locator('#s-body .col').count() === 5 && await page.locator('#s-body .places li').count() > 0, await text(page, '#s-body .stat'));
  // територія для розвитку: квадрати резерву, один вид резерву
  await page.click('#tab-strategy [data-view=land]', { timeout: STEP }).catch(() => {});
  const squares = (key) => page.waitForFunction((k) => window.__kdt.state.paint?.key === k && window.__kdt.state.paint.cells.at.length, key, { timeout: STEP }).then((h) => h.jsonValue(), () => 0);
  await page.waitForSelector('#s-body [data-land]', { timeout: STEP }).catch(() => {});
  const whole = await squares('land:all');
  await page.click('#s-body [data-land=garages]', { timeout: STEP }).catch(() => {});
  const garages = await squares('land:garages');
  check('територія для розвитку на карті', whole > 1000 && garages > 50 && garages < whole, `${whole} квадратів, гаражі ${garages}`);
  // черговість вкладень: перша черга за бюджетом на карті, укриття з'являються, коли їхня вага більша
  await page.click('#tab-strategy [data-view=invest]', { timeout: STEP }).catch(() => {});
  await page.waitForSelector('#i-list li', { timeout: STEP }).catch(() => {});
  await page.selectOption('#s-dist', '0', { timeout: STEP }).catch(() => {});       // уся черга міста: понад 500 місць, район менший
  const queued = (shelter) => page.waitForFunction((s) => { const p = window.__kdt.state.paint; return p?.key.startsWith('invest:all:') && !!document.querySelector('[data-kind=shelter]') === s && p.points.n > 500 && p.points.n; }, shelter, { timeout: STEP }).then((h) => h.jsonValue(), () => 0);
  const equal = await queued(false);
  await page.click('#i-more', { timeout: STEP }).catch(() => {});
  const safer = await queued(true);
  check('черговість вкладень', equal > 0 && safer > 0 && equal !== safer && await page.locator('.steps tbody tr').count() === 9, `${equal} місць, з укриттями ${safer}`);
  await page.click('#rail [data-tab=data]', { timeout: STEP }).catch(() => {});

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

  // 5) зберегти пропозицію: у статичній версії вхід веде через навчальне вікно з вигаданими профілями
  await page.click('#pf-send', { timeout: STEP }).catch(() => {});
  await page.click('dialog.login .kd', { timeout: STEP }).catch(() => {});
  await page.click('[data-profile="test-2"]', { timeout: 10_000 }).catch(() => {});
  await page.waitForSelector('.prop', { timeout: STEP }).catch(() => {});
  check('пілотний вхід і збережена пропозиція', await page.locator('.prop').count() === 1 && /пілотний вхід/.test(await text(page, '#auth-box')), await text(page, '#auth-box'));
  if (flag('shot')) await page.screenshot({ path: flag('shot'), timeout: STEP });
  await close();
}

// ------------------------------------------------------------------ гра: вільне будівництво
if (part('game')) {
  const { page, close } = await open({ viewport: { width: 1000, height: 640 } }, `${ci ? '?q=0&aa=0' : ''}#16.4/50.4115/30.6385/0/30`);     // Позняки: гра починає там, де відкрито карту
  const hud = () => text(page, '#g-hud');
  await page.click('#rail [data-tab=game]');
  await page.waitForSelector('[data-act=start]', { timeout: STEP }).catch(() => {});
  check('завдання гри', await page.locator('[data-act=start]').count() === 5);
  await page.click('[data-act=start][data-v=free]', { timeout: STEP }).catch(() => {});
  await page.waitForFunction(() => document.querySelector('#g-hud')?.textContent.includes('Мешканці'), null, { timeout: STEP }).catch(() => {});

  // житлові будинки на екрані: частина з них історичні, їх гра не чіпає, тож беремо перший, який можна надбудувати
  const spots = await page.evaluate(() => {
    const { overlay } = window.__kdt.deck, { world } = window.__game, found = new Map(), { left, top } = document.getElementById('map').getBoundingClientRect();
    for (let y = 160; y < 560; y += 25) for (let x = 520; x < 940; x += 25) {
      const id = overlay.pickObject({ x: x - left, y: y - top, radius: 0, layerIds: ['buildings'] })?.object?.properties?.objectid;
      if (id && world.people[id] > 40 && !found.has(id)) found.set(id, { x, y });
    }
    return [...found.values()];
  });
  const before = await hud();
  for (const at of spots.slice(0, 5)) {
    await page.mouse.click(at.x, at.y);
    await page.waitForSelector('.g-card', { timeout: 5000 }).catch(() => {});
    if (await page.locator('[data-act=raise]').count()) break;
    await page.click('.g-card [data-act=close]', { timeout: 2000 }).catch(() => {});
  }
  await page.click('[data-act=raise]', { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(500);
  const raised = await hud();
  check('гра: надбудова додає мешканців', raised !== before && /\+/.test(raised), raised);

  await page.click('[data-act=tool][data-v=playground]', { timeout: STEP }).catch(() => {});
  for (let k = 0; k < 24; k++) {                         // перше вільне місце: не на вулиці й не на воді
    if (await page.evaluate(() => window.__game.game.projects.length > 1)) break;
    await page.mouse.click(540 + (k % 6) * 65, 200 + Math.floor(k / 6) * 90);
    await page.waitForTimeout(150);
  }
  check('гра: новий об\'єкт на карті', await page.evaluate(() => window.__game.game.projects.length) === 2, await hud());
  await page.click('#rail [data-tab=home]');
  // шари гри зникають із наступним кадром, а програмне малювання витрачає на нього близько пів секунди: чекаємо на стан, а не на час
  check('поза грою місто справжнє', await page.waitForFunction(() => !document.body.classList.contains('gaming') && !window.__kdt.deck.overlay._deck.layerManager.getLayers().some((l) => /-game|^game-/.test(l.id)),
    null, { timeout: 10_000, polling: 100 }).then(() => true, () => false));
  await close();
}

// ------------------------------------------------------------------ телефон: бюджет трафіку
if (part('phone')) {
  // як iPhone: Safari каже про 4 ядра й нічого про пам'ять; такий телефон має отримати повну сцену
  const { page, traffic, close } = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: ci ? 1 : 3, isMobile: true, hasTouch: true }, '#15.2/50.4525/30.5165/-20/57', () => {
    Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => 4 });
    Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => undefined });
  });
  await page.waitForTimeout(6000);
  check('перше відкриття на телефоні ≤ 2,3 МБ', traffic.kb <= 2300, `${Math.round(traffic.kb)} КБ без підкладки`);
  check('iPhone отримує повну сцену', await page.waitForFunction(() => window.__kdt.deck.scene.active, null, { timeout: STEP, polling: 300 }).then(() => true, () => false));
  const start = traffic.kb;
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('kdt:passport', { detail: 100000 })));
  await page.waitForSelector('.passport .svc-row', { timeout: STEP }).catch(() => {});
  await page.waitForTimeout(1500);
  check('паспорт на телефоні ≤ 300 КБ', await page.locator('.passport .svc-row').count() === 13 && traffic.kb - start <= 300, `${Math.round(traffic.kb - start)} КБ`);
  await close();
}

// ------------------------------------------------------------------ повна сцена (головний шлях і гра йдуть найлегшою графікою)
if (part('scene')) {
  const { page, close } = await open({ viewport: { width: 560, height: 380 } }, '?q=1&aa=0#16.6/50.4488/30.5215/20/66');
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && /shader|webgl|deck|luma/i.test(m.text())) errors.push(m.text().slice(0, 300)); });
  await page.waitForFunction(() => window.__kdt.map.areTilesLoaded(), null, { timeout: STEP, polling: 300 }).catch(() => {});
  // з відкритою панеллю середина екрана — не середина погляду: тіні на землі мають лягати там, де їх малює deck.gl
  const miss = await page.evaluate(() => {
    const k = window.__kdt, vp = k.deck.overlay._deck.getViewports()[0], { eye, rays: [r0, rx, ry] } = k.deck.scene.frame;
    const ground = (px, py) => { const d = r0.map((r, i) => r + rx[i] * px + ry[i] * (1 - py)), t = -eye[2] / d[2]; return [eye[0] + d[0] * t, eye[1] + d[1] * t]; };
    const real = (px, py) => { const [x, y] = vp.projectPosition([...vp.unproject([px * vp.width, py * vp.height], { targetZ: 0 }), 0]), m = vp.distanceScales.metersPerUnit; return [x * m[0], y * m[1]]; };
    // порівнюємо відстані між парами точок: так не важить, від якого місця сцена відлічує метри
    const pts = [[0.1, 0.9], [0.9, 0.9], [0.5, 0.5], [0.8, 0.6]], a = pts.map((p) => ground(...p)), b = pts.map((p) => real(...p));
    return { pad: Math.max(k.map.getPadding().left, k.map.getPadding().bottom), off: Math.max(...[1, 2, 3].map((i) => Math.hypot(a[i][0] - a[0][0] - b[i][0] + b[0][0], a[i][1] - a[0][1] - b[i][1] + b[0][1]))) };
  });
  check('тіні на землі не зсунуті, коли відкрито панель', miss.pad > 100 && miss.off < 0.5, `панель ${Math.round(miss.pad)} px, похибка ${miss.off.toFixed(2)} м`);
  await page.addStyleTag({ content: '#panel,#rail,#light,#weather,#air-alert,#toast{display:none!important} #map{inset:0!important}' });      // міряємо саму картину
  /** Дочекатися складеного кадру й повернути середню яскравість і розкид (0–255) середини знімка. */
  const frame = async (change) => {
    await page.evaluate((c) => { const k = window.__kdt; k.deck.scene.samples = 0; Object.assign(k.state, c); k.emit(); }, change);
    await page.waitForTimeout(700);
    const ready = await page.waitForFunction(() => { const s = window.__kdt.deck.scene; return s.active && s.samples >= 3; }, null, { timeout: 40_000, polling: 200 }).then(() => true, () => false);
    const png = (await page.screenshot({ clip: { x: 60, y: 120, width: 440, height: 220 } })).toString('base64');
    return page.evaluate(async ({ png, ready }) => {
      const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob()), c = new OffscreenCanvas(img.width, img.height).getContext('2d');
      c.drawImage(img, 0, 0);
      const d = c.getImageData(0, 0, img.width, img.height).data, l = [];
      for (let i = 0; i < d.length; i += 4) l.push(d[i] * 0.21 + d[i + 1] * 0.72 + d[i + 2] * 0.07);
      const mean = l.reduce((a, b) => a + b, 0) / l.length;
      return { ready, mean, spread: Math.sqrt(l.reduce((a, b) => a + (b - mean) ** 2, 0) / l.length) };
    }, { png, ready });
  };
  const say = (f) => `яскравість ${f.mean.toFixed(0)}, розкид ${f.spread.toFixed(0)}`;
  const noon = await frame({ realistic: true, sunMinutes: 720 });
  check('повна сцена вдень', noon.ready && noon.mean > 60 && noon.mean < 190 && noon.spread > 18, say(noon));
  const night = await frame({ sunMinutes: 1400 });
  check('повна сцена вночі темніша, але не чорна', night.ready && night.mean > 4 && night.mean < noon.mean * 0.6 && night.spread > 5, say(night));
  const cars = () => window.__kdt.deck.overlay._deck.layerManager.getLayers().some((l) => l.id.startsWith('decor-cars'));
  const before = await page.evaluate(cars);
  await page.evaluate(() => document.getElementById('btn-cars').click());
  check('авто на вулицях — лише коли їх увімкнули', !before && await page.waitForFunction(cars, null, { timeout: STEP, polling: 200 }).then(() => true, () => false));
  await page.evaluate(() => { Object.assign(window.__kdt.state, { realistic: false, sunMinutes: 720 }); window.__kdt.emit(); });
  check('аналітичний вигляд малюється без повної сцени', await page.waitForFunction(() => !window.__kdt.deck.scene.active, null, { timeout: STEP, polling: 200 }).then(() => true, () => false));
  check('шейдери без помилок', !errors.length, errors[0] ?? '');
  await close();
}
await b.close();
process.exit(failed ? 1 : 0);
