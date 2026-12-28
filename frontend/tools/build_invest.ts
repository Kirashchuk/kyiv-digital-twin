// Черговість вкладень: місця для нових об'єктів у всіх напрямах одразу (→ public/access/invest.json).
//
// Для кожної послуги той самий жадібний підбір, що й у «Планувальнику» (src/planner-core.ts), але на все місто й до межі
// MIN_GAIN мешканців на об'єкт. Кожне наступне місце рахує лише тих, кому не допомогли попередні. Черговість за бюджетом
// складає вже браузер (src/invest-core.ts): там людина міняє бюджет, правило й вагу напрямів.
//
// Ціни внесено вручну з відкритих публікацій: єдиного довідника вартості міських об'єктів немає. low і high це справжні
// приклади; середню ціну рахує invest-core.ts. Де прикладу не знайшлося, стоїть припущення, і це сказано в note.
//
// Запуск: cd frontend && node tools/build_invest.ts   (≈1,5 хв, Node від 22.18, мережа не потрібна)
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { greedy, Reach } from '../src/planner-core.ts';
import { readCells } from '../src/land-core.ts';
import type { Invest, Kind } from '../src/invest-core.ts';
import { kyiv, KX, KY } from '../tests/kyiv.ts';

const MIN_GAIN = 300;
const MAX_SITES = 400;                           // на послугу: далі місця дрібні, а файл росте
const OUT = new URL('../public/access/invest.json', import.meta.url);
const M = 1e6;

