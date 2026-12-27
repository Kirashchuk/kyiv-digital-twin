// Авто й ліхтарі: прості моделі для масштабу й життя на вулицях. Це декорація, а не дані: де стоїть кожне авто, ніхто
// не вимірював (розставлення — decor.ts).
import { Layer, picking, project32 } from '@deck.gl/core';
import { Geometry, Model } from '@luma.gl/engine';
import { kdtModule, MODE } from './glsl';
import { touchOn, touchScene } from './scene';

const VS = /* glsl */ `#version 300 es
#define SHADER_NAME kdt-decor-vs
in vec4 vertices;      // xyz — метри, w — матеріал
in vec3 normals;
in vec3 instancePositions;
in vec3 instancePositions64Low;
in vec4 instanceShapes; // кут, довжина, ширина, висота (множники)
in vec4 instanceColors;
out vec3 vWorld;
out vec3 vN;
out vec3 vLocal;
flat out vec4 vPaint;  // колір, матеріал
void main() {
  float c = cos(instanceShapes.x), s = sin(instanceShapes.x);
  mat2 turn = mat2(c, s, -s, c);
  vec3 base = project_position(instancePositions, instancePositions64Low), foot = kdt_world(base);
  vec3 p = vertices.xyz * instanceShapes.yzw, d = vec3(turn * p.xy, p.z);
  vWorld = foot + d; vLocal = p;
  vN = vec3(turn * normals.xy, normals.z);
  vPaint = vec4(pow(instanceColors.rgb, vec3(2.2)), vertices.w);
  picking_setPickingColor(vec3(0.0));
  gl_Position = kdt_clip(project_common_position_to_clipspace(vec4(base + d / kdt.origin.w, 1.0)), vWorld);
}
`;
const FS = /* glsl */ `#version 300 es
#define SHADER_NAME kdt-decor-fs
precision highp float;
in vec3 vWorld;
in vec3 vN;
in vec3 vLocal;
flat in vec4 vPaint;
out vec4 fragColor;
void main() {
  int mode = KDT_MODE, m = int(vPaint.w + 0.5);
  if (mode == ${MODE.sun} || mode == ${MODE.height} || picking.isActive > 0.5) { fragColor = vec4(1.0); return; }
  vec3 N = normalize(vN), V = normalize(kdt.eye.xyz - vWorld), L = kdt.sunDir.xyz;
  // 0 фарба, 1 скло, 2 гума й днище, 3 фара, 4 ліхтар авто, 5 стовп, 6 світильник
  vec3 a = m == 0 ? vPaint.rgb : m == 1 ? vec3(0.012) : m == 2 ? vec3(0.018) : m == 3 ? vec3(0.6) : m == 4 ? vec3(0.28, 0.01, 0.008) : m == 5 ? vec3(0.085, 0.09, 0.09) : vec3(0.55);
  float shiny = m < 2 ? 1.0 : 0.15;
  float open = kdt_openAt(vWorld, vec3(0.0)), sun = kdt_sunlit(vWorld + vec3(0.0, 0.0, 0.25), N, open);
  vec3 c = a * (kdt_light(N, sun, open * (0.55 + 0.45 * clamp(vLocal.z, 0.0, 1.0))) + kdt_lamps(vWorld, N));
  float F = 0.045 + 0.955 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  vec3 R = reflect(-V, N), h = normalize(L + V);
  c += shiny * F * open * kdt_skyAt(vec3(R.xy, max(R.z, 0.05))) * smoothstep(-0.2, 0.1, R.z);
  c += shiny * kdt.sunE.rgb * sun * step(0.0, dot(N, L)) * (pow(max(dot(N, h), 0.0), 260.0) * 1.6 + pow(max(dot(N, h), 0.0), 30.0) * 0.03);
  if (KDT_NIGHT > 0.0) c += (m == 3 ? vec3(1.0, 0.92, 0.78) * 1.6 : m == 4 ? vec3(1.0, 0.05, 0.03) * 0.55 : m == 6 ? vPaint.rgb * 2.6 : vec3(0.0)) * KDT_NIGHT;
  fragColor = kdt_out(kdt_haze(c, vWorld));
}
`;

