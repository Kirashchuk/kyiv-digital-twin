// Два повноекранні шари сцени: «земля й небо» (там, де немає будинків) і вивід складеного кадру на екран.
import { Layer, picking, project32 } from '@deck.gl/core';
import { Geometry, Model } from '@luma.gl/engine';
import { kdtModule } from './glsl';
import type { Scene } from './scene';

const Base: new (...props: any[]) => any = Layer as any;

/** Готовий кадр сцени на екран разом із глибиною: лінії й точки deck.gl далі малюються поверх нього. */
export class CompositeLayer extends Base {
  static layerName = 'CompositeLayer';
  static defaultProps = { scene: null, pickable: false };
  initializeState() { this.setState({}); }
  getModels() { return []; }
  draw() { if ((this.props as any).scene.show()) this.setNeedsRedraw(); }
}

const rays = `\
layout(std140) uniform backdropUniforms {
  vec4 r0;
  vec4 rx;
  vec4 ry;
} backdrop;
`;
const backdropModule: any = { name: 'backdrop', vs: rays, fs: `${rays}uniform highp sampler2D kdt_ground;\n`, uniformTypes: { r0: 'vec4<f32>', rx: 'vec4<f32>', ry: 'vec4<f32>' } };

const VS = /* glsl */ `#version 300 es
#define SHADER_NAME kdt-backdrop-vs
in vec2 positions;
out vec3 vRay;
out vec2 vUv;
void main() {
  vec2 q = positions * 0.5 + 0.5 - kdt.jitter.xy * 0.5;
  vUv = q;
  vRay = backdrop.r0.xyz + backdrop.rx.xyz * q.x + backdrop.ry.xyz * q.y;
  gl_Position = vec4(positions, 1.0, 1.0);
}
`;

