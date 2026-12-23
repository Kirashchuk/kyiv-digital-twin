// Гра «Збудуй Київ»: керування. Місто двійника — ігрове поле: тут інструменти, курсор-будівля, час і перемальовування.
// Обчислення — core.ts і world.ts, вигляд на карті — layers.ts і overlay.ts, розмітка — panel.ts.
import type * as maplibregl from 'maplibre-gl';
import './game.css';
import { addressOf, KX, KY, loadBase, loadCity, loadDistances, loadServicePoints, loadWalk, type City } from '../access';
import { heightFor, loadAppearance, lookFor, typeOf, WIN, TYPE } from '../appearance';
import type { DeckController } from '../deck';
import { ensureGreen, greenAt } from '../ground';
import { clearPaint, hexRgb, setPaint, BAND } from '../paint';
import { state, toast } from '../state';
import { daylight, sunTimestamp } from '../sun';
import { refreshTrees } from '../trees';
import { activeTab, mapPadding } from '../ui/tabs';
import { capacityOf, Game, lengthOf, money, priceOf, takeOf, titleOf, whereOf, type Block, type Old, type Spec } from './core';
import { editTile, plotsOf, type Plot } from './edit';
import { flowsAround } from './flows';
import { setFrame, toLL, toXY } from './frame';
import { hook, type GameView } from './hook';
import { gameLayers, syncGround, tint } from './layers';
import { Overlay, type Ghost } from './overlay';
import { hud, panel, report, strip, tip } from './panel';
import { MAX_DENSITY, MISSIONS, toolOf, type Tool } from './rules';
import { area, boxOf, centroid, footprint, inside, layOut, LAYOUTS, lineHits, overlaps, tangled, type Layout } from './shapes';
import { decode, encode, forget, geojson, pack, planText, store, stored, unpack, type Packed } from './share';
import { Site, toSegment } from './site';
import { World, sampleLine, type XY } from './world';

type RGB = [number, number, number];
/** Рішення, яке ще не прийнято: що буде, скільки коштує, що заважає. */
export interface Draft { spec: Spec | null; issue: string | null; into: number; homes: number[]; people: number; density: [number, number] | null; locked: boolean; at: XY; note?: string }
export type Card = { kind: 'old'; old: Old; plot: Plot; title: string; address: string | null; protected: boolean; floors: number; met: number; quality: number; lacks: string[]; converts: { tool: Tool; into: number; cost: number }[] } | { kind: 'project'; id: number };

export const ui = {
  screen: 'loading' as 'loading' | 'missions' | 'play' | 'failed', loaded: 0, saved: null as Packed | null, shared: false,
  tool: null as Tool | null, layout: 'perimeter' as Layout, floors: {} as Record<string, number>, lens: null as string | null, auto: true,
  draft: null as Draft | null, points: [] as XY[], card: null as Card | null, speed: 0, touch: matchMedia('(hover: none)').matches,
};
let map: maplibregl.Map, deckOf: () => DeckController | null, city: City, world: World | null = null, overlay: Overlay | null = null, site: Site | null = null;
export let game: Game | null = null;
let origin: [number, number] = [0, 0], rev = 0, turn = 0, cursor: XY | null = null, screen = { x: 0, y: 0 }, busy = false;
const $ = (id: string) => document.getElementById(id)!;
const oids = { gone: new Set<number>() as ReadonlySet<number>, lift: new Map<number, number>() as ReadonlyMap<number, number> };

// ------------------------------------------------------------------ вхід і вихід
export async function openGame(m: maplibregl.Map, deck: () => DeckController | null) {
  map = m; deckOf = deck;
  shell();
  if (!world) {
    ui.screen = 'loading'; draw();
    try { await load(); } catch (e) { console.error(e); ui.screen = 'failed'; draw(); return; }
    ui.saved = stored();
    const link = new URLSearchParams(location.search).get('game'), s = link && link.length > 20 ? await decode(link) : null;
    ui.screen = 'missions';
    if (s && activeTab === 'game') { ui.shared = true; resume(s); return; }
  }
  if (activeTab !== 'game') return;                                       // поки вантажилося, перейшли в інший розділ
  if (game) enter(); else draw();
}
/** Інший розділ: час зупиняється, карта знову показує справжнє місто. Правки лишаються в грі. */
export function leaveGame() {
  if (!hook.view && !overlay) return;
  ui.speed = 0; drop(); ui.tool = null;
  hook.view = null;
  overlay?.remove(); overlay = null;
  document.body.classList.remove('gaming', 'placing');
  for (const id of ['g-hud', 'g-strip', 'g-tip']) $(id).hidden = true;
  map.doubleClickZoom.enable();
  syncGround(map, null);
  if (state.paint?.key.startsWith('game:')) clearPaint();
  refreshTrees(); deckOf()?.render();
}

async function load() {
  const step = <T,>(p: Promise<T>) => p.then((v) => { ui.loaded++; const b = document.querySelector<HTMLElement>('#tab-game .g-load i'); if (b) b.style.width = `${(ui.loaded / 18) * 100}%`; return v; });
  city = await step(loadCity());
  const [b, pts, net, , ...dists] = await Promise.all([step(loadBase()), step(loadServicePoints()), step(loadWalk()), step(loadAppearance()), ...city.services.map((s) => step(loadDistances(s.id)))]);
  origin = [city.bbox[0], city.bbox[1]];
  setFrame(city.bbox);
  const n = b.n, x = new Float32Array(n), y = new Float32Array(n), sx = ((city.bbox[2] - city.bbox[0]) * KX) / 65535, sy = ((city.bbox[3] - city.bbox[1]) * KY) / 65535;
  for (let i = 0; i < n; i++) { x[i] = b.x[i] * sx; y[i] = b.y[i] * sy; }
  const points: Record<string, { x: Float32Array; y: Float32Array; n: number }> = {};
  for (const [id, p] of Object.entries(pts)) {
    if (id === 'park') continue;                                          // відстань до парку — до входів, а в даних лише середини
    const q = { x: new Float32Array(p.n), y: new Float32Array(p.n), n: p.n };
    for (let i = 0; i < p.n; i++) [q.x[i], q.y[i]] = toXY(p.lon[i], p.lat[i]);
    points[id] = q;
  }
  world = new World({ n, x, y, residents: b.residents, level: b.district, green: b.green, services: city.services, points, net, people: city.population,
    dist: Object.fromEntries(city.services.map((s, i) => [s.id, dists[i]])) });
}
export const districts = () => Object.keys(city.districts);
export const services = () => city.services;

