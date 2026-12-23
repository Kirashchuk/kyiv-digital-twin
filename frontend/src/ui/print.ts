// Паспорт будинку на одну сторінку A4: перегляд, друк або PDF через діалог браузера. Карта — знімок 3D-вигляду
// з лініями до найближчих послуг; QR-код веде на живий паспорт.
import '../print.css';
import { BAND } from '../paint';
import { qrSvg } from '../qr';
import { emit, esc, state } from '../state';
import { ukDate, kyivToday } from '../table';
import { homeFactRows, type PrintPassport } from './home';

const SHOT_W = 940;                              // ширина карти під час знімка, пікселі: однакова на телефоні й комп'ютері
const ACROSS_M: [number, number] = [900, 2600];  // скільки метрів міста вміщає знімок завширшки: найменше й найбільше

export async function openPrint(p: PrintPassport) {
  document.getElementById('print')?.remove();
  const link = new URL(location.pathname, location.origin);
  link.searchParams.set('b', String(p.oid));
  const el = document.createElement('div');
  el.id = 'print';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Паспорт на одну сторінку');
  el.innerHTML = `<div class="p-bar"><b>Паспорт на одну сторінку</b><button id="p-go" class="primary" disabled>Надрукувати або зберегти PDF</button><button id="p-close">Закрити</button></div>
    <article class="a4"><header><div><p class="kicker">Двійник Києва · паспорт будинку · ${ukDate(kyivToday())}</p><h1>${esc(p.title)}</h1><p class="muted">${esc(p.sub)}</p>
        ${p.met == null ? `<p>${esc(p.phrase)}</p>` : `<div class="score"><b>${p.met}</b><span>із ${p.rows.length} щоденних потреб у межах норми.<br/>${esc(p.phrase)}</span><div class="pips">${p.rows.map((r) => `<i class="${r.ok ? 'on' : ''}"></i>`).join('')}</div></div>`}</div>
        ${qrSvg(link.href)}</header>
      <div class="p-map">Готую карту…</div>
      <table class="p-needs"><thead><tr><th>Потреба і найближче місце</th><th class="num">Пішки</th><th class="num">Норма</th><th></th><th class="num">Порівняно з містом</th></tr></thead><tbody>${p.rows.map((r) => `<tr>
        <td>${esc(r.title)}${r.name ? ` <span>${esc(short(r.name))}</span>` : ''}</td><td class="num${r.ok ? '' : ' bad'}">${r.walk}</td><td class="num">${r.limit}${r.norm ? '' : '*'}</td>
        <td><div class="svc-bar"><i style="width:${Math.min(100, r.share * 100)}%;background:${r.ok ? BAND.best : BAND.worst}"></i><u style="left:50%"></u></div></td>
        <td class="num">${r.closer >= 0.5 ? `далі, ніж у ${Math.round(r.closer * 100)} %` : `ближче, ніж у ${Math.round((1 - r.closer) * 100)} %`}</td></tr>`).join('')}</tbody></table>
      <div class="p-two"><section><h2>Про будинок</h2><table>${p.about.map(row).join('')}</table></section><section id="p-facts" hidden><h2>У таблицях міста</h2><table></table></section></div>
      <footer>Відстані — вулицями, стежками й дворами від центру будинку до найближчого місця, розрахунок ${ukDate(p.generated)}. Риска на смузі — норма; зірочка — орієнтир платформи, а не вимога державних будівельних норм. Кількість мешканців оцінено за площею житла, це не облік.
        Дані: ГІС Києва, Портал відкритих даних Києва, © учасники OpenStreetMap, Copernicus Sentinel-2. ${esc(link.href)}</footer></article>`;
  document.body.appendChild(el);
  document.body.classList.add('printing');
  const page = el.querySelector<HTMLElement>('.a4')!;
  const scale = () => { page.style.zoom = String(Math.min(1, (innerWidth - 12) / 794)); };   // 210 мм = 794 пікселі
  scale();
  const close = () => { el.remove(); document.body.classList.remove('printing'); removeEventListener('resize', scale); removeEventListener('keydown', esq); };
  const esq = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  addEventListener('resize', scale);
  addEventListener('keydown', esq);
  const go = el.querySelector<HTMLButtonElement>('#p-go')!;
  go.onclick = () => window.print();
  el.querySelector<HTMLButtonElement>('#p-close')!.onclick = close;
  const facts = await homeFactRows(p.oid, p.lon, p.lat);
  if (facts.length) { const f = el.querySelector<HTMLElement>('#p-facts')!; f.hidden = false; f.querySelector('table')!.innerHTML = facts.slice(0, 5).map(([k, v]) => row([k, short(v, 110)])).join(''); }
  // Карта займає місце, що лишилося на сторінці, тож знімається після решти вмісту
  const box = el.querySelector<HTMLElement>('.p-map')!;
  const src = await picture(p.lon, p.lat, box.clientWidth / box.clientHeight).catch((e) => { console.warn('знімок карти', e); return null; });
  if (src) box.innerHTML = `<img alt="Будинок і найближчі послуги на 3D-карті" src="${src}"/>`; else box.remove();
  go.disabled = false;
}

