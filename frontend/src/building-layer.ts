// Шар будівель з реалістичними фасадами: SolidPolygonLayer deck.gl + власні шейдерні вставки.
// Стіни отримують процедурні вікна (поверхи, простінки, скло, підсвітка вночі), дахи — окремий колір і,
// для скатних дахів (roofs.ts), власні нормалі схилів; низ стін — затінення біля землі. Усе рахується у шейдерах:
// жодних текстур і додаткових запитів, а на віддалі візерунок плавно переходить у середній колір (без муару).
import { SolidPolygonLayer } from '@deck.gl/layers';

const uniformBlock = /* glsl */ `\
layout(std140) uniform buildingUniforms {
  float realism;
  float night;
} building;
`;

const buildingUniforms = {
  name: 'building',
  vs: uniformBlock,
  fs: uniformBlock,
  uniformTypes: { realism: 'f32', night: 'f32' },
} as const;

const VS_DECL = /* glsl */ `\
in vec4 roofColors;
in vec4 buildingStyles;
in vec4 roofNormals; // скатний дах: xyz — нормаль (0…1 ↔ −1…1), w·255 — вид: 1 схил, 2 фронтон; 0 — слід будівлі
out vec4 vWall;   // x — відстань уздовж стіни, м; y — висота точки, м; z — довжина стіни, м; w — висота будівлі, м
out vec4 vStyle;  // x — тип вікон; y — «зерно» будівлі 0…1; z — 1 для стіни, 0 для даху
out vec3 vBase;   // колір фасаду до освітлення
`;

const VS_MAIN_END = /* glsl */ `\
  float bldTop = elevations * solidPolygon.elevationScale;
#ifdef IS_SIDE_VERTEX
  vec2 bldD = (nextPos.xy - pos.xy) + (nextPos64Low.xy - pos64Low.xy);
  float bldLen = length(bldD * vec2(111320.0 * cos(radians(pos.y)), 110540.0));
  vWall = vec4(positions.x * bldLen, positions.y * bldTop, bldLen, bldTop);
  vStyle = vec4(buildingStyles.x * 255.0, buildingStyles.y, 1.0, 0.0);
#else
  vWall = vec4(0.0, bldTop, 0.0, bldTop);
  vStyle = vec4(buildingStyles.x * 255.0, buildingStyles.y, 0.0, 0.0);
  float bldKind = floor(roofNormals.w * 255.0 + 0.5);
  if (solidPolygon.extruded && (bldKind > 0.5 || building.realism > 0.5)) {
    // верх призми — горизонтальний; схили скатного даху й фронтони — зі своєю нормаллю (roofs-worker.ts)
    vec3 bldN = bldKind > 0.5 ? project_normal(roofNormals.xyz * 2.0 - 1.0) : geometry.normal;
    vec3 bldC = (bldKind > 1.5 || building.realism < 0.5) ? fillColors.rgb : roofColors.rgb;
    vColor.rgb = lighting_getLightColor(bldC, project.cameraPosition, geometry.position.xyz, bldN);
    // дах бачить усе небо (стіна — половину): додаткове розсіяне світло вдень
    if (building.realism > 0.5 && bldKind < 1.5) vColor.rgb += bldC * 0.08 * (1.0 - building.night);
  }
#endif
  vBase = fillColors.rgb;
`;

