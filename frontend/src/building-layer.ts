// Шар будівель: SolidPolygonLayer deck.gl з власними шейдерами. Матеріали фасаду й даху рахуються в шейдері за типом
// забудови — без текстур і додаткових запитів: вікна втоплені в стіну (видно укіс, підвіконня і тінь від перемички),
// скло відбиває небо й сусідні будинки, за ним — темна кімната, штори або ввечері світло; лоджії мають глибину; стіни —
// цегла, панелі зі швами або потиньковані, з патьоками й брудом біля землі; дахи — бітум, фальцована бляха чи черепиця.
// Освітлення спільне для всієї сцени (render/glsl.ts). На віддалі візерунок плавно переходить у середній колір, без муару.
// Аналітичний вигляд — рівне світло: там колір будинку означає дані.
import { color, picking, project32 } from '@deck.gl/core';
import { SolidPolygonLayer } from '@deck.gl/layers';
import { kdtModule, MODE } from './render/glsl';
import { touchOn, touchScene } from './render/scene';

const uniformBlock = /* glsl */ `\
layout(std140) uniform buildingUniforms {
  vec4 haze;
  float lift;
} building;
`;
const buildingUniforms: any = { name: 'building', vs: uniformBlock, fs: uniformBlock, uniformTypes: { haze: 'vec4<f32>', lift: 'f32' } };

const VS = (side: boolean) => /* glsl */ `#version 300 es
#define SHADER_NAME kdt-building-${side ? 'wall' : 'roof'}-vs
${side ? '#define SIDE' : ''}
#ifdef SIDE
in vec2 positions;
in vec3 nextVertexPositions;
in vec3 nextVertexPositions64Low;
in float instanceVertexValid;
#endif
in vec3 vertexPositions;
in vec3 vertexPositions64Low;
in float elevations;
in vec4 fillColors;
in float rowIndexes;
in vec4 roofColors;
in vec4 buildingStyles;
in vec4 roofNormals; // дах: xyz — нормаль (0…1 ↔ −1…1), w·255 — вид: 1 схил, 2 фронтон чи стінка надбудови, 3 пласка деталь; 0 — слід будівлі
out vec4 vWall;      // стіна: x — відстань уздовж стіни, м; y — висота точки, м; z — довжина стіни, м; w — висота будівлі, м
                     // дах: xy — місцеві метри (схід, північ); zw — напрямок схилу
flat out vec4 vStyle;  // x — тип фасаду; y — «зерно» будівлі 0…1; z — 1 стіна, 0 дах, 2 фронтон, 3 деталь даху; w — частка першого поверху під вітринами
flat out vec3 vBase;   // власний колір поверхні
flat out vec3 vNormal;
out vec3 vWorld;

// Код вітрин будівлі (tools/build_shopfronts.py): біти 7–6 — частка, 5 і 4 — ще й сусідня стіна праворуч чи ліворуч,
// 3–0 — румб стіни до вулиці. Стіни, що дивляться у двір, вітрин не мають.
float shops(vec2 n) {
  int code = int(buildingStyles.z * 255.0 + 0.5);
  if (code < 64) return 0.0;
  float a = float(code & 15) * 0.392699;
  vec2 f = vec2(cos(a), sin(a));
  bool on = dot(n, f) > 0.8 || ((code & 32) != 0 && dot(n, vec2(f.y, -f.x)) > 0.8) || ((code & 16) != 0 && dot(n, vec2(-f.y, f.x)) > 0.8);
  int level = code >> 6;
  return !on ? 0.0 : level == 1 ? 0.15 : level == 2 ? 0.4 : 0.85;
}

void main() {
  float top = elevations * solidPolygon.elevationScale;
  float style = floor(buildingStyles.x * 255.0 + 0.5);
#ifdef SIDE
  if (instanceVertexValid < 0.5 || KDT_MODE == ${MODE.height}) { gl_Position = vec4(0.0); return; }
#if RING_WINDING_ORDER_CW == 1
  vec3 a = vertexPositions, a64 = vertexPositions64Low, b = nextVertexPositions, b64 = nextVertexPositions64Low;
#else
  vec3 a = nextVertexPositions, a64 = nextVertexPositions64Low, b = vertexPositions, b64 = vertexPositions64Low;
#endif
  vec3 P = mix(a, b, positions.x), P64 = mix(a64, b64, positions.x);
  P.z += top * positions.y;
  vec2 d = (b.xy - a.xy) + (b64.xy - a64.xy);
  vec3 N = normalize(vec3(-d.y, d.x, 0.0) * project.commonUnitsPerWorldUnit);
  float len = length(d * vec2(111320.0 * cos(radians(P.y)), 110540.0));
  vWall = vec4(positions.x * len, positions.y * top, len, top);
  vStyle = vec4(style, buildingStyles.y, 1.0, shops(N.xy));
  vBase = fillColors.rgb;
#else
  vec3 P = vertexPositions, P64 = vertexPositions64Low;
  P.z += top;
  float kind = floor(roofNormals.w * 255.0 + 0.5);
  vec3 raw = roofNormals.xyz * 2.0 - 1.0;
  vec3 N = kind > 0.5 ? normalize(raw) : vec3(0.0, 0.0, 1.0);
  bool gable = kind > 1.5 && kind < 2.5;
  vWall = vec4(((P.xy - vec2(30.5, 50.45)) + P64.xy) * vec2(70900.0, 110540.0), 0.0, 0.0);
  if (kind > 0.5 && kind < 1.5 && length(raw.xy) > 0.05) vWall.zw = normalize(raw.xy);
  vStyle = vec4(style, buildingStyles.y, gable ? 2.0 : kind > 2.5 ? 3.0 : 0.0, 0.0);
  vBase = gable ? fillColors.rgb : roofColors.rgb;
#endif
  vec4 common_;
  vec4 pos = project_position_to_clipspace(P, P64, vec3(0.0), common_);
  vWorld = kdt_world(common_.xyz);
  vNormal = N;
  picking_setPickingColor(picking_getPickingColorFromIndex(rowIndexes));
#ifdef SIDE
  // задні стіни не видно — відеокарті їх не показуємо
  // (перевірка — за однією й тією самою точкою для всіх чотирьох кутів: інакше стіна «в ребро» рвалася б на клин)
  int m = KDT_MODE;
  if ((m == ${MODE.scene} || m == ${MODE.direct}) && dot(N, kdt.eye.xyz - kdt_world(project_position(a, a64))) < 0.0) { gl_Position = vec4(0.0); return; }
#endif
  gl_Position = kdt_clip(pos, vWorld);
}
`;

