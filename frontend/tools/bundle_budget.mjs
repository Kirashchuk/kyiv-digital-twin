// Бюджет стартового JS: скільки коду браузер мусить завантажити до першого показу карти.
//
//   node tools/bundle_budget.mjs [dist-static] [--max-kb=400]
//
// Стартовий JS — точка входу index.html разом з усіма статичними імпортами (те, що Vite додає як
// <script type="module"> і <link rel="modulepreload">). Динамічні фрагменти (deck.gl, панелі) вантажаться
// після старту і показані окремо. Розміри — gzip рівня 9 (як віддає GitHub Pages, ±кілька %).
// Код виходу 1, якщо стартовий JS перевищує бюджет, — для перевірки в CI перед публікацією.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const args = process.argv.slice(2);
const dist = args.find((a) => !a.startsWith('--')) ?? 'dist-static';
const maxKb = +(args.find((a) => a.startsWith('--max-kb='))?.split('=')[1] ?? 400);
const manifest = JSON.parse(readFileSync(join(dist, '.vite', 'manifest.json'), 'utf-8'));

const gz = (file) => gzipSync(readFileSync(join(dist, file)), { level: 9 }).length;
const kb = (b) => Math.round(b / 102.4) / 10;
const entryKey = Object.keys(manifest).find((k) => manifest[k].isEntry);
if (!entryKey) throw new Error('у manifest.json немає точки входу');

const start = new Set();
const css = new Set();
(function walk(key) {
  const c = manifest[key];
  if (!c || start.has(c.file)) return;
  start.add(c.file);
  (c.css ?? []).forEach((f) => css.add(f));
  (c.imports ?? []).forEach(walk);
})(entryKey);

const dynamic = new Set();
for (const c of Object.values(manifest)) {
  if (c.file.endsWith('.js') && !start.has(c.file)) dynamic.add(c.file);
}

const rows = [];
let startBytes = 0;
for (const f of start) { const b = gz(f); startBytes += b; rows.push({ part: 'старт', file: f, gzip_kb: kb(b) }); }
for (const f of css) rows.push({ part: 'старт (CSS)', file: f, gzip_kb: kb(gz(f)) });
let dynBytes = 0;
for (const f of dynamic) { const b = gz(f); dynBytes += b; rows.push({ part: 'після старту', file: f, gzip_kb: kb(b) }); }
console.table(rows.sort((a, b) => a.part.localeCompare(b.part) || b.gzip_kb - a.gzip_kb));
console.log(`Стартовий JS: ${kb(startBytes)} КБ gzip (бюджет ${maxKb} КБ); після старту: ${kb(dynBytes)} КБ gzip.`);
if (startBytes > maxKb * 1024) {
  console.error(`Перевищено бюджет стартового JS на ${kb(startBytes - maxKb * 1024)} КБ.`);
  process.exit(1);
}
