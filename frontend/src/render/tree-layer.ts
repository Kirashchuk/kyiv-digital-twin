// Дерева: крона складається з жмутів листя — невеликих карток із намальованою тут же текстурою гілок, повернутих до
// камери. Світло рахується за нормаллю крони, тож дерево виглядає об'ємним; листя просвічується проти сонця, низ і
// середина крони темніші, а силует нерівний, як у живого дерева. Породи дві: листяні й хвойні.
import { Layer, picking, project32 } from '@deck.gl/core';
import { Geometry, Model } from '@luma.gl/engine';
import { kdtModule, MODE } from './glsl';
import { touchOn, touchScene } from './scene';

const VS = /* glsl */ `#version 300 es
#define SHADER_NAME kdt-tree-vs
in vec3 centers;       // середина жмута в частках крони: xy — від стовбура, z — від землі до верхівки
in vec4 corners;       // xy — кут картки −1…1, z — розмір жмута, w — номер картинки (−1 — стовбур)
in vec3 instancePositions;
in vec3 instancePositions64Low;
in vec4 instanceSizes; // ширина крони, висота, поворот, «зерно»
in vec4 instanceColors;
out vec2 vUv;
out vec3 vWorld;
out vec3 vN;
out vec4 vTone;        // rgb — колір листя, w — затінення всередині крони
flat out float vKind;

void main() {
  float s = instanceSizes.x, h = instanceSizes.y, c = cos(instanceSizes.z), n = sin(instanceSizes.z);
  mat2 turn = mat2(c, n, -n, c);
  vec3 base = project_position(instancePositions, instancePositions64Low);
  vec3 foot = kdt_world(base);
  vec3 local = vec3(turn * centers.xy * s, centers.z * h);
  vec3 W = foot + local, mid = foot + vec3(0.0, 0.0, h * 0.56);
  int mode = KDT_MODE;
  vKind = corners.w;
  if (corners.w < -0.5) {
    if (mode == ${MODE.height}) { gl_Position = vec4(0.0); return; }
    vN = normalize(vec3(turn * centers.xy, 0.0));
    vTone = vec4(0.085, 0.066, 0.050, 0.55); vUv = corners.xy;
  } else {
    vec3 f = mode == ${MODE.sun} ? kdt.sunDir.xyz : mode == ${MODE.height} ? vec3(0.02, 0.0, 1.0) : normalize(kdt.eye.xyz - W);
    vec3 r = normalize(cross(abs(f.z) > 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0), f)), u = cross(f, r);
    float roll = fract(instanceSizes.w * 7.3 + centers.x * 3.1 + centers.y * 5.7 + centers.z * 1.9) * 6.2831853;
    vec2 k = mat2(cos(roll), sin(roll), -sin(roll), cos(roll)) * corners.xy * corners.z * s;
    W += r * k.x + u * k.y;
    vec3 o = (W - mid) / vec3(s * 0.42, s * 0.42, h * 0.40);
    vN = normalize(normalize(o + 1e-3) * 0.8 + normalize(local - vec3(0.0, 0.0, h * 0.56) + 1e-3) * 0.35 + f * 0.12);
    float rim = clamp(length(o), 0.0, 1.2);
    float low = clamp((W.z - foot.z) / h, 0.0, 1.0);
    vTone.rgb = kdt_leaf(instanceColors.rgb, instanceSizes.w, fract(centers.z * 17.3 + instanceSizes.w * 3.0));
    vTone.w = mix(0.35, 1.0, smoothstep(0.25, 1.05, rim)) * mix(0.62, 1.0, smoothstep(0.20, 0.75, low));
    vUv = (corners.xy * 0.5 + 0.5) * 0.5 + vec2(mod(corners.w, 2.0), floor(corners.w * 0.5)) * 0.5;
  }
  vWorld = W;
  geometry.position = vec4(base + (W - foot) / kdt.origin.w, 1.0);
  picking_setPickingColor(vec3(0.0));
  gl_Position = kdt_clip(project_common_position_to_clipspace(geometry.position), W);
}
`;
const LEAF = /* glsl */ `
vec3 kdt_leaf(vec3 c, float seed, float k) {
  vec3 a = pow(c, vec3(2.2)) * vec3(0.44, 0.47, 0.36);
  a *= 0.72 + 0.5 * seed;
  a = mix(a, a * vec3(1.35, 1.15, 0.8), smoothstep(0.78, 1.0, fract(seed * 13.7)) * 0.8);
  return a * (0.86 + 0.28 * k);
}
`;
const FS = /* glsl */ `#version 300 es
#define SHADER_NAME kdt-tree-fs
precision highp float;
uniform sampler2D leaves;
in vec2 vUv;
in vec3 vWorld;
in vec3 vN;
in vec4 vTone;
flat in float vKind;
out vec4 fragColor;
void main() {
  int mode = KDT_MODE;
  vec4 t = vec4(0.5, 0.5, 0.5, 1.0);
  if (vKind > -0.5) {
    vec2 g = fwidth(vUv) * 512.0;
    t = texture(leaves, vUv);
    float lod = max(log2(max(g.x, g.y)), 0.0);
    t.a *= 1.0 + lod * 0.28;
    bool map = mode == ${MODE.sun} || mode == ${MODE.height};
    if (t.a < (map ? 0.42 : mode == ${MODE.scene} ? 0.30 + 0.34 * kdt_dither() : 0.45)) discard;
  }
  if (mode == ${MODE.sun} || mode == ${MODE.height} || picking.isActive > 0.5) { fragColor = vec4(1.0); return; }
  vec3 N = normalize(vN + (vec3(t.r, t.g, 0.5) - 0.5) * 0.7), V = normalize(kdt.eye.xyz - vWorld), L = kdt.sunDir.xyz;
  float open = kdt_openAt(vWorld, N * 0.6);
  open = mix(open, 1.0, 0.25);
  float sun = kdt_sunlit(vWorld + L * 1.1, L, open);
  float occ = vTone.w * (0.35 + 1.05 * t.b);
  vec3 a = vTone.rgb * (vKind > -0.5 ? 0.62 + 0.75 * t.b : 1.0);
  vec3 c = a * kdt_light(N, sun * mix(0.55, 1.0, vTone.w), open * occ);
  if (vKind > -0.5) {
    // світло крізь листя: жовтіше й насиченіше
    float through = max(dot(-N, L), 0.0) * 0.40 + pow(max(dot(-V, L), 0.0), 4.0) * 0.9;
    c += a * vec3(1.35, 1.25, 0.45) * kdt.sunE.rgb * through * sun * vTone.w * 0.30;
    c += kdt.skyUp.rgb * 0.010 * open * occ * max(N.z, 0.0);
  }
  if (KDT_NIGHT > 0.0) c += a * kdt_lamps(vWorld, vec3(0.0, 0.0, 1.0)) * 1.3 * occ;
  fragColor = kdt_out(kdt_haze(c, vWorld));
}
`;

