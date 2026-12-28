// Точка входу: каталог шарів → карта → шари deck.gl → панелі.
//
// Стартовий фрагмент збірки — лише MapLibre і оболонка інтерфейсу (≤ 400 КБ gzip). deck.gl із шарами (deck.ts)
// — окремий фрагмент: його запит іде одразу, паралельно з каталогом і стилем підкладки, тож підкладка
// з'являється, не чекаючи 3D-рушія. Вкладки «Стратегія», «Дані», «Планувальник», «Участь» і картка об'єкта — окремі фрагменти,
// що вантажаться, коли знадобляться (участь — одразу, але не блокує карту).
//
// Задум: підтримати стратегічне планування міста. Профіль районів (profile) показує, де яка різниця, дані (data)
// і паспорт будинку (home) її пояснюють, планувальник (planner) перевіряє нове місце, участь (participation) веде до пропозиції.
import './styles.css';
import type { PickingInfo } from '@deck.gl/core';
import { api, STATIC, type LayerMeta } from './api';
import type { DeckController } from './deck';
import { createMap, currentLook, syncMapState } from './map';
import { ensureRoutes, routes } from './routes';
import { isPointSnapshot, loadPointSnapshot } from './snapshots';
import { emit, state, onChange, toast } from './state';
import { setSunDay } from './sun';
import { clearPaint } from './paint';
import { initTips } from './ui/charts';
import { renderHomeIntro, showAddress, showBuilding } from './ui/home';
import { renderLayersPanel, syncViews } from './ui/layers';
import { initRoutesPanel, renderRoutesPanel, routesLoadError, showRoutePick } from './ui/routes';
import { activeTab, initTabs, mapPadding, onTab, openTab } from './ui/tabs';
import { initTopbar, renderStatusChips } from './ui/topbar';

const deckModule = import('./deck');
const participation = import('./ui/participation');
const objectCard = () => import('./ui/object');
const planner = () => import('./ui/planner');
const dataTab = () => import('./ui/data');
const strategyTab = () => import('./ui/profile');
const gameMode = () => import('./game/mode');

const idle = (fn: () => void) => ('requestIdleCallback' in window ? requestIdleCallback(fn, { timeout: 4000 }) : setTimeout(fn, 1500));

