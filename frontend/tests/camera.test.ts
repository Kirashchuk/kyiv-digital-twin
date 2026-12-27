import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WebMercatorViewport } from '@deck.gl/core';
import { cameraOf } from '../src/render/camera.ts';
import type { V3 } from '../src/render/sky.ts';

const W = 1300, H = 820, M = (40075016.686 * Math.cos((50.45 * Math.PI) / 180)) / 512;
const NONE = { top: 0, bottom: 0, left: 0, right: 0 };
const VIEWS = [
  { name: 'без панелі', padding: NONE, pitch: 60, bearing: -20 },
  { name: 'панель ліворуч', padding: { ...NONE, left: 380 }, pitch: 45, bearing: -35 },
  { name: 'аркуш знизу на телефоні', padding: { ...NONE, top: 60, bottom: 400 }, pitch: 57, bearing: 10 },
  { name: 'панель і таблиця, погляд здалеку', padding: { ...NONE, left: 380, bottom: 300 }, pitch: 76, bearing: 140 },
];

for (const { name, ...v } of VIEWS) test(`земля під пікселем там само, де її малює deck.gl: ${name}`, () => {
  const vp = new WebMercatorViewport({ width: W, height: H, longitude: 30.5236, latitude: 50.45, zoom: 16.8, ...v });
  const [X, Y] = vp.center, un = vp.pixelUnprojectionMatrix;
  const world = (x: number, y: number, z: number): V3 => {
    const k = un[3] * x + un[7] * y + un[11] * z + un[15], c = (i: number) => (un[i] * x + un[i + 4] * y + un[i + 8] * z + un[i + 12]) / k;
    return [(c(0) - X) * M, (c(1) - Y) * M, c(2) * M];
  };
  const { eye, forward, rays: [r0, rx, ry], pixel } = cameraOf(world, W, H);
  assert.ok(Math.abs(Math.hypot(...forward) - 1) < 1e-9 && forward[2] < 0 && eye[2] > 0);
  assert.ok(Math.abs(Math.hypot(...rx) / W - pixel) < 1e-12);
  for (const [px, py] of [[0.05, 0.95], [0.5, 0.5], [0.3, 0.6], [0.95, 0.9], [0.8, 0.7], [0.5, 0.99]]) {
    // так само рахує шейдер землі: промінь — лінійно між кутами екрана (вісь y вгору)
    const d = r0.map((r, i) => r + rx[i] * px + ry[i] * (1 - py)), t = -eye[2] / d[2];
    const [lng, lat] = vp.unproject([px * W, py * H], { targetZ: 0 }), at = vp.projectPosition([lng, lat, 0]);
    const miss = Math.hypot(eye[0] + d[0] * t - (at[0] - X) * M, eye[1] + d[1] * t - (at[1] - Y) * M);
    assert.ok(miss < 0.05, `${px};${py}: ${miss.toFixed(2)} м`);
  }
});
