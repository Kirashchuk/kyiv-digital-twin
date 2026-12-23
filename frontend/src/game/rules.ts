// Правила гри: ціни, строки, місткість, ваги показників і місії. Кожне число має джерело або прямо назване
// припущенням гри (src: null) — інтерфейс показує це гравцеві, а docs/SIMULATION.md пояснює докладно.
// Гроші — млн грн, час — місяці.

/** Опосередкована вартість спорудження житла в Києві, грн/м² (наказ Мінрозвитку № 786 від 16.04.2026, на 01.04.2026). */
export const HOUSING_M2 = 31_115;
/** Публічні інвестиційні проєкти бюджету Києва на 2027 рік, млн грн, і населення з ГІС міста. */
const CITY_INVEST = 24_700, CITY_PEOPLE = 2_636_367;
/** Частка, якою розпоряджається гравець: решта йде на мережі, дороги й лікарні, яких гра не моделює (припущення). */
const PLAYER_SHARE = 0.3;
/** Надходження на одного мешканця за місяць, млн грн (≈ 234 грн). */
export const INCOME = (CITY_INVEST / CITY_PEOPLE / 12) * PLAYER_SHARE;

/** Місць на 1000 жителів: середні показники ДБН Б.2.2-12 за повідомленням Мінрегіону від 28.05.2019. */
export const PLACES = { kindergarten: 38, school: 135 } as const;
export type Placed = keyof typeof PLACES;
/** Гранична щільність населення мікрорайону, осіб/га (ДБН Б.2.2-12). */
export const MAX_DENSITY = 450;
/** Мешканець на м² загальної площі будинку: 30 м² квартири, квартири — 75 % площі (припущення). */
export const M2_PER_PERSON = 40;
const RESETTLE_M2 = 30;
/** Переселення однієї людини, млн грн: 30 м² за опосередкованою вартістю. */
export const RESETTLE = (RESETTLE_M2 * HOUSING_M2) / 1e6;
/** Знесення, млн грн за м² загальної площі (припущення). */
export const DEMOLISH_M2 = 0.0015;
/** Парк від 1 га — окрема послуга в моделі; менша ділянка лише додає зелені. */
export const PARK_MIN_HA = 1;

export interface Tool {
  id: string; title: string; group: 'edit' | 'home' | 'service' | 'land';
  cost: number; months: number;                  // для парку — за гектар, для стежки — за кілометр
  size?: [number, number]; shape?: 'bar' | 'u' | 'l' | 'tower' | 'house' | 'pavilion' | 'pin'; floors?: number; floorsRange?: [number, number];
  places?: number;                               // місць у садку чи школі
  svc?: string;                                  // послуга двійника (city.json), яку дає об'єкт
  minPeople?: number;                            // бізнес відкриється, якщо поруч стільки мешканців
  src: string | null; note: string;
}