const FS = /* glsl */ `#version 300 es
#define SHADER_NAME kdt-building-fs
precision highp float;
in vec4 vWall;
flat in vec4 vStyle;
flat in vec3 vBase;
flat in vec3 vNormal;
in vec3 vWorld;
out vec4 fragColor;

/** Поверхня до освітлення. */
struct Surf {
  vec3 albedo;    // власний колір (лінійний)
  vec3 N;
  float glass;    // частка скла
  vec3 behind;    // колір за склом
  float gloss;    // блиск металу
  float occ;      // затінення дрібним рельєфом
  float sun;      // чи доходить сонце в глибину вікна
  vec3 emit;      // власне світло
};

float box(vec2 p, vec2 a, vec2 b, vec2 d) { vec2 s = smoothstep(a - d, a + d, p) * (1.0 - smoothstep(b - d, b + d, p)); return s.x * s.y; }
float inside(vec2 p, vec2 a, vec2 b) { vec2 s = step(a, p) * step(p, b); return s.x * s.y; }
const vec3 WARM = vec3(1.0, 0.60, 0.27), SOFT = vec3(1.0, 0.76, 0.48), COOL = vec3(0.72, 0.86, 1.0);

// ------------------------------------------------------------------ дахи
void roof(inout Surf s, float px) {
  vec2 p = vWall.xy;
  float seed = vStyle.y, big = kdt_noise(p * 0.11 + seed * 50.0), mid = kdt_noise(p * 0.53 + seed * 9.0);
  float near = clamp(1.35 - px * 1.2, 0.0, 1.0), fine = clamp(1.2 - px * 5.0, 0.0, 1.0);
  bool red = vBase.r - vBase.b > 0.14;
  if (dot(vWall.zw, vWall.zw) > 0.5) {
    float along = dot(p, vec2(-vWall.w, vWall.z)), down = dot(p, vWall.zw);
    if (red) {                                                  // черепиця: ряди й хвиля
      float r = fract(down / 0.34), c = fract(along / 0.24 + 0.5 * step(0.5, fract(down / 0.68)));
      s.albedo *= 1.0 - (0.42 * smoothstep(0.75, 1.0, r) + 0.18 * abs(c - 0.5) * 2.0) * fine;
      s.albedo *= mix(1.0, 0.80 + 0.4 * kdt_hash(floor(vec2(along / 0.24, down / 0.34))), fine * 0.7);
    } else {                                                    // бляха: фальці, що ловлять світло
      float k = (fract(along / 0.62) - 0.5) * 0.62;
      float seam = (1.0 - smoothstep(0.012, 0.03 + px, abs(k))) * clamp(1.3 - px * 3.0, 0.0, 1.0);
      s.N = normalize(s.N + vec3(-vWall.w, vWall.z, 0.0) * sign(k) * seam * 0.55);
      s.albedo *= 1.0 - 0.25 * seam;
      s.gloss = 0.55;
    }
    s.albedo *= 0.84 + 0.26 * mix(big, kdt_noise(vec2(along * 0.8, down * 0.12) + seed * 5.0), 0.6);
    float rust = kdt_noise(vec2(along * 1.9, down * 0.22) + seed * 23.0) * 0.6 + big * 0.4;             // іржа й бруд — смугами вздовж схилу
    s.albedo = mix(s.albedo, s.albedo * vec3(0.70, 0.56, 0.45), smoothstep(0.60, 0.86, rust) * (red ? 0.25 : 0.5) * near);
    return;
  }
  if (vStyle.z > 2.5) { s.albedo = mix(s.albedo, vec3(0.42, 0.42, 0.41), 0.35) * (0.9 + 0.2 * mid); return; }
  // пласка покрівля: смуги бітумного килима, латки, сліди калюж
  float turn = floor(seed * 7.0) * 0.45;
  vec2 q = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * p;
  float strip = floor(q.x), lap = abs(fract(q.x) - 0.5);
  s.albedo *= mix(1.0, 0.90 + 0.2 * kdt_hash(vec2(strip, floor(q.y / 9.0) + seed * 31.0)), near);
  s.albedo *= 1.0 - 0.28 * smoothstep(0.455, 0.49, lap) * fine;
  float pool = smoothstep(0.56, 0.70, big * 0.6 + mid * 0.4);
  s.albedo *= 0.88 + 0.26 * mid;
  s.albedo = mix(s.albedo, s.albedo * vec3(0.58, 0.56, 0.54), pool * 0.55);
  s.albedo *= mix(1.0, 0.86 + 0.28 * kdt_hash(floor(p * 9.0)), fine * 0.8);
}

// ------------------------------------------------------------------ стіна без вікон
vec3 wallMaterial(vec3 a, float style, float seed, float u, float v, float H, float px, inout float occ) {
  float fine = clamp(1.25 - px * 9.0, 0.0, 1.0), near = clamp(1.3 - px * 1.6, 0.0, 1.0);
  bool redBrick = vBase.r - vBase.b > 0.20 && dot(vBase, vec3(0.333)) < 0.60;
  bool brick = redBrick || (style == 10.0 && seed > 0.45) || (style == 1.0 && seed > 0.6) || (style == 6.0 && seed > 0.5);
  float cloud = kdt_fbm(vec2(u * 0.13 + seed * 91.0, v * 0.10)), streak = kdt_noise(vec2(u * 1.7 + seed * 37.0, v * 0.10));
  a *= 0.86 + 0.28 * cloud;
  a *= mix(1.0, 0.88 + 0.2 * streak, near);                                 // патьоки
  if (brick) {
    float row = floor(v / 0.077), c = u / 0.26 + 0.5 * mod(row, 2.0);
    vec2 f = vec2(fract(c), fract(v / 0.077));
    float joint = max(smoothstep(0.93, 0.98, f.x), smoothstep(0.80, 0.92, f.y));
    float tone = kdt_hash(vec2(floor(c), row) + seed * 17.0);
    a *= mix(1.0, 0.80 + 0.40 * tone, fine);
    a = mix(a, mix(a, vec3(0.42, 0.40, 0.37), 0.6), joint * fine);
    a *= mix(1.0, 0.92 + 0.16 * kdt_noise(vec2(u * 2.2, v * 3.4)), near);
  } else {
    a *= mix(1.0, 0.94 + 0.12 * kdt_noise(vec2(u, v) * 6.0), clamp(1.2 - px * 4.0, 0.0, 1.0));
  }
  // бруд і бризки біля землі, потемнілий верх
  float splash = 1.0 - smoothstep(0.0, 1.7 + cloud * 1.4, v), rim = 1.0 - smoothstep(0.0, 1.8, H - v);
  a *= 1.0 - 0.30 * splash;
  a *= 1.0 - 0.22 * rim * smoothstep(0.3, 0.8, streak);
  return a;
}

// ------------------------------------------------------------------ фасад
void facade(inout Surf s, vec3 V, vec3 L, vec2 dd) {
  float style = floor(vStyle.x + 0.5), seed = floor(vStyle.y * 255.0 + 0.5) / 255.0;
  float u = vWall.x, v = vWall.y, len = vWall.z, H = vWall.w, px = max(dd.x, dd.y), du = dd.x, dv = dd.y;
  vec3 wall = wallMaterial(s.albedo, style, seed, u, v, H, px, s.occ);
  s.albedo = wall;
  if (style < 0.5) return;

  // Тип фасаду: висота поверху, крок вікон, вікно (ширина, висота, підвіконня), глибина в стіні, частка світла вночі
  float floorH = 3.0, period = 3.1, winW = 1.45, winH = 1.45, sill = 0.85, litShare = 0.40, deep = 0.16;
  float section = 0.0;     // вікон у секції під'їзду (0 — без сходових кліток)
  float balcony = 0.0;     // частка колон з балконами в секції
  if (style == 2.0)       { period = 4.0; winW = 1.3;  winH = 1.35; sill = 0.9;  litShare = 0.5; }
  else if (style == 3.0)  { floorH = 3.9; period = 2.9; winW = 1.15; winH = 2.2; sill = 0.9; deep = 0.30; }
  else if (style == 4.0)  { floorH = 3.6; period = 1.8; winW = 1.66; winH = 2.9; sill = 0.35; litShare = 0.24; deep = 0.05; }
  else if (style == 5.0)  { floorH = 4.5; period = 6.0; winW = 5.4;  winH = 3.2; sill = 0.4;  litShare = 0.3; deep = 0.12; }
  else if (style == 6.0)  { floorH = 6.0; period = 6.0; winW = 4.8;  winH = 1.2; sill = 4.1;  litShare = 0.2; }
  else if (style == 7.0)  { floorH = 3.4; period = 3.3; winW = 2.1;  winH = 1.9; sill = 0.9; litShare = 0.25; deep = 0.2; }
  else if (style == 8.0)  { floorH = 7.0; period = 5.0; winW = 1.0;  winH = 3.4; sill = 2.0;  litShare = 0.4; deep = 0.4; }
  else if (style == 9.0)  { floorH = 2.8; period = 3.15; winW = 1.5; winH = 1.45; sill = 0.8; section = 8.0; balcony = 1.0; }
  else if (style == 10.0) { floorH = 2.75; period = 2.9; winW = 1.45; winH = 1.4; sill = 0.8; section = 7.0; balcony = 1.0; }
  else if (style == 11.0) { floorH = 3.4; period = 3.1; winW = 1.35; winH = 1.95; sill = 0.8;  section = 9.0; balcony = 0.35; deep = 0.24; }
  else if (style == 12.0) { floorH = 3.0; period = 3.0; winW = 2.1;  winH = 2.1; sill = 0.42; section = 6.0; balcony = 1.0; deep = 0.12; }
  else if (style == 13.0) { floorH = 2.85; period = 3.1; winW = 1.6; winH = 1.5; sill = 0.8; section = 5.0; balcony = 1.0; }

  float nCols = floor(len / period), nRows = max(floor((H - 0.4) / floorH), 1.0);
  if (nCols < 1.0 || H < 2.2) return;
  float crown = style == 3.0 || style == 11.0 ? 0.9 : 0.45;
  float fH = style == 6.0 ? floorH : (H - crown) / nRows;       // поверхи рівномірно до карниза
  if (style == 6.0) { nRows = floor((H + 0.5) / floorH); if (nRows < 1.0) return; }
  float margin = (len - nCols * period) * 0.5, uc = (u - margin) / period, col = floor(uc), fu = (uc - col - 0.5) * period;
  float detail = clamp((min(period / du, fH / dv) - 2.4) / 3.0, 0.0, 1.0);
  float fine = clamp(0.32 / px - 1.0, 0.0, 1.0);                // рами, шви, поручні — лише зблизька

  float cover = (winW / period) * (winH / fH) * (section > 0.0 ? 1.25 : 1.0);
  if (style == 6.0) cover /= nRows;
  // здалеку: середній фасад — частка темного скла в стіні
  vec3 avgAlbedo = wall * (style == 4.0 ? 0.85 : 0.92);
  vec3 avgEmit = vec3(0.0);
  if (KDT_NIGHT > 0.0 && detail < 1.0) {                          // далекі вікна вночі — окремі вогники, а не рівне світіння стіни
    float k = exp2(max(ceil(log2(max(du * 2.2 / period, dv * 2.2 / fH))), 0.0)), h = kdt_hash(floor(vec2(u / period, v / fH) / k) + seed * 61.0);
    avgEmit = mix(WARM, SOFT, fract(h * 9.0)) * litShare * KDT_NIGHT * 0.20 * h * h * h * h * 5.0;
  }
  if (detail < 0.01) { s.albedo = avgAlbedo; s.glass = cover * 0.95; s.behind = vec3(0.085); s.emit = avgEmit * cover; return; }

  float inSec = section > 0.0 ? mod(col, section) : -1.0;
  float stair = section > 0.0 && nCols >= section * 0.7 && inSec == floor(section * 0.5) ? 1.0 : 0.0;
  float balc = section > 0.0 && stair < 0.5 && (inSec == 1.0 || inSec == section - 2.0 || (style == 12.0 && inSec == section - 1.0)) ? 1.0 : 0.0;
  if (balc > 0.5 && balcony < 0.9 && kdt_hash(vec2(col, seed * 57.0)) > balcony) balc = 0.0;

  float vs = v - stair * fH * 0.5;                               // сходова клітка — вікна зі зсувом на пів поверху
  float row = floor(vs / fH), fv = vs - row * fH;
  float valid = step(0.0, uc) * step(uc, nCols) * step(row, nRows - 1.0 - stair) * step(0.0, row);
  if (style == 6.0) valid *= step(nRows - 1.0, row);             // цех: стрічкове вікно лише вгорі
  float r = kdt_hash(vec2(col + seed * 97.0, row + seed * 31.0)), r2 = kdt_hash(vec2(row * 1.7 + seed * 13.0, col * 2.3 + 0.5)), r3 = fract(r * 37.7 + r2 * 11.3);

  // --- прямокутник прорізу в цій клітинці
  vec2 a = vec2(-winW * 0.5, sill), b = vec2(winW * 0.5, min(sill + winH, fH - 0.25));
  if (stair > 0.5) { a = vec2(-0.6, sill + 0.1); b.x = 0.6; }
  float shop = 0.0, sign_ = 0.0, door = 0.0, loggia = 0.0, glazed = 0.0;
  float bay = floor(col / 3.0);
  if (v < fH) {
    // перший поверх: вітрини на стінах до вулиці — лише де в будинку справді є заклади
    if (vStyle.w > 0.05 && style != 5.0 && style != 6.0 && uc >= 0.0 && uc < nCols) {
      float bays = ceil(nCols / 3.0);
      shop = max(step(kdt_hash(vec2(bay * 1.9 + seed * 23.0, seed * 5.0 + 0.7)), vStyle.w), 1.0 - step(0.5, abs(bay - floor(kdt_hash(vec2(seed * 71.0, 4.0)) * bays))));
    }
    if (shop > 0.5) { a = vec2(-period * 0.44, 0.35); b = vec2(period * 0.44, min(fH - 0.7, 2.9)); deep = 0.18; }
    else if (stair > 0.5) { a = vec2(-0.7, 0.05); b = vec2(0.7, 2.25); fv = v; valid = step(0.0, uc) * step(uc, nCols); door = 1.0; deep = 0.5; }
  } else if (balc > 0.5 && valid > 0.5) {
    loggia = 1.0;
    glazed = step(kdt_hash(vec2(col * 3.1 + seed * 7.0, row * 5.3)), style == 12.0 ? 0.85 : 0.62);
    a = vec2(-period * 0.46, 1.05); b = vec2(period * 0.46, fH - 0.18);
    deep = glazed > 0.5 ? 0.04 : 1.15;
  }

  vec2 p = vec2(fu, fv), d = vec2(du, dv) * 0.75;
  float hole = box(p, a, b, d) * valid;
  // паралакс: точка на склі, втопленому на deep
  vec2 slide = clamp(V.xy / max(V.z, 0.12), -4.0, 4.0) * deep;
  vec2 q = p - slide;
  float pane = inside(q, a, b);                                   // 1 — видно скло, 0 — укіс прорізу
  vec2 sq = q + clamp(L.xy / max(L.z, 0.05), -20.0, 20.0) * deep;
  float sunIn = L.z > 0.0 ? box(sq, a, b, d + 0.02) : 0.0;        // сонце в глибині прорізу

  // --- скло й кімната за ним
  vec2 w = (q - a) / (b - a);
  float curtain = step(r3, 0.42) * smoothstep(0.30, 0.27, abs(w.x - step(0.5, r2)) * (0.6 + r));   // штора збоку
  float tulle = step(0.42, r3) * step(r3, 0.66), blind = step(0.86, r3);
  vec3 room = vec3(0.058, 0.056, 0.054) * (0.5 + 1.2 * r2);
  room = mix(room, vec3(0.16, 0.15, 0.135) * (0.75 + 0.25 * sin(w.x * 55.0)), tulle * 0.75);
  room = mix(room, mix(vec3(0.24, 0.20, 0.16), vec3(0.20, 0.22, 0.24), r2) * (0.75 + 0.25 * sin(w.x * 90.0)), curtain * 0.9);
  room = mix(room, vec3(0.26, 0.255, 0.24) * (0.8 + 0.2 * step(0.5, fract(q.y / 0.09))), blind * step(0.35 * r2, w.y));
  float on = step(r, stair > 0.5 ? 0.8 : litShare) * KDT_NIGHT;
  vec3 lamp = r2 > 0.86 ? COOL * 0.8 : mix(WARM, SOFT, r2 * 1.1);
  float shine = (0.30 + 0.85 * r3 * r3) * (0.55 + 0.6 * w.y) * (1.0 - 0.45 * curtain) * (1.0 - 0.25 * tulle);
  vec3 emit = lamp * on * shine * 0.62;

  // рама й стулки
  float m1 = style == 4.0 ? 9.0 : abs(q.x - mix(a.x, b.x, r2 > 0.5 ? 0.36 : 0.64)), edge = min(min(q.x - a.x, b.x - q.x), min(q.y - a.y, b.y - q.y));
  float frame = max(1.0 - smoothstep(0.055, 0.055 + px, edge), 1.0 - smoothstep(0.03, 0.03 + px, m1));
  if (style == 3.0 || style == 11.0) frame = max(frame, 1.0 - smoothstep(0.025, 0.025 + px, abs(q.y - mix(a.y, b.y, 0.7))));
  vec3 frameCol = style == 4.0 ? vec3(0.10, 0.11, 0.12) : r3 < 0.72 ? vec3(0.66, 0.66, 0.64) : vec3(0.26, 0.17, 0.10);

  if (shop > 0.5) {
    float k = kdt_hash(vec2(bay + seed * 41.0, 2.0)), goods = kdt_noise(vec2(q.x * 3.0 + col * 7.0, q.y * 2.2)) * smoothstep(1.7, 0.4, q.y);
    vec3 light = mix(SOFT, vec3(0.92, 0.96, 1.0), step(0.55, k));
    room = mix(vec3(0.06), vec3(0.20, 0.17, 0.14), goods);
    emit = light * (0.35 + 0.65 * w.y) * mix(0.55, 1.0, goods) * (0.35 + 0.35 * KDT_NIGHT * step(0.2, k)) * (0.5 + 0.5 * r);
    frame = max(1.0 - smoothstep(0.05, 0.05 + px, edge), (1.0 - smoothstep(0.035, 0.035 + px, abs(q.x))) * step(abs(mod(col, 3.0) - 1.0), 0.5));
    frameCol = k < 0.5 ? vec3(0.07) : vec3(0.33, 0.33, 0.32);
    float top0 = b.y + 0.08, top1 = min(b.y + 0.58, fH - 0.05), ends = abs((uc - bay * 3.0 - 1.5) * period);
    sign_ = smoothstep(top0 - dv, top0 + dv, v) * (1.0 - smoothstep(top1 - dv, top1 + dv, v)) * (1.0 - smoothstep(period * 1.5 - 0.3 - du, period * 1.5 - 0.3 + du, ends));
  }
  if (door > 0.5) { room = vec3(0.10, 0.075, 0.055) * (0.8 + 0.3 * r); emit = vec3(0.0); frame = max(frame, 1.0 - smoothstep(0.02, 0.02 + px, abs(q.x))); frameCol = vec3(0.12, 0.10, 0.09); }
  float open_ = loggia * (1.0 - glazed);
  if (open_ > 0.5) {                                              // відкрита лоджія: задня стінка з вікном і дверима
    float back = inside(q, vec2(-period * 0.30, 0.9), vec2(period * 0.12, fH - 0.6)) + inside(q, vec2(period * 0.14, 0.15), vec2(period * 0.34, fH - 0.6));
    room = mix(wall * 0.85, vec3(0.035), back); emit *= back; frame = 0.0;
  } else if (loggia > 0.5) {
    float third = (b.x - a.x) / 6.0;
    frame = max(1.0 - smoothstep(0.04, 0.04 + px, edge), 1.0 - smoothstep(0.03, 0.03 + px, third - abs(mod(q.x - a.x, third * 2.0) - third)));
    if (style == 12.0) frameCol = vec3(0.16);
  }

  // --- складання: стіна → укіс → скло
  Surf t = s;
  float reveal = hole * (1.0 - pane), glassy = hole * pane;
  t.occ = s.occ;
  t.albedo = mix(wall, frameCol, glassy * frame * fine);
  float isGlass = glassy * (1.0 - frame * fine) * (1.0 - open_) * (1.0 - door * 0.85);
  t.glass = isGlass; t.behind = room; t.emit = emit * isGlass;
  if (open_ > 0.5) { t.albedo = mix(t.albedo, room, glassy); t.emit = emit * glassy * 0.8; }
  float deepOcc = open_ > 0.5 ? 0.42 : 0.72;
  t.occ *= mix(1.0, deepOcc, hole * (1.0 - isGlass));
  t.sun *= mix(1.0, sunIn, hole);
  // тінь і підтікання під підвіконням, світле підвіконня
  float under = (1.0 - hole) * valid * step(abs(p.x), b.x + 0.08) * (1.0 - loggia) * (1.0 - shop) * (1.0 - door);
  float lip = under * smoothstep(a.y - 0.09 - dv, a.y - 0.09 + dv, p.y) * step(p.y, a.y);
  t.albedo = mix(t.albedo, vec3(0.42, 0.42, 0.41), lip * fine * 0.8);
  t.albedo *= 1.0 - 0.20 * under * smoothstep(a.y - 1.1, a.y - 0.1, p.y) * step(p.y, a.y - 0.09) * (0.4 + 0.6 * kdt_noise(vec2(u * 6.0, seed * 9.0)));

  // парапет балкона: у кожного своя обшивка; тінь від плити верхнього поверху
  if (loggia > 0.5) {
    float par = (1.0 - smoothstep(period * 0.46 - du, period * 0.46 + du, abs(p.x))) * step(p.y, a.y);
    float k = kdt_hash(vec2(row + seed * 3.0, col * 7.7));
    vec3 clad = k < 0.42 ? vec3(0.50, 0.49, 0.46) : k < 0.62 ? vec3(0.36, 0.30, 0.22) : k < 0.78 ? vec3(0.25, 0.31, 0.35) : k < 0.9 ? vec3(0.27, 0.21, 0.16) : vec3(0.32, 0.36, 0.30);
    vec3 pan = style == 12.0 ? wall * 0.9 : mix(wall * 0.88, clad * (0.8 + 0.3 * r2), glazed * 0.8);
    pan *= 1.0 - 0.22 * smoothstep(0.42, 0.5, abs(fract(p.x / 0.2) - 0.5)) * fine * glazed;
    t.albedo = mix(t.albedo, pan, par);
    t.occ *= 1.0 - 0.45 * par * (1.0 - smoothstep(0.0, 0.16, p.y));
  }
  if (door > 0.5) {                                               // козирок над під'їздом
    float hood = box(vec2(p.x, v), vec2(-1.35, 2.42), vec2(1.35, 2.62), d);
    t.albedo = mix(t.albedo, vec3(0.38, 0.375, 0.36), hood);
    t.occ *= 1.0 - 0.45 * box(vec2(p.x, v), vec2(-1.3, 1.95), vec2(1.3, 2.42), d + 0.08) * (1.0 - hole);
    t.emit += SOFT * 0.30 * KDT_NIGHT * box(vec2(p.x, v), vec2(-1.1, 1.7), vec2(1.1, 2.42), vec2(0.35));
  }
  if (sign_ > 0.0) {
    float k = kdt_hash(vec2(bay + seed * 41.0, 2.0));
    vec3 c = k < 0.24 ? vec3(0.035, 0.040, 0.048) : k < 0.40 ? vec3(0.26, 0.045, 0.035) : k < 0.54 ? vec3(0.030, 0.13, 0.075) : k < 0.76 ? vec3(0.52, 0.50, 0.45) : k < 0.9 ? vec3(0.035, 0.09, 0.24) : vec3(0.42, 0.25, 0.06);
    float text = step(0.42, kdt_noise(vec2(u * 5.5, bay * 7.0))) * box(vec2(fract(0.5), v), vec2(0.0, b.y + 0.21), vec2(1.0, b.y + 0.45), vec2(0.02 + dv)) * step(abs((uc - bay * 3.0 - 1.5) * period), 1.7);
    vec3 ink = kdt_lum(c) > 0.2 ? vec3(0.05) : vec3(0.72);
    t.albedo = mix(t.albedo, mix(c, ink, text * fine), sign_);
    t.emit = mix(t.emit, mix(c, ink, text * fine) * 0.55 * KDT_NIGHT, sign_);
    t.glass *= 1.0 - sign_;
  }

  // --- шви панелей, пояси, руст, карниз
  float flat_ = (1.0 - hole) * (1.0 - loggia);
  if (style == 9.0 || style == 13.0 || (style == 10.0 && seed <= 0.45)) {
    float joint = max((1.0 - smoothstep(0.02, 0.05 + dv, fv)) * step(1.0, row), 1.0 - smoothstep(0.02, 0.05 + du, period * 0.5 - abs(fu)));
    t.albedo *= 1.0 - 0.34 * joint * flat_ * (0.35 + 0.65 * fine);
    t.albedo *= 1.0 + 0.10 * (kdt_hash(vec2(col * 1.3 + seed, row * 2.1)) - 0.5) * flat_;    // панелі трохи різні за тоном
  } else if (style == 3.0 || style == 11.0) {
    float belt = (1.0 - smoothstep(0.16, 0.16 + dv, abs(fv - 0.05))) * step(1.0, row) * step(row, 1.5) * (1.0 - stair);
    t.albedo = mix(t.albedo, wall * 1.12, belt * flat_);
    float trim = box(p, a - 0.17, b + vec2(0.17, 0.24), d) * (1.0 - hole) * valid * (1.0 - shop) * (1.0 - loggia);
    t.albedo = mix(t.albedo, mix(wall, vec3(0.62, 0.60, 0.55), 0.45), trim * 0.85);
    t.occ *= 1.0 - 0.35 * (1.0 - smoothstep(0.0, 0.10 + dv, abs(p.y - b.y - 0.30))) * step(abs(p.x), b.x + 0.2) * valid * fine;
    if (v < fH && shop < 0.5) t.occ *= 1.0 - 0.38 * (1.0 - smoothstep(0.018, 0.03 + dv, abs(fract(v / 0.5) - 0.5) * 0.5)) * (1.0 - hole) * fine;   // руст
  } else if (style == 12.0 || style == 4.0) {
    float k = max(1.0 - smoothstep(0.008, 0.012 + dv, abs(fract(fv / (fH * 0.25)) - 0.5) * fH * 0.25), 1.0 - smoothstep(0.008, 0.012 + du, abs(fract(fu / 0.9) - 0.5) * 0.9));
    t.albedo *= 1.0 - 0.30 * k * flat_ * fine;
  }
  if (style != 6.0 && v < 0.6 && shop < 0.5 && door < 0.5) t.albedo = mix(t.albedo, vec3(0.17, 0.165, 0.155), 0.7);    // цоколь
  float top = H - v;
  if (style == 3.0 || style == 11.0) {                            // карниз виступає: світла смуга й тінь під нею
    float shelf = 1.0 - smoothstep(0.5 - dv, 0.5 + dv, top);
    t.albedo = mix(t.albedo, wall * 1.1, shelf);
    t.occ *= 1.0 - 0.55 * (1.0 - shelf) * (1.0 - smoothstep(0.5, 1.15, top));
    t.sun *= 1.0 - 0.8 * (1.0 - shelf) * (1.0 - smoothstep(0.75, 0.95, top)) * step(0.35, L.y);
  } else if (style != 6.0 && style != 2.0) {
    t.albedo = mix(t.albedo, vec3(0.36, 0.36, 0.355), (1.0 - smoothstep(0.10, 0.10 + dv, top)) * 0.8);                 // бляшаний відлив парапету
  }

  s.albedo = mix(avgAlbedo, t.albedo, detail);
  s.glass = mix(cover * 0.95, t.glass, detail);
  s.behind = mix(vec3(0.085), t.behind, detail);
  s.emit = mix(avgEmit * cover, t.emit, detail);
  s.occ = mix(1.0, t.occ, detail);
  s.sun = mix(1.0, t.sun, detail);
  // шибки в рамах стоять не ідеально рівно — у кожній свій клаптик неба
  s.N = normalize(s.N + (vec3(-s.N.y, s.N.x, 0.0) * (r - 0.5) + vec3(0.0, 0.0, r2 - 0.5)) * 0.045 * s.glass * detail);
}

void main() {
  int mode = KDT_MODE;
  if (mode == ${MODE.sun} || mode == ${MODE.height}) { fragColor = vec4(1.0); return; }
  if (picking.isActive > 0.5) { fragColor = picking_filterPickingColor(vec4(1.0)); return; }
  if (mode == ${MODE.highlight}) {
    if (picking_vRGBcolor_Avalid.a < 0.5) discard;
    fragColor = vec4(picking.highlightColor.rgb, picking.highlightColor.a * 0.62); return;
  }
  vec2 dd = max(fwidth(vWall.xy), vec2(1e-4));
  bool side = vStyle.z > 0.5 && vStyle.z < 1.5, gable = vStyle.z > 1.5 && vStyle.z < 2.5;
  vec3 N = normalize(vNormal), V = normalize(kdt.eye.xyz - vWorld), L = kdt.sunDir.xyz;
  vec3 T = side ? vec3(N.y, -N.x, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 base = kdt_linear(vBase);
  base = mix(vec3(kdt_lum(base)), base, 0.72);                    // фарба на сонці вицвітає: палітра яскравіша за справжні стіни
  Surf s = Surf(base * (side || gable ? 0.80 : 0.86), N, 0.0, vec3(0.03), 0.0, 1.0, 1.0, vec3(0.0));
  if (side) facade(s, vec3(dot(V, T), V.z, dot(V, N)), vec3(dot(L, T), L.z, dot(L, N)), dd);
  else if (gable) {                                              // фронтони й надбудови на даху: тиньк із патьоками
    float along = dot(vWorld.xy, vec2(-N.y, N.x));
    s.albedo *= (0.62 + 0.26 * kdt_fbm(vec2(along * 0.35, vWorld.z * 0.3))) * (0.88 + 0.2 * kdt_noise(vec2(along * 3.1, vWorld.z * 0.25)));
  }
  else roof(s, max(dd.x, dd.y));

  if (mode == ${MODE.flat}) {
    // аналітика: колір означає дані, тож лише легкий об'єм і ледь видні вікна
    float k = 0.70 + 0.34 * max(dot(N, normalize(vec3(0.38, -0.50, 0.82))), 0.0);
    if (side) k *= mix(0.80, 1.0, smoothstep(0.0, 7.0, vWall.y));
    vec3 c = vBase * k * (1.0 - 0.22 * s.glass) * mix(1.0, s.occ, 0.25);
    float far = building.haze.a * (1.0 - exp(-max(length(kdt.eye.xyz - vWorld) * 0.001 - 1.2, 0.0) * 0.16));
    fragColor = picking_filterHighlightColor(vec4(mix(c, building.haze.rgb, far), 1.0));
    return;
  }

  float open = side || gable ? kdt_openAt(vWorld, N) : kdt_openRoof(vWorld);
  float facing = dot(vNormal, L);
  float sun = facing > 0.0 ? kdt_sunlit(vWorld, vNormal, open) * s.sun : 0.0;
  float occ = s.occ * (side ? mix(0.80, 1.0, smoothstep(0.0, 2.2, vWall.y)) : 1.0);
  vec3 light = kdt_light(s.N, sun, open * occ);
  vec3 c = s.albedo * (light + kdt_lamps(vWorld, N)) * mix(1.0, occ, 0.55);
  float nv = max(dot(s.N, V), 0.03);
  if (s.gloss > 0.0) {
    vec3 R = reflect(-V, s.N), h = normalize(L + V);
    c += s.albedo * s.gloss * (kdt_skyAt(vec3(R.xy, max(R.z, 0.02))) * 0.42 * open + kdt.sunE.rgb * sun * pow(max(dot(s.N, h), 0.0), 60.0) * 0.9);
  }
  if (s.glass > 0.003) {
    float F = 0.050 + 0.95 * pow(1.0 - nv, 4.4);
    F = F * 1.9 / (1.0 + 0.9 * F);                            // дві поверхні склопакета
    if (vStyle.x == 4.0) F = mix(F, 1.0, 0.16);                  // тоноване скло офісів
    vec3 R = reflect(-V, s.N);
    float block = (1.0 - open) * 0.75 + 0.04;                    // сусідні будинки закривають низ неба
    vec3 city = vec3(0.20, 0.19, 0.17) * kdt_light(vec3(-N.xy, 0.0), 0.35 * open, open);
    vec3 street = vec3(0.13, 0.13, 0.12) * kdt_light(vec3(0.0, 0.0, 1.0), 0.6 * open, open);
    vec3 refl = mix(mix(street, city, smoothstep(-0.55, 0.0, R.z)), kdt_skyAt(vec3(R.xy, max(R.z, 0.0))), smoothstep(block - 0.10, block + 0.10, R.z));
    refl += kdt.sunE.rgb * step(0.5, sun) * smoothstep(0.9975, 0.9996, dot(R, L)) * 14.0;
    vec3 inner = s.behind * (light * 0.75 + kdt.skyUp.rgb * 0.02);
    c = mix(c, inner * (1.0 - F) + refl * F, s.glass);
  }
  c += s.emit * building.lift;
  fragColor = kdt_out(kdt_haze(c, vWorld));
  if (mode == ${MODE.direct}) {
    float far = building.haze.a * (1.0 - exp(-max(length(kdt.eye.xyz - vWorld) * 0.001 - 1.2, 0.0) * 0.16));
    fragColor = picking_filterHighlightColor(vec4(mix(fragColor.rgb, building.haze.rgb, far), 1.0));
  }
}
`;