const DNIPRO = 'https://minio.kyivcity.gov.ua/kyivcity/sites/11/uploaded-files/2026/3/9/zvit2025.pdf';
const KINDS: Omit<Kind, 'beyond' | 'sites'>[] = [
  { id: 'shelter', one: 'укриття', about: 'Капітальний ремонт підвалів під найпростіші укриття, по місцю на кожного мешканця поруч', per: 'person', cost: [5300, 20800], capacity: 501,
    note: 'Ціна за одне місце. Нижня: 2,67 млн грн за підвал і 501 місце в середньому найпростішому укритті. Верхня: 3,57 млн грн за 103 м² і норма 0,6 м² на людину. Нові споруди подвійного призначення в десятки разів дорожчі.',
    sources: [['Звіт Дніпровської РДА за 2025 рік: 9 підвалів за 24,1 млн грн', DNIPRO], ['GMK Center, 28.10.2026: Харківське шосе, 3,57 млн грн', 'https://gmd.center/2026/10/28/dyvna-aryfmetyka-rozrahunku-vartosti-remontu-ukryttya-na-harkivskomu-shose-u-kyyevi/'], ['ZN.UA, 02.09.2026: кількість і місткість укриттів', 'https://zn.ua/ukr/local-government/khto-zbuduje-ukrittja-i-khto-vidpovidaje-za-bezpeku-kijan.html'], ['Норма 0,6 м² на людину, п. 3.6', 'https://osvita.ua/legislation/Ser_osv/86706/']] },
  { id: 'water', one: 'бювет', about: 'Артезіанська свердловина з павільйоном', per: 'object', cost: [4.8 * M, 9.5 * M],
    note: 'Нижня ціна 2019 року. Верхня це припущення: ціна 2024 року, 6,3 млн грн, і ще половина на зростання цін.',
    sources: [['Інформатор, 06.05.2019: бювет на просп. Ватутіна, 4,8 млн грн', 'https://money.informator.ua/uk/v-kieve-poyavitsya-novyj-byuvet-i-artezianskaya-skvazhina-za-12-millionov'], ['Інформатор, 08.04.2024: свердловина на просп. Гузара, 6,3 млн грн', 'https://kiev.informator.ua/uk/u-solom-yanskomu-rayoni-zbuduyut-byuvet-za-6-3-mln-grn-de-shche-buduvali-artezianski-sverdlovini']] },
  { id: 'stop', one: 'зупинка', about: 'Павільйон на новій зупинці. Продовжити маршрут коштує окремо, цього тут немає', per: 'object', cost: [0.279 * M, 0.61 * M],
    note: 'Лише павільйон: без кишені для автобуса, рухомого складу й роботи водіїв.',
    sources: [['Mind.ua, 04.01.2024: 30 павільйонів «Київпастрансу» за 8,37 млн грн', 'https://mind.ua/news/20267740-kiyivpastrans-virishiv-vstanoviti-30-sklyanih-zupinok-dlya-meshkanciv-yaki-chekayut-vidboyu-povitryanoyi-t'], ['МикВісті, 03.12.2026: зупинки в Миколаєві, до 0,61 млн грн без капітальних ремонтів', 'https://nikvesti.com/news/municipal/327332-novi-zupynky-mykolaievi-vytratyly-5-9-mln-maizhe-dva-roky']] },
  { id: 'kindergarten', one: 'садок', about: 'Новий комунальний садок на 126–220 дітей', per: 'object', cost: [227.1 * M, 294.7 * M], change: 'kindergarten', land: true,
    sources: [['КиївВлада: садок на вул. Мельника, 27, договір 227 млн, кошторис 294,7 млн грн', 'https://kyivvlada.com.ua/texts/nova-ugoda-na-227-mln-gryven-i-porozhnij-budmajdanchyk-koly-zh-zapraczyuye-dytsadok-na-solomyanczi/'], ['life.kyiv.ua, 08.10.2026: садок на 220 дітей у Білій Церкві, 232,3 млн грн', 'https://life.kyiv.ua/news/dytsadok-u-bilij-tserkvi-bez-konkurentsii-pidozry-ta-sprava-dbr']] },
  { id: 'school', one: 'школа', about: 'Нова школа приблизно на 600 учнів', per: 'object', cost: [394.7 * M, 1000 * M], change: 'school', land: true,
    note: 'Обидві ціни про ту саму школу в селі Гора: очікувана вартість 2025 року і попередня оцінка сільського голови з укриттям та благоустроєм.',
    sources: [['КиївВлада, 10.11.2025: школа на 600 учнів, 394,7 млн грн', 'https://kyivvlada.com.ua/news/pid-boryspolem-za-394-mln-gryven-zbuduyut-shkolu-na-600-uchniv/'], ['КиївВлада, 18.11.2024: оцінка близько 1 млрд грн', 'https://kyivvlada.com.ua/texts/vyshhyj-pilotazh-vlada-sela-pid-boryspolem-vygadala-yak-vytratyty-1-mlrd-gryven-na-dobudovu-shkoly/']] },
  { id: 'clinic', one: 'амбулаторія', about: 'Амбулаторія чи поліклініка в наявній будівлі', per: 'object', cost: [37.1 * M, 244 * M], land: true,
    note: 'Капітальний ремонт або реконструкція з прибудовою. Ціни нової будівлі не знайдено.',
    sources: [['КиївВлада, 03.06.2025: амбулаторія на Воскресенці, 37 млн грн', 'https://kyivvlada.com.ua/news/ambulatoriyu-na-voskresenczi-vidremontuyut-za-37-mln-gryven/'], ['КиївВлада, 31.01.2023: амбулаторія на Осокорках, 244 млн грн', 'https://kyivvlada.com.ua/texts/rekonstruktsiyu-ambulatorii-na-stolichnih-osokorkah-primudrilisya-roztyanuti-na-7-rokiv-i-zbilshiti-vartist-robit-do-245-mln-griven/']] },
  { id: 'playground', one: 'майданчик', about: 'Дитячий майданчик', per: 'object', cost: [0.529 * M, 3 * M],
    sources: [['Звіт Дніпровської РДА за 2025 рік: 529 тис. грн', DNIPRO], ['life.kyiv.ua, 23.01.2025: майданчик на Відрадному, 3 млн грн', 'https://life.kyiv.ua/news/ditmaydanchik-na-vidradnomu-vidremontuyut-za-3-mln-griven']] },
  { id: 'park', one: 'парк', about: 'Парк чи сквер від 1 га. Лише там, де є вільна ділянка такого розміру', per: 'object', cost: [18.6 * M, 142.3 * M],
    note: 'Обидві ціни про новий парк на Оболоні: гектар першої черги (33,4 млн грн за 1,8 га) і весь парк на 4,3 га.',
    sources: [['ТиКиїв, 17.04.2026: парк на Оболоні, 142,3 млн грн', 'https://tykyiv.com/news/kiyiv-vitratit-ponad-111-mln-grn-na-budivnitstvo-novogo-parku-na-oboloni/']] },
  { id: 'recycling', one: 'майданчик для сортування', about: 'Три контейнери для роздільного збору', per: 'object', cost: [24_000, 100_000],
    note: 'Нижня ціна це три контейнери по 8 тис. грн. Верхня, з навісом і твердим покриттям, це припущення.',
    sources: [['18000.com.ua, 04.07.2026: 1000 контейнерів у Черкасах за 8 млн грн', 'https://18000.com.ua/strichka-novin/u-cherkasax-kupuyut-tisyachu-kontejneriv-dlya-pobutovix-vidxodiv']] },
];