const TENDER = 'тендери Софіївської Борщагівки, 2024';
export const TOOLS: Tool[] = [
  { id: 'inspect', title: 'Оглянути', group: 'edit', cost: 0, months: 0, src: null, note: 'Клацніть будівлю: хто там живе, чого бракує, що з нею можна зробити.' },
  { id: 'demolish', title: 'Знести', group: 'edit', cost: 0, months: 0, src: null, note: 'Клацніть будівлю. Мешканців треба переселити: це найдорожча частина знесення.' },
  { id: 'clear', title: 'Розчистити', group: 'edit', cost: 0, months: 0, src: null, note: 'Обведіть ділянку: усі будівлі в ній буде знесено, крім історичних.' },

  { id: 'house5', title: 'Будинок 5 пов.', group: 'home', cost: 0, months: 15, size: [48, 13], shape: 'bar', floors: 5, floorsRange: [3, 8], src: null, note: 'Будує забудовник, місту це безкоштовно. Нові мешканці платять податки й потребують садка, школи, парку.' },
  { id: 'house9', title: 'Секція 9 пов.', group: 'home', cost: 0, months: 20, size: [64, 14], shape: 'l', floors: 9, floorsRange: [6, 16], src: null, note: 'Будує забудовник. Г-подібний будинок із двором.' },
  { id: 'tower', title: 'Вежа', group: 'home', cost: 0, months: 26, size: [26, 26], shape: 'tower', floors: 24, floorsRange: [16, 34], src: null, note: 'Багато людей на малій ділянці. Без нових послуг якість життя поруч падає.' },
  { id: 'quarter', title: 'Квартал', group: 'home', cost: 0, months: 30, floors: 7, floorsRange: [2, 25], src: null, note: 'Обведіть ділянку: гра розставить будинки сама й покаже щільність.' },

  { id: 'kindergarten', title: 'Садок', group: 'service', svc: 'kindergarten', cost: 284, months: 18, size: [46, 32], shape: 'u', floors: 2, places: 150, src: TENDER, note: 'На 150 місць, з укриттям.' },
  { id: 'school', title: 'Школа', group: 'service', svc: 'school', cost: 422, months: 24, size: [78, 52], shape: 'u', floors: 3, places: 720, src: TENDER, note: 'На 720 учнів, зі стадіоном.' },
  { id: 'clinic', title: 'Амбулаторія', group: 'service', svc: 'clinic', cost: 90, months: 14, size: [32, 16], shape: 'bar', floors: 2, src: null, note: 'Сімейні лікарі й аналізи поруч із домом.' },
  { id: 'shelter', title: 'Укриття', group: 'service', svc: 'shelter', cost: 31, months: 8, size: [24, 14], shape: 'pavilion', floors: 1, src: null, note: 'Споруда на 500 м², відкрита для всіх цілодобово.' },
  { id: 'heating', title: 'Пункт незламності', group: 'service', svc: 'heating', cost: 3, months: 2, shape: 'pin', src: null, note: 'Тепло, зв’язок і зарядка в наявному приміщенні.' },
  { id: 'water', title: 'Бювет', group: 'service', svc: 'water', cost: 6, months: 8, size: [8, 8], shape: 'pavilion', floors: 1, src: null, note: 'Артезіанська вода без електрики й черг за баклажками.' },
  { id: 'playground', title: 'Майданчик', group: 'service', svc: 'playground', cost: 2.5, months: 2, shape: 'pin', src: null, note: 'Дитячий або спортивний майданчик.' },
  { id: 'pharmacy', title: 'Аптека', group: 'service', svc: 'pharmacy', cost: 0, months: 3, shape: 'pin', minPeople: 1500, src: null, note: 'Відкриває бізнес, якщо в межах 500 м живе від 1 500 людей.' },
  { id: 'grocery', title: 'Продукти', group: 'service', svc: 'grocery', cost: 0, months: 5, size: [30, 22], shape: 'pavilion', floors: 1, minPeople: 1000, src: null, note: 'Відкриває бізнес, якщо в межах 500 м живе від 1 000 людей.' },
  { id: 'recycling', title: 'Сортування', group: 'service', svc: 'recycling', cost: 0.3, months: 1, shape: 'pin', src: null, note: 'Контейнери для роздільного збору.' },

  { id: 'park', title: 'Парк, сквер', group: 'land', svc: 'park', cost: 20, months: 8, src: null, note: 'Обведіть ділянку. Від 1 га це парк, менше — сквер: він додає зелені, але не закриває потребу в парку.' },
  { id: 'path', title: 'Стежка, місток', group: 'land', cost: 12, months: 3, src: null, note: 'Проведіть лінію: гра перерахує пішохідні шляхи. Над водою, колією і шосе стежка стає містком.' },
  { id: 'stop', title: 'Зупинка', group: 'land', svc: 'stop', cost: 1.5, months: 2, shape: 'pin', src: null, note: 'Зупинка наземного транспорту. Маршрути й розклад гра не моделює.' },
  { id: 'metro', title: 'Метро', group: 'land', svc: 'metro', cost: 6895, months: 60, size: [30, 14], shape: 'pavilion', floors: 1, src: 'договір на дві станції до Виноградаря, 13,79 млрд грн, 2024', note: 'Одна станція з перегоном. Ставте недалеко від наявної лінії: глибину й тунелі гра не рахує.' },
];
export const toolOf = (id: string) => TOOLS.find((t) => t.id === id)!;
/** Місток, млн грн за метр: 35 млн за надземний перехід завдовжки ≈ 60 м (оцінка з новин 2025 року). */
export const BRIDGE_M = 0.58;
/** Перепрофілювання наявної будівлі дешевше за нову. */
export const CONVERT_SHARE = 0.6;

