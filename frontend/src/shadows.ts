// Тіні від будівель і дерев: LightingEffect deck.gl з виправленнями.
// 1. Вибір об'єктів працює й з тінями. Тіні додають до кожного шару модуль `shadow` з текстурами карт тіней, але
//    прохід вибору бере параметри шейдерів лише з ефектів із `useInPicking`; без нього текстури лишалися порожніми,
//    luma.gl мовчки пропускав шари, і клік нічого не знаходив. Самі карти тіней у проході вибору не перемальовуються.
// 2. Чіткий край. Глибина в карті тіней упакована в RGBA, а deck.gl читав її з лінійною інтерполяцією: між
//    сусідніми пікселями виходили випадкові числа — рвані краї й «зубці» вздовж дахів. Тут чотири сусідні точні
//    значення порівнюються окремо, а згладжується вже результат порівняння.
// 3. Карта тіней має щонайменше 2048 пікселів (була розміром з екран), а поріг відстані — кілька метрів, а не десятки.
import { LightingEffect } from '@deck.gl/core';

const SIZE = 2048;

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

/** Замінює у модулі тіней deck.gl читання карти; якщо код модуля зміниться з новою версією — лишається рідне. */
function patch(module: any) {
  if (module.name !== 'shadow' || module.kdtPatched) return module;
  const start = module.fs.indexOf('float shadow_getShadowWeight');
  const end = module.fs.indexOf('vec4 shadow_filterShadowColor');
  if (start < 0 || end < start) return module;
  module.fs = module.fs.slice(0, start) + SAMPLE + module.fs.slice(end);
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
      // Розмір карти тіней ShadowPass бере з полотна; тут — щонайменше SIZE пікселів по довшій стороні
      // (той самий порядок дій, що в ShadowPass.render, але зі своїм співвідношенням пікселів).
      const layersPassRender = Object.getPrototypeOf(Object.getPrototypeOf(pass)).render;
      pass.render = function sized(params: any) {
        const { width, height } = params.viewports[0];
        const ratio = Math.max(this.device.canvasContext.cssToDeviceRatio(), SIZE / Math.max(width, height));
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
    if (opts?.isPicking) return;
    return super.preRender(opts);
  }
}
