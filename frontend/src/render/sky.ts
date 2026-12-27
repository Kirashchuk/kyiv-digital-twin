// Небо й сонце за фізикою атмосфери: розсіяння Релея (блакить), Мі (серпанок довкола сонця) і поглинання озоном
// (синява сутінків). З одного розрахунку беруться і колір неба, і колір прямого сонця, і світло, яким небо заливає
// тіні, тож фасади, земля й небо завжди освітлені узгоджено — о будь-якій порі дня й року. Рахується на процесорі
// раз на зміну положення сонця (кілька мілісекунд) і лягає в малу текстуру.

export type V3 = [number, number, number];

export const SKY_W = 32, SKY_H = 32;
export interface Sky {
  lut: Float32Array;       // SKY_W × SKY_H × RGBA: азимут від сонця 0…π × висота (корінь), яскравість неба
  sun: V3;                 // освітленість прямим сонцем на площину, повернуту до нього
  up: V3;                  // освітленість небом горизонтальної поверхні
  toSun: V3;               // … стіни, повернутої до сонця
  away: V3;                // … стіни, повернутої від сонця
  exposure: number;        // витримка «камери»
}

const R0 = 6371e3, RT = 6431e3, HR = 8000, HM = 1200, SUN = 20;
const RAY: V3 = [5.8e-6, 13.6e-6, 33.1e-6], OZONE: V3 = [0.65e-6, 1.88e-6, 0.085e-6];
const MIE = 7e-6, MIE_ABS = 0.8e-6, G = 0.78;

const exit = (r: number, mu: number, R: number) => { const d = r * r * (mu * mu - 1) + R * R; return d < 0 ? -1 : -r * mu + Math.sqrt(d); };
const hitsGround = (r: number, mu: number) => mu < 0 && r * r * (mu * mu - 1) + R0 * R0 >= 0;
const ozoneAt = (h: number) => Math.max(0, 1 - Math.abs(h - 25e3) / 15e3);

/** Оптична товща від точки на радіусі r у напрямку з косинусом mu до краю атмосфери: [Релей, Мі, озон]. */
function depth(r: number, mu: number, n: number): V3 {
  const L = exit(r, mu, RT), ds = L / n;
  let a = 0, b = 0, c = 0;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) * ds, h = Math.sqrt(r * r + t * t + 2 * r * t * mu) - R0;
    a += Math.exp(-h / HR); b += Math.exp(-h / HM); c += ozoneAt(h);
  }
  return [a * ds, b * ds, c * ds];
}
const pass = (d: V3, k: number) => Math.exp(-(RAY[k] * d[0] + (MIE + MIE_ABS) * d[1] + OZONE[k] * d[2]));

