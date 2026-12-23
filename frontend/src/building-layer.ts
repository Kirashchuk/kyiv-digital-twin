// Шар будівель з реалістичними фасадами: SolidPolygonLayer deck.gl + власні шейдерні вставки.
// Стіни малює процедурний фасад за типом забудови: вікна з рамами, балкони й лоджії, сходові клітки зі зсувом на
// пів поверху, під'їзди, вітрини перших поверхів, карнизи, шви панелей, цоколь. Дахи — виміряний зі супутника колір
// (appearance.ts) з фактурою покрівлі; скатні дахи й надбудови мають власні нормалі (roofs-worker.ts).
// Усе рахується в шейдерах, без текстур і додаткових запитів; на віддалі візерунок плавно переходить
// у середній колір (без муару), а далекі квартали — у серпанок біля обрію.
import { SolidPolygonLayer } from '@deck.gl/layers';

const uniformBlock = /* glsl */ `\
layout(std140) uniform buildingUniforms {
  float realism;
  float night;
  float hazeR;
  float hazeG;
  float hazeB;
  float haze;
} building;
`;

const buildingUniforms = {
  name: 'building',
  vs: uniformBlock,
  fs: uniformBlock,
  uniformTypes: { realism: 'f32', night: 'f32', hazeR: 'f32', hazeG: 'f32', hazeB: 'f32', haze: 'f32' },
} as const;

const VS_DECL = /* glsl */ `\
in vec4 roofColors;
in vec4 buildingStyles;
in vec4 roofNormals; // дах: xyz — нормаль (0…1 ↔ −1…1), w·255 — вид: 1 схил, 2 фронтон чи стінка надбудови, 3 пласка деталь; 0 — слід будівлі
out vec4 vWall;   // стіна: x — відстань уздовж стіни, м; y — висота точки, м; z — довжина стіни, м; w — висота будівлі, м
                  // дах: xy — місцеві метри (схід, північ); zw — напрямок схилу
out vec4 vStyle;  // x — тип фасаду; y — «зерно» будівлі 0…1; z — 1 стіна, 0 дах, 2 фронтон; w — стіна: частка першого поверху під вітринами
out vec3 vBase;   // колір фасаду до освітлення
out float vDist;  // відстань до камери, км

// Код вітрин будівлі (tools/build_shopfronts.py): біти 7–6 — частка, 5 і 4 — ще й сусідня стіна праворуч чи ліворуч,
// 3–0 — румб стіни до вулиці. Стіни, що дивляться у двір, вітрин не мають.
float bld_shops(vec2 n) {
  int code = int(buildingStyles.z * 255.0 + 0.5);
  if (code < 64) return 0.0;
  float a = float(code & 15) * 0.392699;
  vec2 f = vec2(cos(a), sin(a));
  bool on = dot(n, f) > 0.8 || ((code & 32) != 0 && dot(n, vec2(f.y, -f.x)) > 0.8) || ((code & 16) != 0 && dot(n, vec2(-f.y, f.x)) > 0.8);
  int level = code >> 6;
  return !on ? 0.0 : level == 1 ? 0.15 : level == 2 ? 0.4 : 0.85;
}
`;