function begin(id: string) {
  const m = MISSIONS.find((q) => q.id === id)!;
  let d = m.district ? districts().indexOf(m.district) + 1 : 0;
  if (!m.district) { const c = map.getCenter(); d = world!.districtAt(...toXY(c.lng, c.lat)); }
  game = new Game(world!, m, m.district ? d : 0);
  if (!m.district) game.watch(d);
  ui.shared = false; ui.saved = null;
  if (m.district) map.flyTo({ center: [m.view[0], m.view[1]], zoom: m.view[2], pitch: 50, bearing: -15, padding: mapPadding(), duration: 1800 });
  ui.lens = m.goals[0]?.kind === 'within' ? `svc:${m.goals[0].svc}` : null;
  enter();
}
function resume(s: Packed) {
  const m = MISSIONS.find((q) => q.id === s.mission) ?? MISSIONS[MISSIONS.length - 1];
  game = new Game(world!, m, m.district ? districts().indexOf(m.district) + 1 : 0);
  game.load(unpack(s, origin, KX, KY));
  const p = game.projects.at(-1);
  if (!m.district) game.watch(p ? world!.districtAt(...whereOf(p.spec)) : 0);
  if (p) map.flyTo({ center: toLL(whereOf(p.spec)), zoom: 15.6, pitch: 52, padding: mapPadding(), duration: 1600 });
  enter();
}
function enter() {
  ui.screen = 'play';
  document.body.classList.add('gaming');
  overlay ??= new Overlay(map);
  hook.view = view;
  site = null;
  changed(false);
  draw();
  $('panel-body').scrollTop = 0;
}

// ------------------------------------------------------------------ зв'язок із 3D-картою
const view: GameView = {
  key: '',
  edit: (tile, data) => editTile(tile, data, oids.gone, oids.lift),
  layers: (look) => (tint(map, daylight(sunTimestamp(state.sunMinutes)).sky), game ? gameLayers({ game, now: game.month + frac(), paint: homePaint, ground: (a, b) => deckOf()?.ground(a, b) ?? 0, selected: ui.card?.kind === 'project' ? ui.card.id : -1 }, look) : []),
  get gone() { return oids.gone; },
  footprints: () => {
    const rings = game?.projects.flatMap((p) => (p.spec.k === 'home' ? p.spec.blocks.map((b) => b.ring) : p.spec.k === 'service' && toolOf(p.spec.tool).size ? [p.spec.ring] : [])) ?? [];
    if (!rings.length) return [];
    const pos: number[] = [], starts = [0];
    for (const r of rings) { for (const p of [...r, r[0]]) pos.push(...toLL(p), 0); starts.push(pos.length / 3); }
    return [{ pos: Float64Array.from(pos), rings: starts, count: pos.length / 3 }];
  },
  place: (lon, lat) => clicked(toXY(lon, lat)),
  tooltip: (info) => {
    if (matchMedia('(hover: none)').matches) return null;      // на телефоні те саме показує картка
    if (ui.tool && !['inspect', 'demolish'].includes(ui.tool.id)) return null;
    const id = info.layer?.id === 'game-pins' ? (info.object as any)?.p.id : info.layer?.id === 'buildings-game' ? (info.object as any)?.project : null, p = id && game?.projects.find((q) => q.id === id);
    return p ? titleOf(p.spec) : id === null ? undefined : null;
  },
  pick: (hits) => {
    const pin = hits.find((h) => h.layer?.id === 'game-pins'), top = pin ?? hits.find((h) => h.layer && /^buildings/.test(h.layer.id));
    if (!top) { select(null); return; }
    if (pin) select({ kind: 'project', id: (pin.object as any).p.id });
    else if (top.layer!.id.startsWith('buildings-game')) select({ kind: 'project', id: (top.object as any).project });
    else inspect((top.object as any)?.properties?.objectid);
  },
};

/** Свою партію пам'ятає браузер; чужий план, відкритий за посиланням, її не затирає. */
const keep = () => { if (game && !ui.shared) store(game, origin); };
/** Місто змінилося: перерахувати контури, кольори, землю й показники. */
function changed(save = true) {
  rev++;
  const lift = new Map<number, number>();
  if (game) for (const [o, f] of game.raised) { const p = game.projects.find((q) => q.spec.k === 'raise' && q.spec.old.oid === o); if (p?.spec.k === 'raise') lift.set(o, heightFor(f) - heightFor(p.spec.old.floors)); }
  oids.gone = new Set(game?.gone); oids.lift = lift;
  view.key = [...oids.gone, ...lift.keys()].join();
  syncGround(map, game);
  applyLens();
  refreshTrees();
  deckOf()?.render();
  if (save) keep();
}