const Base: new (...props: any[]) => any = SolidPolygonLayer as any;
const LayerProto = Object.getPrototypeOf(SolidPolygonLayer.prototype);

export class BuildingLayer extends Base {
  static layerName = 'BuildingLayer';
  static defaultProps = {
    ...(SolidPolygonLayer as any).defaultProps,
    getPolygonOffset: null,
    outline: { type: 'object', value: null },                  // скільки вершин і індексів у слідів будівель (далі — дахи)
    roofShadows: true,                                         // схили й надбудови дахів теж відкидають тінь
    haze: { type: 'array', value: [0.86, 0.9, 0.94, 0.6] },   // колір серпанку біля обрію (0…1) і його сила: аналітика й малювання без буфера
    getRoofColor: { type: 'accessor', value: [96, 98, 102, 255] },
    getBuildingStyle: { type: 'accessor', value: [0, 0, 0, 0] },
    getRoofNormal: { type: 'accessor', value: [0, 0, 0, 0] },
  };
  /** Чи є в цьому шарі підсвічений будинок. */
  kdtHot = false;

  getShaders(type: string) {
    const { defines, modules } = super.getShaders(type);
    const polygon = modules.find((m: any) => m.name === 'solidPolygon');
    return LayerProto.getShaders.call(this, { vs: VS(type !== 'top'), fs: FS, defines, modules: [project32, color, picking, polygon, kdtModule, buildingUniforms] });
  }