// ------------------------------------------------------------------ картинка гілок
/** Чотири жмути 256×256: два листяні, два хвойні. R, G — нахил листка, B — затінення, A — силует. */
function drawLeaves(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  let s = 7;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  for (let q = 0; q < 4; q++) {
    const ox = (q % 2) * 256 + 128, oy = (q >> 1) * 256 + 128, conifer = q > 1;
    g.save(); g.beginPath(); g.rect(ox - 126, oy - 126, 252, 252); g.clip();
    // листки тьмяніші всередині й світліші зверху; між ними просвіти, край рваний — із коротких гілочок
    const n = conifer ? 300 : 420, twigs = Array.from({ length: 13 }, (_, i) => ({ a: (i / 13) * Math.PI * 2 + rnd() * 0.4, r: 0.62 + 0.38 * rnd() }));
    for (let i = 0; i < n; i++) {
      const k = i / n, tw = twigs[Math.floor(rnd() * twigs.length)], t = Math.sqrt(rnd()), a = tw.a + (rnd() - 0.5) * 0.62 * (1.25 - t), r = 118 * t * tw.r;
      const x = ox + Math.cos(a) * r, y = oy + Math.sin(a) * r, light = (0.30 + 0.45 * k) * (0.55 + 0.9 * rnd());
      const w = conifer ? 11 + rnd() * 9 : 6 + rnd() * 5.5, h = conifer ? 1.7 : 3 + rnd() * 2.4, dir = conifer ? a + (rnd() - 0.5) * 1.1 : a + (rnd() - 0.5) * 2.6;
      const R = Math.round(128 + 110 * Math.cos(dir) * (rnd() - 0.3)), G = Math.round(128 + 110 * Math.sin(dir) * (rnd() - 0.3));
      g.fillStyle = `rgb(${R},${G},${Math.round(255 * Math.min(1, light))})`;
      g.beginPath(); g.ellipse(x, y, w, h, dir, 0, Math.PI * 2); g.fill();
    }
    g.restore();
  }
  // колір поза листям — середній, щоб зменшені копії текстури не темніли на краях
  const px = g.getImageData(0, 0, 512, 512), d = px.data;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 8) { d[i] = d[i + 1] = 128; d[i + 2] = 150; }
  g.putImageData(px, 0, 0);
  return c;
}