// ------------------------------------------------------------------ час
let last = 0, carry = 0, drawn = 0;
const MONTH_MS = 1700;
const frac = () => Math.min(0.99, carry / MONTH_MS);
window.setInterval(() => {
  const now = performance.now(), dt = Math.min(400, now - last);
  last = now;
  if (!game || !hook.view || !ui.speed || document.hidden) return;
  carry += dt * ui.speed;
  if (carry >= MONTH_MS) {
    carry = 0;
    const people = Math.round(game.now.people), events = game.tick(), big = events.some((e) => e.kind === 'done');
    if (big || Math.round(game.now.people) !== people) changed(game.month % 3 === 0 || big); else if (game.month % 6 === 0) keep();
    const say = events.filter((e) => e.kind !== 'win');
    if (say.length) toast(say.slice(0, 2).map((e) => e.text).join('. '), 4200);
    if (events.some((e) => e.kind === 'win')) { ui.speed = 0; openReport(true); }
    drawHud(); drawBody();
  } else if (now - drawn > 450 && game.projects.some((p) => !p.done)) { drawn = now; deckOf()?.render(); }
}, 100);

// ------------------------------------------------------------------ лінзи: що показує колір будинків
let homePaint: ((i: number) => RGB | null) | null = null;
const Q_COLORS = [BAND.worst, BAND.far, '#f0dcb4', BAND.ok, BAND.best].map(hexRgb);
export const LENSES: [string, string][] = [['', 'Як у житті'], ['quality', 'Якість життя'], ['needs', 'Послуги поруч'], ['density', 'Щільність'], ['flows', 'Рух пішоходів']];
export const lensNow = () => (ui.auto && ui.tool?.svc ? `svc:${ui.tool.svc}` : ui.lens ?? '');
function applyLens() {
  const w = world, id = lensNow();
  if (!game || !w || !hook.view) return;
  const step = (v: number, at: number[]) => { let i = 0; while (i < at.length && v >= at[i]) i++; return i; }, key = `game:${id}:${rev}`;
  const alive = (fn: (i: number) => RGB | null) => (i: number) => (w.people[i] > 0 ? fn(i) : null);
  homePaint = null;
  if (overlay) overlay.flows = null;
  if (id === 'quality') {
    const places = w.placesScore(game.district, game.now.people);
    homePaint = alive((i) => Q_COLORS[step(w.qualityOf(i, places), [65, 75, 85, 92])]);
    setPaint(key, homePaint, 'Якість життя, бали зі 100', [[BAND.best, 'від 92'], [BAND.ok, '85–92'], ['#f0dcb4', '75–85'], [BAND.far, '65–75'], [BAND.worst, 'до 65']], 'Послуги поруч, зелень, місця в садках і школах, щільність');
  } else if (id === 'needs') {
    homePaint = alive((i) => Q_COLORS[step(w.partsOf(i, 1).met, [7, 9, 11, 13])]);
    setPaint(key, homePaint, 'Скільки з 13 послуг поруч', [[BAND.best, 'усі 13'], [BAND.ok, '11–12'], ['#f0dcb4', '9–10'], [BAND.far, '7–8'], [BAND.worst, 'до 6']]);
  } else if (id === 'density') {
    homePaint = alive((i) => Q_COLORS[4 - step(w.densityAt(w.x[i], w.y[i]), [80, 180, 300, MAX_DENSITY])]);
    setPaint(key, homePaint, 'Мешканців на гектар довкола', [[BAND.best, 'до 80'], [BAND.ok, '80–180'], ['#f0dcb4', '180–300'], [BAND.far, `300–${MAX_DENSITY}`], [BAND.worst, `понад ${MAX_DENSITY}, вище норми`]], 'Квадрат 500 × 500 м; межа 450 осіб/га — ДБН Б.2.2-12');
  } else if (id === 'flows') {
    const c = map.getCenter();
    homePaint = () => null;
    setPaint(key, homePaint, 'Пішоходів за день', [['#8d2f0c', 'від 2 500'], ['#c8591f', '800–2 500'], ['#e08a4c', '200–800'], ['#e7b98f', 'до 200']], 'Шляхи від дому до найближчих послуг. Поїздки на роботу й авто не враховано');
    if (overlay && map.getZoom() > 12.8) { overlay.flows = flowsAround(w, toXY(c.lng, c.lat), key); overlay.refresh(); }
  } else if (id.startsWith('svc:')) {
    const s = w.service(id.slice(4)), d = w.dist[s.id], col = [BAND.best, BAND.ok, BAND.far, BAND.worst].map(hexRgb);
    homePaint = alive((i) => { const k = (d[i] * 10) / w.radius(s, i); return col[k <= 0.5 ? 0 : k <= 1 ? 1 : k <= 2 ? 2 : 3]; });
    setPaint(key, homePaint, `${s.title}: скільки йти від будинку`, [[BAND.best, 'до половини норми'], [BAND.ok, 'у межах норми'], [BAND.far, 'до двох норм'], [BAND.worst, 'ще далі']]);
  } else if (state.paint) clearPaint();
}

