// Картка об'єкта (укриття, зупинка, станція, майданчик, район): атрибути, стан, зв'язки, обмеження. Будівлі — у «Мій будинок».
import type { PickingInfo } from '@deck.gl/core';
import { api } from '../api';
import { state, esc, modeBadge, toast } from '../state';
import { appendStopRoutes } from './routes';
import { openTab } from './tabs';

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
  street_type_text: 'Тип вулиці', street_name: 'Вулиця', num_addr: 'Номер',
  code1: 'Код зупинки (ГІС)', name_eng: 'Назва латиницею',
  gustota: 'Густота, осіб/км²', code_ua: 'Код КАТОТТГ', area: 'Площа, м²', inventoryDate: 'Інвентаризація', elements: 'Обладнання',
};
const HIDE = new Set(['id', 'creator', 'editor', 'creationdate', 'editdate', 'koatyy1', 'objectid', 'globalid', 'globalid_1', 'guid', 'rgb', 'Shape__Area', 'Shape__Length']);

function centroid(geom: any): [number, number] {
  if (geom.type === 'Point') return geom.coordinates;
  const ring = geom.type === 'Polygon' ? geom.coordinates[0] : geom.type === 'MultiPolygon' ? geom.coordinates[0][0] : geom.coordinates;
  const n = ring.length;
  return [ring.reduce((s: number, p: number[]) => s + p[0], 0) / n, ring.reduce((s: number, p: number[]) => s + p[1], 0) / n];
}

export async function showObject(layerId: string, info: PickingInfo) {
  const tab = document.getElementById('object-body')!;
  let f: any = info.object;
  let props = f.properties ?? f;
  let geom = f.geometry;
  openTab('object');
  tab.innerHTML = '<p class="hint">Збираю дані з джерел…</p>';
  geom ??= { type: 'Point', coordinates: (info.coordinate ?? []).slice(0, 2) };
  const [lon, lat] = centroid(geom);
  try {
    const o = await api.twinObject(layerId, props, lon, lat);
    state.selected = { layerId, feature: f, twin: o };
    const row = (k: string, v: unknown, prov?: any) =>
      `<tr><th>${esc(k)}</th><td>${esc(Array.isArray(v) ? v.join(', ') : v ?? '—')}${prov ? ` ${modeBadge(prov.mode, prov.synthetic)}` : ''}</td></tr>`;
    // Синтетичні значення (ІАС «Майно», теплопостачання) у картці не показуємо: вигаданий стан об'єкта вводить в оману.
    const real = (list: any[]) => list.filter((x) => !x.provenance?.synthetic);
    const block = (title: string, rows: string) => (rows ? `<h3>${title}</h3><table>${rows}</table>` : '');
    tab.innerHTML = `
      <p class="sub">${esc(o.object_class)} ${modeBadge(o.provenance.mode, o.provenance.synthetic)}</p><h1>${esc(o.label)}</h1>
      ${block('Відомості', Object.entries(o.attributes).filter(([k, v]) => !HIDE.has(k) && v !== null && v !== '' && typeof v !== 'object')
        .slice(0, 18).map(([k, v]) => row(ATTR[k] ?? k, v)).join(''))}
      ${block('Стан', real(o.state).map((s: any) => row(STATE[s.name] ?? s.name, s.value, s.provenance)).join(''))}
      ${block('Поруч', real(o.relations).map((r: any) => row(REL[r.kind] ?? r.kind,
        `${r.target_label}${r.distance_m != null ? ` · ${Math.round(r.distance_m)} м` : ''}`)).join(''))}
      ${block('Обмеження користування', real(o.restrictions).map((s: any) => row(s.name, s.value, s.provenance)).join(''))}
      <button id="btn-propose-here" class="ghost">Подати пропозицію щодо цього об'єкта</button>`;
    if (layerId === 'stops') void appendStopRoutes(tab, props.code1);
    document.getElementById('btn-propose-here')?.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('kdt:propose', { detail: { lon, lat, about: `${o.object_class}: ${o.label}`, layer: layerId } }));
    });
  } catch (e: any) {
    tab.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    toast('Не вдалося зібрати картку об’єкта');
  }
}