const FS_DECL = /* glsl */ `\
in vec4 vWall;
in vec4 vStyle;
in vec3 vBase;

float bld_hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec3 bld_facade(vec3 lit) {
  float style = floor(vStyle.x + 0.5);
  float u = vWall.x, v = vWall.y, len = vWall.z, H = vWall.w;
  float dv = max(fwidth(v), 1e-4);
  float ao = mix(0.72, 1.0, smoothstep(0.0, 3.5, v));      // затінення біля землі
  if (style < 0.5) return lit * ao;

  // Параметри типу вікон: висота поверху, крок вікон, ширина й висота вікна, висота підвіконня (м)
  float floorH = 3.0, period = 3.0, winW = 1.5, winH = 1.5, sill = 0.85, litShare = 0.42;
  vec3 glass = vec3(0.22, 0.28, 0.34);
  if (style == 2.0)      { floorH = 3.0; period = 4.2; winW = 1.3;  winH = 1.3; sill = 0.9;  litShare = 0.5; }
  else if (style == 3.0) { floorH = 3.9; period = 3.0; winW = 1.25; winH = 2.15; sill = 1.0; }
  else if (style == 4.0) { floorH = 3.6; period = 1.8; winW = 1.62; winH = 2.7; sill = 0.45; litShare = 0.6; glass = vec3(0.27, 0.39, 0.46); }
  else if (style == 5.0) { floorH = 4.5; period = 6.0; winW = 5.2;  winH = 3.0; sill = 0.4;  litShare = 0.7; glass = vec3(0.24, 0.32, 0.37); }
  else if (style == 6.0) { floorH = 6.0; period = 6.0; winW = 4.6;  winH = 1.1; sill = 4.2;  litShare = 0.25; glass = vec3(0.33, 0.37, 0.40); }
  else if (style == 7.0) { floorH = 3.4; period = 3.3; winW = 2.0;  winH = 1.8; sill = 0.9;  litShare = 0.3; }
  else if (style == 8.0) { floorH = 7.0; period = 5.0; winW = 1.0;  winH = 3.4; sill = 2.0;  litShare = 0.5; }
  else if (style == 9.0) { floorH = 2.8; period = 2.8; winW = 1.45; winH = 1.45; sill = 0.85; }

  float nCols = floor(len / period);
  float nRows = floor((H + 0.5) / floorH);
  if (nCols < 1.0 || nRows < 1.0) return lit * ao;
  float du = max(fwidth(u), 1e-4);
  float margin = (len - nCols * period) * 0.5;
  float uc = (u - margin) / period;
  float col = floor(uc);
  float fu = (uc - col - 0.5) * period;
  float row = floor(v / floorH);
  float fv = v - row * floorH;
  float inside = step(0.0, uc) * step(uc, nCols) * step(row, nRows - 1.0);
  if (style == 6.0) inside *= step(nRows - 1.0, row);       // цех: стрічкове вікно лише вгорі
  float mx = 1.0 - smoothstep(winW * 0.5 - du, winW * 0.5 + du, abs(fu));
  float my = smoothstep(sill - dv, sill + dv, fv) * (1.0 - smoothstep(sill + winH - dv, sill + winH + dv, fv));
  float mask = mx * my * inside;

  float seed = vStyle.y;
  float r = bld_hash(vec2(col + seed * 97.0, row + seed * 31.0));
  float r2 = bld_hash(vec2(row * 1.7 + seed * 13.0, col * 2.3 + 0.5));
  float lum = dot(vBase, vec3(0.299, 0.587, 0.114));
  float shade = clamp(dot(lit, vec3(0.299, 0.587, 0.114)) / max(lum, 0.03), 0.0, 1.6);
  vec3 sky = vec3(0.55, 0.66, 0.78);
  // День: темне скло з відблиском неба, різне від вікна до вікна (штори, відкриті стулки)
  vec3 dayGlass = mix(glass, sky, 0.15 + 0.3 * r2) * (0.55 + 0.45 * shade) * (0.85 + 0.3 * r);
  // Ніч: частина вікон світиться теплим світлом, частина — холодним (екрани, LED), решта темні
  vec3 lamp = mix(mix(vec3(1.0, 0.70, 0.36), vec3(1.0, 0.88, 0.62), r2), vec3(0.74, 0.84, 1.0), step(0.86, r2)) * (0.7 + 0.3 * r2);
  vec3 nightGlass = mix(dayGlass * 0.22, lamp, step(r, litShare));
  vec3 win = mix(dayGlass, nightGlass, building.night);

  // На віддалі (вікно менше кількох пікселів) — середній колір фасаду з вікнами, без муару
  float detail = clamp((min(period / du, floorH / dv) - 2.5) / 2.5, 0.0, 1.0);
  float cover = (winW / period) * (winH / floorH) * step(1.0, nRows);
  if (style == 6.0) cover /= nRows;
  vec3 avgDay = mix(glass, sky, 0.3) * (0.55 + 0.45 * shade);
  vec3 avgWin = mix(avgDay, mix(avgDay * 0.22, vec3(1.0, 0.78, 0.48) * 0.85, litShare), building.night);
  vec3 c = mix(mix(lit, avgWin, cover * 0.9), mix(lit, win, mask), detail);

  // міжповерхові лінії, карниз історичних будинків, шви панелей
  float slab = (1.0 - smoothstep(0.0, 0.16 + dv, fv)) * step(1.0, row) * step(row, nRows - 1.0) * detail;
  c *= 1.0 - 0.07 * slab * (1.0 - mask);
  if (style == 3.0) c = mix(c, lit * 0.8, smoothstep(H - 0.9 - dv, H - 0.9 + dv, v));
  if (style == 9.0) c *= 1.0 - 0.06 * (1.0 - smoothstep(0.0, 0.08 + du, abs(abs(fu) - period * 0.5))) * detail;
  return c * ao;
}
`;

// Після тіней (order 0), але до вибору й підсвічування об'єкта (order 99)
const FS_FILTER = {
  order: 1,
  injection: /* glsl */ `\
  if (building.realism > 0.5 && vStyle.z > 0.5) color.rgb = bld_facade(color.rgb);
`,
};

const Base: new (...props: any[]) => any = SolidPolygonLayer as any;

export class BuildingLayer extends Base {
  static layerName = 'BuildingLayer';
  static defaultProps = {
    ...(SolidPolygonLayer as any).defaultProps,
    realism: 1,
    night: 0,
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
    const { realism, night } = this.props as any;
    for (const m of this.state.models ?? []) m.shaderInputs.setProps({ building: { realism, night } });
    super.draw(opts);
  }
}
