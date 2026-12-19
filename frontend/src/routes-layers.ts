// Шари deck.gl мережі маршрутів (мережа за інтенсивністю, виділений маршрут, зупинки, підписи) і підказки.
// Окремо від routes.ts, щоб пошук і панель маршрутів не тягнули deck.gl у стартовий фрагмент збірки.
import type { Layer } from '@deck.gl/core';
import { PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import { DENSITY, DENSITY_RGBA, densityClass, groupsSummary, hex, modeOf, network, routes, type Seg, type Stop } from './routes';
import { state } from './state';

export function routeLayers(): Layer[] {
  if (!routes) return [];
  const mode = state.routeMode;
  const sel = state.routeSel ? routes.groups.get(state.routeSel) ?? null : null;
  const modeColor = mode === 'all' ? null : hex(modeOf(mode).color, 235);
  const layers: Layer[] = [new PathLayer({
    id: 'routes',
    data: network(mode),
    getPath: (it: any) => it.seg.path,
    widthUnits: 'pixels',
    getWidth: (it: any) => DENSITY[densityClass(it.count)].width,
    // з виділеним маршрутом решта мережі приглушена, щоб маршрут читався
    getColor: (it: any) => {
      const c = modeColor ?? DENSITY_RGBA[densityClass(it.count)];
      return sel ? [c[0], c[1], c[2], 70] : c;
    },
    capRounded: true, jointRounded: true,
    pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 110],
    updateTriggers: { getColor: [mode, !!sel] },
  } as any)];
  if (!sel) return layers;

  const col = hex(modeOf(sel.m).color);
  const segIds = [...new Set(sel.dirs.flatMap((d) => d.s))];
  const segs = segIds.map((i) => routes!.segs[i]);
  const stopIds = new Set<number>();
  for (const s of segs) { stopIds.add(s.a); stopIds.add(s.b); }
  const stops = [...stopIds].map((i) => routes!.stops[i]).filter((s) => s.pos);
  // підписи — лише кінцеві першого напрямку: у зворотному кінцеві часто сусідні (посадка/висадка) і підписи накладаються
  const ends = [sel.dirs[0].a, sel.dirs[0].b].map((i) => routes!.stops[i]).filter((s) => s.pos);
  layers.push(
    // темна «обводка» під лінією маршруту — читається і над світлими ділянками мережі
    new PathLayer({ id: 'routes-casing', data: segs, getPath: (s: Seg) => s.path, widthUnits: 'pixels', getWidth: 9,
      getColor: [2, 6, 23, 230], capRounded: true, jointRounded: true, pickable: false } as any),
    new PathLayer({ id: 'routes-sel', data: segs, getPath: (s: Seg) => s.path, widthUnits: 'pixels', getWidth: 5,
      getColor: col, capRounded: true, jointRounded: true, pickable: true, updateTriggers: { getColor: [sel.key] } } as any),
    new ScatterplotLayer({ id: 'routes-stops', data: stops, getPosition: (s: Stop) => s.pos!, radiusUnits: 'pixels', getRadius: 4,
      getFillColor: [248, 250, 252, 255], stroked: true, lineWidthUnits: 'pixels', getLineWidth: 2, getLineColor: col,
      pickable: true, updateTriggers: { getLineColor: [sel.key] } } as any),
    new TextLayer({ id: 'routes-labels', data: ends, getPosition: (s: Stop) => s.pos!, getText: (s: Stop) => s.name,
      characterSet: 'auto', fontFamily: 'Inter, "Segoe UI", system-ui, sans-serif', fontWeight: 600, getSize: 13,
      getColor: [248, 250, 252, 255], outlineWidth: 3, outlineColor: [2, 6, 23, 255], fontSettings: { sdf: true },
      getPixelOffset: [0, -14], getTextAnchor: 'middle', getAlignmentBaseline: 'bottom', pickable: false } as any),
  );
  return layers;
}

/** Підказка при наведенні: ділянка мережі (скільки маршрутів і які), зупинка виділеного маршруту. */
export function routeTooltip(layerId: string, obj: any): string | null {
  if (!routes || !obj) return null;
  if (layerId === 'routes-stops') return `${obj.name}\n${groupsSummary(obj.groups, 24)}`;
  const seg: Seg = obj.seg ?? obj;
  if (!seg?.groups) return null;
  const s = routes.stops;
  const count = obj.count ?? seg.groups.length;
  const shown = state.routeMode === 'all' ? seg.groups : seg.groups.filter((k) => k.startsWith(`${state.routeMode}:`));
  return `${s[seg.a].name} → ${s[seg.b].name}\nмаршрутів на ділянці: ${count}\n${groupsSummary(shown, 24)}`;
}