  initializeState() {
    super.initializeState();
    this.getAttributeManager().add({
      roofColors: { size: 4, type: 'unorm8', stepMode: 'dynamic', accessor: 'getRoofColor', defaultValue: [96, 98, 102, 255] },
      buildingStyles: { size: 4, type: 'unorm8', stepMode: 'dynamic', accessor: 'getBuildingStyle', defaultValue: [0, 0, 0, 0] },
      roofNormals: { size: 4, type: 'unorm8', stepMode: 'dynamic', accessor: 'getRoofNormal', defaultValue: [0, 0, 0, 0] },
    });
  }
  updateState(params: any) { super.updateState(params); touchOn(params.changeFlags); }
  finalizeState(context: any) { super.finalizeState(context); touchScene(); }
  _updateAutoHighlight(info: any) { this.kdtHot = !!info.picked; super._updateAutoHighlight(info); }

  draw(opts: any) {
    const { sideModel, topModel, polygonTesselator: pt } = this.state;
    const { outline, roofShadows, haze } = this.props as any;
    const mode = opts.shaderModuleProps?.kdt?.u.view[0];
    // Стіни — лише для вершин сліду. Вершини дахів ідуть у тих самих масивах після них і стін не мають, але
    // SolidPolygonLayer проганяв відеокартою і їх: у центрі це 5 вершин із 6.
    sideModel.setInstanceCount(outline ? outline.vertices : pt.instanceCount - 1);
    topModel.setVertexCount(mode === MODE.sun && !roofShadows && outline ? outline.indices : pt.vertexCount);
    const exposure = opts.shaderModuleProps?.kdt?.u.skyUp[3] ?? 1;
    for (const m of mode === MODE.height ? [topModel] : [sideModel, topModel]) {
      // світло вікон задано для «нічної» витримки; удень воно губиться в сонці саме
      m.shaderInputs.setProps({ building: { haze, lift: 4 / Math.max(exposure, 0.24) * Math.min(1, exposure / 0.8 + 0.12) },
        solidPolygon: { extruded: true, elevationScale: (this.props as any).elevationScale, isWireframe: false } });
      m.draw(this.context.renderPass);
    }
  }
}