/** Яскравість неба в напрямку (висота el, азимут від сонця az) за висоти сонця sz = sin. */
function radiance(sinEl: number, az: number, sz: number, table: (h: number, mu: number, k: number) => number): V3 {
  const r = R0 + 150, mu = Math.max(sinEl, 0.004), cosEl = Math.sqrt(1 - mu * mu), cz = Math.sqrt(1 - sz * sz);
  const vs = mu * sz + cosEl * cz * Math.cos(az);
  const pr = (3 / (16 * Math.PI)) * (1 + vs * vs);
  const pm = (3 / (8 * Math.PI)) * ((1 - G * G) * (1 + vs * vs)) / ((2 + G * G) * Math.pow(1 + G * G - 2 * G * vs, 1.5));
  const L = exit(r, mu, RT), N = 18, out: V3 = [0, 0, 0], tau: V3 = [0, 0, 0];
  let prev = 0;
  for (let i = 0; i < N; i++) {
    const next = L * ((i + 1) / N) ** 2.2, ds = next - prev, t = (prev + next) / 2;
    prev = next;
    const rr = Math.sqrt(r * r + t * t + 2 * r * t * mu), h = rr - R0;
    const dr = Math.exp(-h / HR) * ds, dm = Math.exp(-h / HM) * ds, dz = ozoneAt(h) * ds;
    const mid: V3 = [tau[0] + dr / 2, tau[1] + dm / 2, tau[2] + dz / 2];
    tau[0] += dr; tau[1] += dm; tau[2] += dz;
    const mus = (r * sz + t * vs) / rr;
    for (let k = 0; k < 3; k++) {
      const s = table(h, mus, k), T = pass(mid, k);
      // багаторазове розсіяння: світло, що прийшло не прямо від сонця, — наближено, рівномірно з усіх боків
      const multi = 0.11 * table(h, Math.max(mus, 0.12), k) * Math.min(1, Math.max(0, (sz + 0.12) / 0.24));
      out[k] += SUN * T * (RAY[k] * dr * (pr * s + multi) + MIE * dm * (pm * s + multi));
    }
  }
  return out;
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function computeSky(sinSun: number): Sky {
  // пропускання атмосфери від висоти h до сонця: мала таблиця замість інтегрування в кожній точці
  const NH = 16, NM = 48, tab = new Float32Array(NH * NM * 3);
  for (let i = 0; i < NH; i++) {
    const h = 60e3 * (i / (NH - 1)) ** 2;
    for (let j = 0; j < NM; j++) {
      const mu = -0.25 + 1.25 * (j / (NM - 1)) ** 1.5, dark = hitsGround(R0 + h, mu);
      const d = dark ? null : depth(R0 + h, mu, 14);
      for (let k = 0; k < 3; k++) tab[(i * NM + j) * 3 + k] = d ? pass(d, k) : 0;
    }
  }
  const table = (h: number, mu: number, k: number) => {
    const y = Math.sqrt(Math.min(1, Math.max(0, h / 60e3))) * (NH - 1), x = Math.pow(Math.min(1, Math.max(0, (mu + 0.25) / 1.25)), 1 / 1.5) * (NM - 1);
    const i = Math.min(NH - 2, Math.floor(y)), j = Math.min(NM - 2, Math.floor(x)), fy = y - i, fx = x - j;
    const at = (a: number, b: number) => tab[(a * NM + b) * 3 + k];
    return (at(i, j) * (1 - fx) + at(i, j + 1) * fx) * (1 - fy) + (at(i + 1, j) * (1 - fx) + at(i + 1, j + 1) * fx) * fy;
  };
  const el = Math.asin(sinSun) * 57.2958;
  const day = smooth(-14, -2, el);
  // нічне небо над містом: слабка синява і тепла заграва біля обрію
  const NIGHT: V3 = [0.0115, 0.0155, 0.0260], GLOW: V3 = [0.026, 0.021, 0.019];
  const lut = new Float32Array(SKY_W * SKY_H * 4);
  const up: V3 = [0, 0, 0], toSun: V3 = [0, 0, 0], away: V3 = [0, 0, 0];
  for (let j = 0; j < SKY_H; j++) {
    const v = (j + 0.5) / SKY_H, e = v * v * (Math.PI / 2), s = Math.sin(e);
    const e0 = (j / SKY_H) ** 2 * (Math.PI / 2), e1 = ((j + 1) / SKY_H) ** 2 * (Math.PI / 2);
    for (let i = 0; i < SKY_W; i++) {
      const az = ((i + 0.5) / SKY_W) * Math.PI;
      const c = day > 0 ? radiance(s, az, sinSun, table) : [0, 0, 0];
      const w = (Math.PI / SKY_W) * (Math.sin(e1) - Math.sin(e0));                    // тілесний кут клітинки (половина неба)
      for (let k = 0; k < 3; k++) {
        const L = c[k] + NIGHT[k] + GLOW[k] * Math.exp(-s * 7);
        lut[(j * SKY_W + i) * 4 + k] = L;
        up[k] += 2 * L * s * w;
        const h = Math.cos(az) * Math.cos(e);
        // стіна бачить півнеба: по азимуту — інтеграл косинуса до її нормалі
        toSun[k] += 2 * L * Math.max(h, 0) * w;
        away[k] += 2 * L * Math.max(-h, 0) * w;
      }
      lut[(j * SKY_W + i) * 4 + 3] = 1;
    }
  }
  const seen = smooth(-0.9, 0.9, el), d0 = depth(R0 + 150, Math.max(sinSun, 0.003), 24);
  const sun = [0, 1, 2].map((k) => SUN * pass(d0, k) * seen) as V3;
  const lum = (c: V3) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  // витримка: «камера» підлаштовується до світла, але не до кінця — вечір лишається темнішим за полудень
  const E = Math.max(0.42, lum(sun) * Math.max(sinSun, 0.16) + lum(up));
  return { lut, sun, up, toSun, away, exposure: 0.42 * (17 / E) ** 0.86 };
}
