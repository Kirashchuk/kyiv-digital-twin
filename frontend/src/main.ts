// Точка входу: каталог шарів → карта → шари deck.gl → панелі.
//
// Стартовий фрагмент збірки — лише MapLibre і оболонка інтерфейсу (≤ 400 КБ gzip). deck.gl із шарами (deck.ts)
// — окремий фрагмент: його запит іде одразу, паралельно з каталогом і стилем підкладки, тож підкладка
// з'являється, не чекаючи 3D-рушія. Панелі «Об'єкт», «Сценарії», «Участь» — окремі фрагменти, що вантажаться,
// коли знадобляться (участь — одразу, але не блокує карту).
import './styles.css';
import type { PickingInfo } from '@deck.gl/core';
import { api, STATIC, type LayerMeta } from './api';
import type { DeckController } from './deck';
import { createMap, syncMapState } from './map';
import { ensureRoutes, routes } from './routes';
import { isPointSnapshot, loadPointSnapshot } from './snapshots';
import { state, onChange, toast } from './state';
import { renderLayersPanel } from './ui/layers';
import { initRoutesPanel, renderRoutesPanel, routesLoadError, showRoutePick } from './ui/routes';
import { initTopbar, renderStatusChips } from './ui/topbar';

const deckModule = import('./deck');
const participation = import('./ui/participation');
const objectCard = () => import('./ui/object');
const scenarios = () => import('./ui/scenarios');

const idle = (fn: () => void) => ('requestIdleCallback' in window ? requestIdleCallback(fn, { timeout: 4000 }) : setTimeout(fn, 1500));

async function boot() {
  registerServiceWorker();
  if (STATIC) {
    const b = document.createElement('div');
    b.id = 'static-banner';
    b.innerHTML = 'Демо без сервера: ГІС Києва й Open-Meteo наживо, Портал даних і точкові шари — знімки, внутрішні системи — заглушки; пропозиції зберігаються лише у вашому браузері.';
    document.body.appendChild(b);
  }
  initTopbar();
  try {
    state.catalog = await api.catalog();
  } catch {
    toast(STATIC ? 'Не вдалося завантажити каталог шарів.' : 'API-шлюз недоступний. Запустіть backend (див. README).', 10000);
    return;
  }
  void loadVectorTileMeta();
  const map = await createMap();
  let deck: DeckController | null = null;
  const kdt: any = { map, deck: null, routes: () => routes }; // для вимірювань (tools/perf.mjs) і налагодження
  (window as any).__kdt = kdt;

  const onPick = (layerId: string, info: PickingInfo) => {
    if (layerId === 'routes') showRoutePick(info);
    else void objectCard().then((m) => m.showObject(layerId, info));
  };
  let scenariosReady: Promise<void> | null = null;
  const ensureScenarios = () => (scenariosReady ??= scenarios().then((m) => m.initScenarios(map)));
  initTabs((tab) => { if (tab === 'scenarios') void ensureScenarios(); });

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

  onChange(() => { syncMapState(map); deck?.render(); });
  window.addEventListener('kdt:fly', (e: any) => map.flyTo({ center: e.detail, zoom: 16.5, pitch: 60 }));
  // показати маршрут цілком, не під бічними панелями
  window.addEventListener('kdt:fit', (e: any) => map.fitBounds(e.detail, {
    padding: { top: 90, bottom: 40, left: 320, right: 410 }, maxZoom: 15.5, pitch: Math.min(map.getPitch(), 45), duration: 1200 }));

  refreshUi();
  initRoutesPanel();
  syncMapState(map);

  // 3D-рушій: фрагмент уже вантажиться з початку boot(); шари з'являються, щойно він готовий.
  deckModule.then(({ DeckController, initTrees }) => {
    const d = new DeckController(map, onPick);
    deck = d;
    kdt.deck = d;
    initTrees(map, () => { if (state.realistic) d.render(); }); // 3D-дерева реалістичного режиму (trees.ts)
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
  idle(() => { void objectCard(); void ensureScenarios(); });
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

function initTabs(onOpen: (tab: string) => void) {
  document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) =>
    b.addEventListener('click', () => {
      document.querySelectorAll('.tabs button, .tab').forEach((el) => el.classList.remove('active'));
      b.classList.add('active');
      document.getElementById(`tab-${b.dataset.tab}`)!.classList.add('active');
      onOpen(b.dataset.tab!);
    }));
}

void boot();