async function boot() {
  registerServiceWorker();
  initTips();
  initTabs();
  initTopbar((a) => void showAddress(a.lon, a.lat, a.label));
  renderHomeIntro();
  try {
    state.catalog = await api.catalog();
  } catch {
    toast(STATIC ? 'Не вдалося завантажити каталог шарів.' : 'API-шлюз недоступний. Запустіть backend (див. README).', 10000);
    return;
  }
  void loadVectorTileMeta();
  const map = await createMap();
  let deck: DeckController | null = null;
  const kdt: any = { map, deck: null, state, emit, setSunDay, routes: () => routes }; // для вимірювань (tools/perf.mjs) і налагодження
  (window as any).__kdt = kdt;

  const onPick = (layerId: string, info: PickingInfo) => {
    if (layerId === 'routes') { showRoutePick(info); return; }
    if (layerId === 'buildings') {
      const p = (info.object as any)?.properties ?? {};
      if (p.objectid) void showBuilding({ oid: p.objectid, props: p, lon: info.coordinate?.[0], lat: info.coordinate?.[1] });
      return;
    }
    if (!['overlay', 'trees', 'squares'].includes(layerId)) void objectCard().then((m) => m.showObject(layerId, info));
  };
  let plannerReady: Promise<typeof import('./ui/planner')> | null = null;
  const ensurePlanner = () => (plannerReady ??= planner().then((m) => { m.initPlanner(); m.initFlood(); return m; }));
  let gameOpened = false;
  onTab((tab) => {
    if (tab === 'strategy') void strategyTab().then((m) => m.openStrategy());
    if (tab === 'data') void dataTab().then((m) => m.openData());
    if (tab === 'plan' && !plannerReady) void ensurePlanner().then((m) => m.openPlan({}));
    if (tab === 'home') renderHomeIntro();
    if (tab === 'game') { state.overlay = null; void gameMode().then((m) => m.openGame(map, () => deck)); gameOpened = true; } else if (gameOpened) void gameMode().then((m) => m.leaveGame());
    // лінії й точки попереднього розділу не тягнуться далі; пропозиція (part) лишає план перед очима
    if (tab === 'map' || tab === 'data' || tab === 'strategy') {
      if (state.overlay) { state.overlay = null; emit(); }
      if (state.paint?.key.startsWith('plan:')) clearPaint();
    }
  });
  window.addEventListener('kdt:passport', (e: any) => void showBuilding({ oid: e.detail }));
  window.addEventListener('kdt:plan', (e: any) => { if (!plannerReady) void ensurePlanner().then((m) => m.openPlan(e.detail)); });

  // Запит шару, що ще вантажиться, скасовується, коли шар вимикають або починається новіший запит того самого
  // шару (оновлення в реальному часі), — щоб застарілі відповіді не займали канал і не перемальовували карту.
  const inflight = new Map<string, AbortController>();
  const load = async (id: string, priority: RequestPriority = 'high') => {
    const meta = state.catalog!.layers.find((l) => l.id === id);
    if (!meta || meta.tiled) return;
    if (isPointSnapshot(meta)) { // компактний знімок точкового шару (tools/build_points.py)
      try { state.results.set(id, await loadPointSnapshot(meta, priority)); } catch (e) { console.warn(id, e); }
      refreshUi();
      return;
    }
    if (meta.snapshot) { // готовий знімок (маршрути) — однаково в локальній і статичній версіях
      try {
        const r = await ensureRoutes(meta);
        state.results.set(id, { layer_id: id, mode_used: 'snapshot', synthetic: false, source_name: `${meta.source_name} — знімок ${r.snapshot_at.slice(0, 10)}`,
          source_url: meta.source_url, fetched_at: r.snapshot_at, feature_count: r.totals.routes, error: null, data: null });
      } catch (e) { routesLoadError(e); }
      refreshUi();
      return;
    }
    inflight.get(id)?.abort();
    const ctl = new AbortController();
    inflight.set(id, ctl);
    try {
      const r = await api.layer(id, undefined, ctl.signal);
      if (!ctl.signal.aborted) state.results.set(id, r);
    } catch (e: any) {
      if (e?.name !== 'AbortError') console.warn(id, e);
    } finally {
      if (inflight.get(id) === ctl) inflight.delete(id);
    }
    refreshUi();
  };
  const reloadProposals = async () => { await load('proposals'); (await participation).renderProposals(reloadProposals); };

  const refreshUi = () => { renderLayersPanel(onToggle); renderRoutesPanel(); renderStatusChips(); deck?.render(); };
  const onToggle = (id: string, on: boolean) => {
    if (on && !state.results.has(id)) void load(id);
    if (!on) inflight.get(id)?.abort();
    if (id === 'routes') { if (!on) state.routeSel = null; renderRoutesPanel(); }
  };

  onChange(() => { syncMapState(map); syncViews(); deck?.render(); });
  map.setPadding(mapPadding());
  window.addEventListener('kdt:fly', (e: any) => map.flyTo({ center: e.detail, zoom: 16.5, pitch: 58, padding: mapPadding() }));
  window.addEventListener('kdt:view', (e: any) => map.flyTo({ center: [e.detail.lon, e.detail.lat], zoom: e.detail.zoom, pitch: e.detail.pitch, padding: mapPadding(), duration: 1400 }));
  // показати район чи маршрут цілком у видимій частині карти (fitBounds додає відступ карти до свого)
  window.addEventListener('kdt:fit', (e: any) => {
    map.setPadding(mapPadding());
    map.fitBounds(e.detail, { padding: 50, maxZoom: 15.5, pitch: Math.min(map.getPitch(), 40), duration: 1200 });
  });
  window.addEventListener('kdt:layer', (e: any) => {
    state.enabled.add(e.detail);
    onToggle(e.detail, true);
    if (e.detail === 'routes' || activeTab === 'map') openTab('map');
    refreshUi(); emit();
  });

  map.on('moveend', () => { if (state.rows) void dataTab().then(() => import('./ui/tables')).then((m) => m.onMapMoved()); });

  refreshUi();
  initRoutesPanel();
  syncMapState(map);

  const b = Number(new URLSearchParams(location.search).get('b'));
  if (b > 0) void showBuilding({ oid: b }).then(() => { const p = state.selected; if (p?.lon) map.jumpTo({ center: [p.lon, p.lat], zoom: 16.3, pitch: 55 }); });

  // 3D-рушій: фрагмент уже вантажиться з початку boot(); шари з'являються, щойно він готовий.
  deckModule.then(({ DeckController, initTrees }) => {
    const d = new DeckController(map, onPick);
    deck = d;
    kdt.deck = d;
    initTrees(map, () => d.footprints(), () => { if (currentLook() === 'realistic') d.render(); }); // 3D-дерева реалістичного режиму (trees.ts)
    d.render();
    d.startRefresh((id) => load(id, 'low'));
  }).catch((e) => { console.error(e); toast('Не вдалося завантажити 3D-рушій карти. Оновіть сторінку.', 10000); });

  participation.then(async (p) => {
    await p.initAuth(reloadProposals);
    p.initParticipation(reloadProposals);
  }).catch((e) => console.warn('participation', e));

  // Пріоритет видимих шарів: спершу увімкнені на карті, потім стан (погода, тривога) — з нижчим пріоритетом.
  const visible = state.catalog.layers.filter((l) => state.enabled.has(l.id) && l.id !== 'proposals');
  const status = state.catalog.layers.filter((l: LayerMeta) => ['weather', 'air_alert'].includes(l.id) && !state.enabled.has(l.id));
  await Promise.all([
    ...visible.map((l) => load(l.id, 'high')),
    ...status.map((l) => load(l.id, 'low')),
    reloadProposals(),
  ]);
  // панелі, які найімовірніше відкриють наступними, — у фоні, коли браузер вільний
  idle(() => { void objectCard(); void dataTab(); void planner(); });
  // посилання: ?b=номер_будівлі — паспорт, ?plan=… — готовий план, ?t=… — таблиця, ?s=<район> — стратегічний профіль (&v=goals — цілі, &v=changes — зміни в часі, &v=land — території), ?game=… — місто, змінене у грі
  const q = new URLSearchParams(location.search);
  if (/^[a-z_]+$/.test(q.get('t') ?? '')) { (await dataTab()).openTableLink(q.get('t')!); openTab('data'); }
  if (q.has('s')) { (await strategyTab()).openProfileLink(q.get('s')!, q.get('v')); openTab('strategy'); }
  if (q.has('game')) openTab('game');
  if (q.get('plan')) {
    const m = await ensurePlanner();
    const plan = m.planFromUrl(q);
    if (plan) void m.openPlan(plan);
  }
}