const row = ([k, v]: [string, string]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`;
const short = (s: string, n = 46) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Знімок карти навколо будинку. Обидва полотна (підкладка й 3D) читаються в тому самому кадрі, де намальовані. */
async function picture(lon: number, lat: number, ratio: number): Promise<string | null> {
  const { map, deck } = (window as any).__kdt ?? {};
  if (!map || !deck) return null;
  const back = { center: map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), padding: map.getPadding() };
  const box: HTMLElement = map.getContainer(), style = box.style.cssText, overlay = state.overlay;
  const W = SHOT_W, H = Math.round(W / ratio);
  map.stop();
  box.style.cssText = `${style};inset:auto;left:0;top:0;width:${W}px;height:${H}px`;
  map.resize();
  try {
    frame(map, lon, lat, W, H, overlay?.points ?? []);
    if (overlay) { state.overlay = { ...overlay, key: `${overlay.key}:print`, points: overlay.points.filter((q) => inside(map, q, W, H)) }; emit(); }
    await settled(map, deck);
    const out = document.createElement('canvas');
    out.width = W * 2; out.height = H * 2;
    const ctx = out.getContext('2d')!;
    await new Promise<void>((done) => {
      map.once('render', () => {
        const engine = deck.overlay._deck;
        engine.redraw('print');
        for (const c of [map.getCanvas(), engine.getCanvas()] as HTMLCanvasElement[]) ctx.drawImage(c, 0, 0, out.width, out.height);
        done();
      });
      map.triggerRepaint();
    });
    return out.toDataURL('image/jpeg', 0.88);
  } finally {
    box.style.cssText = style;
    map.resize();
    if (overlay) { state.overlay = overlay; emit(); }
    map.jumpTo(back);
  }
}

type Spot = { p: number[]; label: string };
/** Скільки місця навколо точки займає підпис: він стоїть над нею, по центру. */
const edge = (label: string) => ({ x: label ? label.length * 3.9 + 8 : 14, top: label ? 34 : 12, bottom: 12 });
const inside = (map: any, q: any, W: number, H: number) => {
  const { x, y } = map.project(q.p), e = edge(q.label);
  return x > e.x && W - x > e.x && y > e.top && H - y > e.bottom;
};

/** Найближчий вигляд, у якому цілими видно всі місця, що вміщаються в найширший. */
function frame(map: any, lon: number, lat: number, W: number, H: number, spots: Spot[]) {
  const zoomFor = (across: number) => Math.log2((78271.5 * Math.cos((lat * Math.PI) / 180)) / (across / W));
  const far = zoomFor(ACROSS_M[1]);
  map.jumpTo({ center: [lon, lat], zoom: far, pitch: 38, bearing: 0, padding: { top: 0, right: 0, bottom: 0, left: 0 } });
  const seen = spots.filter((q) => inside(map, q, W, H));
  if (seen.length < 2) return;
  for (let z = zoomFor(ACROSS_M[0]); z > far; z -= 0.1) {
    map.jumpTo({ zoom: z });
    for (let i = 0; i < 2; i++) {                // нахил трохи зсуває середину, тож двічі
      const at = seen.map((q) => { const { x, y } = map.project(q.p), e = edge(q.label); return { l: x - e.x, r: x + e.x, t: y - e.top, b: y + e.bottom }; });
      map.jumpTo({ center: map.unproject([(Math.min(...at.map((a) => a.l)) + Math.max(...at.map((a) => a.r))) / 2, (Math.min(...at.map((a) => a.t)) + Math.max(...at.map((a) => a.b))) / 2]) });
    }
    if (seen.every((q) => inside(map, q, W, H))) return;
  }
}

/** Чекає, поки довантажаться тайли підкладки й будинків; далі 12 с — з тим, що є. */
async function settled(map: any, deck: any) {
  const until = performance.now() + 12_000, pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const ready = () => map.areTilesLoaded() && deck.overlay._deck.layerManager?.getLayers().every((l: any) => l.id !== 'buildings' || l.isLoaded);
  await pause(400);                              // тайли будинків запитуються через 100 мс після зупинки
  while (performance.now() < until && !ready()) await pause(200);
  await pause(500);                              // підписи місць стають на свої місця після кадру спокою
}
