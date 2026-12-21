// Картка об'єкта двійника: атрибути, стан, зв'язки, обмеження + сонячний сценарій для будівель.
import type { PickingInfo } from '@deck.gl/core';
import { api } from '../api';
import { state, esc, modeBadge, toast } from '../state';
import { appendStopRoutes } from './routes';
import { describeLook, describeRoof, groundFor, heightFor, roofName, roofShapeFor } from '../appearance';
import { ROOF_SHAPES } from '../roofs-geometry';

const REL: Record<string, string> = {
  nearest_shelter: 'Найближче укриття', nearest_heating_point: 'Пункт незламності', nearest_metro: 'Станція метро',
  nearest_stop: 'Зупинка', nearest_pump_room: 'Бювет', balance_holder: 'Балансоутримувач',
};
const STATE: Record<string, string> = {
  ownership: 'Форма власності', technical_state: 'Технічний стан', usage: 'Використання', inventory_no: 'Інвентарний №',
  heating: 'Теплопостачання',
};
const ATTR: Record<string, string> = {
  floors: 'Поверховість', buildst: 'Стан (код ГІС)', buildmater: 'Матеріал (код ГІС)', buildclass: 'Клас (код ГІС)',
  buildchar: 'Характеристика', groupname: 'Група об’єктів', district: 'Район', address: 'Адреса', type: 'Тип', kind: 'Вид',
  type_building: 'Тип будівлі', owner: 'Власник / утримувач', type_ownership: 'Форма власності', working_time: 'Режим роботи',
  status_object: 'Статус', type_object: 'Тип об’єкта', square: 'Площа, м²', name: 'Назва', line: 'Лінія',
  balanceHolderName: 'Балансоутримувач', status: 'Статус', ploshcha: 'Площа, км²', naselenya: 'Населення (за ГІС)',
  height_3d: 'Висота в 3D-моделі', height_source: 'Джерело висоти', part_3d: 'Частина будівлі (LoD2)', roof_3d: 'Дах у 3D-моделі', look_3d: 'Вигляд у 3D-моделі', ground_3d: 'Позначка землі (рельєф)', street_type_text: 'Тип вулиці', street_name: 'Вулиця', num_addr: 'Номер',
  code1: 'Код зупинки (ГІС)', name_eng: 'Назва латиницею',
  gustota: 'Густота, осіб/км²', code_ua: 'Код КАТОТТГ', area: 'Площа, м²', inventoryDate: 'Інвентаризація', elements: 'Обладнання',
};
const HEIGHT_SRC: Record<string, string> = {
  gis: 'ГІС Києва (поверховість)', osm: 'OpenStreetMap (ГІС без поверховості)',
  est: 'оцінка за сусідніми будинками, для великих — і за супутниковою моделлю GlobalBuildingAtlas (немає в ГІС і OSM)',
};
const HIDE = new Set(['id', 'creator', 'editor', 'creationdate', 'editdate', 'koatyy1', 'objectid', 'globalid', 'globalid_1', 'guid', 'rgb', 'Shape__Area', 'Shape__Length']);

function centroid(geom: any): [number, number] {
  if (geom.type === 'Point') return geom.coordinates;
  const ring = geom.type === 'Polygon' ? geom.coordinates[0] : geom.type === 'MultiPolygon' ? geom.coordinates[0][0] : geom.coordinates;
  const n = ring.length;
  return [ring.reduce((s: number, p: number[]) => s + p[0], 0) / n, ring.reduce((s: number, p: number[]) => s + p[1], 0) / n];
}

