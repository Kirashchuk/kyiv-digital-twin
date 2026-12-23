// Прозоре полотно поверх карти: майбутня будівля під курсором, контури, які обводять, зона пішої ходи, потоки людей.
// Малюється окремо від 3D-шарів, тож рух курсора чи перехожих не змушує відеокарту перемальовувати місто.
import { WebMercatorViewport } from '@deck.gl/core';
import type * as maplibregl from 'maplibre-gl';
import { toLL } from './frame';
import { walkerAt, type Flows } from './flows';
import type { XY } from './world';

export interface Ghost {
  solids: { ring: XY[]; h: number; ok: boolean }[];   // об'єми
  flat?: XY[]; flatOk?: boolean;                       // ділянка
  line?: XY[]; bridge?: XY[][];                        // стежка
  points?: XY[];                                       // вершини, які вже поставлено
  reach?: { seg: Float32Array; pts: { p: XY; now: boolean }[]; at: XY };   // куди можна дійти в межах норми і хто там живе
  drop?: XY[][];                                       // що буде знесено
}
const OK = '#1d7a5c', BAD = '#b23f16';

export class Overlay {
  ghost: Ghost | null = null;
  flows: Flows | null = null;
  outline: { ring: XY[]; h: number } | null = null;    // вибрана будівля
  private c = document.createElement('canvas');
  private g = this.c.getContext('2d')!;
  private raf = 0;
  private vp: any = null;
  private onRender = () => this.draw();

  constructor(private map: maplibregl.Map) {
    this.c.className = 'game-canvas';
    map.getContainer().appendChild(this.c);
    map.on('render', this.onRender);
  }
  remove() { this.map.off('render', this.onRender); cancelAnimationFrame(this.raf); this.c.remove(); }

  /** Перемалювати в наступному кадрі; з потоками полотно оживає саме. */
  refresh() { cancelAnimationFrame(this.raf); this.raf = requestAnimationFrame(() => { this.draw(); if (this.flows && !document.hidden) this.refresh(); }); }