// ------------------------------------------------------------------ чернетка: що стане на цьому місці
const NO_SERVE = new Set(['stop', 'metro', 'park', 'recycling', 'playground', 'water']);
function tilePlots(box: [number, number, number, number], fn: (p: Plot) => void) {
  const seen = new Set<Plot>();
  for (const t of deckOf()?.tiles(14) ?? []) for (const p of plotsOf(t)) if (p.box[0] <= box[2] && p.box[2] >= box[0] && p.box[1] <= box[3] && p.box[3] >= box[1] && p.oid && !oids.gone.has(p.oid) && !seen.has(p)) { seen.add(p); fn(p); }
}
const isProtected = (oid: number, floors: number) => { const l = lookFor(oid, floors); return typeOf(oid) === TYPE.historic || l.win === WIN.historic || l.win === WIN.religious; };
function oldOf(p: Plot): Old {
  const serves: [string, XY][] = [], w = world!, edge = (q: XY) => p.ring.some((a, i) => toSegment(q, a, p.ring[(i + 1) % p.ring.length]) < 6);
  for (const s of w.src.services) if (!NO_SERVE.has(s.id)) for (const q of w.points[s.id]) if (q[0] > p.box[0] - 6 && q[0] < p.box[2] + 6 && q[1] > p.box[1] - 6 && q[1] < p.box[3] + 6 && (inside(q, p.ring) || edge(q))) serves.push([s.id, q]);
  return { oid: p.oid, p: centroid(p.ring), area: Math.round(Math.abs(area(p.ring))), floors: game?.raised.get(p.oid) ?? p.floors, people: w.people[p.oid] ?? 0, serves };
}
/** Наявні будівлі під контурами: які знести і чи є серед них недоторканні. */
function under(rings: XY[][]): { clears: Old[]; rings: XY[][]; kept: XY[][] } {
  const got = new Map<number, { old: Old; ring: XY[] }>(), kept: XY[][] = [];
  for (const r of rings) tilePlots(boxOf(r), (p) => {
    if (got.has(p.oid) || !overlaps(r, p.ring)) return;
    if (isProtected(p.oid, p.floors)) kept.push(p.ring); else got.set(p.oid, { old: oldOf(p), ring: p.ring });
  });
  return { clears: [...got.values()].map((g) => g.old), rings: [...got.values()].map((g) => g.ring), kept };
}
const ownRings = () => game!.projects.flatMap((p) => (p.spec.k === 'home' ? p.spec.blocks.map((b) => b.ring) : p.spec.k === 'service' && toolOf(p.spec.tool).size ? [p.spec.ring] : []));
/** Скільки зелені (м²) під контуром за знімком. */
function greenIn(r: XY[]): number {
  const [x0, y0, x1, y1] = boxOf(r), step = Math.max(6, Math.sqrt(((x1 - x0) * (y1 - y0)) / 400));
  let n = 0;
  for (let x = x0 + step / 2; x < x1; x += step) for (let y = y0 + step / 2; y < y1; y += step) if (inside([x, y], r) && greenAt(...toLL([x, y])) > 0) n++;
  return n * step * step;
}
/** Окремі будівлі видно лише зблизька: далі гра не знала б, що стоїть на ділянці. */
const close = () => map.getZoom() >= 14;

let ghost: Ghost | null = null;
function show(g: Ghost | null) { ghost = g; if (overlay) { overlay.ghost = g; overlay.refresh(); } }