// Земля. Картинка підкладки дає колір і вид поверхні (вода, зелень, асфальт, бруківка — за кольором палітри
// NATURAL з basemap.ts), а шейдер — фактуру зблизька, тіні, затінення, відбиття у воді й мокрий блиск асфальту.
const FS = /* glsl */ `#version 300 es
#define SHADER_NAME kdt-backdrop-fs
precision highp float;
in vec3 vRay;
in vec2 vUv;
out vec4 fragColor;

vec3 clouds(vec3 sky, vec3 d) {
  if (d.z < 0.015) return sky;
  vec2 p = d.xy / (d.z + 0.06) * 1.15 + 3.0;
  float n = kdt_fbm(p * 1.3 + kdt_fbm(p * 0.7) * 1.4), m = kdt_fbm(p * 1.3 + 0.12 * kdt.sunDir.xy + kdt_fbm(p * 0.7) * 1.4);
  float a = smoothstep(0.52, 0.78, n) * smoothstep(0.015, 0.16, d.z) * 0.75;
  vec3 lit = kdt.sunE.rgb * 0.085 * clamp(1.0 - (m - 0.5) * 1.6, 0.25, 1.0) + kdt.skyUp.rgb * 0.26;
  return mix(sky, lit, a);
}
vec3 skyColor(vec3 d) {
  vec3 c = clouds(kdt_skyAt(d), d);
  float s = dot(d, kdt.sunDir.xyz);
  return c + kdt.sunE.rgb * (smoothstep(0.99985, 0.99997, s) * 60.0 + pow(max(s, 0.0), 900.0) * 0.6);
}

vec3 waveNormal(vec2 p, float px, out float rough) {
  vec2 g = vec2(0.0); float lost = 0.0, a = 0.050, f = 0.11;
  for (int i = 0; i < 5; i++) {
    float keep = clamp(1.4 - px * f * 2.2, 0.0, 1.0);
    vec2 q = mat2(0.8, 0.6, -0.6, 0.8) * p * f + float(i) * 13.7; p = p.yx * vec2(1.0, -1.0);
    vec2 e = vec2(0.35, 0.0); float n = kdt_noise(q);
    g += vec2(kdt_noise(q + e.xy) - n, kdt_noise(q + e.yx) - n) / 0.35 * a * keep * 1.6;
    lost += a * a * (1.0 - keep);
    f *= 2.3; a *= 0.78;
  }
  rough = sqrt(0.0012 + lost * 1.3);
  return normalize(vec3(-g, 1.0));
}

void main() {
  vec3 D = normalize(vRay);
  if (D.z > -0.0008) { fragColor = kdt_out(skyColor(vec3(D.xy, max(D.z, 0.0)))); return; }
  float t = (kdt.common0.w - kdt.eye.z) / D.z;
  vec3 W = kdt.eye.xyz + D * t;
  W.z = kdt.common0.w;
  float px = t * kdt.eye.w / max(-D.z, 0.05);                    // метрів землі в пікселі екрана
  vec3 up = vec3(0.0, 0.0, 1.0);
#ifdef SHADE_ONLY
  // без буфера сцени: лише тінь на підкладці
  float dark = (1.0 - kdt_sunlit(W, up, kdt_openAt(W, vec3(0.0)))) * 0.46 * clamp(kdt.sunE.g * max(kdt.sunDir.z, 0.0) * 0.35, 0.0, 1.0);
  fragColor = vec4(kdt_skyAt(vec3(0.0, 0.0, 1.0)) * 0.12, dark * (1.0 - 0.3 * kdt_lampsAt(W, up).a));
#else
  vec3 c = texture(kdt_ground, vec2(vUv.x, 1.0 - vUv.y)).rgb;
  float open = kdt_openAt(W, vec3(0.0));
  float sun = kdt_sunlit(W, up, open);
  float near = clamp(1.25 - px * 1.1, 0.0, 1.0), mid = clamp(1.3 - px * 0.16, 0.0, 1.0);

  float hi = max(c.r, max(c.g, c.b)), lo = min(c.r, min(c.g, c.b)), chroma = hi - lo;
  float water = smoothstep(0.035, 0.10, c.b - c.r);
  float green = smoothstep(0.012, 0.075, c.g - max(c.r * 0.94, c.b)) * (1.0 - water);
  float hard = (1.0 - smoothstep(0.02, 0.055, chroma)) * (1.0 - water) * (1.0 - green);
  float road = hard * (1.0 - smoothstep(0.37, 0.47, hi));         // асфальт: темний і без кольору
  float soil = max(1.0 - water - green - hard, 0.0);

  vec3 a = kdt_linear(c);
  vec3 N = up;
  float big = kdt_fbm(W.xy * 0.021), fine = kdt_noise(W.xy * 3.1), grit = kdt_hash(floor(W.xy * 22.0));
  // трава й ґрунт: плями вологи, витоптані місця, стебла
  if (green + soil > 0.01) {
    float blot = kdt_fbm(W.xy * 0.16), tuft = kdt_noise(W.xy * vec2(5.2, 4.3)) * 0.6 + kdt_noise(W.xy * 12.0) * 0.4;
    vec3 lawn = mix(vec3(0.052, 0.082, 0.022), vec3(0.115, 0.125, 0.045), smoothstep(0.35, 0.7, blot * 0.6 + big * 0.4));
    lawn = mix(lawn, vec3(0.20, 0.165, 0.11), smoothstep(0.64, 0.80, blot) * 0.65);
    lawn *= mix(1.0, 0.55 + 0.9 * tuft, near * 0.8);
    // двори без зелені на знімку — здебільшого старий асфальт і утрамбований ґрунт
    vec3 dirt = mix(vec3(0.130, 0.128, 0.118), vec3(0.200, 0.182, 0.148), smoothstep(0.42, 0.68, blot * 0.6 + big * 0.4)) * mix(1.0, 0.90 + 0.12 * fine + 0.10 * grit, near);
    float sand = smoothstep(0.60, 0.74, hi) * soil;
    dirt = mix(dirt, a * (0.85 + 0.3 * blot), sand);
    vec3 veg = mix(dirt, lawn, smoothstep(0.25, 0.75, green * 1.25 + (blot - 0.5) * 0.9 + 0.12 * soil) * (1.0 - sand));
    a = mix(a, mix(a, veg, mix(0.66, 0.92, mid)), green + soil);
    // далекі гаї й парки: крони деревами вже не малюються — їх замінює фактура
    float grove = green * smoothstep(0.16, 0.06, kdt_lum(kdt_linear(c))) * smoothstep(1.0, 3.2, px);
    float crown = kdt_noise(W.xy * 0.115) * 0.65 + kdt_noise(W.xy * 0.29) * 0.35;
    a = mix(a, vec3(0.040, 0.060, 0.020) * (0.45 + 1.3 * crown), grove * 0.85);
  }
  // асфальт: латки, накатані смуги, тріщини; тротуар — плитка
  if (hard > 0.01) {
    float worn = kdt_fbm(W.xy * 0.35), patch_ = kdt_noise(W.xy * 0.045);
    vec3 tar = a * (0.80 + 0.42 * worn) * (0.86 + 0.3 * smoothstep(0.42, 0.6, patch_)) * mix(1.0, 0.86 + 0.28 * grit, near * 0.7);
    vec2 cell = W.xy * mat2(0.94, 0.342, -0.342, 0.94) / 0.6, k = abs(fract(cell) - 0.5);
    float joint = smoothstep(0.44, 0.49, max(k.x, k.y)) * clamp(1.3 - px * 5.0, 0.0, 1.0);
    vec3 slab = a * (0.86 + 0.28 * worn) * mix(1.0, 0.9 + 0.2 * kdt_hash(floor(cell)), near) * (1.0 - 0.35 * joint);
    a = mix(a, mix(slab, tar, road), hard);
  }
  vec3 col = a * kdt_light(N, sun, open);
  // асфальт під низьким сонцем блищить
  vec3 H = normalize(kdt.sunDir.xyz - D);
  float F = 0.04 + 0.96 * pow(1.0 - max(-D.z, 0.0), 5.0);
  col += (kdt.sunE.rgb * sun * pow(max(H.z, 0.0), 26.0) * 0.45 * F + kdt_skyAt(normalize(vec3(D.xy, 0.12 - D.z))) * F * 0.12 * open) * hard;

  if (water > 0.01) {
    float rough;
    vec3 n = waveNormal(W.xy, px, rough);
    float nv = max(dot(n, -D), 0.02), f = 0.02 + 0.98 * pow(1.0 - nv, 5.0) / (1.0 + 7.0 * rough);
    vec3 R = reflect(D, n); R.z = abs(R.z) + rough * 0.25; R = normalize(R);
    vec3 deep = mix(vec3(0.016, 0.034, 0.031), vec3(0.024, 0.039, 0.031), smoothstep(0.2, 0.8, kdt_fbm(W.xy * 0.0045))) * (kdt.skyUp.rgb + kdt.sunE.rgb * max(kdt.sunDir.z, 0.0) * mix(0.5, 1.0, sun)) * 0.42;
    vec3 h = normalize(kdt.sunDir.xyz - D);
    float al = rough * rough + 0.0012, nh = max(dot(n, h), 0.0), q = nh * nh * (al - 1.0) + 1.0;
    vec3 glint = kdt.sunE.rgb * sun * min(al / (KDT_PI * q * q), 60.0) * 0.25 * (0.02 + 0.98 * pow(1.0 - max(dot(h, -D), 0.0), 5.0)) * step(0.0, kdt.sunDir.z);
    col = mix(col, deep + mix(clouds(kdt_skyAt(R), R), kdt.skyUp.rgb * 0.12, 0.35 * (1.0 - open)) * f + glint, water);
  }
  // ніч: плями світла під ліхтарями; далі, де окремих ліхтарів уже не видно, — рівне світіння вулиць
  if (KDT_NIGHT > 0.0) {
    vec4 l = kdt_lampsAt(W, up);
    vec3 street = vec3(1.0, 0.66, 0.36) * KDT_NIGHT * (road * 0.16 + hard * 0.05) * (0.6 + 0.8 * kdt_noise(W.xy * 0.06));
    col += a * (l.rgb * l.a + street * (1.0 - l.a)) * (1.0 - water * 0.7);
  }
  fragColor = kdt_out(kdt_haze(col, W));
#endif
}
`;