const VS_MAIN_END = /* glsl */ `\
  float bldTop = elevations * solidPolygon.elevationScale;
  vDist = length(project.cameraPosition - geometry.position.xyz) / project.commonUnitsPerMeter.z * 0.001;
#ifdef IS_SIDE_VERTEX
  vec2 bldD = (nextPos.xy - pos.xy) + (nextPos64Low.xy - pos64Low.xy);
  float bldLen = length(bldD * vec2(111320.0 * cos(radians(pos.y)), 110540.0));
  vWall = vec4(positions.x * bldLen, positions.y * bldTop, bldLen, bldTop);
  vStyle = vec4(buildingStyles.x * 255.0, buildingStyles.y, 1.0, bld_shops(geometry.normal.xy));
#else
  vWall = vec4(((vertexPositions.xy - vec2(30.5, 50.45)) + vertexPositions64Low.xy) * vec2(70900.0, 110540.0), 0.0, 0.0);
  float bldKind = floor(roofNormals.w * 255.0 + 0.5);
  vStyle = vec4(buildingStyles.x * 255.0, buildingStyles.y, bldKind > 1.5 && bldKind < 2.5 ? 2.0 : 0.0, 0.0);
  if (solidPolygon.extruded && (bldKind > 0.5 || building.realism > 0.5)) {
    // верх призми — горизонтальний; схили скатного даху, фронтони й надбудови — зі своєю нормаллю (roofs-worker.ts)
    vec3 bldRaw = roofNormals.xyz * 2.0 - 1.0;
    vec3 bldN = bldKind > 0.5 ? project_normal(bldRaw) : geometry.normal;
    bool bldWall = bldKind > 1.5 && bldKind < 2.5;
    vec3 bldC = (bldWall || building.realism < 0.5) ? fillColors.rgb : roofColors.rgb;
    if (bldKind > 2.5) bldC = min(bldC * 1.18 + 0.04, vec3(1.0)); // верх парапету й надбудов — світліша бляха
    if (bldKind > 0.5 && bldKind < 1.5 && length(bldRaw.xy) > 0.05) vWall.zw = normalize(bldRaw.xy);
    vColor.rgb = lighting_getLightColor(bldC, project.cameraPosition, geometry.position.xyz, bldN);
    // дах бачить усе небо (стіна — половину): додаткове розсіяне світло вдень
    if (building.realism > 0.5 && !bldWall) vColor.rgb += bldC * 0.16 * (1.0 - building.night);
  }
#endif
  vBase = fillColors.rgb;
`;