/** Об'єкт під курсором: повернутий до вулиці й відсунутий від неї. */
function pointDraft(p: XY): Draft {
  const t = ui.tool!, w = world!, g = game!, road = site!.nearRoad(p, 70), floors = ui.floors[t.id] ?? t.floors ?? 1;
  let at = p;
  const ring0 = footprint(t, [0, 0], (road?.angle ?? 0) + turn);
  if (road && t.size) {
    const L = Math.max(road.d, 0.01), nx = road.d > 0.5 ? (p[0] - road.at[0]) / L : -Math.sin(road.angle), ny = road.d > 0.5 ? (p[1] - road.at[1]) / L : Math.cos(road.angle);
    const need = road.half + 3 + Math.max(...ring0.map((q) => -(q[0] * nx + q[1] * ny)));
    if (road.d < need) at = [road.at[0] + nx * need, road.at[1] + ny * need];
  }
  const ring = ring0.map((q): XY => [q[0] + at[0], q[1] + at[1]]), own = t.size ? ownRings().some((r) => overlaps(r, ring)) : false, u = t.size ? under([ring]) : { clears: [], rings: [], kept: [] };
  const spec: Spec = t.group === 'home' ? { k: 'home', tool: t.id, blocks: [{ ring, floors }], clears: u.clears, green: greenIn(ring) } : { k: 'service', tool: t.id, ring, at, floors, clears: u.clears, green: t.size ? greenIn(ring) : 0 };
  const ground = t.size ? site!.blocks(ring) : site!.onWater(at) ? 'вода' : null;
  const issue = !close() ? 'Наблизьте карту, щоб бачити окремі будинки' : ground ? `Тут ${ground}` : u.kept.length ? 'Тут історична або культова будівля, її не зносять' : own ? 'Тут уже є ваш об’єкт' : g.refusal(spec);
  const gain = t.svc ? w.gain(t.svc, [at], 0) : { into: 0, homes: [] }, cap = spec.k === 'home' ? spec.blocks.reduce((a, b) => a + capacityOf(b), 0) : 0, dn = w.densityAt(...at);
  const reach = t.svc ? reachOf(at, Math.max(...w.service(t.svc).near), gain.homes) : undefined;
  show({ solids: t.size ? [{ ring, h: heightFor(floors), ok: !issue }] : [], drop: u.rings, reach: reach ?? (t.size ? undefined : { seg: new Float32Array(), pts: [], at }) });
  return { spec, issue, into: gain.into, homes: gain.homes, people: cap, density: cap ? [dn, dn + cap / 25] : null, locked: false, at };
}
/** Вулиці, якими від місця можна дійти в межах норми. */
function reachOf(at: XY, limit: number, homes: number[]) {
  const { net } = world!, seg: number[] = [], s = net.snap(...at), seen = new Set<number>();
  net.explore(s, limit, (v) => net.edgesOf(v, (e) => {
    if (seen.has(e)) return;
    seen.add(e);
    const a = net.a[e], b = net.b[e], da = net.at(a), db = net.at(b), near = da <= db ? a : b, far = near === a ? b : a, k = Math.min(1, (limit - Math.min(da, db)) / Math.max(net.len[e], 0.1));
    seg.push(net.x[near], net.y[near], net.x[near] + (net.x[far] - net.x[near]) * k, net.y[near] + (net.y[far] - net.y[near]) * k);
  }));
  return { seg: Float32Array.from(seg), pts: homes.slice(0, 700).map((i) => ({ p: [world!.x[i], world!.y[i]] as XY, now: true })), at };
}
/** Обведена ділянка: квартал, парк або розчищення. */
function plotDraft(ring: XY[]): Draft {
  const t = ui.tool!, g = game!, w = world!, S = Math.abs(area(ring)), at = centroid(ring);
  const base = { into: 0, homes: [] as number[], people: 0, density: null as [number, number] | null, locked: true, at };
  if (tangled(ring) || S < 300) { show({ solids: [], flat: ring, flatOk: false }); return { ...base, spec: null, issue: tangled(ring) ? 'Межа перетинає сама себе: обведіть ще раз' : 'Замала ділянка' }; }
  if (S > 600_000) { show({ solids: [], flat: ring, flatOk: false }); return { ...base, spec: null, issue: 'Завелика ділянка: до 60 га за раз' }; }
  const u = under([ring]), own = ownRings().some((r) => overlaps(r, ring));
  if (t.id === 'clear') {
    const spec: Spec | null = u.clears.length ? { k: 'clear', clears: u.clears } : null;
    show({ solids: [], flat: ring, flatOk: true, drop: u.rings });
    return { ...base, spec, issue: spec ? g.refusal(spec) : 'Тут немає що зносити', note: u.kept.length ? `Історичних і культових будівель лишиться: ${u.kept.length}` : undefined };
  }
  if (t.id === 'park') {
    const spec: Spec = { k: 'park', ring, clears: u.clears, green: Math.max(0, S * 0.85 - greenIn(ring)) }, wall = site!.blocks(ring, true);
    const issue = !close() ? 'Наблизьте карту' : wall ? `Крізь ділянку проходить ${wall}` : own ? 'Тут уже є ваш об’єкт' : g.refusal(spec), gain = S >= 1e4 ? w.gain('park', sampleLine([...ring, ring[0]], 40), 0) : { into: 0, homes: [] };
    show({ solids: [], flat: ring, flatOk: !issue, drop: u.rings, reach: S >= 1e4 ? { ...reachOf(at, 10, gain.homes), seg: new Float32Array() } : undefined });
    return { ...base, spec, issue, into: gain.into, homes: gain.homes, note: S < 1e4 ? 'Менше 1 га: це сквер. Він додасть зелені, але не закриє потребу в парку' : undefined };
  }
  const L = LAYOUTS.find((l) => l.id === ui.layout)!, floors = Math.min(L.floors[2], Math.max(L.floors[0], ui.floors.quarter ?? L.floors[1]));
  const mine = ownRings(), blocks: Block[] = layOut(ring, ui.layout, floors).filter((r) => !site!.blocks(r) && !u.kept.some((k) => overlaps(k, r)) && !mine.some((k) => overlaps(k, r))).map((r) => ({ ring: r, floors }));
  const cap = blocks.reduce((a, b) => a + capacityOf(b), 0), built = blocks.reduce((a, b) => a + Math.abs(area(b.ring)), 0) / S, dn = w.densityAt(...at);
  const spec: Spec | null = blocks.length ? { k: 'home', tool: 'quarter', blocks, clears: u.clears, green: blocks.reduce((a, b) => a + greenIn(b.ring), 0) } : null;
  const issue = !close() ? 'Наблизьте карту' : spec ? g.refusal(spec) : 'Будинки сюди не стають: ділянка вузька або її перетинає вулиця';
  show({ solids: blocks.map((b) => ({ ring: b.ring, h: heightFor(floors), ok: !issue })), flat: ring, flatOk: !issue, drop: u.rings });
  return { ...base, spec, issue, people: cap, density: [dn, dn + cap / Math.max(25, S / 1e4)], note: `Будинків: ${blocks.length}, забудовано ${Math.round(built * 100)} % ділянки` };
}
function pathDraft(line: XY[]): Draft {
  const L = lengthOf(line), b = site!.bridge(line), at = line[Math.floor(line.length / 2)], w = world!;
  const spec: Spec = { k: 'path', line, bridge: b.m, over: b.parts }, ends = [line[0], line[line.length - 1]].map((p) => w.net.snap(...p).d);
  let wall = false;
  tilePlots(boxOf(line), (p) => { wall ||= lineHits(line, p.ring); });
  const issue = L < 10 ? 'Закоротка стежка' : L > 4000 ? 'Задовга: до 4 км за раз' : Math.min(...ends) > 60 ? 'Стежка ні з чим не з’єднана: почніть біля вулиці чи двору' : wall ? 'На шляху будівля: обійдіть її' : game!.refusal(spec);
  show({ solids: [], line, bridge: b.parts, points: line });
  return { spec, issue, into: 0, homes: [], people: 0, density: null, locked: true, at, note: b.m ? `З них містком: ${b.m} м` : undefined };
}