/** Земля й небо: один трикутник на весь екран на найдальшій глибині — рахуються лише пікселі без будинків. */
export class BackdropLayer extends Base {
  static layerName = 'BackdropLayer';
  static defaultProps = { scene: null as Scene | null, realistic: true, pickable: false, castShadow: false };
  initializeState() {
    const model = (shadeOnly: boolean) => new Model(this.context.device, { ...super.getShaders({ vs: VS, fs: FS, modules: [project32, picking, kdtModule, backdropModule], defines: shadeOnly ? { SHADE_ONLY: 1 } : {} }),
      id: `${this.props.id}-${shadeOnly ? 'shade' : 'full'}`, geometry: new Geometry({ topology: 'triangle-list', attributes: { positions: { size: 2, value: new Float32Array([-1, -1, 3, -1, -1, 3]) } } }) } as any);
    this.setState({ models: [model(false), model(true)] });
  }
  getModels() { return this.state?.models ?? []; }
  draw({ shaderModuleProps }: any) {
        const full = shaderModuleProps.kdt?.u.view[0] === 2;
    const m = this.state.models[full ? 0 : 1];
    const ground = (this.props as any).scene.ground();
    if (!full) delete ground.kdt_ground;
    m.shaderInputs.setProps({ backdrop: ground });
    this.context.device.withParametersWebGL({ depthMask: false, depthTest: true, depthFunc: 515, ...(full ? { blend: false } : { blend: true, blendFunc: [770, 771, 1, 771] }) }, () => m.draw(this.context.renderPass));
  }
}