const FS_DECL = /* glsl */ `\
in vec4 vWall;
in vec4 vStyle;
in vec3 vBase;
in float vDist;

float bld_hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float bld_noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(bld_hash(i), bld_hash(i + vec2(1.0, 0.0)), f.x), mix(bld_hash(i + vec2(0.0, 1.0)), bld_hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// прямокутник |x| < hw, y0 < y < y1 зі згладженими краями
float bld_box(float x, float y, float hw, float y0, float y1, float dx, float dy) {
  return (1.0 - smoothstep(hw - dx, hw + dx, abs(x))) * smoothstep(y0 - dy, y0 + dy, y) * (1.0 - smoothstep(y1 - dy, y1 + dy, y));
}

/** Покрівля: плями бітуму й пилу на пласких дахах, фальці чи ряди черепиці на схилах. */
vec3 bld_roof(vec3 lit) {
  float px = max(fwidth(vWall.x), fwidth(vWall.y));
  float n = bld_noise(vWall.xy * 0.13 + vStyle.y * 50.0) * 0.6 + bld_noise(vWall.xy * 0.55) * 0.4;
  // плями ледь помітні: сильніші на середньому масштабі здавалися дірками, крізь які видно сусідні будинки
  vec3 c = lit * mix(1.0, 0.92 + 0.16 * n, clamp(1.6 - px * 0.5, 0.0, 1.0));
  if (dot(vWall.zw, vWall.zw) > 0.5) {
    float along = dot(vWall.xy, vec2(-vWall.w, vWall.z));
    float seam = abs(fract(along / 0.62) - 0.5) * 0.62;
    c *= 1.0 - 0.13 * (1.0 - smoothstep(0.03, 0.03 + max(px, 0.02), seam)) * clamp(1.4 - px * 4.5, 0.0, 1.0);
  }
  return c;
}

vec3 bld_facade(vec3 lit) {
  float style = floor(vStyle.x + 0.5);
  float u = vWall.x, v = vWall.y, len = vWall.z, H = vWall.w;
  float du = max(fwidth(u), 1e-4), dv = max(fwidth(v), 1e-4);
  float seed = floor(vStyle.y * 255.0 + 0.5) / 255.0;       // інтерполяція дає похибку в останніх бітах, а хеш перетворював її на кольорові цятки
  float ao = mix(0.66, 1.0, smoothstep(0.0, 5.0, v));      // затінення біля землі
  // патьоки й вицвілість: легка нерівномірність тону великої стіни
  float worn = 0.95 + 0.1 * bld_noise(vec2(u * 0.22 + seed * 91.0, v * 0.09));
  vec3 wall = lit * worn;
  float lumB = dot(vBase, vec3(0.299, 0.587, 0.114));
  float shade = clamp(dot(lit, vec3(0.299, 0.587, 0.114)) / max(lumB, 0.03), 0.0, 1.6);
  if (style < 0.5) return wall * ao;

  // Параметри типу фасаду: висота поверху, крок вікон, вікно (ширина, висота, підвіконня), частка освітлених уночі
  float floorH = 3.0, period = 3.1, winW = 1.45, winH = 1.45, sill = 0.85, litShare = 0.42;
  float section = 0.0;     // вікон у секції під'їзду (0 — без сходових кліток)
  float balcony = 0.0;     // частка колон з балконами в секції
  vec3 glass = vec3(0.17, 0.21, 0.25);
  if (style == 2.0)       { period = 4.0; winW = 1.3;  winH = 1.35; sill = 0.9;  litShare = 0.5; }
  else if (style == 3.0)  { floorH = 3.9; period = 2.9; winW = 1.2;  winH = 2.15; sill = 0.95; }
  else if (style == 4.0)  { floorH = 3.6; period = 1.8; winW = 1.6;  winH = 2.6; sill = 0.5;  litShare = 0.55; glass = vec3(0.19, 0.27, 0.32); }
  else if (style == 5.0)  { floorH = 4.5; period = 6.0; winW = 5.2;  winH = 3.0; sill = 0.4;  litShare = 0.7; glass = vec3(0.18, 0.24, 0.28); }
  else if (style == 6.0)  { floorH = 6.0; period = 6.0; winW = 4.6;  winH = 1.1; sill = 4.2;  litShare = 0.25; glass = vec3(0.30, 0.34, 0.36); }
  else if (style == 7.0)  { floorH = 3.4; period = 3.3; winW = 2.1;  winH = 1.85; sill = 0.9; litShare = 0.3; }
  else if (style == 8.0)  { floorH = 7.0; period = 5.0; winW = 1.0;  winH = 3.4; sill = 2.0;  litShare = 0.5; }
  else if (style == 9.0)  { floorH = 2.8; period = 3.15; winW = 1.5; winH = 1.45; sill = 0.8; section = 8.0; balcony = 1.0; }
  else if (style == 10.0) { floorH = 2.75; period = 2.9; winW = 1.45; winH = 1.4; sill = 0.8; section = 7.0; balcony = 1.0; }
  else if (style == 11.0) { floorH = 3.4; period = 3.1; winW = 1.4;  winH = 1.9; sill = 0.8;  section = 9.0; balcony = 0.35; }
  else if (style == 12.0) { floorH = 3.0; period = 3.0; winW = 2.1;  winH = 2.05; sill = 0.45; section = 6.0; balcony = 1.0; glass = vec3(0.16, 0.22, 0.27); }
  else if (style == 13.0) { floorH = 2.85; period = 3.1; winW = 1.6; winH = 1.5; sill = 0.8; section = 5.0; balcony = 1.0; }

  float nCols = floor(len / period);
  float nRows = max(floor((H - 0.4) / floorH), 1.0);
  if (nCols < 1.0 || H < 2.2) return wall * ao;
  float fH = style == 6.0 ? floorH : (H - (style == 3.0 || style == 11.0 ? 0.9 : 0.35)) / nRows;  // поверхи рівномірно до карниза
  if (style == 6.0) { nRows = floor((H + 0.5) / floorH); if (nRows < 1.0) return wall * ao; }
  float margin = (len - nCols * period) * 0.5;
  float uc = (u - margin) / period;
  float col = floor(uc);
  float fu = (uc - col - 0.5) * period;
  float detail = clamp((min(period / du, fH / dv) - 2.2) / 2.6, 0.0, 1.0);
  float fine = clamp((0.55 / max(du, dv) - 1.0), 0.0, 1.0);  // рами, шви, поручні — лише зблизька

  // На віддалі (вікно менше кількох пікселів) — середній колір фасаду з вікнами, без муару
  vec3 sky = vec3(0.52, 0.60, 0.68);
  float cover = (winW / period) * (winH / fH) * (section > 0.0 ? 1.12 : 1.0);
  if (style == 6.0) cover /= nRows;
  vec3 avgDay = mix(glass, sky, 0.14) * (0.5 + 0.5 * shade);
  vec3 avgWin = mix(avgDay, mix(avgDay * 0.2, vec3(1.0, 0.78, 0.48) * 0.8, litShare), building.night);
  vec3 average = mix(wall, avgWin, cover * 0.92);
  if (detail < 0.01) return average * ao;                    // вікон не видно: решту не рахуємо

  // роль колони в секції: під'їзд (сходова клітка) чи балкони
  float inSec = section > 0.0 ? mod(col, section) : -1.0;
  float stair = section > 0.0 && nCols >= section * 0.7 && inSec == floor(section * 0.5) ? 1.0 : 0.0;
  float balc = section > 0.0 && stair < 0.5 && (inSec == 1.0 || inSec == section - 2.0 || (style == 12.0 && inSec == section - 1.0)) ? 1.0 : 0.0;
  if (balc > 0.5 && balcony < 0.9 && bld_hash(vec2(col, seed * 57.0)) > balcony) balc = 0.0;

  float vs = v - stair * fH * 0.5;                          // сходова клітка — вікна зі зсувом на пів поверху
  float row = floor(vs / fH);
  float fv = vs - row * fH;
  float inside = step(0.0, uc) * step(uc, nCols) * step(row, nRows - 1.0 - stair) * step(0.0, row);
  if (style == 6.0) inside *= step(nRows - 1.0, row);       // цех: стрічкове вікно лише вгорі
  float w2 = stair > 0.5 ? 0.6 : winW * 0.5;
  float y1 = min(sill + winH, fH - 0.25);
  float mask = bld_box(fu, fv, w2, stair > 0.5 ? sill + 0.1 : sill, y1, du, dv) * inside;

  float r = bld_hash(vec2(col + seed * 97.0, row + seed * 31.0));
  float r2 = bld_hash(vec2(row * 1.7 + seed * 13.0, col * 2.3 + 0.5));

  // День: згори вікна відбивають землю й сусідні стіни, тож скло темне; частина вікон світліша — штори, жалюзі
  vec3 dayGlass = mix(glass, sky, 0.06 + 0.22 * r2 * r2) * (0.5 + 0.5 * shade);
  dayGlass = mix(dayGlass, vec3(0.62, 0.60, 0.55) * (0.4 + 0.5 * shade), step(0.78, r) * 0.55);
  vec3 lamp = mix(mix(vec3(1.0, 0.72, 0.40), vec3(1.0, 0.87, 0.62), r2), vec3(0.78, 0.86, 1.0), step(0.88, r2)) * (0.62 + 0.3 * r2);
  float lights = stair > 0.5 ? 0.75 : litShare;
  vec3 nightGlass = mix(dayGlass * 0.2, lamp, step(r, lights));
  vec3 win = mix(dayGlass, nightGlass, building.night);
  // тінь перемички вгорі вікна, рама й середня стулка
  win *= 1.0 - 0.45 * smoothstep(y1 - 0.32 - dv, y1 - 0.05, fv) * fine * (1.0 - building.night * 0.7);
  float frame = max(1.0 - smoothstep(0.05, 0.05 + du, abs(abs(fu) - w2 + 0.06)), 1.0 - smoothstep(0.03, 0.03 + du, abs(fu - w2 * 0.25)));
  win = mix(win, vec3(0.86, 0.86, 0.84) * shade * mix(1.0, 0.35, building.night), frame * fine * 0.8 * (style == 4.0 ? 0.35 : 1.0));

  vec3 c = mix(wall, win, mask);

  // Балкони: парапет до 1,05 м, над ним — засклення або темна ніша; тінь від плити верхнього балкона
  if (balc > 0.5 && inside > 0.5 && row > 0.5) {
    float hw = period * 0.47;
    float glazed = step(bld_hash(vec2(col * 3.1 + seed * 7.0, row * 5.3)), style == 12.0 ? 0.9 : 0.62);
    vec3 pan = wall * (0.86 + 0.2 * r2);
    if (style != 12.0) {                                     // саморобне засклення й обшивка: різні в кожного
      float k = bld_hash(vec2(row + seed * 3.0, col * 7.7));
      vec3 clad = k < 0.45 ? vec3(0.80, 0.79, 0.75) : k < 0.65 ? vec3(0.66, 0.60, 0.50) : k < 0.8 ? vec3(0.55, 0.62, 0.66) : k < 0.9 ? vec3(0.58, 0.50, 0.42) : vec3(0.62, 0.66, 0.58);
      pan = mix(pan, clad * shade, glazed * 0.75);
    }
    vec3 open = mix(wall * 0.42, win, mask * 0.8);
    vec3 up = mix(open, mix(dayGlass * 1.15, nightGlass, building.night), glazed);
    float post = 1.0 - smoothstep(0.035, 0.035 + du, abs(mod(fu + hw, hw * 0.66) - hw * 0.33));
    up = mix(up, vec3(0.82, 0.82, 0.8) * shade * mix(1.0, 0.3, building.night), post * glazed * fine * 0.8);
    up *= 1.0 - 0.4 * smoothstep(fH - 0.7, fH, fv);
    vec3 b = mix(pan, up, smoothstep(1.05 - dv, 1.05 + dv, fv));
    c = mix(c, b, 1.0 - smoothstep(hw - du, hw + du, abs(fu)));
  }

  // Перший поверх: вітрини на стінах, що виходять на вулицю, — лише де в будинку справді є заклади; решта — під'їзди
  if (v < fH) {
    float shop = 0.0, bay = floor(col / 3.0);
    if (vStyle.w > 0.05 && style != 5.0 && style != 6.0 && uc >= 0.0 && uc < nCols) {
      float bays = ceil(nCols / 3.0);
      shop = max(step(bld_hash(vec2(bay * 1.9 + seed * 23.0, seed * 5.0 + 0.7)), vStyle.w), 1.0 - step(0.5, abs(bay - floor(bld_hash(vec2(seed * 71.0, 4.0)) * bays))));
    }
    if (shop > 0.5) {
      float hTop = min(fH - 0.55, 3.0);                      // верх скла: під вивіскою, яка лишається в межах поверху
      float pane = bld_box(fu, v, period * 0.44, 0.4, hTop, du, dv);
      float k = bld_hash(vec2(bay + seed * 41.0, 2.0));
      vec3 inside1 = mix(vec3(1.0, 0.84, 0.60), vec3(0.95, 0.97, 1.0), step(0.6, k));
      vec3 day = mix(dayGlass * 1.25, inside1 * (0.42 + 0.2 * r) * (0.6 + 0.4 * shade), 0.5);      // крізь скло видно освітлену крамницю
      vec3 inShop = mix(day, inside1 * (0.62 + 0.3 * r), building.night * step(0.25, k));
      float door = step(abs(mod(col, 3.0) - 1.0), 0.5);
      inShop *= 1.0 - 0.35 * door * (1.0 - smoothstep(0.03, 0.03 + du, abs(abs(fu) - 0.5))) * step(v, 2.3) * fine;
      inShop *= 0.8 + 0.2 * smoothstep(0.4, 1.3, v);
      c = mix(mix(wall * 0.9, vec3(0.80, 0.80, 0.78) * shade * mix(1.0, 0.4, building.night), 0.35), inShop, pane);
      vec3 sign = k < 0.2 ? vec3(0.32, 0.36, 0.41) : k < 0.38 ? vec3(0.62, 0.25, 0.20) : k < 0.54 ? vec3(0.20, 0.46, 0.34) : k < 0.74 ? vec3(0.86, 0.83, 0.75) : k < 0.88 ? vec3(0.24, 0.38, 0.58) : vec3(0.80, 0.60, 0.28);
      float edge = 1.0 - smoothstep(period * 1.5 - 0.25 - du, period * 1.5 - 0.25 + du, abs((uc - bay * 3.0 - 1.5) * period));   // вивіска на всю крамницю
      c = mix(c, sign * mix(0.25 + 0.75 * shade, 0.95, building.night), bld_box(0.0, v, 1.0, hTop + 0.1, min(hTop + 0.6, fH - 0.05), du, dv) * edge * 0.92);
    } else if (stair > 0.5) {
      float door = bld_box(fu, v, 0.75, 0.1, 2.25, du, dv);
      c = mix(c, vec3(0.24, 0.22, 0.21) * (0.4 + 0.6 * shade), door);
      c = mix(c, vec3(0.70, 0.69, 0.66) * shade, bld_box(fu, v, 1.3, 2.4, 2.65, du, dv));
      c += vec3(1.0, 0.78, 0.45) * building.night * 0.5 * bld_box(fu, v, 0.9, 1.9, 2.4, du, dv);
    }
  }

  // Міжповерхові пояси, шви панелей, карниз, парапет, цоколь
  float slab = (1.0 - smoothstep(0.0, 0.14 + dv, fv)) * step(1.0, row) * (1.0 - stair);
  if (style == 9.0 || style == 13.0 || style == 10.0) {
    float joint = max((1.0 - smoothstep(0.0, 0.05 + dv, fv)) * step(1.0, row), 1.0 - smoothstep(0.0, 0.05 + du, period * 0.5 - abs(fu)));
    c *= 1.0 - 0.16 * joint * (1.0 - mask) * (1.0 - balc) * detail * (0.4 + 0.6 * fine);
    c *= 1.0 + 0.05 * (bld_hash(vec2(col * 1.3 + seed, row * 2.1)) - 0.5) * (1.0 - mask);  // панелі трохи різні за тоном
  } else if (style == 3.0 || style == 11.0) {
    c = mix(c, wall * 1.1, slab * (1.0 - mask) * 0.6 * detail);
    c *= 1.0 - 0.22 * (1.0 - smoothstep(0.0, 0.1 + dv, abs(fv - fH + 0.06))) * step(row, nRows - 1.5) * (1.0 - mask) * detail;
  } else {
    c *= 1.0 - 0.07 * slab * (1.0 - mask) * detail;
  }

  c = mix(average, c, detail);

  float top = H - v;
  if (style == 3.0 || style == 11.0) {                       // карниз: тінь під ним і світла смуга
    c = mix(c, wall * 1.08, 1.0 - smoothstep(0.55 - dv, 0.55 + dv, top));
    c *= 1.0 - 0.38 * (1.0 - smoothstep(0.0, 0.16 + dv, abs(top - 0.72)));
  } else if (style != 6.0 && style != 2.0) {
    c = mix(c, wall * 0.92, 1.0 - smoothstep(0.35 - dv, 0.35 + dv, top));
  }
  c *= 1.0 - 0.2 * (1.0 - smoothstep(0.55 - dv, 0.55 + dv, v)) * (style == 5.0 ? 0.0 : 1.0);
  return c * ao;
}
`;

