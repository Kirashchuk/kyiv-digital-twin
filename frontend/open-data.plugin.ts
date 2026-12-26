// Відкриті дані як файли з постійними адресами: з кожної таблиці public/open-data/<id>.json збирання робить ще
// <id>.csv (кома, UTF-8 — для Google Таблиць, pandas, R) і <id>.geojson (для QGIS), а з двійкових файлів доступності —
// homes.csv (кожен житловий будинок × 13 послуг) і districts.csv. У репозиторії цих файлів немає: вони похідні.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { Plugin } from 'vite';
import { decodeTable, toCsv, toGeoJson, type TableFile } from './src/table.ts';

const json = (p: string) => JSON.parse(readFileSync(p, 'utf-8'));
const line = (a: (string | number)[]) => a.map((v) => (typeof v === 'string' && /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',');

/** Стовпці послуг — як на екрані: від щоденного до надзвичайного (src/access.ts, byGroup). */
const ordered = (s: { id: string; group: string }[]) => ['Щоденне життя', 'Транспорт', 'Двір і довкілля', 'Безпека'].flatMap((g) => s.filter((q) => q.group === g));

/** Кожен будинок із мешканцями: район, тип, мешканці (оцінка), зелень, скільки послуг у нормі й метри пішки до кожної. */
export function homesCsv(dir: string): string {
  const city = json(join(dir, 'city.json')), n: number = city.objectids;
  const kdt = (f: string) => { const b = readFileSync(join(dir, `${f}.kdt`)); return new Uint8Array(b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b); };
  const raw = kdt('base'), u16 = (k: number) => new Uint16Array(raw.slice(2 * n * k, 2 * n * (k + 1)).buffer), u8 = (k: number) => raw.subarray(6 * n + k * n, 6 * n + (k + 1) * n);
  const x = u16(0), y = u16(1), residents = u16(2), district = u8(0), type = u8(1), green = u8(2), needs = kdt('needs'), transit = kdt('transit');
  const names = Object.keys(city.districts), services = ordered(city.services), dist = services.map((s) => kdt(s.id));
  const [w, s, e, nn] = city.bbox;
  const out = [line(['objectid', 'lon', 'lat', 'district', 'type', 'residents_estimate', 'green_percent_300m', 'needs_met_of_13', ...services.map((q) => `walk_m_${q.id}`), 'transit_level_0_6', 'transit_level_no_electric'])];
  for (let i = 0; i < n; i++) {
    if (!residents[i]) continue;
    out.push(line([i, (w + (x[i] / 65535) * (e - w)).toFixed(5), (s + (y[i] / 65535) * (nn - s)).toFixed(5), names[(district[i] & 63) - 1] ?? '', city.types[type[i]] ?? '', residents[i], green[i], needs[i] - 1,
      ...dist.map((d) => (d[i] === 255 ? '' : d[i] * 10)), transit[i] - 1, transit[n + i] - 1]));
  }
  return out.join('\r\n') + '\r\n';
}

export function districtsCsv(dir: string): string {
  const c = json(join(dir, 'city.json')), transit = json(join(dir, 'transit.json')).districts, services = ordered(c.services);
  const share = (levels: number[]) => { const all = levels.reduce((a, b) => a + b, 0); return levels.map((v) => (v / all).toFixed(3)); };
  const out = [line(['district', 'population', 'area_km2', 'needs_met_median', 'green_percent_median', ...services.flatMap((s) => [`within_norm_${s.id}`, `median_walk_m_${s.id}`]), ...[0, 1, 2, 3, 4, 5, 6].map((l) => `transit_level_${l}`)])];
  for (const [name, d] of Object.entries<any>(c.districts)) {
    out.push(line([name, d.population, d.area_km2, d.needs_median, d.green_median, ...services.flatMap((s: any) => [s.districts[name].within, s.districts[name].median_m]), ...share(transit[name].levels)]));
  }
  return out.join('\r\n') + '\r\n';
}

/** Похідний файл за назвою або null. */
export function derived(pub: string, name: string): string | null {
  if (name === 'homes.csv') return homesCsv(join(pub, 'access'));
  if (name === 'districts.csv') return districtsCsv(join(pub, 'access'));
  const m = name.match(/^([a-z_]+)\.(csv|geojson)$/), src = m && join(pub, 'open-data', `${m[1]}.json`);
  if (!m || !src || !existsSync(src)) return null;
  const file = json(src) as TableFile;
  if (file.format !== 'kdt-table/1' || (m[2] === 'geojson' && !file.lon)) return null;
  const t = decodeTable(file, '0000');     // у файлах — увесь знімок, без відсіву минулих дат
  return m[2] === 'csv' ? toCsv(t) : toGeoJson(t);
}

export function openData(): Plugin {
  let pub = 'public', out = 'dist';
  return {
    name: 'open-data-files',
    configResolved(c) { pub = c.publicDir; out = join(c.root, c.build.outDir); },
    closeBundle() {
      const dir = join(out, 'open-data'), index = join(pub, 'open-data', 'index.json');
      if (!existsSync(index)) return;
      mkdirSync(dir, { recursive: true });
      const names = json(index).tables.flatMap((t: { id: string; map: boolean }) => [`${t.id}.csv`, ...(t.map ? [`${t.id}.geojson`] : [])]);
      for (const f of [...names, 'homes.csv', 'districts.csv']) { const text = derived(pub, f); if (text != null) writeFileSync(join(dir, f), text); }
    },
    configureServer(server) {              // під час розробки файли рахуються на запит
      server.middlewares.use((req, res, next) => {
        const f = /\/open-data\/([a-z_]+\.(?:csv|geojson))(?:\?|$)/.exec(req.url ?? '')?.[1];
        const text = f ? derived(pub, f) : null;
        if (text == null) return next();
        res.setHeader('Content-Type', f!.endsWith('csv') ? 'text/csv; charset=utf-8' : 'application/geo+json; charset=utf-8');
        res.end(text);
      });
    },
  };
}