type P3 = [number, number, number];
class Mesh {
  v: number[] = []; n: number[] = [];
  /** Чотирикутник; нормаль — за обходом проти годинникової стрілки. */
  quad(a: P3, b: P3, c: P3, d: P3, m: number) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1;
    for (const p of [a, b, c, a, c, d]) { this.v.push(...p, m); this.n.push(n[0] / l, n[1] / l, n[2] / l); }
  }
  /** Зрізана призма: низ x0…x1 × ±y на висоті z0, верх X0…X1 × ±Y на z1; матеріали: боки, перед і зад, верх. */
  hull(x0: number, x1: number, y: number, z0: number, X0: number, X1: number, Y: number, z1: number, side: number, ends: number, top: number) {
    this.quad([x0, -y, z0], [x1, -y, z0], [X1, -Y, z1], [X0, -Y, z1], side);
    this.quad([x1, y, z0], [x0, y, z0], [X0, Y, z1], [X1, Y, z1], side);
    this.quad([x1, -y, z0], [x1, y, z0], [X1, Y, z1], [X1, -Y, z1], ends);
    this.quad([x0, y, z0], [x0, -y, z0], [X0, -Y, z1], [X0, Y, z1], ends);
    this.quad([X0, -Y, z1], [X1, -Y, z1], [X1, Y, z1], [X0, Y, z1], top);
  }
  geometry() { return new Geometry({ topology: 'triangle-list', attributes: { vertices: { size: 4, value: new Float32Array(this.v) }, normals: { size: 3, value: new Float32Array(this.n) } } }); }
}
/** Легковик 4,5 × 1,8 × 1,45 м носом уздовж осі x. */
function car() {
  const g = new Mesh();
  g.hull(-2.05, 2.05, 0.80, 0.16, -2.2, 2.2, 0.88, 0.34, 2, 2, 2);               // днище
  g.hull(-2.2, 2.2, 0.88, 0.34, -2.24, 2.24, 0.90, 0.58, 0, 0, 0);               // борти
  g.hull(-2.24, 2.24, 0.90, 0.58, -2.10, 2.00, 0.84, 0.84, 0, 0, 0);
  g.hull(-1.98, 0.98, 0.80, 0.84, -1.30, 0.20, 0.63, 1.34, 1, 1, 0);             // скло
  g.hull(-1.30, 0.20, 0.63, 1.34, -1.12, 0.00, 0.54, 1.42, 0, 0, 0);             // дах
  for (const x of [-1.36, 1.38]) for (const s of [-1, 1]) {                      // колеса
    const y = s * 0.91, P = (i: number): P3 => [x + Math.cos((i * Math.PI) / 4 + 0.39) * 0.33 * s, y, 0.33 + Math.sin((i * Math.PI) / 4 + 0.39) * 0.33];
    g.quad(P(3), P(2), P(1), P(0), 2); g.quad(P(7), P(4), P(3), P(0), 2); g.quad(P(7), P(6), P(5), P(4), 2);
  }
  for (const s of [-1, 1]) {
    const y = s * 0.62;
    g.quad([2.26, y - 0.2, 0.56], [2.26, y + 0.2, 0.56], [2.19, y + 0.2, 0.69], [2.19, y - 0.2, 0.69], 3);
    g.quad([-2.26, y + 0.2, 0.60], [-2.26, y - 0.2, 0.60], [-2.19, y - 0.2, 0.76], [-2.19, y + 0.2, 0.76], 4);
  }
  return g.geometry();
}
/** Ліхтар 9 м із виносом над дорогою (вісь x). */
function lamp() {
  const g = new Mesh();
  g.hull(-0.09, 0.09, 0.09, 0, -0.05, 0.05, 0.05, 8.8, 5, 5, 5);
  g.hull(-0.05, 1.7, 0.035, 8.72, -0.05, 1.7, 0.035, 8.8, 5, 5, 5);
  g.hull(1.3, 2.0, 0.13, 8.66, 1.3, 2.0, 0.10, 8.82, 5, 5, 5);
  g.quad([1.3, 0.13, 8.65], [2.0, 0.13, 8.65], [2.0, -0.13, 8.65], [1.3, -0.13, 8.65], 6);
  return g.geometry();
}

const Base: new (...props: any[]) => any = Layer as any;
export class DecorLayer extends Base {
  static layerName = 'DecorLayer';
  static defaultProps = {
    kind: 'car', pickable: false, getPolygonOffset: null,
    getPosition: { type: 'accessor', value: (d: any) => d.p },
    getShape: { type: 'accessor', value: (d: any) => d.s },
    getColor: { type: 'accessor', value: (d: any) => d.c },
  };
  initializeState() {
    this.getAttributeManager().addInstanced({
      instancePositions: { size: 3, type: 'float64', fp64: this.use64bitPositions(), accessor: 'getPosition' },
      instanceShapes: { size: 4, accessor: 'getShape' },
      instanceColors: { size: 4, type: 'unorm8', accessor: 'getColor', defaultValue: [128, 128, 128, 255] },
    });
    const shaders = super.getShaders({ vs: VS, fs: FS, modules: [project32, picking, kdtModule] });
    this.setState({ model: new Model(this.context.device, { ...shaders, id: this.props.id, bufferLayout: this.getAttributeManager().getBufferLayouts(), geometry: (this.props as any).kind === 'car' ? car() : lamp(), isInstanced: true } as any) });
  }
  updateState(params: any) { super.updateState(params); touchOn(params.changeFlags); }
  finalizeState(context: any) { super.finalizeState(context); touchScene(); }
  draw() { this.state.model.draw(this.context.renderPass); }
}
