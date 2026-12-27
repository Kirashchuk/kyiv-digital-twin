// Спільний модуль шейдерів сцени `kdt`: світло сонця й неба, тіні, затінення між будинками, серпанок, обробка кадру.
// Його підключають усі шари моделі міста (будинки, дерева, авто, ліхтарі, земля), тож вони освітлені однаково.
// Координати W — метри від центру Києва (схід, північ, угору).

/** Для чого зараз малюється шар. */
export const MODE = {
  flat: 0,        // аналітичний вигляд: рівне світло, колір будинку означає дані
  direct: 1,      // одразу на екран: світло й обробка кадру в шейдері (слабкі пристрої, рельєф)
  scene: 2,       // у буфер із повним діапазоном яскравості; обробка — після складання кадру (scene.ts)
  sun: 3,         // карта тіней
  height: 4,      // карта висот згори
  highlight: 5,   // лише підсвічений об'єкт поверх готової сцени
} as const;

const BLOCK = /* glsl */ `\
layout(std140) uniform kdtUniforms {
  mat4 sun0;
  mat4 sun1;
  vec4 origin;
  vec4 common0;
  vec4 eye;
  vec4 sunDir;
  vec4 sunE;
  vec4 skyUp;
  vec4 skySun;
  vec4 skyAway;
  vec4 region0;
  vec4 region1;
  vec4 view;
  vec4 jitter;
  vec4 lamp;
} kdt;
#define KDT_MODE int(kdt.view.x + 0.5)
#define KDT_NIGHT kdt.view.y
`;

const VS = /* glsl */ `\
${BLOCK}
vec3 kdt_world(vec3 common_) { return (common_ - kdt.common0.xyz) * kdt.origin.w + kdt.origin.xyz; }
/** Положення вершини: камера, сонце (карта тіней) або вид згори (карта висот). */
vec4 kdt_clip(vec4 pos, vec3 W) {
  int m = KDT_MODE;
  if (m == ${MODE.sun}) { vec4 p = kdt.sun0 * vec4(W, 1.0); return vec4(p.xyz * 2.0 - 1.0, 1.0); }
  if (m == ${MODE.height}) return vec4((W.xy - kdt.region0.xy) * kdt.region0.z * 2.0, 1.0 - W.z / 200.0, 1.0);
  if (m == ${MODE.highlight}) pos.z -= 2e-5 * pos.w;
  pos.xy += kdt.jitter.xy * pos.w;
  return pos;
}
`;

export const COMMON_FS = /* glsl */ `\
const float KDT_PI = 3.14159265;
float kdt_hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float kdt_noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(kdt_hash(i), kdt_hash(i + vec2(1.0, 0.0)), f.x), mix(kdt_hash(i + vec2(0.0, 1.0)), kdt_hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float kdt_fbm(vec2 p) { return kdt_noise(p) * 0.5 + kdt_noise(p * 2.03 + 17.3) * 0.27 + kdt_noise(p * 4.1 + 5.1) * 0.15 + kdt_noise(p * 8.3) * 0.08; }
float kdt_lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 kdt_linear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
/** Плівкова крива (ACES, наближення С. Гілла) і перехід до sRGB: яскраве не вибілюється, темне не провалюється. */
vec3 kdt_tonemap(vec3 c) {
  c = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * c;
  c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081);
  c = clamp(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
`;