/** Паспорт знімка векторних тайлів (дата, кількість) — для панелі шарів і «Джерел даних». */
async function loadVectorTileMeta() {
  for (const l of state.catalog?.layers ?? []) {
    if (!l.vector_tiles?.meta) continue;
    try {
      const m = await (await fetch(`${import.meta.env.BASE_URL}${l.vector_tiles.meta}`)).json();
      if (l.id === 'buildings') state.buildingsMeta = m;
      state.results.set(l.id, {
        layer_id: l.id, mode_used: 'snapshot', synthetic: false, source_name: `${l.source_name} — знімок ${String(m.snapshot_at).slice(0, 10)}`,
        source_url: l.source_url, fetched_at: m.snapshot_at, feature_count: m.count, error: null, data: null,
      });
    } catch { /* немає паспорта — лишається позначка TILED */ }
  }
}

declare const __BUILD_ID__: string;
declare const __TILES_ID__: string;

/** Кеш тайлів будівель і збірки для повторних відкриттів (лише в зібраній версії, не в режимі розробки). */
function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  if (new URLSearchParams(location.search).has('nosw')) return; // для порівняльних вимірювань
  const url = `${import.meta.env.BASE_URL}sw.js?v=${__BUILD_ID__}&t=${__TILES_ID__}`;
  navigator.serviceWorker.register(url).catch((e) => console.warn('service worker', e));
}

void boot();
