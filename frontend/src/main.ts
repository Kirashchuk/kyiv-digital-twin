// Точка входу: каталог шарів → карта → шари deck.gl → панелі.
import './styles.css';
import { api, STATIC } from './api';
import { DeckController } from './deck';
import { createMap, syncMapState } from './map';
import { state, onChange, toast } from './state';
import { renderLayersPanel } from './ui/layers';
import { showObject } from './ui/object';
import { initAuth, initParticipation, renderProposals } from './ui/participation';
import { initScenarios } from './ui/scenarios';
import { initTopbar, renderStatusChips } from './ui/topbar';

async function boot() {
  registerServiceWorker();
  initTabs();
  if (STATIC) {
    const b = document.createElement('div');
    b.id = 'static-banner';
    b.innerHTML = 'Демо без сервера: ГІС Києва й Open-Meteo наживо, Портал даних — знімок, внутрішні системи — заглушки; пропозиції зберігаються лише у вашому браузері.';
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
  const deck = new DeckController(map, (layerId, info) => showObject(layerId, info));
  (window as any).__kdt = { map, deck }; // для вимірювань (tools/perf.mjs) і налагодження

  const load = async (id: string) => {
    const meta = state.catalog!.layers.find((l) => l.id === id);
    if (!meta || meta.tiled) return;
    try {
      state.results.set(id, await api.layer(id));
    } catch (e: any) {
      console.warn(id, e);
    }
    refreshUi();
  };
  const reloadProposals = async () => { await load('proposals'); renderProposals(reloadProposals); };

  const refreshUi = () => { renderLayersPanel(onToggle); renderStatusChips(); deck.render(); };
  const onToggle = (id: string, on: boolean) => { if (on && !state.results.has(id)) void load(id); };

  onChange(() => { syncMapState(map); deck.render(); });
  window.addEventListener('kdt:fly', (e: any) => map.flyTo({ center: e.detail, zoom: 16.5, pitch: 60 }));

  refreshUi();
  await initAuth(reloadProposals);
  initScenarios(map);
  initParticipation(reloadProposals);

  // Шари стану завантажуються завжди; інші — якщо увімкнені.
  const always = ['weather', 'air_alert', 'proposals'];
  await Promise.all(state.catalog.layers
    .filter((l) => always.includes(l.id) || state.enabled.has(l.id))
    .map((l) => (l.id === 'proposals' ? reloadProposals() : load(l.id))));
  deck.startRefresh(load);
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

function initTabs() {
  document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) =>
    b.addEventListener('click', () => {
      document.querySelectorAll('.tabs button, .tab').forEach((el) => el.classList.remove('active'));
      b.classList.add('active');
      document.getElementById(`tab-${b.dataset.tab}`)!.classList.add('active');
    }));
}

void boot();
