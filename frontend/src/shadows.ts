// Тіні від будівель і дерев: LightingEffect deck.gl з виправленнями.
// 1. Вибір об'єктів працює й з тінями. Тіні додають до кожного шару модуль `shadow` з текстурами карт тіней, але
//    прохід вибору бере параметри шейдерів лише з ефектів із `useInPicking`; без нього текстури лишалися порожніми,
//    luma.gl мовчки пропускав шари, і клік нічого не знаходив. Самі карти тіней у проході вибору не перемальовуються.
// 2. Чіткий край. Глибина в карті тіней упакована в RGBA, а deck.gl читав її з лінійною інтерполяцією: між
//    сусідніми пікселями виходили випадкові числа — рвані краї й «зубці» вздовж дахів. Тут чотири сусідні точні
//    значення порівнюються окремо, а згладжується вже результат порівняння.
// 3. Розмір карти тіней не залежить від щільності екрана й вистачає для чітких країв (2048 пікселів на комп'ютері,
//    менше на телефоні — quality.ts), а поріг відстані — кілька метрів, а не десятки.
// 4. Поки карта рухається, карта тіней перемальовується не щокадру, а раз на REUSE_MS: сонце стоїть, будинки теж, тож
//    карта, знята з невеликим запасом довкола виду, лишається правильною. Без цього кожен кадр малював місто двічі.
import { LightingEffect, project } from '@deck.gl/core';
import { quality } from './quality';

const REUSE_MS = 220;
const MARGIN = 1.3;              // запас довкола виду під час руху
/** Чи рухається карта (deck.ts). */
export const motion = { on: false };
/** Вид, для якого знято теперішню карту тіней: за ним рахуються матриці і в проході тіней, і в основному. */
let shot: { viewport: any; at: number; margin: number; moving: boolean; sun: number[]; pass: any; matrices?: any[] } | null = null;

const SAMPLE = /* glsl */ `
float shadow_depthAt(sampler2D shadowMap, ivec2 p, ivec2 size) {
  return dot(texelFetch(shadowMap, clamp(p, ivec2(0), size - 1), 0), bitUnpackShift);
}
float shadow_getShadowWeight(vec3 position, sampler2D shadowMap) {
  if (position.x <= 0.0 || position.y <= 0.0 || position.x >= 1.0 || position.y >= 1.0 || position.z >= 1.0) return 0.0;
  ivec2 size = textureSize(shadowMap, 0);
  vec2 p = position.xy * vec2(size) - 0.5;
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p);
  vec4 d = vec4(shadow_depthAt(shadowMap, i, size), shadow_depthAt(shadowMap, i + ivec2(1, 0), size),
                shadow_depthAt(shadowMap, i + ivec2(0, 1), size), shadow_depthAt(shadowMap, i + ivec2(1, 1), size));
  // поверхня під гострим кутом до сонця: у межах пікселя карти її глибина змінюється, тож поріг росте з нахилом
  vec3 dx = dFdx(position), dy = dFdy(position);
  float det = dx.x * dy.y - dx.y * dy.x;
  vec2 slope = abs(det) < 1e-12 ? vec2(1.0) : vec2(dy.y * dx.z - dx.y * dy.z, dx.x * dy.z - dy.x * dx.z) / det;
  float bias = 0.0004 + min(dot(abs(slope), 1.5 / vec2(size)), 0.012);
  vec4 s = smoothstep(vec4(bias), vec4(bias * 1.5 + 0.0008), position.z - d);
  return mix(mix(s.x, s.y, f.x), mix(s.z, s.w, f.x), f.y);
}
`;

const WEB_MERCATOR = 1;                                     // режим проєкції на малих масштабах (deck.gl constants.js)
const minus = (v: number[]) => [-v[0], -v[1], -v[2]];
const VECTOR_TO_POINT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0];

/** Ортогональна проєкція з боку сонця, що накриває видиму частину міста (як getViewProjectionMatrices у deck.gl), із запасом. */
function lightProjection(viewport: any, shadowMatrix: any, margin: number) {
  const { width, height, pixelUnprojectionMatrix: un } = viewport;
  const screen = [[0, 0], [width, 0], [width, height], [0, height]];
  const world = (x: number, y: number, z: number) => {
    const w = un[3] * x + un[7] * y + un[11] * z + un[15];
    return [0, 1, 2].map((k) => (un[k] * x + un[k + 4] * y + un[k + 8] * z + un[k + 12]) / w);
  };
  const near = screen.map(([x, y]) => world(x, y, -1)), far = screen.map(([x, y]) => world(x, y, 1));
  let corners: number[][] = [...near, ...far].filter((c) => c[2] >= 0);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    for (const [a, b] of [[near[i], far[i]], [near[i], near[j]], [far[i], far[j]]]) {
      if ((a[2] < 0) === (b[2] < 0)) continue;
      const t = a[2] / (a[2] - b[2]);
      corners.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 0]);
    }
  }
  if (!corners.length) corners = [...near, ...far];
  const view = shadowMatrix.clone().translate(minus(viewport.center));
  const q = corners.map((c) => view.transform(c));
  const range = (k: number, s: number, pad: number) => {
    const v = q.map((c: any) => c[k] * s), a = Math.min(...v), b = Math.max(...v), m = ((b - a) * (pad - 1)) / 2;
    return [a - m, b + m];
  };
  const [left, right] = range(0, 1, margin), [bottom, top] = range(1, 1, margin), [n, f] = range(2, -1, margin);
  return new shadowMatrix.constructor().ortho({ left, right, bottom, top, near: n, far: f }).multiplyRight(shadowMatrix);
}