  private view() {
    const { map } = this, c = map.getCenter(), box = map.getContainer();
    this.vp = new WebMercatorViewport({ width: box.clientWidth, height: box.clientHeight, longitude: c.lng, latitude: c.lat, zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), padding: map.getPadding() as any });
  }
  /** Точка на екрані; h — висота над землею, м. */
  private at(p: XY, h = 0): [number, number] {
    const ll = toLL(p), q = this.map.project(ll);
    if (!h) return [q.x, q.y];
    const a = this.vp.project([ll[0], ll[1], h]), b = this.vp.project([ll[0], ll[1], 0]);
    return [q.x + a[0] - b[0], q.y + a[1] - b[1]];
  }
  private ring(r: XY[], h = 0) { this.g.beginPath(); r.forEach((p, i) => { const [x, y] = this.at(p, h); if (i) this.g.lineTo(x, y); else this.g.moveTo(x, y); }); this.g.closePath(); }

  draw() {
    const { g, c, map } = this, box = map.getContainer(), d = Math.min(2, window.devicePixelRatio || 1), W = box.clientWidth, H = box.clientHeight;
    if (c.width !== Math.round(W * d) || c.height !== Math.round(H * d)) { c.width = Math.round(W * d); c.height = Math.round(H * d); }
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!this.ghost && !this.flows && !this.outline) return;
    this.view();
    g.lineJoin = g.lineCap = 'round';
    if (this.flows) this.drawFlows(this.flows, W, H);
    if (this.outline) { this.ring(this.outline.ring, this.outline.h); g.lineWidth = 5; g.strokeStyle = '#fff'; g.stroke(); g.lineWidth = 2.5; g.strokeStyle = '#1c2321'; g.stroke(); }
    if (this.ghost) this.drawGhost(this.ghost, W, H);
  }

  private drawFlows(f: Flows, W: number, H: number) {
    const { g } = this;
    // чотири товщини замість окремої на кожну вулицю: чотири контури малюються вмить
    const bins = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
    for (const s of f.streets) {
      const [ax, ay] = this.at(s.a), [bx, by] = this.at(s.b);
      if (Math.max(ax, bx) < 0 || Math.max(ay, by) < 0 || Math.min(ax, bx) > W || Math.min(ay, by) > H) continue;
      const k = s.n >= 2500 ? 3 : s.n >= 800 ? 2 : s.n >= 200 ? 1 : 0;
      bins[k].moveTo(ax, ay); bins[k].lineTo(bx, by);
    }
    bins.forEach((p, k) => { g.strokeStyle = FLOW_COLORS[k]; g.lineWidth = [1.6, 3.2, 5.2, 8][k]; g.globalAlpha = 0.9; g.stroke(p); });
    g.globalAlpha = 1;
    const s = (performance.now() / 1000) * 14;            // удесятеро швидше за справжню ходу
    g.fillStyle = '#1c2321'; g.strokeStyle = '#fff'; g.lineWidth = 1.2;
    g.beginPath();
    for (const w of f.walkers) { const [x, y] = this.at(walkerAt(w, s)); if (x > 0 && y > 0 && x < W && y < H) { g.moveTo(x + 2.6, y); g.arc(x, y, 2.6, 0, 7); } }
    g.stroke(); g.fill();
  }

  private drawGhost(q: Ghost, W: number, H: number) {
    const { g } = this;
    if (q.reach) {
      const p = new Path2D(), s = q.reach.seg;
      for (let i = 0; i < s.length; i += 4) {
        const [ax, ay] = this.at([s[i], s[i + 1]]), [bx, by] = this.at([s[i + 2], s[i + 3]]);
        if (Math.max(ax, bx) < 0 || Math.max(ay, by) < 0 || Math.min(ax, bx) > W || Math.min(ay, by) > H) continue;
        p.moveTo(ax, ay); p.lineTo(bx, by);
      }
      g.strokeStyle = 'rgba(255,255,255,.85)'; g.lineWidth = 4.5; g.stroke(p);
      g.strokeStyle = '#1c6a86'; g.lineWidth = 2; g.stroke(p);
      for (const h of q.reach.pts) { const [x, y] = this.at(h.p); g.beginPath(); g.arc(x, y, h.now ? 5 : 2.6, 0, 7); g.fillStyle = h.now ? '#6a4ce2' : '#1c6a86'; g.fill(); g.lineWidth = 1.4; g.strokeStyle = '#fff'; g.stroke(); }
    }
    for (const r of q.drop ?? []) { this.ring(r); g.fillStyle = 'rgba(178,63,22,.4)'; g.fill(); g.lineWidth = 2; g.strokeStyle = BAD; g.stroke(); }
    if (q.flat) { const c = q.flatOk === false ? BAD : OK; this.ring(q.flat); g.fillStyle = `${c}38`; g.fill(); g.lineWidth = 2.5; g.strokeStyle = c; g.setLineDash([8, 5]); g.stroke(); g.setLineDash([]); }
    if (q.line && q.line.length > 1) {
      const path = (l: XY[]) => { g.beginPath(); l.forEach((p, i) => { const [x, y] = this.at(p); if (i) g.lineTo(x, y); else g.moveTo(x, y); }); };
      path(q.line); g.lineWidth = 8; g.strokeStyle = '#fff'; g.stroke(); g.lineWidth = 4.5; g.strokeStyle = OK; g.stroke();
      for (const b of q.bridge ?? []) { path(b); g.lineWidth = 7; g.strokeStyle = '#6a4ce2'; g.stroke(); }
    }
    for (const s of [...q.solids].sort((a, b) => this.at(a.ring[0])[1] - this.at(b.ring[0])[1])) {
      const c = s.ok ? OK : BAD, lo = s.ring.map((p) => this.at(p)), hi = s.ring.map((p) => this.at(p, s.h));
      g.fillStyle = `${c}2e`; g.strokeStyle = c; g.lineWidth = 1.4;
      lo.forEach((_, i) => { const j = (i + 1) % lo.length; g.beginPath(); g.moveTo(...lo[i]); g.lineTo(...lo[j]); g.lineTo(...hi[j]); g.lineTo(...hi[i]); g.closePath(); g.fill(); g.stroke(); });
      g.beginPath(); hi.forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p))); g.closePath(); g.fillStyle = `${c}88`; g.fill(); g.lineWidth = 2; g.stroke();
    }
    for (const p of q.points ?? []) { const [x, y] = this.at(p); g.beginPath(); g.arc(x, y, 6, 0, 7); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 2.5; g.strokeStyle = OK; g.stroke(); }
    if (q.reach && !q.solids.length) { const [x, y] = this.at(q.reach.at); g.beginPath(); g.arc(x, y, 9, 0, 7); g.fillStyle = OK; g.fill(); g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke(); }
  }
}
export const FLOW_COLORS = ['#e7b98f', '#e08a4c', '#c8591f', '#8d2f0c'];