// ------------------------------------------------------------------ курсор і кліки
const drawn2 = (t: Tool) => ['quarter', 'park', 'clear'].includes(t.id);
export const isLine = (t: Tool) => t.id === 'path';
export const isPlot = drawn2;
const isPoint = (t: Tool) => t.group !== 'edit' && !drawn2(t) && !isLine(t);
let queued = 0;
function moved(e: maplibregl.MapMouseEvent) {
  screen = { x: e.point.x, y: e.point.y };
  cursor = toXY(e.lngLat.lng, e.lngLat.lat);
  if (!ui.tool || ui.draft?.locked || queued) return;
  queued = requestAnimationFrame(() => { queued = 0; hover(); });
}
function hover() {
  if (!ui.tool || !cursor || !game || !hook.view || ui.draft?.locked) return;
  site ??= new Site(map);
  if (isPoint(ui.tool)) { if (ui.touch) return; ui.draft = pointDraft(cursor); } else if (ui.points.length) {
    const l = [...ui.points, cursor];
    show(isLine(ui.tool) ? { solids: [], line: l, points: ui.points, bridge: site.bridge(l).parts } : { solids: [], flat: l, flatOk: true, points: ui.points });
  }
  drawTip();
}
/** Клік по карті, поки вибрано інструмент; true — гра його використала. */
function clicked(p: XY): boolean {
  const t = ui.tool;
  if (!t || t.id === 'inspect' || t.id === 'demolish' || !game) return false;
  if (busy) return true;
  site ??= new Site(map);
  if (isPoint(t)) {
    const d = (ui.draft = pointDraft(p));
    if (ui.touch) { d.locked = true; draw(); return true; }
    if (d.issue) { toast(d.issue); return true; }
    if (priceOf(d.spec!).moved > 0) { d.locked = true; draw(); return true; }                       // переселення — лише після підтвердження
    commit();
    return true;
  }
  if (ui.draft?.locked) return true;
  const q = ui.points, px = (a: XY) => { const s = map.project(toLL(a)), e = map.project(toLL(p)); return Math.hypot(s.x - e.x, s.y - e.y); };
  if (!isLine(t) && q.length > 2 && px(q[0]) < 14) { finish(); return true; }
  if (q.length && px(q[q.length - 1]) < 6) { if (q.length > (isLine(t) ? 1 : 2)) finish(); return true; }
  q.push(p);
  show(isLine(t) ? { solids: [], line: q, points: q } : { solids: [], flat: q.length > 2 ? q : undefined, line: q.length === 2 ? q : undefined, points: q });
  draw();
  return true;
}
function finish() {
  const t = ui.tool, q = ui.points;
  if (!t || q.length < (isLine(t) ? 2 : 3)) return;
  ui.draft = isLine(t) ? pathDraft([...q]) : plotDraft([...q]);
  draw();
}
function redraft() {
  if (!ui.draft || !ui.tool) return;
  if (ui.points.length) finish(); else { const { locked, at } = ui.draft; ui.draft = pointDraft(at); ui.draft.locked = locked; draw(); }
}
function drop() { ui.draft = null; ui.points = []; show(null); drawTip(); }

function commit(spec = ui.draft?.spec) {
  const g = game;
  if (!g || !spec) return;
  const no = g.refusal(spec);
  if (no) { toast(no); return; }
  const before = g.now, p = g.begin(spec), { cost, months } = priceOf(spec);
  if (spec.k === 'path' && p.done) { const best = city.services.map((s) => (g.now.within[s.id] - before.within[s.id]) * g.now.people).reduce((a, b) => Math.max(a, b), 0); p.into = Math.round(best); }
  toast(g.instant ? `${titleOf(spec)}: готово${p.into ? `, у нормі ще ${p.into.toLocaleString('uk-UA')} мешканців` : ''}` : `${cost ? `Витрачено ${money(cost)}. ` : ''}${months ? `Буде готово за ${months} міс.` : 'Готово.'}`);
  if (!g.instant && !ui.speed && g.projects.length === 1) ui.speed = 1;                              // перше рішення запускає час
  ui.card = null; if (overlay) overlay.outline = null;
  drop();
  changed();
  draw();
}

// ------------------------------------------------------------------ вибрана будівля
function select(c: Card | null) {
  ui.card = c;
  const p = c?.kind === 'project' ? game?.projects.find((q) => q.id === c.id) : null;
  if (overlay) { overlay.outline = c?.kind === 'old' ? { ring: c.plot.ring, h: heightFor(c.old.floors) } : p?.spec.k === 'home' ? { ring: p.spec.blocks[0].ring, h: heightFor(p.spec.blocks[0].floors) } : p?.spec.k === 'service' && toolOf(p.spec.tool).size ? { ring: p.spec.ring, h: heightFor(p.spec.floors) } : null; overlay.refresh(); }
  if (c) document.body.classList.remove('collapsed');
  draw();
  if (c) $('panel-body').scrollTop = 0;
}
function inspect(oid: number) {
  let plot: Plot | null = null;
  const w = world!, c = map.getCenter(), m = toXY(c.lng, c.lat);
  tilePlots([m[0] - 6000, m[1] - 6000, m[0] + 6000, m[1] + 6000], (p) => { if (p.oid === oid && (!plot || Math.abs(area(p.ring)) > Math.abs(area(plot.ring)))) plot = p; });
  if (!plot) return;
  const P = plot as Plot, old = oldOf(P), keep = isProtected(oid, P.floors);
  if (ui.tool?.id === 'demolish') {
    if (keep) { toast('Історичні й культові будівлі в грі не зносять'); return; }
    const spec: Spec = { k: 'clear', clears: [old] };
    show({ solids: [], drop: [P.ring] });
    ui.draft = { spec, issue: game!.refusal(spec), into: 0, homes: [], people: 0, density: null, locked: true, at: old.p, note: old.serves.length ? `Закриється: ${[...new Set(old.serves.map(([s]) => w.service(s).title.toLowerCase()))].join(', ')}` : undefined };
    draw();
    return;
  }
  const lived = old.people > 0, parts = lived ? w.partsOf(oid, 1) : null, m2 = old.area * old.floors;
  const converts = ([['kindergarten', 1200], ['school', 4500], ['clinic', 400], ['shelter', 300], ['heating', 100]] as [string, number][])
    .filter(([id, need]) => m2 >= need && !keep && !(lived && (id === 'kindergarten' || id === 'school')) && !old.serves.some(([s]) => s === id)).map(([id]) => { const tool = toolOf(id); return { tool, into: Math.round(w.gain(id, [old.p], 0).into), cost: priceOf({ k: 'convert', tool: id, old, take: takeOf(id, old) }).cost }; });
  const card: Card = { kind: 'old', old, plot: P, address: null, protected: keep, title: `Будівля, ${old.floors} пов.`, floors: Math.min(old.floors + 2, old.floors + 6), met: parts?.met ?? 0, quality: lived ? w.qualityOf(oid, w.placesScore(game!.district, game!.now.people)) : 0,
    lacks: lived ? w.src.services.filter((s) => w.dist[s.id][oid] * 10 > w.radius(s, oid)).map((s) => s.title) : [], converts };
  select(card);
  void addressOf(oid).then((a) => { if (a && ui.card === card) { card.address = a; draw(); } });
}

