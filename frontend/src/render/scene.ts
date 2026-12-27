// Сцена міста, знята як камерою. Реалістичний вигляд малюється не просто на екран, а в кілька кроків:
//  1. картинка підкладки MapLibre (вулиці, вода, знімок землі) копіюється в текстуру — це «фарба» землі;
//  2. з боку сонця знімаються дві карти тіней (ближня чітка й дальня), згори — карта висот, з якої рахується, яку
//     частку неба видно з кожного місця: двори й вузькі вулиці темніші, як насправді;
//  3. будинки, дерева, авто, земля й небо освітлюються в буфері з повним діапазоном яскравості;
//  4. поки камера стоїть, кадр повторюється з мікрозсувом і складається — краї, крони й тіні стають гладкими;
//  5. на екран іде складений кадр: ореол довкола яскравого, плівкова крива, легке затемнення країв.
// Точки, лінії й підписи даних deck.gl малює поверх, як і раніше. На слабких пристроях (quality.ts, рівень 0) і з
// рельєфом кроків 3–5 немає: ті самі шейдери пишуть одразу на екран поверх підкладки.
import { _LayersPass as LayersPass } from '@deck.gl/core';
import type * as maplibregl from 'maplibre-gl';
import { quality } from '../quality';
import { emit, state } from '../state';
import { sunTimestamp, sunVector } from '../sun';
import { COMMON_FS, MODE } from './glsl';
import { sceneOn, support } from './mode';
import { computeSky, SKY_H, SKY_W, type Sky, type V3 } from './sky';

/** Чи рухається карта (deck.ts). */
export const motion = { on: false };

/** Шари моделі міста: лише вони освітлюються сценою; решта — дані й підписи поверх неї. */
const WORLD = /^(buildings|trees|decor|backdrop)/;
const CASTERS = /^(buildings|trees|decor)/;

const LAT0 = 50.4501, LON0 = 30.5234;
const M_PER_UNIT = (40075016.686 * Math.cos((LAT0 * Math.PI) / 180)) / 512;   // метрів у спільній одиниці deck.gl
const commonX = (lon: number) => ((lon + 180) / 360) * 512;
const commonY = (lat: number) => (256 / Math.PI) * (Math.PI + Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)));
const X0 = commonX(LON0), Y0 = commonY(LAT0);
/** Метри сцени (схід, північ від центру Києва) за координатами. */
export const toWorld = (lon: number, lat: number): [number, number] => [(commonX(lon) - X0) * M_PER_UNIT, (commonY(lat) - Y0) * M_PER_UNIT];

const TOP = 190, TOP_TERRAIN = 320;     // запас висоти для карти тіней, м: рівне місто і з рельєфом
interface Region { x: number; y: number; half: number; key: string; sunKey: string; heightKey: string; matrix: number[] }
const region = (): Region => ({ x: 0, y: 0, half: 0, key: '', sunKey: '', heightKey: '', matrix: IDENTITY });
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Вуличні ліхтарі (decor.ts): [довгота, широта, 1 — тепле світло] і ділянка, для якої їх розставлено. */
const lamps = { list: [] as number[][], x: 0, y: 0, half: 1, version: 0 };
export function setLamps(list: number[][], lng: number, lat: number, radius: number) {
  const [x, y] = toWorld(lng, lat);
  Object.assign(lamps, { list, x, y, half: Math.max(radius, 1), version: lamps.version + 1 });
}

const Pass: new (...a: any[]) => any = LayersPass as any;
/** Прохід лише по шарах сцени у власний буфер заданого розміру. */
class WorldPass extends Pass {
  mode: number = MODE.scene; slot = 0; size: [number, number] = [1, 1];
  constructor(device: any, private scene: Scene) { super(device, { id: 'kdt-world' }); }
  getShaderModuleProps() { return { kdt: { u: this.scene.uniforms(this.mode, this.slot) } }; }
  getLayerParameters(layer: any) {
    const own = this.mode === MODE.scene ? layer.props.sceneParameters : null;
    return { ...layer.props.parameters, blend: false, depthWriteEnabled: true, depthCompare: 'less-equal', cullMode: 'none', ...own };
  }
  _drawLayersInViewport(rp: any, o: any, params: any) {
    const set = rp.setParameters.bind(rp);
    rp.setParameters = (q: any) => set(q.viewport ? { ...q, viewport: [0, 0, ...this.size] } : q);
    return super._drawLayersInViewport(rp, o, params);
  }
  draw(opts: any, target: any, filter: RegExp) {
    this.size = [target.width, target.height];
    const [w, h] = this.size, ratio = w / opts.viewports[0].width;
    this.render({ ...opts, target, layerFilter: ({ layer }: any) => filter.test(layer.id) && (this.mode === MODE.scene || layer.props.castShadow !== false),
      pass: 'kdt', clearCanvas: true, clearColor: this.mode === MODE.scene ? [0, 0, 0, 1] : false, effects: [this.scene],
      canvasContext: { cssToDeviceRatio: () => ratio, getDrawingBufferSize: () => [w, h] } });
  }
}