/** Скільки разів на день мешканець іде до послуги — для пішохідних потоків (припущення). */
export const TRIPS: Record<string, number> = {
  stop: 0.55, grocery: 0.45, park: 0.2, metro: 0.3, school: 0.135, kindergarten: 0.07, playground: 0.08, pharmacy: 0.06, clinic: 0.02,
};

/** Вагомість складових якості життя, разом 1. */
export const QUALITY = { needs: 0.7, green: 0.12, places: 0.1, density: 0.08 } as const;
/** Зелень у радіусі 300 м, з якої складова «зелень» повна, % площі. */
export const GREEN_FULL = 50;

export type Goal =
  | { kind: 'within'; svc: string; value: number }       // частка мешканців у межах норми
  | { kind: 'people'; value: number }                    // приріст мешканців від початку
  | { kind: 'quality'; delta: number }                   // якість життя відносно початку
  | { kind: 'places' }                                   // місць у садках і школах вистачає
  | { kind: 'needs'; value: number };                    // послуг у нормі на мешканця, з 13

export interface Mission {
  id: string; title: string; text: string; hint: string;
  district: string | null;                               // район ГІС; null — усе місто
  view: [number, number, number];                        // куди показати карту: довгота, широта, масштаб
  money: number; months: number | null; goals: Goal[];
}
export const MISSIONS: Mission[] = [
  { id: 'gardens', title: 'Садок біля дому', district: 'Печерський', view: [30.5515, 50.4125, 15.1], money: 1200, months: 60,
    text: 'У Печерському районі пішки в межах норми до садка живе менш як третина людей. Підніміть цю частку до 45 % за п’ять років.',
    hint: 'Почніть із лінзи «Садок»: помаранчеві й червоні будинки чекають на вас.', goals: [{ kind: 'within', svc: 'kindergarten', value: 0.45 }, { kind: 'quality', delta: 0 }] },
  { id: 'metro', title: 'Метро на Троєщину', district: 'Деснянський', view: [30.6, 50.512, 13.6], money: 13_900, months: 96,
    text: 'Грошей вистачить на дві станції. Поставте їх так, щоб до метро в межах кілометра жило не менш як 25 % Деснянського району.',
    hint: 'Стежки й проходи дворами теж наближають станцію.', goals: [{ kind: 'within', svc: 'metro', value: 0.25 }] },
  { id: 'factory', title: 'Квартал замість промзони', district: 'Голосіївський', view: [30.5715, 50.3985, 15], money: 700, months: 84,
    text: 'Оселіть на Теличці й довкола 8 000 нових мешканців, але щоб місць у садках і школах вистачало, а якість життя в районі не впала.',
    hint: 'Розчистіть ділянку, поставте квартал, а гроші з податків вкладайте в садок і школу.', goals: [{ kind: 'people', value: 8000 }, { kind: 'places' }, { kind: 'quality', delta: 0 }] },
  { id: 'green', title: 'Парк на кожен день', district: 'Шевченківський', view: [30.474, 50.4655, 15], money: 600, months: 72,
    text: 'До парку від 1 га в межах 300 м пішки живе трохи більш як третина Шевченківського району. Доведіть до 45 %.',
    hint: 'Промислові й гаражні ділянки можна розчистити під парк. Вхід важить: проведіть до нього стежку.', goals: [{ kind: 'within', svc: 'park', value: 0.45 }] },
  { id: 'free', title: 'Вільне будівництво', district: null, view: [30.5165, 50.4525, 15.2], money: Infinity, months: null,
    text: 'Увесь Київ, необмежений бюджет, будівництво миттєве. Перевіряйте будь-які ідеї.', hint: '', goals: [] },
];