// До тіней (order 0): у проході карти тіней deck.gl замінює колір на упаковану глибину, і будь-яка зміна після неї
// псувала карту тіней (плями на дахах); тінь лягає вже на готовий фасад. Вибір і підсвічування об'єкта — order 99.
const FS_FILTER = {
  order: -1,
  injection: /* glsl */ `\
  if (building.realism > 0.5) {
    if (vStyle.z > 0.5 && vStyle.z < 1.5) color.rgb = bld_facade(color.rgb);
    else if (vStyle.z < 0.5) color.rgb = bld_roof(color.rgb);
    float bldHaze = building.haze * (1.0 - exp(-max(vDist - 1.2, 0.0) * 0.16));
    color.rgb = mix(color.rgb, vec3(building.hazeR, building.hazeG, building.hazeB), bldHaze);
  }
`,
};

const Base: new (...props: any[]) => any = SolidPolygonLayer as any;

export class BuildingLayer extends Base {
  static layerName = 'BuildingLayer';
  static defaultProps = {
    ...(SolidPolygonLayer as any).defaultProps,
    realism: 1,
    night: 0,
    outline: { type: 'object', value: null },                  // скільки вершин і індексів у слідів будівель (далі — дахи)
    roofShadows: true,                                         // схили й надбудови дахів теж відкидають тінь
    haze: { type: 'array', value: [0.86, 0.9, 0.94, 0.6] },   // колір серпанку біля обрію (0…1) і його сила
    getRoofColor: { type: 'accessor', value: [96, 98, 102, 255] },
    getBuildingStyle: { type: 'accessor', value: [0, 0, 0, 0] },
    getRoofNormal: { type: 'accessor', value: [0, 0, 0, 0] },
  };