const FS = /* glsl */ `\
${BLOCK}
uniform highp sampler2DShadow kdt_sunMap0;
uniform highp sampler2DShadow kdt_sunMap1;
uniform highp sampler2D kdt_open0;
uniform highp sampler2D kdt_open1;
uniform highp sampler2D kdt_skyMap;
uniform highp sampler2D kdt_lampMap;
${COMMON_FS}
/** Шум кадру: інший у кожному повторі нерухомого кадру, тож у складеному зображенні зникає. */
float kdt_dither() { return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + kdt.view.z * 0.61803399); }

float kdt_pcf(highp sampler2DShadow m, vec3 p, float px) {
  float a = kdt_dither() * 6.2831853;
  mat2 r = mat2(cos(a), sin(a), -sin(a), cos(a)) * px;
  return (texture(m, vec3(p.xy + r * vec2(0.35, 0.1), p.z)) + texture(m, vec3(p.xy + r * vec2(-0.5, 0.75), p.z))
        + texture(m, vec3(p.xy + r * vec2(-0.6, -0.65), p.z)) + texture(m, vec3(p.xy + r * vec2(0.85, -0.75), p.z))) * 0.25;
}
/** Частка прямого сонця в точці W поверхні з нормаллю N: 1 — на сонці, 0 — у тіні. */
float kdt_sunlit(vec3 W, vec3 N, float open) {
  if (kdt.sunDir.w < 0.5) return 1.0;
  float slope = 1.0 + 2.0 * (1.0 - clamp(dot(N, kdt.sunDir.xyz), 0.0, 1.0));
  vec3 p = (kdt.sun0 * vec4(W + N * kdt.sunE.w * slope, 1.0)).xyz;
  vec3 e = abs(p - 0.5);                                             // за межами глибини карта не знає, що затіняє
  if (max(max(e.x, e.y), e.z) < 0.495) return kdt_pcf(kdt_sunMap0, p, 1.1 / float(textureSize(kdt_sunMap0, 0).x));
  p = (kdt.sun1 * vec4(W + N * kdt.region1.w * slope, 1.0)).xyz;
  e = abs(p - 0.5);
  float far = mix(0.35, 0.95, open);                                 // поза картою тіней — середнє для кварталу
  if (max(max(e.x, e.y), e.z) > 0.499) return far;
  return mix(kdt_pcf(kdt_sunMap1, p, 0.9 / float(textureSize(kdt_sunMap1, 0).x)), far, smoothstep(0.44, 0.5, max(max(e.x, e.y), e.z)));
}
float kdt_level(vec4 s, float z) {
  return z < 6.0 ? mix(s.r, s.g, max(z, 0.0) / 6.0) : z < 18.0 ? mix(s.g, s.b, (z - 6.0) / 12.0) : mix(s.b, 1.0, clamp((z - 18.0) / 32.0, 0.0, 1.0));
}
vec4 kdt_openMap(vec2 xy) {
  vec2 a = (xy - kdt.region0.xy) * kdt.region0.z + 0.5, b = (xy - kdt.region1.xy) * kdt.region1.z + 0.5;
  float ea = max(abs(a.x - 0.5), abs(a.y - 0.5)), eb = max(abs(b.x - 0.5), abs(b.y - 0.5));
  vec4 s = eb < 0.5 ? mix(texture(kdt_open1, b), vec4(0.8, 0.9, 1.0, 1.0), smoothstep(0.42, 0.5, eb)) : vec4(0.8, 0.9, 1.0, 1.0);
  return ea < 0.5 ? mix(texture(kdt_open0, a), s, smoothstep(0.44, 0.5, ea)) : s;
}
/** Яку частку неба видно з точки (0…1): темніші двори, вузькі вулиці й низ стін. */
float kdt_openAt(vec3 W, vec3 N) {
  if (kdt.region0.w <= 0.0) return mix(0.62, 1.0, smoothstep(0.0, 9.0, W.z));
  return kdt_level(kdt_openMap(W.xy + N.xy * (kdt.region0.w + 0.6)), W.z);
}
float kdt_openRoof(vec3 W) { return kdt.region0.w <= 0.0 ? 1.0 : kdt_openMap(W.xy).a; }

vec3 kdt_skyAt(vec3 d) {
  float el = asin(clamp(d.z, 0.0, 1.0)) / 1.5707963;
  vec2 h = d.xy / max(length(d.xy), 1e-4);
  return texture(kdt_skyMap, vec2(acos(clamp(dot(h, vec2(kdt.skySun.w, kdt.skyAway.w)), -1.0, 1.0)) / KDT_PI, sqrt(el))).rgb;
}
/** Світло, що падає на поверхню (поділене на π): сонце, небо, відбите від землі й сусідніх стін. */
vec3 kdt_light(vec3 N, float sun, float open) {
  vec3 L = kdt.sunDir.xyz, S = kdt.sunE.rgb;
  float az = dot(N.xy, vec2(kdt.skySun.w, kdt.skyAway.w));
  vec3 side = mix(kdt.skyAway.rgb, kdt.skySun.rgb, clamp(az * 0.5 + 0.5, 0.0, 1.0));
  vec3 sky = mix(side, kdt.skyUp.rgb, clamp(N.z, 0.0, 1.0)) * clamp(1.0 + N.z, 0.0, 1.0);
  float ground = max(L.z, 0.0);
  vec3 street = vec3(0.17, 0.165, 0.15) * (S * ground * (0.15 + 0.75 * open * open) + kdt.skyUp.rgb * open);
  vec3 walls = vec3(0.30, 0.28, 0.25) * (S * 0.28 * open + kdt.skyUp.rgb * 0.5);
  return (S * max(dot(N, L), 0.0) * sun + sky * open + street * (0.5 - 0.5 * N.z) + walls * (1.0 - open) * 0.55) / KDT_PI;
}
/** Світло вуличних ліхтарів уночі (поділене на π); a — наскільки точка в межах карти ліхтарів. */
vec4 kdt_lampsAt(vec3 W, vec3 N) {
  vec2 a = (W.xy + N.xy * 3.5 - kdt.lamp.xy) * kdt.lamp.z + 0.5;
  float e = max(abs(a.x - 0.5), abs(a.y - 0.5));
  if (kdt.lamp.w <= 0.0 || e > 0.5) return vec4(0.0);
  float up = N.z > 0.3 ? smoothstep(12.0, 7.0, W.z) : 0.62 * exp(-max(W.z - 4.0, 0.0) * 0.22);
  return vec4(texture(kdt_lampMap, a).rgb * up * kdt.lamp.w, 1.0 - smoothstep(0.42, 0.5, e));
}
vec3 kdt_lamps(vec3 W, vec3 N) { vec4 l = kdt_lampsAt(W, N); return l.rgb * l.a; }
/** Повітря між камерою і точкою: далекі квартали світлішають і синішають. */
vec3 kdt_haze(vec3 c, vec3 W) {
  vec3 v = W - kdt.eye.xyz;
  float d = length(v);
  vec3 T = exp(-d * kdt.view.w * vec3(0.78, 1.0, 1.36));
  return mix(kdt_skyAt(normalize(vec3(v.xy, d * 0.035))) * 0.92, c, T);
}
/** Готовий колір пікселя: у буфер сцени або одразу на екран. */
vec4 kdt_out(vec3 c) {
  c *= kdt.skyUp.w;
  return vec4(KDT_MODE == ${MODE.scene} ? min(c, vec3(400.0)) : kdt_tonemap(c), 1.0);
}
`;

const TYPES: Record<string, string> = { sun0: 'mat4x4<f32>', sun1: 'mat4x4<f32>' };
for (const k of ['origin', 'common0', 'eye', 'sunDir', 'sunE', 'skyUp', 'skySun', 'skyAway', 'region0', 'region1', 'view', 'jitter', 'lamp']) TYPES[k] = 'vec4<f32>';

/** Модуль для getShaders шарів; значення готує scene.ts (`{ u }` — уже зібраний набір). */
export const kdtModule: any = {
  name: 'kdt', vs: VS, fs: FS, uniformTypes: TYPES,
  getUniforms: (p: any) => p?.u ?? {},
};
