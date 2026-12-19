# HTTPS-проксі живих даних (Cloudflare Worker)

Статична версія двійника (GitHub Pages) відкривається по HTTPS, а фід положень транспорту міста працює лише
по HTTP на IP-адресі (`http://193.23.225.214:732/api/realtime`). Браузер блокує такі запити зі сторінки HTTPS,
тому на сайті транспорт показано як РЕЗЕРВ. Проксі `workers/realtime-proxy` бере фід на сервері Cloudflare
і віддає його сайту по HTTPS:

| Адреса | Що повертає |
|---|---|
| `GET /vehicles` | положення транспорту: GTFS-RT → компактний JSON (`fields` + масиви), CORS для сайту; кеш 8 с, при збої фіду до 2 хв — останні дані з `stale: true` |
| `GET /alert` | стан повітряної тривоги в Києві з alerts.in.ua, якщо задано секрет `ALERTS_IN_UA_TOKEN` (інакше `configured: false`, сайт показує заглушку); кеш 30 с |
| `GET /health` | стан і налаштування (без секретів) |

Розбір protobuf написано без залежностей (`src/gtfsrt.js`). Тести (`npm test` у `workers/realtime-proxy`)
перевіряють розбір на зразковому фіді й відповіді проксі без мережі.

## Що потрібно зробити один раз (власник репозиторію)

1. Зареєструватися в Cloudflare (безкоштовний план): https://dash.cloudflare.com/sign-up
2. У панелі відкрити **Workers & Pages** — так створюється піддомен `*.workers.dev` (якщо панель попросить, вказати назву).
3. **My Profile → API Tokens → Create Token**, шаблон **Edit Cloudflare Workers**, у «Account Resources» — свій
   обліковий запис → Create Token → скопіювати токен.
4. Скопіювати **Account ID** (на головній сторінці облікового запису або в Workers & Pages, праворуч).
5. У GitHub: репозиторій → **Settings → Secrets and variables → Actions → New repository secret**:
   `CLOUDFLARE_API_TOKEN` і `CLOUDFLARE_ACCOUNT_ID`.
6. **Actions → GitHub Pages → Run workflow**. Крок `worker` розгорне проксі й покаже його адресу
   (`HTTPS-проксі: https://kdt-realtime.<піддомен>.workers.dev`), а збірка сайту підставить її сама.
   Шар «Транспорт у реальному часі» на сайті стане LIVE.

Необов'язково — живий стан тривоги: отримати токен alerts.in.ua за формою https://alerts.in.ua/api-request
і додати секрет репозиторію `ALERTS_IN_UA_TOKEN` (Worker зберігає його як свій секрет, у браузер він не
потрапляє). Для локального API-шлюзу той самий токен задається змінною `KDT_ALERTS_IN_UA_TOKEN`.

## Обмеження

* Безкоштовний план Cloudflare — 100 тис. запитів на добу; відкрита вкладка сайту з увімкненим шаром робить
  ~4 запити на хвилину (оновлення кожні 15 с), тож запасу вистачає на сотні годин переглядів на добу.
* Порт 732 у `fetch()` Worker враховує з дати сумісності 2024-09-02 (`compatibility_date` у `wrangler.toml` не знижувати).
* Якщо фід міста не приймає з'єднань з мереж Cloudflare, `/vehicles` поверне помилку (`/health` при цьому
  відповідає) — тоді проксі треба розмістити на сервері в Україні; адресу можна задати змінною
  репозиторію `REALTIME_PROXY_URL` без зміни коду.
* Ручне розгортання без GitHub Actions: `cd workers/realtime-proxy && npx wrangler login && npx wrangler deploy`,
  потім адресу — у змінну репозиторію `REALTIME_PROXY_URL`.