/** Замінює у модулі тіней deck.gl читання карти; якщо код модуля зміниться з новою версією — лишається рідне. */
function patch(module: any) {
  if (module.name !== 'shadow' || module.kdtPatched) return module;
  const start = module.fs.indexOf('float shadow_getShadowWeight');
  const end = module.fs.indexOf('vec4 shadow_filterShadowColor');
  if (start < 0 || end < start) return module;
  module.fs = module.fs.slice(0, start) + SAMPLE + module.fs.slice(end);
  const native = module.getUniforms;
  module.getUniforms = (opts: any) => {
    const u = native(opts);
    if (!shot || !u.viewProjectionMatrix0) return u;
    const p = (project as any).getUniforms(opts.project);
    const center = new (opts.shadowMatrices[0].constructor)(opts.project.viewport.viewProjectionMatrix).invert().transform(p.center);
    shot.matrices ??= opts.shadowMatrices.map((m: any) => lightProjection(shot!.viewport, m, shot!.margin));
    shot.matrices!.forEach((m, i) => {
      const centered = m.clone().translate(minus(shot!.viewport.center));
      if (p.projectionMode === WEB_MERCATOR) { u[`viewProjectionMatrix${i}`] = centered; u[`projectCenter${i}`] = center; } else {
        u[`viewProjectionMatrix${i}`] = m.clone().multiplyRight(VECTOR_TO_POINT); u[`projectCenter${i}`] = centered.transform(center);
      }
    });
    return u;
  };
  module.kdtPatched = true;
  return module;
}

const Base: new (...args: any[]) => any = LightingEffect as any;

export class ShadowLightingEffect extends Base {
  useInPicking = true;

  // Тіні дає лише сонце: інакше в сутінках «міське» світло без карти тіней затемнювало все місто
  _calculateMatrices() { return this.onlySun(() => super._calculateMatrices()); }
  _createShadowPasses(device: any) { this.onlySun(() => super._createShadowPasses(device)); }
  private onlySun<T>(fn: () => T): T {
    const all = this.directionalLights;
    this.directionalLights = all.filter((l: any) => l.shadow);
    try { return fn(); } finally { this.directionalLights = all; }
  }

  setup(context: any) {
    const deck = context.deck;
    const add = deck._addDefaultShaderModule;
    deck._addDefaultShaderModule = (m: any) => add.call(deck, patch(m));
    try { super.setup(context); } finally { delete deck._addDefaultShaderModule; }
    for (const pass of this.shadowPasses) {
      if (pass.kdtSize) continue;
      pass.kdtSize = true;
      // Розмір карти тіней ShadowPass бере з полотна; тут — за рівнем графіки по довшій стороні
      // (той самий порядок дій, що в ShadowPass.render, але зі своїм співвідношенням пікселів).
      const layersPassRender = Object.getPrototypeOf(Object.getPrototypeOf(pass)).render;
      pass.render = function sized(params: any) {
        const { width, height } = params.viewports[0];
        const ratio = Math.max(quality().shadowMap / Math.max(width, height), quality().farTreeShadows ? 1 : 0);
        const size = { width: Math.round(width * ratio), height: Math.round(height * ratio) };
        const target = this.fbo;
        if (size.width !== target.width || size.height !== target.height) target.resize(size);
        return layersPassRender.call(this, { ...params, clearColor: [1, 1, 1, 1], target, pass: 'shadow', 
          canvasContext: { cssToDeviceRatio: () => ratio, getDrawingBufferSize: () => [size.width, size.height] } });
      };
    }
  }

  setProps(props: any) {
    super.setProps(props);
    // deck.gl лишає перший екземпляр ефекту й передає йому нові джерела світла
    this.shadowColor = [0.05, 0.07, 0.12, 0.42]; // тінь — холодне світло неба, а не чорнота
  }

  // Тінь лягає лише на модель міста: значки, лінії й підписи карти в тіні будинку лишаються яскравими
  getShaderModuleProps(layer: any, other: any) {
    const props = super.getShaderModuleProps(layer, other);
    if (props?.shadow && !/^(buildings|trees|ground)/.test(layer.id)) props.shadow = { ...props.shadow, shadowColor: [0, 0, 0, 0] };
    return props;
  }

  preRender(opts: any) {
    if (opts?.isPicking || !this.shadow) return;
    const now = performance.now(), pass = this.shadowPasses[0];
    // напрямок сонця рахується для центру карти, тож під час руху змінюється на соті частки градуса — це не нове сонце
    const sun: number[] = [...(this.directionalLights.find((l: any) => l.shadow)?.direction ?? [])];
    const same = shot?.sun.length === sun.length && sun.every((v, i) => Math.abs(v - shot!.sun[i]) < 2e-3);
    if (motion.on && shot?.moving && shot.pass === pass && same && now - shot.at < REUSE_MS) return;
    shot = { viewport: opts.viewports[0], at: now, margin: motion.on ? MARGIN : 1, moving: motion.on, sun, pass };
    super.preRender(opts);
  }
}