  getShaders(type: string) {
    const s = super.getShaders(type);
    return {
      ...s,
      modules: [...s.modules, buildingUniforms],
      inject: {
        ...(s.inject ?? {}),
        'vs:#decl': `${s.inject?.['vs:#decl'] ?? ''}\n${VS_DECL}`,
        'vs:#main-end': `${s.inject?.['vs:#main-end'] ?? ''}\n${VS_MAIN_END}`,
        'fs:#decl': `${s.inject?.['fs:#decl'] ?? ''}\n${FS_DECL}`,
        'fs:DECKGL_FILTER_COLOR': FS_FILTER,
      },
    };
  }

  initializeState() {
    super.initializeState();
    this.getAttributeManager().add({
      roofColors: { size: 4, type: 'unorm8', stepMode: 'dynamic', accessor: 'getRoofColor', defaultValue: [96, 98, 102, 255] },
      buildingStyles: { size: 4, type: 'unorm8', stepMode: 'dynamic', accessor: 'getBuildingStyle', defaultValue: [0, 0, 0, 0] },
      roofNormals: { size: 4, type: 'unorm8', stepMode: 'dynamic', accessor: 'getRoofNormal', defaultValue: [0, 0, 0, 0] },
    });
  }

  draw(opts: any) {
    const { night, haze } = this.props as any;
    // у проході карти тіней потрібна лише глибина: фасад там рахувався даремно на кожен піксель
    const inShadowMap = !!opts.shaderModuleProps?.shadow?.drawToShadowMap;
    const realism = inShadowMap ? 0 : (this.props as any).realism;
    const { sideModel, topModel, polygonTesselator: pt } = this.state;
    const { outline, roofShadows } = this.props as any;
    // Стіни — лише для вершин сліду. Вершини дахів ідуть у тих самих масивах після них і стін не мають, але
    // SolidPolygonLayer проганяв відеокартою і їх: у центрі це 5 вершин із 6.
    sideModel.setInstanceCount(outline ? outline.vertices : pt.instanceCount - 1);
    topModel.setVertexCount(inShadowMap && !roofShadows && outline ? outline.indices : pt.vertexCount);
    for (const m of [sideModel, topModel]) {
      m.shaderInputs.setProps({ building: { realism, night, hazeR: haze[0], hazeG: haze[1], hazeB: haze[2], haze: haze[3] },
        solidPolygon: { extruded: true, elevationScale: (this.props as any).elevationScale, isWireframe: false } });
      m.draw(this.context.renderPass);
    }
  }
}