// ------------------------------------------------------------------ повноекранні кроки
const FULL_VS = `#version 300 es
out vec2 uv;
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); uv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
const HEAD = '#version 300 es\nprecision highp float;\nprecision highp sampler2D;\nin vec2 uv;\nout vec4 o;\n';

/** Скільки неба видно: 12 напрямків по 9 кроків по карті висот; рівні — 0,5, 6 і 18 м над землею та власний дах. */
const OPEN_FS = `${HEAD}
uniform sampler2D uH; uniform float uM;
float at(vec2 p) { ivec2 s = textureSize(uH, 0); return (1.0 - texelFetch(uH, clamp(ivec2(p), ivec2(0), s - 1), 0).r) * 400.0; }
void main() {
  float H = at(gl_FragCoord.xy);
  vec4 L = vec4(0.5, 6.0, 18.0, H + 0.4), sum = vec4(0.0);
  float a0 = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  for (int i = 0; i < 12; i++) {
    float a = (float(i) + a0) * 0.52359878;
    vec2 d = vec2(cos(a), sin(a));
    vec4 t = vec4(0.0), r0 = vec4(0.0), in_ = step(L + 0.5, vec4(H));
    float r = max(uM, 1.2);
    for (int s = 0; s < 9; s++) {
      float h = at(gl_FragCoord.xy + d * r / uM);
      vec4 free = step(vec4(h), L + 0.5);
      r0 = mix(r0, vec4(r), in_ * free);
      in_ *= 1.0 - free;
      t = max(t, (1.0 - in_) * max(vec4(h) - L, 0.0) / (r - r0 + uM * 0.5));
      r = r * 1.55 + 0.4;
    }
    sum += (1.0 - in_) / (1.0 + t * t);
  }
  o = sum / 12.0;
}`;
/** Згладжування карти неба, не змішуючи дах із землею поруч. */
const OPEN_BLUR_FS = `${HEAD}
uniform sampler2D uT, uH;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), s = textureSize(uH, 0) - 1;
  float h = texelFetch(uH, p, 0).r; vec4 c = vec4(0.0); float w = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    ivec2 q = clamp(p + ivec2(x, y), ivec2(0), s);
    float k = abs(texelFetch(uH, q, 0).r - h) < 0.008 ? 1.0 : 0.05;
    c += texelFetch(uT, q, 0) * k; w += k;
  }
  o = c / w;
}`;
/** Додавання кадру до складеного: яскравість стиснута, щоб одна іскра не миготіла на весь піксель. */
const ADD_FS = `${HEAD}
uniform sampler2D uT; uniform float uK;
void main() { vec3 c = max(texelFetch(uT, ivec2(gl_FragCoord.xy), 0).rgb, 0.0); if (!(dot(c, c) < 1e12)) c = vec3(0.0); o = vec4(c / (1.0 + max(c.r, max(c.g, c.b)) * 0.25), uK); }`;
const UNPACK = 'vec3 un(vec3 c) { return c / max(1.0 - max(c.r, max(c.g, c.b)) * 0.25, 1e-3); }\n';
const DOWN_FS = `${HEAD}${UNPACK}
uniform sampler2D uT; uniform vec2 uPx; uniform float uFirst;
vec3 s(vec2 d) { vec3 c = texture(uT, uv + d * uPx).rgb; if (uFirst < 0.5) return c; c = un(c); float m = max(c.r, max(c.g, c.b)); return min(c * smoothstep(0.9, 2.6, m), vec3(24.0)); }
void main() { o = vec4((s(vec2(0.0)) * 2.0 + s(vec2(1.0, 1.0)) + s(vec2(-1.0, 1.0)) + s(vec2(1.0, -1.0)) + s(vec2(-1.0, -1.0))) / 6.0, 1.0); }`;
const UP_FS = `${HEAD}
uniform sampler2D uT; uniform vec2 uPx;
void main() { vec3 c = vec3(0.0); for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) c += texture(uT, uv + vec2(x, y) * uPx).rgb * float((2 - abs(x)) * (2 - abs(y))); o = vec4(c / 16.0, 0.6); }`;
/** Плями світла ліхтарів, вид згори. */
const LAMP_VS = `#version 300 es
in vec3 aLamp; uniform vec2 uC; uniform float uK, uR; out vec2 p; flat out float warm;
void main() { p = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; warm = aLamp.z; gl_Position = vec4((aLamp.xy - uC + p * uR) * uK, 0.0, 1.0); }`;
const LAMP_FS = `#version 300 es
precision highp float;
in vec2 p; flat in float warm; uniform float uR; out vec4 o;
void main() { float d = length(p) * uR, e = max(1.0 - dot(p, p), 0.0), i = e * e / pow(1.0 + d * d / 81.0, 1.7); o = vec4(mix(vec3(1.0, 0.76, 0.50), vec3(1.0, 0.56, 0.22), warm) * i, 1.0); }`;
const SHOW_FS = `${HEAD}${COMMON_FS}${UNPACK}
uniform sampler2D uT, uD, uB; uniform vec2 uPx; uniform float uSmooth, uBloom;
float l(vec3 c) { return sqrt(max(kdt_lum(c), 0.0)); }
vec3 at(vec2 p) { return texture(uT, p).rgb; }
void main() {
  vec3 c = at(uv);
  if (uSmooth > 0.0) {                                        // під час руху: згладжування країв за контрастом (FXAA)
    float a = l(at(uv + vec2(-1.0, -1.0) * uPx)), b = l(at(uv + vec2(1.0, -1.0) * uPx)), d = l(at(uv + vec2(-1.0, 1.0) * uPx)), e = l(at(uv + uPx)), m = l(c);
    float lo = min(m, min(min(a, b), min(d, e))), hi = max(m, max(max(a, b), max(d, e)));
    vec2 g = vec2(-((a + b) - (d + e)), (a + d) - (b + e));
    float k = 1.0 / (min(abs(g.x), abs(g.y)) + max((a + b + d + e) * 0.03, 0.008));
    g = clamp(g * k, -6.0, 6.0) * uPx;
    vec3 A = 0.5 * (at(uv + g * (1.0 / 3.0 - 0.5)) + at(uv + g * (2.0 / 3.0 - 0.5))), B = A * 0.5 + 0.25 * (at(uv - g * 0.5) + at(uv + g * 0.5));
    float lb = l(B);
    c = mix(c, lb < lo || lb > hi ? A : B, uSmooth);
  }
  c = un(c) + texture(uB, uv).rgb * uBloom;
  vec2 q = uv - 0.5;
  c *= 1.0 - dot(q, q) * 0.42;
  c = max(mix(vec3(l(c)), c, 1.1), 0.0);                       // трохи більше кольору й контрасту, як у знімку з камери
  float dim = exp(-kdt_lum(c) * 9.0);                          // камера «підтягує» тіні: у дворах і на вузьких вулицях видно деталі
  c = mix(c, vec3(kdt_lum(c)), 0.3 * dim) * (1.0 + 1.15 * dim);
  c = kdt_tonemap(0.17 * pow(c / 0.17, vec3(1.05)));
  o = vec4(c + (kdt_hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
  gl_FragDepth = texture(uD, uv).r;
}`;

/** Точка послідовності Галтона −0,5…0,5: рівномірні зсуви в межах пікселя. */
const halton = (i: number, b: number) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r - 0.5; };

export class Scene {
  id = 'scene'; props = {}; useInPicking = true; order = 0;
  /** Чи складається зараз кадр у буфері (інакше шари малюються одразу на екран). */
  active = false;
  /** Чи підсвічено якийсь об'єкт сцени під вказівником. */
  hot = false;
  /** Зміна моделі міста (нові тайли, дерева, кольори): тіні й складений кадр починаються заново. */
  static version = 0;

  private device: any; private gl!: WebGL2RenderingContext; private deck: any;
  private pass!: WorldPass;
  private tex: Record<string, any> = {};
  private fbo: Record<string, any> = {};
  private programs: Record<string, { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> }> = {};
  private vao: WebGLVertexArrayObject | null = null;
  private near = region(); private far = region();
  private sky: Sky | null = null; private skyKey = NaN; private sun: V3 = [0, 0, 1];
  private frame: { origin: number[]; common: number[]; eye: V3; rays: number[][]; pixel: number } | null = null;
  private lampKey = -1; private lampBuffer: WebGLBuffer | null = null; private lampVao: WebGLVertexArrayObject | null = null;
  /** Рівень землі під центром виду, м: не нуль лише з рельєфом. */
  private floor = 0;
  samples = 0; private seen = ''; private mapVersion = 0; private mapSize = [0, 0];
  private jitter = [0, 0]; 
  private fresh = false;

  constructor(private map: maplibregl.Map) {
    // Полотно підкладки можна прочитати лише в тій самій події, поки браузер не показав кадр. Слухач стоїть раніше
    // за deck.gl, тож deck малює сцену вже зі свіжою картинкою.
    map.on('render', () => this.copyMap());
  }
  /** Після deck.gl: підкладка змінилася без руху камери (довантажилися тайли) — сцену треба перемалювати. */
  afterMap() { if (this.fresh && this.active) this.deck?.redraw('map'); }

  setup({ device, deck }: any) {
    this.device = device; this.deck = deck;
    const gl = (this.gl = device.gl as WebGL2RenderingContext);
    support.float = !!(gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float'));
    this.tex = {}; this.fbo = {}; this.programs = {};
    this.near = region(); this.far = region(); this.seen = ''; this.skyKey = NaN; this.mapSize = [0, 0];
    this.vao = gl.createVertexArray();
    this.pass = new WorldPass(device, this);
    const t = (format: string, w: number, h: number, linear = true, extra = {}) => device.createTexture({ format, width: w, height: h,
      sampler: { minFilter: linear ? 'linear' : 'nearest', magFilter: linear ? 'linear' : 'nearest', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', ...extra } });
    this.make = t;
    this.tex.white = device.createTexture({ format: 'rgba8unorm', width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) });
    this.tex.noShadow = t('depth24plus', 1, 1, true, COMPARE);
    this.tex.sky = t('rgba16float', SKY_W, SKY_H);
    this.clearDepth(this.tex.noShadow);
    support.float &&= this.probe();
    if (!support.float) queueMicrotask(emit);                    // підкладка вже чекає на повну сцену: повернути їй звичайний вигляд
    this.lampKey = -1; this.lampBuffer = gl.createBuffer(); this.lampVao = gl.createVertexArray();
    this.map.triggerRepaint();
  }
  private make!: (format: string, w: number, h: number, linear?: boolean, extra?: any) => any;
  cleanup() {
    for (const f of Object.values(this.fbo)) f.destroy();
    for (const t of Object.values(this.tex)) t.destroy();
    for (const { p } of Object.values(this.programs)) this.gl?.deleteProgram(p);
    this.tex = {}; this.fbo = {}; this.programs = {}; this.device = null; this.active = false;
  }
  /** Чи справді відеокарта пише й читає яскравість понад 1: краще простіша графіка, ніж чорний екран. */
  private probe(): boolean {
    const gl = this.gl, px = new Uint8Array(4);
    this.color('probe', 2, 2, 'rgba16float'); this.color('probe8', 2, 2, 'rgba8unorm');
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo.probe.handle); gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    if (complete) {
      gl.clearColor(3, 0.5, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.clearColor(0, 0, 0, 0);
      this.full('probe', `${HEAD}uniform sampler2D uT;\nvoid main() { o = vec4(texture(uT, uv).rgb * 0.25, 1.0); }`, 'probe8', { uT: this.tex.probe }, {});
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo.probe8.handle);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const ok = complete && Math.abs(px[0] - 191) < 4 && Math.abs(px[1] - 32) < 4;
    if (!ok) console.warn('Повна сцена недоступна на цій відеокарті', complete, [...px]);
    return ok;
  }
  private clearDepth(texture: any) {
    const f = this.device.createFramebuffer({ width: 1, height: 1, depthStencilAttachment: texture });
    const rp = this.device.beginRenderPass({ framebuffer: f, clearColor: false, clearDepth: 1, clearStencil: false });
    rp.end(); f.destroy();
  }

  /** Чи має шар малюватися в цьому проході deck.gl. */
  filter(id: string, renderPass: string, layer: any) {
    if (renderPass === 'kdt') return true;
    if (id === 'composite') return renderPass === 'screen' && this.active;
    if (renderPass !== 'screen') return !/^(backdrop|decor)/.test(id);
    if (!WORLD.test(id)) return true;
    if (this.active) return this.hot && id.startsWith('buildings');
    return id !== 'backdrop' || (layer.props.realistic && state.shadows);
  }

  // ---------------------------------------------------------------- підкладка
  private copyMap() {
    if (!this.device || !sceneOn()) return;
    const canvas = this.map.getCanvas(), { width, height } = canvas, gl = this.gl;
    if (!width || !height) return;
    if (this.mapSize[0] !== width || this.mapSize[1] !== height || !this.tex.map) {
      this.tex.map?.destroy(); this.tex.map = this.make('rgba8unorm', width, height); this.mapSize = [width, height];
    }
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex.map.handle);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.mapVersion++; this.fresh = true;
  }

  private realistic() { return state.realistic && !state.paint; }

  // ---------------------------------------------------------------- сонце, небо, межі карт
  private updateSky() {
    const ts = sunTimestamp(state.sunMinutes);
    this.sun = sunVector(ts);
    if (this.skyKey === ts) return false;
    this.skyKey = ts;
    this.sky = computeSky(this.sun[2]);
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex.sky.handle);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SKY_W, SKY_H, gl.RGBA, gl.FLOAT, this.sky.lut);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return true;
  }

  /** Камера в метрах сцени: положення, промені кутів екрана, зсув координат deck.gl. */
  private updateCamera(vp: any) {
    const fround = Math.fround, offset = vp.zoom >= 12;
    const cx = commonX(fround(vp.longitude)), cy = commonY(fround(vp.latitude));
    const un = vp.pixelUnprojectionMatrix, { width: w, height: h } = vp;
    const world = (x: number, y: number, z: number): V3 => {
      const k = un[3] * x + un[7] * y + un[11] * z + un[15];
      const [a, b, c] = [0, 1, 2].map((i) => (un[i] * x + un[i + 4] * y + un[i + 8] * z + un[i + 12]) / k);
      return [(a - X0) * M_PER_UNIT, (b - Y0) * M_PER_UNIT, c * M_PER_UNIT];
    };
    // камера — перетин двох променів крізь екран
    const ray = (x: number, y: number) => { const a = world(x, y, -1), b = world(x, y, 1); return { a, d: [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as V3 }; };
    const r1 = ray(0, 0), r2 = ray(w, h);
    const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const o: V3 = [r1.a[0] - r2.a[0], r1.a[1] - r2.a[1], r1.a[2] - r2.a[2]];
    const A = dot(r1.d, r1.d), B = dot(r1.d, r2.d), C = dot(r2.d, r2.d), D = dot(r1.d, o), E = dot(r2.d, o);
    const t = (B * E - C * D) / (A * C - B * B);
    const eye: V3 = [r1.a[0] + r1.d[0] * t, r1.a[1] + r1.d[1] * t, r1.a[2] + r1.d[2] * t];
    // промені в кутах (екран: вісь y вниз), вирівняні по глибині — між ними шейдер інтерполює лінійно
    const mid = ray(w / 2, h / 2).d, len = Math.hypot(...mid), f = mid.map((v) => v / len) as V3;
    const corner = (x: number, y: number) => { const d = ray(x, y).d, k = dot(d, f); return d.map((v) => v / k); };
    const lb = corner(0, h), rb = corner(w, h), lt = corner(0, 0);
    this.frame = {
      origin: [(cx - X0) * M_PER_UNIT, (cy - Y0) * M_PER_UNIT, 0], common: offset ? [0, 0, 0] : [cx, cy, 0], eye,
      rays: [lb, [rb[0] - lb[0], rb[1] - lb[1], rb[2] - lb[2]], [lt[0] - lb[0], lt[1] - lb[1], lt[2] - lb[2]]],
      pixel: Math.hypot(rb[0] - lb[0], rb[1] - lb[1], rb[2] - lb[2]) / w,
    };
    return { center: [(commonX(vp.longitude) - X0) * M_PER_UNIT, (commonY(vp.latitude) - Y0) * M_PER_UNIT], f };
  }
  /** Промені кутів екрана й картинка підкладки — для шару землі й неба. */
  ground() { const [r0, rx, ry] = this.frame!.rays.map((r) => [...r, 0]); return { r0, rx, ry, kdt_ground: this.tex.map ?? this.tex.white }; }

  /** Ділянка міста, для якої знято карти тіней і висот: змінюється, лише коли камера відійшла далеко. */
  private place(r: Region, x: number, y: number, half: number, pad: number) {
    if (Math.hypot(x - r.x, y - r.y) < r.half * 0.16 && half < r.half && half > r.half * 0.62) return;
    r.half = half * pad;
    const step = r.half / 32;
    r.x = Math.round(x / step) * step; r.y = Math.round(y / step) * step;
    r.key = `${r.x}/${r.y}/${r.half}`;
  }

  /** Матриця «метри сцени → карта тіней 0…1» для ділянки. */
  private sunMatrix(r: Region): number[] {
    const [lx, ly, lz] = this.sun, h = Math.hypot(lx, ly) || 1e-6;
    const R = [-ly / h, lx / h, 0], U = [-lz * lx / h, -lz * ly / h, h];
    const tall = state.terrain ? TOP_TERRAIN : TOP, mid = state.terrain ? this.floor + tall / 2 - 80 : tall / 2;
    const sx = 0.5 / r.half, su = 0.5 / (r.half * lz + (tall * h) / 2), sd = 0.5 / (r.half * h + (tall * lz) / 2);
    const u0 = U[0] * r.x + U[1] * r.y + U[2] * mid, r0 = R[0] * r.x + R[1] * r.y, d0 = lx * r.x + ly * r.y + lz * mid;
    return [R[0] * sx, U[0] * su, -lx * sd, 0, R[1] * sx, U[1] * su, -ly * sd, 0, 0, U[2] * su, -lz * sd, 0, 0.5 - r0 * sx, 0.5 - u0 * su, 0.5 + d0 * sd, 1];
  }

  private target(name: string, size: number) {
    if (this.tex[name]?.width === size) return this.fbo[name];
    this.fbo[name]?.destroy(); this.tex[name]?.destroy();
    this.tex[name] = name.startsWith('sun') ? this.make('depth24plus', size, size, true, COMPARE) : this.make('depth24plus', size, size, false);
    return (this.fbo[name] = this.device.createFramebuffer({ id: name, width: size, height: size, depthStencilAttachment: this.tex[name] }));
  }

  private maps(opts: any, r: Region, slot: 0 | 1): boolean {
    const q = quality(), lit = state.shadows && this.sun[2] > 0.005;
    const sunKey = lit ? `${r.key}:${this.floor}:${Scene.version}:${this.skyKey}` : '';
    let drawn = false;
    if (lit && r.sunKey !== sunKey) {
      r.sunKey = sunKey; r.matrix = this.sunMatrix(r);
      this.pass.mode = MODE.sun; this.pass.slot = slot;
      this.pass.draw(opts, this.target(`sun${slot}`, q.sunMaps[slot]), CASTERS);
      drawn = true;
    }
    const heightKey = `${r.key}:${Scene.version}`;
    if (q.openMap && this.realistic() && !state.terrain && r.heightKey !== heightKey) {
      r.heightKey = heightKey;
      const size = q.openMap;
      this.pass.mode = MODE.height; this.pass.slot = slot;
      this.pass.draw(opts, this.target('height', size), CASTERS);
      for (const n of ['openRaw', `open${slot}`]) this.color(n, size, size, 'rgba8unorm');
      this.full('open', OPEN_FS, 'openRaw', { uH: this.tex.height }, { uM: (2 * r.half) / size });
      this.full('openBlur', OPEN_BLUR_FS, `open${slot}`, { uT: this.tex.openRaw, uH: this.tex.height }, {});
      drawn = true;
    }
    return drawn;
  }

  /** Карта світла ліхтарів — лише коли темно й лише після нового розставлення. */
  private light() {
    if (this.sun[2] > 0.08 || !state.decor || this.lampKey === lamps.version) return;
    this.lampKey = lamps.version;
    const gl = this.gl, size = 1024, { p, u } = this.program('lamp', LAMP_FS, LAMP_VS);
    this.color('lamps', size, size, 'rgba16float');
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo.lamps.handle); gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    const view = gl.getParameter(gl.VIEWPORT) as Int32Array;
    gl.viewport(0, 0, size, size); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.clearColor(0, 0, 0, 0);
    if (lamps.list.length) {
      const was = [gl.isEnabled(gl.BLEND), gl.isEnabled(gl.DEPTH_TEST), gl.isEnabled(gl.CULL_FACE)];
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
      gl.useProgram(p); gl.bindVertexArray(this.lampVao); gl.bindBuffer(gl.ARRAY_BUFFER, this.lampBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(lamps.list.flatMap(([lo, la, w]) => [...toWorld(lo, la), w])), gl.STATIC_DRAW);
      const at = gl.getAttribLocation(p, 'aLamp');
      gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 3, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(at, 1);
      gl.uniform2f(u.uC, lamps.x, lamps.y); gl.uniform1f(u.uK, 1 / lamps.half); gl.uniform1f(u.uR, 26);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, lamps.list.length);
      gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (!was[0]) gl.disable(gl.BLEND);
      if (was[1]) gl.enable(gl.DEPTH_TEST);
      if (was[2]) gl.enable(gl.CULL_FACE);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(view[0], view[1], view[2], view[3]);
    this.samples = 0;
  }

  // ---------------------------------------------------------------- кадр
  preRender(opts: any) {
    if (opts.isPicking || !this.device || !opts.viewports.length) return;
    const vp = opts.viewports[0], q = quality();
    this.updateSky();
    this.floor = state.terrain ? Math.round(this.map.getCenterElevation?.() ?? 0) : 0;
    const { center, f } = this.updateCamera(vp);
    this.active = sceneOn() && !!this.tex.map;
    this.hot = opts.layers.some((l: any) => l.kdtHot);
    if (this.realistic()) {
      const eye = this.frame!.eye, D = Math.hypot(eye[0] - center[0], eye[1] - center[1], eye[2]), flat = Math.hypot(f[0], f[1]);
      const dir = flat > 1e-3 ? [f[0] / flat, f[1] / flat] : [0, 0];
      const aspect = Math.max(1, vp.width / vp.height / 1.6);
      const at = (k: number) => [center[0] + dir[0] * D * k * flat, center[1] + dir[1] * D * k * flat];
      const a = at(0.12), b = at(1.1);
      this.place(this.near, a[0], a[1], Math.min(Math.max(D * 0.56 * aspect, 140), 9000), 1.12);
      this.place(this.far, b[0], b[1], Math.min(Math.max(D * (0.75 + 1.5 * flat) * aspect, 700), 15000), 1.15);
      // під час руху — не більше однієї карти за кадр, щоб не було ривка
      if (!this.maps(opts, this.near, 0) || !motion.on) this.maps(opts, this.far, 1);
    }
    if (!this.active) return;
    this.light();

    const [w, h] = this.device.canvasContext.getDrawingBufferSize();
    const layers = opts.layers.filter((l: any) => l.isDrawable && l.props.visible).length;
    const seen = [w, h, this.mapVersion, Scene.version, this.skyKey, state.shadows, this.near.key, this.far.key, layers, ...vp.viewProjectionMatrix].join();
    if (seen !== this.seen || motion.on) { this.seen = seen; this.samples = 0; }
    this.fresh = false;
    if (this.samples >= q.samples) return;

    const n = this.samples;
    this.jitter = n ? [(halton(n, 2) * 2) / w, (halton(n, 3) * 2) / h] : [0, 0];
    if (this.fbo.scene?.width !== w || this.fbo.scene?.height !== h) {
      this.fbo.scene?.destroy(); this.tex.scene?.destroy(); this.tex.depth?.destroy();
      this.tex.scene = this.make('rgba16float', w, h, false); this.tex.depth = this.make('depth24plus', w, h, false);
      this.fbo.scene = this.device.createFramebuffer({ id: 'scene', width: w, height: h, colorAttachments: [this.tex.scene], depthStencilAttachment: this.tex.depth });
    }
    this.pass.mode = MODE.scene; this.pass.slot = 0;
    this.pass.draw(opts, this.fbo.scene, WORLD);
    this.color('sum', w, h, 'rgba16float');
    this.full('add', ADD_FS, 'sum', { uT: this.tex.scene }, { uK: 1 / (n + 1) }, n > 0 ? 'mix' : 'none');
    this.samples++;
    this.bloom(w, h);
  }

  private bloom(w: number, h: number) {
    let src = 'sum';
    const sizes = [4, 8, 16, 32].map((k) => [Math.max(1, Math.ceil(w / k)), Math.max(1, Math.ceil(h / k))]);
    sizes.forEach(([a, b], i) => {
      this.color(`b${i}`, a, b, 'rgba16float');
      const s = this.tex[src];
      this.full('down', DOWN_FS, `b${i}`, { uT: s }, { uPx: [(i ? 1 : 1.6) / s.width, (i ? 1 : 1.6) / s.height], uFirst: i ? 0 : 1 });
      src = `b${i}`;
    });
    for (let i = 2; i >= 0; i--) this.full('up', UP_FS, `b${i}`, { uT: this.tex[`b${i + 1}`] }, { uPx: [1 / this.tex[`b${i + 1}`].width, 1 / this.tex[`b${i + 1}`].height] }, 'add');
  }

  /** Складений кадр — на екран (викликає CompositeLayer усередині основного проходу deck.gl). */
  show() {
    const s = this.tex.sum;
    if (!s) return false;
    this.full('show', SHOW_FS, null, { uT: s, uD: this.tex.depth, uB: this.tex.b0 }, { uPx: [1 / s.width, 1 / s.height], uSmooth: Math.max(0, 1 - (this.samples - 1) / 5), uBloom: 0.12 }, 'none', true);
    return this.samples < quality().samples || this.fresh;
  }

  // ---------------------------------------------------------------- дрібниці WebGL
  private color(name: string, w: number, h: number, format: string) {
    if (this.tex[name]?.width === w && this.tex[name]?.height === h) return;
    this.fbo[name]?.destroy(); this.tex[name]?.destroy();
    this.tex[name] = this.make(format, w, h);
    this.fbo[name] = this.device.createFramebuffer({ id: name, width: w, height: h, colorAttachments: [this.tex[name]], depthStencilAttachment: null });
  }
  private program(name: string, fs: string, vs = FULL_VS) {
    if (this.programs[name]) return this.programs[name];
    const gl = this.gl, p = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(name, gl.getShaderInfoLog(s));
    }
    gl.linkProgram(p);
    const u: Record<string, WebGLUniformLocation | null> = {};
    for (const m of `${vs}${fs}`.matchAll(/uniform (?:sampler2D|float|vec2) ([^;]+);/g)) for (const n of m[1].split(',')) u[n.trim()] = gl.getUniformLocation(p, n.trim());
    return (this.programs[name] = { p, u });
  }
  /** Один прохід на весь буфер `to` (null — поточний екран). */
  private full(name: string, fs: string, to: string | null, textures: Record<string, any>, values: Record<string, number | number[]>, blend: 'none' | 'mix' | 'add' = 'none', depth = false) {
    const gl = this.gl, { p, u } = this.program(name, fs);
    const was = { blend: gl.isEnabled(gl.BLEND), depth: gl.isEnabled(gl.DEPTH_TEST), cull: gl.isEnabled(gl.CULL_FACE), view: gl.getParameter(gl.VIEWPORT) as Int32Array, func: gl.getParameter(gl.DEPTH_FUNC), mask: gl.getParameter(gl.DEPTH_WRITEMASK),
      fn: [gl.BLEND_SRC_RGB, gl.BLEND_DST_RGB, gl.BLEND_SRC_ALPHA, gl.BLEND_DST_ALPHA].map((k) => gl.getParameter(k)) };
    if (to) {
      const t = this.fbo[to];
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.handle); gl.drawBuffers([gl.COLOR_ATTACHMENT0]); gl.viewport(0, 0, t.width, t.height);
    }
    gl.disable(gl.CULL_FACE);
    if (depth) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.ALWAYS); gl.depthMask(true); } else gl.disable(gl.DEPTH_TEST);
    if (blend === 'none') gl.disable(gl.BLEND);
    else { gl.enable(gl.BLEND); if (blend === 'mix') gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE); }
    gl.useProgram(p); gl.bindVertexArray(this.vao);
    let unit = 0;
    for (const [k, t] of Object.entries(textures)) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t.handle); gl.uniform1i(u[k], unit++); }
    for (const [k, v] of Object.entries(values)) if (Array.isArray(v)) gl.uniform2f(u[k], v[0], v[1]); else gl.uniform1f(u[k], v);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    while (unit--) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, null); }
    gl.bindVertexArray(null);
    if (to) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(was.view[0], was.view[1], was.view[2], was.view[3]);
    if (was.blend) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
    if (was.depth) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST);
    if (was.cull) gl.enable(gl.CULL_FACE);
    gl.depthFunc(was.func); gl.depthMask(was.mask); gl.blendFuncSeparate(was.fn[0], was.fn[1], was.fn[2], was.fn[3]);
  }

  // ---------------------------------------------------------------- значення для шейдерів
  getShaderModuleProps(layer: any) {
    let root = layer;
    while (root.parent) root = root.parent;
    if (!WORLD.test(root.id)) return {};
    return { kdt: { u: this.uniforms(!this.realistic() ? MODE.flat : this.active ? MODE.highlight : MODE.direct, 0) } };
  }

  uniforms(mode: number, slot: number) {
    const F = this.frame, S = this.sky, { near, far, sun, tex } = this;
    const depthOnly = mode === MODE.sun || mode === MODE.height, h = Math.hypot(sun[0], sun[1]) || 1;
    const r = slot ? far : near, lit = state.shadows && !!near.sunKey && !!far.sunKey && !depthOnly && mode !== MODE.flat;
    const open = !depthOnly && !!near.heightKey && !!far.heightKey && this.realistic() && !state.terrain && quality().openMap > 0;
    // що вище камера, то меншу частину шляху промінь іде крізь густе приземне повітря
    const up = Math.max(F?.eye[2] ?? 1, 1) / 900, air = (1 - Math.exp(-up)) / up;
    const texel = (x: Region, size: number) => (2 * x.half) / size;
    const map = quality().sunMaps, night = S ? Math.min(1, Math.max(0, (0.07 - sun[2]) / 0.15)) : 0;
    return {
      sun0: mode === MODE.sun ? r.matrix : near.matrix, sun1: far.matrix,
      origin: [...(F?.origin ?? [0, 0, 0]), M_PER_UNIT], common0: [...(F?.common ?? [0, 0, 0]), this.floor], eye: [...(F?.eye ?? [0, 0, 1]), F?.pixel ?? 0.001],
      sunDir: [...sun, lit ? 1 : 0], sunE: [...(S?.sun ?? [1, 1, 1]), texel(near, map[0]) * 0.9],
      skyUp: [...(S?.up ?? [1, 1, 1]), S?.exposure ?? 1], skySun: [...(S?.toSun ?? [1, 1, 1]), sun[0] / h], skyAway: [...(S?.away ?? [1, 1, 1]), sun[1] / h],
      region0: [r.x, r.y, 0.5 / (r.half || 1), open ? texel(near, quality().openMap) : 0],
      region1: [far.x, far.y, 0.5 / (far.half || 1), texel(far, map[1]) * 0.9],
      view: [mode, night, mode === MODE.scene && this.samples ? this.samples % 64 : 0, air / 30000],
      lamp: [lamps.x, lamps.y, 0.5 / lamps.half, night > 0 && tex.lamps && state.decor && !depthOnly ? night * 0.36 : 0],
      kdt_lampMap: tex.lamps && !depthOnly ? tex.lamps : tex.white,
      jitter: [...(mode === MODE.scene ? this.jitter : [0, 0]), 0, 0],
      kdt_sunMap0: lit ? tex.sun0 : tex.noShadow, kdt_sunMap1: lit ? tex.sun1 : tex.noShadow,
      kdt_open0: open ? tex.open0 : tex.white, kdt_open1: open ? tex.open1 : tex.white,
      kdt_skyMap: tex.sky,
    };
  }
}

const COMPARE = { type: 'comparison-sampler', compare: 'less-equal' };

/** Модель міста змінилася: нові тайли, дерева, кольори. */
export const touchScene = () => { Scene.version++; };
/** Для updateState шарів сцени: чи змінилося щось, крім камери. */
export function touchOn(changeFlags: any) {
  if (changeFlags.dataChanged || changeFlags.propsChanged || changeFlags.updateTriggersChanged || changeFlags.extensionsChanged) touchScene();
}