// ------------------------------------------------------------------ дії кнопок
const act: Record<string, (v: string) => void> = {
  start: begin,
  resume: () => ui.saved && resume(ui.saved),
  menu: () => { ui.speed = 0; keep(); ui.saved = stored(); ui.shared = false; leaveGame(); game = null; ui.screen = 'missions'; ui.card = null; ui.lens = null; draw(); },
  restart: () => { const id = game!.mission.id; forget(); game = null; ui.card = null; (document.getElementById('g-report') as HTMLDialogElement | null)?.close(); begin(id); },
  tool: (v) => pickTool(ui.tool?.id === v ? null : v),
  lens: (v) => { if (ui.tool?.svc) ui.auto = false; ui.lens = v || null; applyLens(); deckOf()?.render(); draw(); },
  layout: (v) => { ui.layout = v as Layout; delete ui.floors.quarter; redraft(); draw(); },
  rotate: () => { turn += Math.PI / 12; if (ui.draft?.locked) redraft(); else hover(); },
  ok: () => { if (!ui.draft) finish(); else if (ui.draft.issue) toast(ui.draft.issue); else commit(); },
  cancel: () => { if (ui.points.length && !ui.draft) { ui.points.pop(); if (ui.points.length) { show({ solids: [], line: isLine(ui.tool!) ? ui.points : undefined, flat: !isLine(ui.tool!) && ui.points.length > 2 ? ui.points : undefined, points: ui.points }); draw(); return; } } const had = !!ui.draft || !!ui.points.length; drop(); if (!had) pickTool(null); else draw(); },
  undo: () => { const p = game?.projects.at(-1); if (p) act.remove(String(p.id)); },
  remove: (v) => { const g = game!, p = g.projects.find((q) => q.id === +v); if (!p) return; const back = g.refundable(p); g.cancel(p.id); ui.card = null; if (overlay) overlay.outline = null; drop(); toast(back ? 'Рішення скасовано' : 'Прибрано. Гроші за збудоване не повертаються'); changed(); draw(); },
  fly: (v) => { const p = game!.projects.find((q) => q.id === +v); if (!p) return; map.flyTo({ center: toLL(whereOf(p.spec)), zoom: Math.max(15.8, map.getZoom()), padding: mapPadding(), duration: 900 }); select({ kind: 'project', id: p.id }); },
  close: () => select(null),
  demolish: () => { if (ui.card?.kind !== 'old') return; ui.tool = null; const spec: Spec = { k: 'clear', clears: [ui.card.old] }; commit(spec); },
  raise: () => { if (ui.card?.kind === 'old') commit({ k: 'raise', old: ui.card.old, floors: ui.card.floors }); },
  convert: (v) => { if (ui.card?.kind === 'old') commit({ k: 'convert', tool: v, old: ui.card.old, take: takeOf(v, ui.card.old) }); },
  speed: (v) => { ui.speed = +v; last = performance.now(); drawHud(); },
  panel: () => document.body.classList.toggle('collapsed'),
  report: () => openReport(false),
  share: () => void shareLink(),
  file: () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(geojson(game!), null, 1)], { type: 'application/geo+json' })); a.download = 'plan-kyiv.geojson'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); },
  propose: () => void propose(),
  hint: () => {
    const t = ui.tool, w = world!, g = game!;
    if (!t?.svc) return;
    const s = w.service(t.svc), d = w.dist[s.id], lack: number[] = [];
    w.each((i) => { if ((!g.district || (w.level[i] & 63) === g.district) && d[i] * 10 > w.radius(s, i)) lack.push(i); });
    lack.sort((a, b) => w.people[b] - w.people[a]);
    let best = 0, at: XY | null = null;
    for (const i of lack.slice(0, 700).filter((_, k) => k % 5 === 0)) { const p: XY = [w.x[i] + 25, w.y[i]], v = w.gain(s.id, [p], g.district).into; if (v > best) { best = v; at = p; } }
    if (!at) { toast('У цьому районі послуга вже всюди в межах норми'); return; }
    map.flyTo({ center: toLL(at), zoom: Math.max(15.8, map.getZoom()), padding: mapPadding(), duration: 1400 });
    toast(`Тут бракує найбільше: у норму ввійдуть до ${Math.round(best).toLocaleString('uk-UA')} мешканців`, 5000);
  },
};
function pickTool(id: string | null) {
  drop(); turn = 0;
  ui.tool = id ? toolOf(id) : null; ui.auto = true; ui.card = null;
  if (overlay) overlay.outline = null;
  if (ui.tool) { site = new Site(map); if (innerWidth <= 760) document.body.classList.add('collapsed'); }
  document.body.classList.toggle('placing', !!ui.tool && !['inspect', 'demolish'].includes(ui.tool.id));
  if (ui.tool && (drawn2(ui.tool) || isLine(ui.tool))) map.doubleClickZoom.disable(); else map.doubleClickZoom.enable();
  applyLens(); deckOf()?.render(); draw();
}
const linkOf = async () => { const u = new URL(location.href); u.search = `?game=${await encode(pack(game!, origin))}`; return u.href; };
async function shareLink() {
  const u = await linkOf();
  if (u.length > 14_000) { toast('План завеликий для посилання: збережіть його файлом', 5000); return; }
  try { await navigator.clipboard.writeText(u); toast('Посилання скопійовано: воно відкриє саме це місто'); } catch { history.replaceState(null, '', u); toast('Посилання — в адресному рядку браузера'); }
}
const placeName = () => (game?.district ? `${districts()[game.district - 1]} район` : 'Київ');
async function propose() {
  const g = game!, [lon, lat] = toLL(whereOf(g.projects[0].spec)), link = await linkOf(), body = planText(g, placeName());
  (document.getElementById('g-report') as HTMLDialogElement | null)?.close();
  window.dispatchEvent(new CustomEvent('kdt:propose', { detail: { lon, lat, title: `План змін: ${placeName()}`, body, link: link.length < 2500 ? link : undefined } }));
}
function openReport(win: boolean) {
  if (!game) return;
  ui.speed = 0;
  let d = document.getElementById('g-report') as HTMLDialogElement | null;
  if (!d) { d = document.createElement('dialog'); d.id = 'g-report'; document.body.append(d); d.addEventListener('click', onAct); }
  d.innerHTML = report(game, placeName(), win);
  if (!d.open) d.showModal();
  drawHud();
}