const textures = new WeakMap<object, any>();
function leafTexture(device: any) {
  let t = textures.get(device);
  if (t) return t;
  t = device.createTexture({ format: 'rgba8unorm', width: 512, height: 512, mipLevels: 7,
    sampler: { minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' } });
  const gl = device.gl as WebGL2RenderingContext;
  const px = drawLeaves().getContext('2d')!.getImageData(0, 0, 512, 512);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.handle);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 512, 512, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(px.data.buffer));
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.bindTexture(gl.TEXTURE_2D, null);
  textures.set(device, t);
  return t;
}

// ------------------------------------------------------------------ форми крон
type Card = [x: number, y: number, z: number, size: number, image: number];
function build(cards: Card[], trunk: number): Geometry {
  const centers: number[] = [], corners: number[] = [];
  const QUAD = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
  if (trunk) {
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * 2 * Math.PI, b = ((i + 1) / 5) * 2 * Math.PI;
      for (const [t, z] of [[a, 0], [b, 0], [b, trunk], [a, 0], [b, trunk], [a, trunk]]) {
        const r = z ? 0.016 : 0.028;
        centers.push(Math.cos(t) * r, Math.sin(t) * r, z); corners.push(0, 0, 0, -1);
      }
    }
  }
  for (const [x, y, z, s, k] of cards) for (const [a, b] of QUAD) { centers.push(x, y, z); corners.push(a, b, s, k); }
  return new Geometry({ topology: 'triangle-list', attributes: { centers: { size: 3, value: new Float32Array(centers) }, corners: { size: 4, value: new Float32Array(corners) } } });
}
const golden = Math.PI * (3 - Math.sqrt(5));
const noise = (i: number, k: number) => { const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return v - Math.floor(v); };
function round(n: number, size: number, trunk: number) {
  const cards: Card[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n, up = 1 - 1.75 * t, r = Math.sqrt(Math.max(0, 1 - Math.min(1, up * up))), a = i * golden, k = 0.74 + 0.3 * noise(i, 1);
    // крона не куля: нижні гілки ширші, верхівка вужча, кілька гілок вибиваються
    const wide = 0.25 + 0.05 * Math.sin(a * 2.0 + 1.0) - 0.05 * Math.max(up, 0);
    cards.push([Math.cos(a) * r * wide * k, Math.sin(a) * r * wide * k, 0.61 + up * 0.29 * k, size * (0.85 + 0.3 * noise(i, 2)), i % 2]);
  }
  cards.push([0, 0, 0.60, size * 1.25, 0]);
  return build(cards, trunk);
}
function cone(tiers: number, per: number, size: number, trunk: number) {
  const cards: Card[] = [];
  for (let j = 0; j < tiers; j++) {
    const t = j / (tiers - 1), R = 0.24 * (1 - t) + 0.01, m = Math.max(1, Math.round(per * (1 - t * 0.7)));
    for (let i = 0; i < m; i++) { const a = (i / m) * 2 * Math.PI + j * 0.9; cards.push([Math.cos(a) * R, Math.sin(a) * R, 0.20 + 0.74 * t, size * (1 - 0.55 * t), 2 + (i % 2)]); }
  }
  return build(cards, trunk);
}
const SHAPES = {
  near: () => round(38, 0.125, 0.42),
  far: () => round(8, 0.215, 0),
  conifer: () => cone(7, 5, 0.15, 0.3),
};
export type TreeShape = keyof typeof SHAPES;

const Base: new (...props: any[]) => any = Layer as any;
export class TreeLayer extends Base {
  static layerName = 'TreeLayer';
  static defaultProps = {
    shape: 'near', pickable: false, getPolygonOffset: null,
    getPosition: { type: 'accessor', value: (d: any) => d.p },
    getSize: { type: 'accessor', value: (d: any) => [d.s, d.h, d.p[0] * 1e4 % 6.283, (d.p[1] * 1e4) % 1] },
    getColor: { type: 'accessor', value: (d: any) => d.c },
  };
  initializeState() {
    this.getAttributeManager().addInstanced({
      instancePositions: { size: 3, type: 'float64', fp64: this.use64bitPositions(), accessor: 'getPosition' },
      instanceSizes: { size: 4, accessor: 'getSize' },
      instanceColors: { size: 4, type: 'unorm8', accessor: 'getColor', defaultValue: [90, 110, 66, 255] },
    });
    const shaders = super.getShaders({ vs: VS.replace('void main()', `${LEAF}\nvoid main()`), fs: FS, modules: [project32, picking, kdtModule] });
    this.setState({ model: new Model(this.context.device, { ...shaders, id: this.props.id, bufferLayout: this.getAttributeManager().getBufferLayouts(), geometry: SHAPES[(this.props as any).shape as TreeShape](), isInstanced: true, bindings: { leaves: leafTexture(this.context.device) } } as any) });
  }
  updateState(params: any) { super.updateState(params); touchOn(params.changeFlags); }
  finalizeState(context: any) { super.finalizeState(context); touchScene(); }
  draw() { this.state.model.draw(this.context.renderPass); }
}