const { city, src } = kyiv(), box: number[] = city.bbox;
const access = (f: string) => readFileSync(new URL(`../public/access/${f}`, import.meta.url));
const raw = new Uint8Array(gunzipSync(access('base.kdt'))), district = (o: number) => raw[6 * src.n + o] & 63;
const land = JSON.parse(access('land.json').toString()), cells = readCells(new Uint8Array(gunzipSync(access('land.kdt'))), land.grid);
const [ox, oy] = land.grid.origin, [dx, dy] = land.grid.step, HA = land.grid.cell_m ** 2 / 1e6;
const lon = (x: number) => box[0] + x / KX, lat = (y: number) => box[1] + y / KY;
/** Гектари у квадраті 250 м, куди потрапляє точка, і, коли around, у восьми сусідніх. */
function hectares(x: number, y: number, v: Uint8Array, around = 0) {
  const cx = Math.floor((lon(x) - ox) / dx), cy = Math.floor((lat(y) - oy) / dy);
  let best = 0;
  for (let i = cx - around; i <= cx + around; i++) for (let j = cy - around; j <= cy + around; j++) {
    if (i >= 0 && j >= 0 && i < land.grid.nx && j < land.grid.ny) best = Math.max(best, v[j * land.grid.nx + i] * HA);
  }
  return best;
}
// клітинки 100 м із забудовою: точку не радимо посеред Дніпра чи лісу
const key = (x: number, y: number) => Math.floor(y / 100) * 1000 + Math.floor(x / 100), built = new Set<number>();
for (let o = 1; o < src.n; o++) if (src.x[o]) built.add(key(src.x[o], src.y[o]));

const kinds: Kind[] = [];
for (const k of KINDS) {
  const t = Date.now(), s = city.services.find((x: any) => x.id === k.id), d = src.dist[k.id], oid: number[] = [];
  const norm = (o: number): number => s.near[src.level[o] & (s.tall_from >= 6 ? 128 : 64) ? 1 : 0];
  for (let o = 1; o < src.n; o++) if (src.residents[o] && d[o] * 10 > norm(o)) oid.push(o);
  const of = (f: (o: number) => number) => Float64Array.from(oid, f);
  const reach = new Reach(src.net, { n: oid.length, oid: Int32Array.from(oid), x: of((o) => src.x[o]), y: of((o) => src.y[o]), w: of((o) => src.residents[o]), r: of(norm) });
  await reach.prepare();
  const allowed = k.id === 'park' ? (x: number, y: number) => hectares(x, y, cells.vacant) >= land.rules.min_ha : (x: number, y: number) => built.has(key(x, y));
  const found = (await greedy(reach, MAX_SITES, allowed, undefined, undefined, MIN_GAIN))!.filter((q) => q.gain >= MIN_GAIN).sort((a, b) => b.gain - a.gain);
  // після сортування користь місця, взятого раніше за попередні, може бути лише більшою за записану
  const sites: Kind['sites'] = { lon: [], lat: [], gain: [], district: [], oid: [], ...(k.land ? { land: [] } : {}) };
  for (const q of found) {
    const top = q.covered.reduce((a, b) => (src.residents[oid[b]] > src.residents[oid[a]] ? b : a));
    sites.lon.push(+lon(q.x).toFixed(5)); sites.lat.push(+lat(q.y).toFixed(5)); sites.gain.push(Math.round(q.gain));
    sites.district.push(district(oid[top])); sites.oid.push(oid[top]);
    sites.land?.push(hectares(q.x, q.y, cells.free, 1) >= land.rules.min_ha ? 1 : 0);
  }
  kinds.push({ ...k, beyond: s.beyond_residents, sites });
  console.log(`${k.id}: ${found.length} місць, ${sites.gain[0]}…${sites.gain.at(-1)}, разом ${sites.gain.reduce((a, b) => a + b, 0)} із ${s.beyond_residents}, ${Date.now() - t} мс`);
}

const data: Omit<Invest, 'generated_at'> = {
  districts: Object.keys(city.districts), min_gain: MIN_GAIN, max_sites: MAX_SITES,
  budget: { year: 2027, capital: 24.7e9, title: 'ZN.UA: бюджет Києва на 2027 рік', url: 'https://zn.ua/ukr/local-government/133-mlrd-hrn-dokhodiv-kijivrada-ukhvalila-bjudzhet-stolitsi-na-2027-rik.html' },
  prices_at: '2026-12-28', kinds,
};
// файл міняється лише разом із даними: порожніх комітів від нічного оновлення не буває
let old: any = {};
try { old = JSON.parse(readFileSync(OUT, 'utf-8')); } catch { /* перший запуск */ }
const { generated_at: _, ...was } = old;
if (JSON.stringify(was) === JSON.stringify(data)) console.log('Без змін');
else writeFileSync(OUT, JSON.stringify({ generated_at: new Date().toISOString().slice(0, 10), ...data }));