// ------------------------------------------------------------------ розмітка й події
function onAct(e: Event) {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!b) return;
  if (b.dataset.act === 'shut') { (b.closest('dialog') as HTMLDialogElement)?.close(); return; }
  act[b.dataset.act!]?.(b.dataset.v ?? '');
}
let built = false;
function shell() {
  if (built) return;
  built = true;
  for (const [id, cls] of [['g-hud', ''], ['g-strip', ''], ['g-tip', '']]) { const d = document.createElement('div'); d.id = id; d.className = cls; d.hidden = true; document.body.append(d); d.addEventListener('click', onAct); }
  const tab = $('tab-game');
  tab.addEventListener('click', onAct);
  tab.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.set === 'floors' && ui.tool) { ui.floors[ui.tool.id] = +t.value; $('g-floors').textContent = t.value; redraft(); }
    if (t.dataset.set === 'raise' && ui.card?.kind === 'old') { ui.card.floors = +t.value; $('g-raise').textContent = t.value; $('g-raise-n').textContent = Math.round(((+t.value - ui.card.old.floors) * ui.card.old.area) / 40).toLocaleString('uk-UA'); show({ solids: [{ ring: ui.card.plot.ring, h: heightFor(+t.value), ok: true }] }); }
  });
  tab.addEventListener('change', (e) => { const t = e.target as HTMLSelectElement; if (t.dataset.set === 'district') { game!.watch(+t.value); draw(); } if (t.dataset.set === 'lens') act.lens(t.value); });
  map.on('mousemove', moved);
  map.on('mouseout', () => { if (!ui.draft?.locked && !ui.points.length) { ui.draft = null; show(null); } cursor = null; drawTip(); });
  map.on('dblclick', (e) => { if (hook.view && ui.points.length) e.preventDefault(); });
  map.getCanvasContainer().addEventListener('pointerdown', (e) => { ui.touch = e.pointerType === 'touch'; }, true);
  map.on('moveend', () => {
    if (!hook.view) return;
    site = null;
    const c = map.getCenter();
    if (map.getZoom() > 13.5) void ensureGreen(c.lng, c.lat, 1500);
    if (lensNow() === 'flows') applyLens();
  });
  map.on('idle', () => { if (hook.view && ui.tool && !site) site = new Site(map); });
  // хрестик легенди: знову звичайний вигляд міста
  window.addEventListener('kdt:paint-cleared', () => { if (!hook.view || !lensNow()) return; ui.lens = null; ui.auto = false; homePaint = null; if (overlay) { overlay.flows = null; overlay.refresh(); } draw(); });
  window.addEventListener('keydown', (e) => {
    if (!hook.view || (e.target as HTMLElement).closest('input:not([type=range]), textarea, select, dialog')) return;
    if (e.key === 'Escape') act.cancel('');
    else if (e.key === 'Enter' && (ui.points.length || ui.draft?.locked)) act.ok('');
    else if (e.code === 'KeyR') act.rotate('');
    else if (e.code === 'KeyZ' && (e.ctrlKey || e.metaKey)) act.undo('');
    else if (e.code === 'Space' && !(e.target as HTMLElement).closest('button') && game && !game.instant) act.speed(ui.speed ? '0' : '1');
    else return;
    e.preventDefault();
  });
}
function drawBody() {
  const tab = $('tab-game'), open = [...tab.querySelectorAll('details')].map((d) => d.open), focus = document.activeElement as HTMLElement | null;
  if (focus?.matches('#tab-game input[type=range], #tab-game select')) return;               // не збивати повзунок під рукою
  tab.innerHTML = panel();
  tab.querySelectorAll('details').forEach((d, i) => { if (open[i] !== undefined) d.open = open[i]; });
}
function drawHud() { const h = $('g-hud'); h.hidden = !game || !hook.view; if (!h.hidden) { h.innerHTML = hud(); document.body.style.setProperty('--hud', `${h.offsetHeight}px`); } }
function drawTip() {
  const t = $('g-tip'), html = !ui.touch && cursor && ui.draft && !ui.draft.locked ? tip(ui.draft) : '';
  t.hidden = !html;
  if (html) { t.innerHTML = html; const x = screen.x + map.getContainer().getBoundingClientRect().left; t.style.transform = `translate(${Math.min(x + 18, innerWidth - 270)}px, ${Math.min(screen.y + 14, innerHeight - 150)}px)`; }
}
function draw() {
  drawBody(); drawHud();
  const s = $('g-strip');
  s.hidden = !hook.view || !(ui.tool || ui.draft || innerWidth <= 760);        // на телефоні смуга веде назад до інструментів
  if (!s.hidden) s.innerHTML = strip();
  drawTip();
}
(window as any).__game = { ui, act, get game() { return game; }, get world() { return world; }, click: (lon: number, lat: number) => clicked(toXY(lon, lat)), inspect, ghost: () => ghost };   // для перевірок