export async function showObject(layerId: string, info: PickingInfo) {
  const tab = document.getElementById('tab-object')!;
  let f: any = info.object;
  let props = f.properties ?? f;
  // Векторні тайли будівель легкі (геометрія в координатах тайла, лише поверховість і адреса):
  // повний запис і точна геометрія — на вимогу з ГІС Києва за objectid.
  let geom = layerId === 'buildings' ? null : f.geometry;
  document.querySelector<HTMLButtonElement>('[data-tab=object]')!.click();
  tab.innerHTML = '<p class="hint">Збираю дані з джерел…</p>';
  if (layerId === 'buildings' && props.objectid != null) {
    // висота 3D-моделі: поверховість ГІС → OpenStreetMap → оцінка (tools/heights.py); виміряна висота OSM — пріоритетна
    const fl = props.floors || 1;
    const pitched = roofShapeFor(props.objectid, fl)[0] !== 'flat';
    const hm = Math.round(heightFor(fl, props.h || 0) * 10) / 10;
    const height = {
      height_3d: props.h > 0 ? `${hm} м (виміряна, OpenStreetMap) · ${fl} пов.` : `${hm} м${pitched ? ' до карниза' : ''} · ${fl} пов.`,
      height_source: HEIGHT_SRC[props.src ?? 'gis'] ?? props.src,
    } as Record<string, string>;
    const roof = describeRoof(props.objectid, fl);
    if (roof) height.roof_3d = roof;
    if (props.part) {
      // клікнули по частині будівлі з OSM (building:part): висоти й дах — саме цієї частини
      height.height_3d = `${hm} м — верх частини (OpenStreetMap)`;
      height.height_source = 'OpenStreetMap: height / building:levels частини (будівля в ГІС — одним контуром)';
      height.part_3d = `${props.mh > 0 ? `від ${props.mh} м ` : 'від землі '}до ${hm} м; решта будівлі — окремі частини (OSM building:part)`;
      height.roof_3d = props.rs > 0 ? `${roofName(ROOF_SHAPES[props.rs - 1])} (за OpenStreetMap)${props.rh > 0 ? `, ${props.rh} м` : ''}` : 'плаский (форму не вказано в OSM)';
    }
    const look = describeLook(props.objectid, fl);
    if (look) height.look_3d = look;
    const gr = groundFor(props.objectid);
    if (gr) height.ground_3d = `${Math.round(gr[0] + gr[1])} м над рівнем моря (відкрита модель рельєфу ≈30 м)`;
    try {
      const r = await api.objectById('buildings', props.objectid);
      if (r.feature) { f = r.feature; props = { ...r.feature.properties }; geom = r.feature.geometry; }
    } catch { /* лишаємо дані тайла */ }
    props = { ...height, ...props }; // висота — першими рядками картки
  }
  geom ??= { type: 'Point', coordinates: (info.coordinate ?? []).slice(0, 2) };
  const [lon, lat] = centroid(geom);
  try {
    const o = await api.twinObject(layerId, props, lon, lat);
    state.selected = { layerId, feature: f, twin: o };
    const row = (k: string, v: unknown, prov?: any) =>
      `<tr><th>${esc(k)}</th><td>${esc(Array.isArray(v) ? v.join(', ') : v ?? '—')}${prov ? ` ${modeBadge(prov.mode, prov.synthetic)}` : ''}</td></tr>`;
    tab.innerHTML = `
      <div class="obj-head"><div class="cls">${esc(o.object_class)}</div><h2>${esc(o.label)}</h2>
        <div class="prov">Основні дані: ${modeBadge(o.provenance.mode, o.provenance.synthetic)}</div></div>
      <h3>Атрибути</h3><table>${Object.entries(o.attributes).filter(([k, v]) => !HIDE.has(k) && v !== null && v !== '' && typeof v !== 'object')
        .slice(0, 18).map(([k, v]) => row(ATTR[k] ?? k, v)).join('')}</table>
      <h3>Стан</h3><table>${o.state.map((s: any) => row(STATE[s.name] ?? s.name, s.value, s.provenance)).join('') || '<tr><td>—</td></tr>'}</table>
      <h3>Зв'язки</h3><table>${o.relations.map((r: any) => row(REL[r.kind] ?? r.kind,
        `${r.target_label}${r.distance_m != null ? ` · ${Math.round(r.distance_m)} м` : ''}`, r.provenance)).join('')}</table>
      <h3>Обмеження користування</h3><table>${o.restrictions.map((s: any) => row(s.name, s.value, s.provenance)).join('') || '<tr><td>не виявлено в доступних джерелах</td></tr>'}</table>
      ${layerId === 'buildings' && ['Polygon', 'MultiPolygon'].includes(geom.type) ? `<button id="btn-solar" class="primary">Розрахувати сонячний потенціал даху</button><div id="solar-out"></div>` : ''}
      <button id="btn-propose-here" class="ghost">Запропонувати зміну для цього об'єкта</button>`;
    if (layerId === 'stops') void appendStopRoutes(tab, props.code1);
    document.getElementById('btn-solar')?.addEventListener('click', async () => {
      const w = state.results.get('weather');
      const today = w && !w.synthetic ? w.data?.daily?.shortwave_radiation_sum?.[0] : null;
      const r = await api.solar({ geometry: geom, today_radiation_mj_m2: today ?? null });
      document.getElementById('solar-out')!.innerHTML = `<table>
        ${row('Площа даху', `${r.roof_area_m2} м²`)}${row('Придатна площа', `${r.usable_area_m2} м²`)}
        ${row('Потужність СЕС (оцінка)', `${r.installed_kwp_estimate} кВт піку`)}
        ${row('Виробіток за рік (оцінка)', `${r.annual_kwh_estimate.toLocaleString('uk-UA')} кВт·год`)}
        ${r.today_kwh_estimate != null ? row('Виробіток сьогодні (за Open-Meteo)', `${r.today_kwh_estimate} кВт·год`) : ''}
        </table><p class="hint small">${esc(r.note)}</p>`;
    });
    document.getElementById('btn-propose-here')?.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('kdt:propose', { detail: { lon, lat, about: `${o.object_class}: ${o.label}`, layer: layerId } }));
    });
  } catch (e: any) {
    tab.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    toast('Не вдалося зібрати картку об’єкта');
  }
}
