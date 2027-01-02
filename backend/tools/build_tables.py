"""Таблиці відкритих даних міста для вкладки «Дані» і для завантаження (CSV, GeoJSON, JSON).

Портал даних Києва не дозволяє звернень із браузера (немає CORS), а його набори мають різні формати й назви полів.
Інструмент забирає набори з порталу й ГІС Києва, лишає корисні людині поля з українськими назвами, додає координати
(за адресою, якщо в наборі їх немає) і район та пише по файлу `frontend/public/open-data/<id>.json`:

    {"format": "kdt-table/1", "id", "title", "topic", "about", "source_name", "source_url",
     "snapshot_at", "updated_at", "until"?, "count",
     "main": <стовпець-назва>, "facet": <стовпець для діаграми й відбору>, "sort": [<стовпець>, 1|-1],
     "columns": [{"id", "title", "type": text|num|flag|date|dates|url|time, "unit"?, "hint"?}],
     "data": {<стовпець>: [значення…] | {"dict": [унікальні…], "idx": [номери…]}},
     "lon": [градуси × 1e5 або null], "lat": […], "building": [objectid будинку в ГІС або null]}

`lon`, `lat`, `building` є лише там, де мають сенс. `index.json` — перелік таблиць, `homes.json` — що саме відомо
про окремі будинки (програма енергоефективності, дерева під видалення) для паспорта будинку.

Персональних даних у файлах немає: імена голів ОСББ, авторів петицій, керівників закладів, телефони й пошта
не потрапляють у вибірку, а `clean()` прибирає телефони й адреси пошти з вільного тексту. Це перевіряє тест.

Файл переписується, лише якщо змінилися самі дані; недоступне джерело лишає попередній файл.

Запуск: .venv/bin/python -m tools.build_tables [id …]
"""
from __future__ import annotations

import csv
import io
import json
import re
import sys
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from typing import Any, Callable
from urllib.parse import quote
from zoneinfo import ZoneInfo

import httpx
import shapely
from shapely.geometry import shape

from app.config import BASE_DIR, settings

OUT = BASE_DIR.parent.parent / "frontend" / "public" / "open-data"
FORMAT = "kdt-table/1"
SCALE = 100_000                       # координати: крок 1e-5° ≈ 1 м
PORTAL = "https://data.kyivcity.gov.ua"
GIS = settings.arcgis_base.rsplit("/", 1)[0]
KYIV = ZoneInfo("Europe/Kyiv")
STAMPS = {"snapshot_at", "updated_at"}
TOPICS = {"transport": "Транспорт", "daily": "Побут", "leisure": "Культура і спорт", "nature": "Зелень", "housing": "Житло",
          "education": "Освіта", "participation": "Участь"}

client = httpx.Client(timeout=120, follow_redirects=True, headers={"User-Agent": "kyiv-digital-twin/0.8 (open data snapshot)"})
Row = dict[str, Any]


# ------------------------------------------------------------------ джерела
def get(url: str, **params: Any) -> httpx.Response:
    for attempt in range(4):
        try:
            r = client.get(url, params=params or None)
            r.raise_for_status()
            return r
        except httpx.HTTPError:
            if attempt == 3:
                raise
            time.sleep(2 * (attempt + 1))
    raise AssertionError


def portal(resource: str) -> tuple[list[Row], str]:
    """Ресурс порталу (CSV, JSON або GeoJSON) → рядки й дата зміни. Геометрія GeoJSON — у полі `_g`."""
    meta = get(f"{PORTAL}/api/action/resource_show", id=resource).json()["result"]
    body = get(quote(meta["url"], safe=":/?=&%")).content
    updated = str(meta.get("last_modified") or meta.get("created") or "")[:10]
    try:
        text = body.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = body.decode("cp1251")
    if text.lstrip()[:1] not in "[{":
        head = text[:2000]
        return list(csv.DictReader(io.StringIO(text), delimiter=";" if head.count(";") > head.count(",") else ",")), updated
    data = json.loads(text)
    if isinstance(data, dict) and "features" in data:
        return [{**f["properties"], "_g": f.get("geometry")} for f in data["features"]], updated
    if isinstance(data, dict):
        data = next(v for v in data.values() if isinstance(v, list))
    return data, updated


def gis(path: str, fields: str = "*", where: str = "1=1", geometry: str = "full") -> list[Row]:
    """Шар ГІС Києва сторінками; geometry: full | none | centroid."""
    out: list[Row] = []
    while True:
        q = {"where": where, "outFields": fields, "orderByFields": "objectid", "resultOffset": len(out), "resultRecordCount": 2000,
             "outSR": 4326, "geometryPrecision": 6, "f": "json" if geometry != "full" else "geojson"}
        if geometry != "full":
            q["returnGeometry"] = "false"
        if geometry == "centroid":
            q["returnCentroid"] = "true"
        d = get(f"{GIS}/{quote(path)}/query", **q).json()
        if "error" in d:
            raise RuntimeError(f"ГІС {path}: {d['error']}")
        page = [{**f["properties"], "_g": f.get("geometry")} if geometry == "full" else {**f["attributes"], "_c": f.get("centroid")}
                for f in d["features"]]
        out += page
        if len(page) < 2000:
            return out


# ------------------------------------------------------------------ значення
PHONE = re.compile(r"(?:\+?38)?[\s(-]*0\d{2}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}\b")
LATIN = str.maketrans("ABCEHIKMOPTXaceiopxy", "АВСЕНІКМОРТХасеіорху")
MIXED = re.compile(r"\b[ABCEHIKMOPTXaceiopxy](?=[а-яіїєґ’]{2})")   # «Cпортивний» з латинською C на початку слова
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")


def clean(v: Any) -> str | None:
    """Текст для показу: без зайвих пробілів, порожніх позначок, телефонів і пошти."""
    if v is None:
        return None
    s = re.sub(r"\s+", " ", str(v).replace("\xa0", " ")).strip(" ;,")
    if s.lower() in {"", "null", "none", "-", "—", "невідомо", "н/д"}:
        return None
    s = EMAIL.sub("", PHONE.sub("", s)).strip(" ;,")
    s = re.sub(r'"([^"]+)"', r"«\1»", re.sub(r"(?<=\w)'(?=\w)", "’", s))
    return MIXED.sub(lambda m: m.group(0).translate(LATIN), s) or None


def num(v: Any) -> float | int | None:
    s = re.sub(r"[^\d.,-]", "", str(v if v is not None else "")).replace(",", ".")
    try:
        n = round(float(s), 4)
    except ValueError:
        return None
    return int(n) if n == int(n) else n


def flag(v: Any) -> int | None:
    s = str(v).strip().lower()
    return 1 if s in {"1", "true", "так"} else 0 if s in {"0", "false", "ні"} else None


def day(v: Any) -> str | None:
    """Дата ISO; мітки часу ГІС — у мілісекундах."""
    if v in (None, ""):
        return None
    if re.fullmatch(r"\d{12,13}", str(v)):
        return datetime.fromtimestamp(int(v) / 1000, KYIV).date().isoformat()
    m = re.match(r"\d{4}-\d{2}-\d{2}", str(v))
    return m.group(0) if m else None


def address(r: Row) -> str | None:
    return ", ".join(x for x in (clean(r.get("addressThoroughfare")), clean(r.get("addressLocatorDesignator"))) if x) or None


# ------------------------------------------------------------------ місце: координати, район, будинок
def street_key(s: str | None) -> frozenset[str]:
    """Назва вулиці без типу, порядку слів, апострофів: «просп. Академіка Глушкова» = «Глушкова Академіка»."""
    s = (s or "").lower().replace("ґ", "г")
    s = re.sub(r"[ʼ’'`]", "", s)
    s = re.sub(r"\b(вул|вулиця|просп|проспект|пров|провулок|б-р|бульв|бульвар|пл|площа|шосе|узвіз|наб|набережна|дорога|проїзд|лінія|тупик|алея|майдан)\b\.?", " ", s)
    return frozenset(re.sub(r"[^а-яіїє0-9]", " ", s).split())


def number_key(s: str | None) -> str:
    s = (s or "").upper().translate(LATIN)
    s = re.split(r"[;,]", s)[0]
    return re.sub(r"КОРП(?:УС)?\.?", "К", re.sub(r"[\s№-]", "", s))


@dataclass
class Places:
    """Адреси будинків і межі районів із ГІС Києва: щоб поставити рядок таблиці на карту."""
    buildings: dict[tuple[frozenset[str], str], tuple[int, float, float]]
    streets: dict[str, set[frozenset[str]]]
    names: list[str]
    polygons: list[Any]
    tree: shapely.STRtree = field(init=False)

    def __post_init__(self) -> None:
        self.tree = shapely.STRtree(self.polygons)

    def district(self, lon: float, lat: float) -> str | None:
        hit = self.tree.query(shapely.Point(lon, lat), predicate="within")
        return self.names[hit[0]] if len(hit) else None

    def find(self, street: str | None, number: str | None) -> tuple[int, float, float] | None:
        """Будинок за адресою. Коротку назву вулиці («вул. Закревського») приймаємо, лише якщо вона однозначна."""
        key, no = street_key(street), number_key(number)
        if not key or not no:
            return None
        keys = [key]
        if key not in self.streets.get(next(iter(key)), ()):  # точної назви немає: шукаємо єдину, що містить усі слова
            keys = list(set.intersection(*(self.streets.get(w, set()) for w in key)))
            if len(keys) != 1:
                return None
        for n in (no, no.split("/")[0]):
            if hit := self.buildings.get((keys[0], n)):
                return hit
        return None


@lru_cache(1)
def places() -> Places:
    rows = gis("KYIV_API/Адреси_полі/FeatureServer/0", "objectid,street_name,num_addr", "street_name IS NOT NULL AND num_addr IS NOT NULL", "centroid")
    b: dict[tuple[frozenset[str], str], tuple[int, float, float]] = {}
    streets: dict[str, set[frozenset[str]]] = defaultdict(set)
    for r in rows:
        k = street_key(r["street_name"])
        if not k or not r["_c"]:
            continue
        b.setdefault((k, number_key(r["num_addr"])), (r["objectid"], r["_c"]["x"], r["_c"]["y"]))
        for w in k:
            streets[w].add(k)
    d = [r for r in gis("KYIV_API/Адреси_полі/FeatureServer/1", "name") if r["_g"]]
    return Places(b, streets, [district_name(r["name"]) or r["name"] for r in d], [shape(r["_g"]) for r in d])


def district_name(v: Any) -> str | None:
    s = clean(v)
    return re.sub(r"\s*(район|р-н)\.?$", "", s, flags=re.I) if s else None


def locate(rows: list[Row], *, geocode: tuple[str, str] | None = None) -> list[Row]:
    """Додає `_lon`, `_lat`, `_b` (будинок) і `district`, якщо їх немає. Джерела: lat/lon рядка, геометрія, адреса."""
    for r in rows:
        src = r.pop("_src")
        lon = num(src.get("lon") or src.get("lng"))
        lat = num(src.get("lat"))
        if src.get("_g"):
            c = shapely.make_valid(shape(src["_g"])).centroid
            lon, lat = c.x, c.y
        if geocode and (hit := places().find(src.get(geocode[0]), src.get(geocode[1]))):
            r["_b"] = hit[0]
            if lon is None:
                lon, lat = hit[1], hit[2]
        if lon is not None and lat is not None and 29.9 < lon < 31.2 and 50.1 < lat < 50.8:
            r["_lon"], r["_lat"] = lon, lat
        if "district" in r and not r["district"] and "_lon" in r:
            r["district"] = places().district(r["_lon"], r["_lat"])
    return rows


# ------------------------------------------------------------------ опис таблиць
@dataclass
class Table:
    id: str
    title: str
    topic: str
    about: str
    source_name: str
    source_url: str
    columns: list[tuple]                       # (id, назва, тип[, одиниця[, пояснення]])
    build: Callable[[], tuple[list[Row], str]]  # рядки й дата оновлення джерела
    facet: str | None = None
    sort: tuple[str, int] | None = None
    main: str = "name"


TABLES: list[Table] = []


def table(id: str, title: str, topic: str, about: str, source: str, columns: list[tuple], **kw: Any):
    """Реєструє таблицю; source — назва набору порталу (dataset/…) або шлях шару ГІС."""
    url = f"{PORTAL}/dataset/{source}" if "/" not in source else f"{GIS}/{quote(source)}"
    name = "Портал відкритих даних Києва" if "/" not in source else "ГІС Києва"

    def wrap(fn: Callable[[], tuple[list[Row], str]]):
        TABLES.append(Table(id, title, topic, about, name, url, columns, fn, **kw))
        return fn
    return wrap


DISTRICT = ("district", "Район", "text")

# ---- транспорт


@table("stops_access", "Зупинки: чи зручні й доступні", "transport",
       "Обстеження діючих зупинок наземного транспорту: навіс, сидіння, табло, доступ без перешкод, висота посадкового майданчика.",
       "Transport/Параметри_інклюзивності_зупинки/MapServer/0",
       [("name", "Зупинка", "text"), DISTRICT, ("free", "Підхід без перешкод", "flag"),
        ("raised", "Високий майданчик", "flag", None, "Посадковий майданчик 20–25 см, урівень із низькою підлогою транспорту"),
        ("tactile", "Тактильна смуга", "flag", None, "Попереджувальна смуга біля краю посадкового майданчика"),
        ("cover", "Навіс", "flag"), ("seat", "Сидіння", "flag"), ("board", "Табло прибуття", "flag"),
        ("light", "Освітлення", "flag"), ("bin", "Урна", "flag"), ("code", "Код зупинки", "text")], facet="district", sort=("name", 1))
def stops_access():
    f = {"free": "nocrossbarrier", "raised": "hpm", "tactile": "takwarningline", "cover": "buscover", "seat": "busseat", "board": "timedesk",
         "light": "streetlight", "bin": "trash"}
    src = gis("Transport/Параметри_інклюзивності_зупинки/MapServer/0", ",".join(["objectid", "name", "code", "actual", "last_edited_date", *f.values()]))
    src = [r for r in src if str(r["actual"]) == "1"]
    rows = [{"_src": r, "name": clean(r["name"]), "district": None, "code": r["code"], **{k: flag(r[c]) for k, c in f.items()}} for r in src]
    return locate(rows), max(day(r["last_edited_date"]) or "" for r in src)


@table("metro", "Станції метро: години й доступність", "transport",
       "Коли відкриваються й зачиняються станції, скільки вестибюлів працює, де є ліфт, ескалатор і тактильні смуги.",
       "Transport/KyivMetro/FeatureServer/5",
       [("name", "Станція", "text"), ("line", "Лінія", "text"), ("open", "Відкриття", "time"), ("close", "Закриття", "time"),
        ("halls", "Працює вестибюлів", "num"), ("halls_all", "Усього вестибюлів", "num"), ("lift", "Ліфт", "flag"), ("escalator", "Ескалатор", "flag"),
        ("tactile", "Тактильні смуги", "flag"), ("sos", "Кнопка допомоги", "flag"), DISTRICT], facet="line", sort=("line", 1))
def metro():
    hours = {r["code1"]: r for r in gis("Transport/KyivMetro/FeatureServer/5", geometry="none")}
    src = [r for r in gis("Transport/Параметри_інклюзивності_зупинки/MapServer/2") if str(r["actual"]) == "1"]
    rows = []
    for r in src:
        h = hours.get(r["code1"], {})
        rows.append({"_src": r, "name": clean(r["name"]), "line": clean(r["line"]), "open": h.get("open_max"), "close": h.get("close_min"), "halls": num(h.get("halls_open")),
                     "halls_all": num(h.get("halls_cnt")), "lift": flag(r["elevator"]), "escalator": flag(r["escalator"]),
                     "tactile": flag(r["takelwarningline"]), "sos": flag(r["sosbutton"]), "district": None})
    return locate(rows), max(day(r["last_edited_date"]) or "" for r in src)


@table("metro_intervals", "Метро: інтервали за годинами", "transport",
       "Скільки чекати поїзд у різні години буднів і вихідних, у прямому й зворотному напрямку (хвилини:секунди).",
       "Transport/KyivMetro/FeatureServer/7",
       [("line", "Лінія", "text"), ("period", "Години", "text"), ("wd_to", "Будні, прямий", "text"), ("wd_back", "Будні, зворотний", "text"),
        ("we_to", "Вихідні, прямий", "text"), ("we_back", "Вихідні, зворотний", "text")], facet="line", main="period")
def metro_intervals():
    src = gis("Transport/KyivMetro/FeatureServer/7", geometry="none")
    span = lambda v: re.sub(r"\s*-\s*", "–", clean(v) or "") or None  # noqa: E731
    return [{"line": clean(r["line"]), "period": span(r["timeperiod"]), "wd_to": span(r["st_weekday"]), "wd_back": span(r["rv_weekday"]),
             "we_to": span(r["st_holiday"]), "we_back": span(r["rv_holiday"])} for r in src], ""


@table("city_train", "Міська електричка: розклад", "transport", "Усі відправлення поїздів Київської кільцевої електрички за станціями й напрямками.",
       "Transport/KyivCityExpress/FeatureServer/3",
       [("name", "Станція", "text"), ("departure", "Відправлення", "time"), ("arrival", "Прибуття", "time"), ("direction", "Напрямок", "text"),
        ("route", "Маршрут", "text"), ("days", "Дні", "text"), ("train", "Поїзд", "text")], facet="direction", sort=("departure", 1))
def city_train():
    at = {r["code1"]: r for r in gis("Transport/KyivCityExpress/FeatureServer/0", "objectid,code1,name")}
    by_name = {r["name"]: r for r in at.values()}
    rows = [{"_src": at.get(r["code1"]) or by_name.get(r["name"]) or {}, "name": clean(r["name"]), "departure": r["departure"] or None, "arrival": r["arrival"] or None,
             "direction": clean(r["napryamok"]), "route": clean(r["num_route"]), "days": clean(r["type"]), "train": clean(r["train"])}
            for r in gis("Transport/KyivCityExpress/FeatureServer/3", geometry="none") if str(r["actual"]) == "1"]
    return locate(rows), ""


@table("ticket_machines", "Де купити й поповнити картку", "transport", "Автомати самообслуговування: чи продають транспортну картку і чи приймають оплату банківською карткою.",
       "Transport/PTKS_v4_locations/FeatureServer/0",
       [("name", "Де стоїть", "text"), DISTRICT, ("machines", "Автоматів", "num"), ("sell", "Продає картку", "flag"), ("bank", "Оплата карткою", "flag")],
       facet="district", sort=("name", 1))
def ticket_machines():
    rows = [{"_src": r, "name": clean(r["location"]), "district": None, "machines": num(r["ptks_cnt"]), "sell": flag(r["tk_purch"]), "bank": flag(r["paym_bank"])}
            for r in gis("Transport/PTKS_v4_locations/FeatureServer/0")]
    return locate(rows), ""


@table("parking", "Паркувальні майданчики", "transport", "Міські й приватні майданчики: тарифна зона, ціна за годину, кількість місць, місця для пільгових категорій.",
       "dani-pro-parkuvannia-zokrema-rozmishchennia-maidanchykiv-ikh-operatoriv-obladnannia-ta-dep-transport",
       [("name", "Місце", "text"), DISTRICT, ("cars", "Місць", "num"), ("reserved", "З них пільгових", "num"), ("zone", "Тарифна зона", "text"),
        ("price", "Ціна за годину", "num", "грн", "Порожньо, якщо ціну визначає власник або вона невідома"), ("mode", "Коли працює", "text"), ("operator", "Хто утримує", "text")],
       facet="district", sort=("cars", -1))
def parking():
    src, updated = portal("5f34f3aa-c9de-4415-8419-3adb7561c4a3")
    modes = {"денна": "вдень", "нічна": "вночі", "цілодобовий": "цілодобово", "цілодобова": "цілодобово"}
    rows = []
    for r in src:
        if str(r["na_karti"]).strip() != "Так":
            continue  # решта записів — проєктні й недіючі майданчики
        price = str(r["price_t"] or "").strip()
        op = clean(r["subject"])
        if op and re.search(r"суб.?єкт господарювання|ФОП|фізична особа", op, re.I):
            op = "приватний оператор"
        rows.append({"_src": r, "name": clean(r["p_name"]), "district": None, "cars": num(r["cars"]), "reserved": num(r["privilege"]),
                     "zone": f"{r['p_zone']} зона" if r["p_zone"] else None, "price": 0 if "безкоштовно" in price else num(price) if re.match(r"\d", price) else None,
                     "mode": modes.get(str(r["p_mode"]).strip()), "operator": op})
    return locate(rows), updated


# ---- побут


@table("fairs", "Ярмарки: де й коли", "daily", "Заплановані сільськогосподарські ярмарки. У таблиці лише дати, що ще попереду.",
       "vidomosti-pro-iarmarky-strok-provedennia-mistse-kilkist-ta-vartist-mists-orhanizatoriv--dep-industry",
       [("name", "Адреса", "text"), DISTRICT, ("dates", "Найближчі дати", "dates")], facet="district", sort=("dates", 1))
def fairs():
    src, updated = portal("40b334b7-e4e5-4741-89f1-044a67f7e23f")
    first = datetime.now(KYIV).date().replace(day=1).isoformat()   # минулі дні поточного місяця ховає браузер: файл не міняється щоночі
    where: dict[str, Row] = {}
    for r in src:
        d = day(r["date_release"])
        if not d or d < first or r["status_text"] != "Запланований":
            continue
        name = clean(r["address_kd"] or r["address"])
        where.setdefault(name, {"_src": r, "name": name, "district": district_name(r["district"]), "dates": set()})["dates"].add(d)
    return locate([{**r, "dates": ",".join(sorted(r["dates"]))} for r in where.values()]), updated


@table("christmas_trees", "Ялинки: ярмарки й здати на переробку", "daily", "Де купити ялинку до свят і куди принести її в січні, щоб перетворили на тирсу.",
       "vidomosti-pro-rozmishchennia-ialynkovykh-iarmarkiv-ta-punktiv-pryiomu-novorichnykh-ialynok-u--aparat",
       [("name", "Місце", "text"), DISTRICT, ("kind", "Що тут", "text"), ("since", "Від", "date"), ("till", "До", "date"), ("hours", "Години", "text")],
       facet="kind", sort=("till", 1))
def christmas_trees():
    rows: list[Row] = []
    updated = ""
    for res, kind in (("b86a32d6-4dc8-4568-aaa3-4928e35f4d71", "ярмарок ялинок"), ("cc40f52a-275a-4f9a-ba85-24682cfb0b57", "приймання на переробку")):
        src, u = portal(res)
        updated = max(updated, u)
        for r in src:
            name = clean(r.get("christmasTreeRecyclingDropOffLocation")) or address(r) or clean(r["addressDescription"])
            rows.append({"_src": r, "name": name, "district": district_name(r["addressPostDistrict"]), "kind": kind, "since": day(r["dateStart"]), "till": day(r["dateEnd"]),
                         "hours": clean(r.get("schedule"))})
    return locate(rows), updated


@table("toilets", "Громадські вбиральні", "daily", "Комунальні вбиральні: ціна, години, чи пристосовані для людей на кріслі колісному, чи є сповивальний столик.",
       "dani-pro-rozmishchennia-hromadskykh-vbyralen-komunalnoi-vlasnosti-dep-zhki",
       [("name", "Адреса", "text"), DISTRICT, ("price", "Ціна", "num", "грн"), ("hours", "Години", "text"), ("access", "Доступна для МГН", "flag", None, "Маломобільні групи населення"),
        ("baby", "Сповивальний столик", "flag"), ("payment", "Оплата", "text"), ("note", "Примітка", "text")], facet="district", sort=("name", 1))
def toilets():
    src, updated = portal("97984d5d-5b67-4932-923a-ebe1f613e76d")
    rows = [{"_src": r, "name": ", ".join(x for x in (address(r), clean(r["addressDescription"])) if x), "district": None, "price": num(r["price"]), "hours": clean(r["openingHours"]),
             "access": int(bool(clean(r["availabilityType"]))), "baby": int(bool(clean(r["additinalFacilities"]))), "payment": (clean(r["paymentType"]) or "").lower() or None,
             "note": ". ".join(dict.fromkeys(x for x in (clean(r["description"]), clean(r["availabilityRestriction"])) if x)) or None} for r in src]
    return locate(rows), updated


# ---- культура і спорт


@table("culture", "Музеї, бібліотеки, театри", "leisure", "Міські заклади культури й мистецькі школи: години, вільний Wi-Fi, дні безкоштовного відвідування, квитки.",
       "perelik-zakladiv-kultury-ta-zakladiv-osvity-sfery-kultury-dep-culture",
       [("name", "Заклад", "text"), ("kind", "Тип", "text"), DISTRICT, ("address", "Адреса", "text"), ("hours", "Години", "text"), ("free", "Безкоштовні дні", "text"),
        ("wifi", "Wi-Fi", "flag"), ("reading", "Читальна зала", "flag"), ("site", "Сайт", "url"), ("tickets", "Квитки", "url")], facet="kind", sort=("name", 1))
def culture():
    src, updated = portal("0b282ac7-e841-466b-a916-f5107618456e")
    link = lambda v: v.strip() if v and re.match(r"https?://\S+$", v.strip()) else None  # noqa: E731
    rows = [{"_src": r, "name": clean(r["institutionName"]), "kind": clean(r["institutionType"]), "district": district_name(r["addressPostDistrict"]), "address": address(r),
             "hours": clean(r["openingHours"]), "free": clean(r["freeVisitingDays"]), "wifi": flag(r["hasFreeWifi"]), "reading": flag(r["hasReadingRoom"]), "site": link(r["homepage"]),
             "tickets": link(r["ticketsUrl"])} for r in src]
    return locate(rows), updated


@table("sport_grounds", "Спортивні майданчики", "leisure", "Де позайматися просто неба і чи пристосований майданчик для людей з інвалідністю.",
       "dani-pro-dytiachi-sportyvni-ta-inshi-maidanchyky-dlia-dozvillia-ta-vidpochynku-shcho-perebuva-aparat",
       [("name", "Майданчик", "text"), DISTRICT, ("address", "Адреса", "text"), ("access", "Для людей з інвалідністю", "flag"), ("owner", "Закріплено за", "text")],
       facet="district", sort=("name", 1))
def sport_grounds():
    src, updated = portal("866aa611-ceaa-4937-a168-2a0e9240b2d1")
    rows = [{"_src": r, "name": clean(r["name"]), "district": district_name(r["district"]), "address": short_address(r["address"]), "access": flag(r["peopleDisabilities"]),
             "owner": clean(r["fixed"])} for r in src]
    return locate(rows), updated


@table("sport_schools", "Спортивні школи", "leisure", "Дитячо-юнацькі спортивні школи міста за типом.", "perelik-sportyvnykh-shkil-dep-sport",
       [("name", "Школа", "text"), ("kind", "Тип", "text"), DISTRICT, ("address", "Адреса", "text")], facet="kind", sort=("name", 1))
def sport_schools():
    src, updated = portal("60475ad7-98da-4fa1-8bbd-b336ada8930e")
    rows = [{"_src": r, "name": clean(r["name"]), "kind": clean(r["type"]), "district": None, "address": short_address(r["address"])} for r in src]
    return locate(rows), updated


def short_address(v: Any) -> str | None:
    s = clean(v)
    return re.sub(r",?\s*Київ(, Україна)?(, \d{5})?.*$", "", s) or s if s else None


# ---- зелень


@table("parks", "Парки, сквери, зелені зони", "nature", "Об’єкти зеленого господарства: площа, хто доглядає, чи має ділянка рішення про статус або лише подане клопотання.",
       "Zelenbud/RZZK/FeatureServer/10",
       [("name", "Назва", "text"), ("kind", "Тип", "text"), DISTRICT, ("area", "Площа", "num", "га"), ("state", "Стан", "text"), ("address", "Де", "text"), ("keeper", "Хто доглядає", "text")],
       facet="kind", sort=("area", -1))
def parks():
    state = {"Існуючий об'єкт зеленого господарства": "існує", "Проєктна земельна ділянка (клопотання подано)": "подано клопотання на ділянку",
             "Об'єкт природно-заповідного фонду": "природно-заповідний фонд"}
    src = gis("Zelenbud/RZZK/FeatureServer/10", "objectid,class_obj,type_obj,name_obj,district_obj,location_obj,square_obj,right_obj,last_edited_date")
    rows = []
    for r in src:
        kind, where, name = clean(r["type_obj"]), clean(r["location_obj"]), (clean(r["name_obj"]) or "").strip('"«» ')
        rows.append({"_src": r, "name": name or f"{kind}, {where}", "kind": (kind or "").lower() or None, "district": district_name(r["district_obj"]), "area": num(r["square_obj"]),
                     "state": state.get(r["class_obj"], clean(r["class_obj"])), "address": where, "keeper": clean(r["right_obj"])})
    return locate(rows), max(day(r["last_edited_date"]) or "" for r in src)


@table("nature_monuments", "Природно-заповідний фонд", "nature", "Вікові дерева, заказники й парки-пам’ятки, які охороняє закон, з рішенням про статус.",
       "Zelenbud/RZZK/FeatureServer/3",
       [("name", "Назва", "text"), ("kind", "Тип", "text"), DISTRICT, ("address", "Де", "text"), ("area", "Площа", "num", "га"), ("decision", "Рішення", "text")], facet="district", sort=("name", 1))
def nature_monuments():
    a = [{"_src": r, "name": clean(r["name_tree"]), "kind": "пам’ятка природи", "district": district_name(r["district_tree"]), "address": clean(r["loc_tree"]), "area": None, "decision": clean(r["decision_tree"])}
         for r in gis("Zelenbud/RZZK/FeatureServer/3", "objectid,name_tree,district_tree,loc_tree,decision_tree")]
    b = [{"_src": r, "name": clean(r["name_obj"]) or clean(r["location_obj"]), "kind": (clean(r["type_obj"]) or "територія").lower(), "district": district_name(r["district_obj"]), "address": clean(r["location_obj"]),
          "area": num(r["square_obj"]), "decision": clean(r["decision_status"])}
         for r in gis("Zelenbud/RZZK/FeatureServer/5", "objectid,type_obj,name_obj,district_obj,location_obj,square_obj,decision_status")]
    return locate(a + b), ""


@table("trees_removal", "Дерева під видалення за актами", "nature",
       "Акти обстеження зелених насаджень від січня 2025: скільки дерев дозволено зрізати за адресою, які й чому. Акт не означає, що дерево вже зрізали.",
       "dani-pro-zeleni-nasadzhennia-shcho-pidliahaiut-vyd",
       [("name", "Адреса або об’єкт", "text"), DISTRICT, ("cut", "Зрізати дерев", "num"), ("keep", "Зберегти чи пересадити", "num"), ("reason", "Головна причина", "text"),
        ("species", "Найбільше", "text"), ("last", "Останній акт", "date"), ("act", "Номер акта", "text")], facet="reason", sort=("cut", -1))
def trees_removal():
    src, updated = portal("b4281a1c-ca1a-40ae-885c-d93e9fb0f508")
    group: dict[str, list[Row]] = defaultdict(list)
    for r in src:
        if r["type"] != "дерево":
            continue
        name = address(r) if clean(r["addressLocatorDesignator"]) else clean(r["addressObjectName"]) or address(r)
        if name:
            group[name].append(r)
    rows = []
    for name, acts in group.items():
        n: Counter[str] = Counter()
        species: Counter[str] = Counter()
        why: Counter[str] = Counter()
        for r in acts:
            k = int(num(r["value"]) or 0)
            cut = r["serviceType"] in ("Підлягає зрізуванню", "Підлягає видаленню")
            n["cut" if cut else "keep"] += k
            if cut:
                species[clean(r["species"]) or ""] += k
                why[re.split(r"[ ,(]", clean(r["condition"]) or "")[0]] += k
        last = max(acts, key=lambda r: r["issuedDate"])
        rows.append({"_src": acts[0], "name": name, "district": None, "cut": n["cut"], "keep": n["keep"] or None, "reason": next((w for w, _ in why.most_common(1) if w), None),
                     "species": next((s for s, _ in species.most_common(1) if s), None), "last": day(last["issuedDate"]), "act": clean(last["number"])})
    return locate(rows, geocode=("addressThoroughfare", "addressLocatorDesignator")), updated


@table("dogs", "Місця для вигулу собак", "nature", "Майданчики й зони вигулу, поїлки та контейнери для прибирання.", "dani-pro-mistseznakhodzhennia-zon-dlia-vyhulu-doma",
       [("name", "Де", "text"), DISTRICT, ("kind", "Що тут", "text"), ("area", "Площа", "num", "м²"), ("fence", "Огорожа", "flag"), ("bins", "Контейнер", "flag"), ("training", "Обладнання", "text")],
       facet="kind", sort=("name", 1))
def dogs():
    a, u1 = portal("ef645740-adb3-45e2-afcb-f399fa2f0c24")
    b, u2 = portal("06c76871-777f-430d-8f32-9bdadbcae412")
    name = lambda r: ", ".join(x for x in (address(r), clean(r["addressDescription"])) if x)  # noqa: E731
    rows = [{"_src": r, "name": name(r), "district": district_name(r["addressPostDistrict"]), "kind": "зона вигулу" if "вигулу" in r["label"] else "майданчик для собак", "area": num(r["area"]),
             "fence": flag(r["fance"]), "bins": flag(r["excrementContainers"]), "training": clean(r["trainingInfrastructure"])} for r in a]
    rows += [{"_src": r, "name": name(r), "district": district_name(r["addressPostDistrict"]), "kind": "поїлка" if "поїлка" in r["label"] else "контейнер для прибирання"} for r in b]
    return locate(rows), max(u1, u2)


# ---- житло


@table("energy", "Енергоефективність: будинки-переможці", "housing", "ОСББ і ЖБК, які виграли співфінансування міста на утеплення, інженерні мережі, вікна чи сонячні панелі.",
       "rezultaty-provedenykh-konkursiv-iz-realizatsii-enerhoefektyvnykh-zakhodiv-u-zhytlovykh-budy-dep-zhki",
       [("name", "Об’єднання", "text"), ("address", "Адреса", "text"), DISTRICT, ("year", "Рік", "text"), ("works", "Коштом міста", "text"), ("own", "Власним коштом", "text")],
       facet="year", sort=("year", -1))
def energy():
    src, updated = portal("0fea9b77-644e-4bf0-bf3a-a7a9d3ccfd89")
    rows = [{"_src": r, "name": clean(r["name"]), "address": address(r), "district": district_name(r["addressDistrict"]), "year": str(r["year"]), "works": clean(r["scopeBudget"]), "own": clean(r["scopeOwn"])} for r in src]
    return locate(rows, geocode=("addressThoroughfare", "addressLocatorDesignator")), updated


@table("tariffs", "Чинні тарифи на комунальні послуги", "housing", "Тепло, гаряча й холодна вода, водовідведення, побутові відходи: ціна для кожної групи споживачів і розпорядження, яким її встановлено.",
       "dani-pro-taryfy-na-komunalni-posluhy-iaki-zatverdzhuiutsia-orhanom-mistsevoho-samovriadu-dep-economy",
       [("name", "Послуга", "text"), ("consumer", "Для кого", "text"), ("price", "Тариф", "num", "грн"), ("unit", "За одиницю", "text"), ("provider", "Постачальник", "text"), ("since", "Діє від", "date"),
        ("act", "Розпорядження", "text"), ("url", "Документ", "url")], facet="consumer", sort=("since", -1))
def tariffs():
    src, updated = portal("ecb93010-cb10-4753-bae8-2ce3fe05ce66")
    return [{"name": clean(r["type"]), "consumer": clean(r["consumerType"]), "price": num(r["unitAmountValue"]), "unit": clean(r["unitName"]), "provider": clean(r["providerName"]), "since": day(r["validFrom"]),
             "act": f"№ {clean(r['legalActNumber'])}", "url": r["legalActUrl"] or None} for r in src if r["status"] == "Чинний"], updated


# ---- освіта


@table("vocational", "Професійні коледжі", "education", "Міські заклади професійної освіти: напрями, гуртожиток, дуальне навчання.", "dani-pro-zaklady-profesiinoi-profesiino-tekhnichnoi-osvity-dep-education",
       [("name", "Коледж", "text"), DISTRICT, ("address", "Адреса", "text"), ("fields", "Чого навчають", "text"), ("dormitory", "Гуртожиток", "flag"), ("dual", "Дуальна освіта", "flag")], facet="district", sort=("name", 1))
def vocational():
    src, updated = portal("1130c964-c340-474c-a793-e93e8ae4e356")
    short = lambda v: re.sub(r"^комунальний заклад професійної \(професійно-технічної\) освіти\s*", "", clean(v) or "", flags=re.I).strip("«»\" ")  # noqa: E731
    rows = [{"_src": r, "name": short(r["institutionName"]), "district": district_name(r["addressPostDistrict"]), "address": address(r), "fields": clean(r["specializationProfile"]), "dormitory": flag(r["hasDormitory"]),
             "dual": flag(r["isDualEducation"])} for r in src]
    return locate(rows, geocode=("addressThoroughfare", "addressLocatorDesignator")), updated


# ---- участь


@table("petitions", "Петиції: активні й підтримані", "participation", "Петиції до Київради, що збирають підписи зараз або набрали їх і отримали відповідь. Без авторів і підписантів.",
       "dani-pro-elektronni-petytsii-zokrema-osib-shcho-ikh-pidpysaly-ta-rezultaty-rozhliadu-gioc",
       [("name", "Петиція", "text"), ("kind", "Тема", "text"), ("status", "Стан", "text"), ("votes", "Підписів", "num"), ("since", "Подано", "date"), ("url", "Сторінка", "url")], facet="kind", sort=("since", -1))
def petitions():
    src, updated = portal("be62b7cf-cbfb-4b2f-8235-e51594fa910f")
    rows = []
    for r in src:
        status = clean((r["status"] or "").replace("*", ""))
        if not status or status.startswith("Підписання завершено") or re.search(r"(?i:\bзвільн\w+)|[А-ЯІЇЄ][а-яіїє’']+ [А-ЯІЇЄ]\. ?[А-ЯІЇЄ]\.", r["title"]):
            continue  # петиції без підписів і ті, що стосуються конкретних людей, не показуємо
        rows.append({"name": clean(r["title"]), "kind": clean(r["kind"]), "status": status.lower(), "votes": num(r["count"]), "since": day(r["startDate"]), "url": r["url"]})
    return rows, updated


@table("polls", "Опитування в «Київ Цифровий»", "participation", "Як голосували кияни: підсумок за кожною відповіддю. Частка рахується від усіх голосів за питання.",
       "dani-pro-rezultaty-provedenykh-opytuvan-opublikovanykh-u-mobilnomu-zastosunku-kyiv-tsyfrovyi-gioc",
       [("name", "Питання", "text"), ("answer", "Відповідь", "text"), ("votes", "Голосів", "num"), ("share", "Частка", "num", "%"), ("poll", "Опитування", "text"), ("since", "Початок", "date"), ("till", "Кінець", "date")],
       facet="poll", sort=("since", -1))
def polls():
    src, updated = portal("9047eba8-559c-462c-a1e9-170e46a7fd39")
    q: dict[tuple[str, str], dict[str, Any]] = {}
    for r in src:
        poll = clean(r["pollTitle"].replace("?язан", "’язан"))
        if poll == "Голосування для ветеранів":
            continue  # відповіді — імена кандидатів
        k = q.setdefault((poll, clean(r["questionText"].replace("пов?яз", "пов’яз"))), {"a": Counter(), "since": day(r["pollStartDate"]), "till": day(r["pollEndDate"])})
        k["a"][clean(r["answerText"])] += int(num(r["dailyVotes"]) or 0)
    rows = []
    for (poll, question), k in q.items():
        total = sum(k["a"].values())
        if len(k["a"]) < 2 or total < 100:
            continue
        for a, n in k["a"].most_common():
            rows.append({"name": question, "answer": a, "votes": n, "share": round(100 * n / total, 1), "poll": "Назви в місті" if re.match(r"Найменувати|Перейменувати|Як перейменувати", poll) else poll,
                         "since": k["since"], "till": k["till"]})
    return rows, updated


# ------------------------------------------------------------------ запис
def pack(values: list[Any]) -> Any:
    uniq = list(dict.fromkeys(values))
    if len(uniq) <= len(values) / 2 and any(isinstance(v, str) for v in uniq):
        at = {v: i for i, v in enumerate(uniq)}
        return {"dict": uniq, "idx": [at[v] for v in values]}
    return values


def encode(t: Table, rows: list[Row], updated: str, stamp: str) -> dict[str, Any]:
    if t.sort:
        k, way = t.sort
        rows = sorted(rows, key=lambda r: str(r.get(t.main) or ""))
        blank = [r for r in rows if r.get(k) is None]   # порожні завжди в кінці
        rows = sorted((r for r in rows if r.get(k) is not None), key=lambda r: r[k], reverse=way < 0) + blank
    cols = [dict(zip(("id", "title", "type", "unit", "hint"), c)) for c in t.columns]
    out: dict[str, Any] = {
        "format": FORMAT, "id": t.id, "title": t.title, "topic": t.topic, "about": t.about, "source_name": t.source_name, "source_url": t.source_url,
        "snapshot_at": stamp, "updated_at": updated or None, "count": len(rows), "main": t.main, "facet": t.facet, "sort": list(t.sort) if t.sort else None,
        "columns": [{k: v for k, v in c.items() if v is not None} for c in cols],
        "data": {c["id"]: pack([r.get(c["id"]) for r in rows]) for c in cols},
    }
    if any("_lon" in r for r in rows):
        for key in ("lon", "lat"):
            out[key] = [round(r[f"_{key}"] * SCALE) if f"_{key}" in r else None for r in rows]
    if any("_b" in r for r in rows):
        out["building"] = [r.get("_b") for r in rows]
    till = [r["till"] for r in rows if r.get("till")]
    if t.id == "christmas_trees" and till:
        out["until"] = max(till)
    return out


def write_if_changed(name: str, obj: dict[str, Any]) -> bool:
    path = OUT / name
    text = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    if path.exists():
        strip = lambda d: {k: v for k, v in d.items() if k not in STAMPS}  # noqa: E731
        if strip(json.loads(path.read_text(encoding="utf-8"))) == strip(json.loads(text)):
            return False
    path.write_text(text, encoding="utf-8")
    return True


def unpack(col: Any) -> list[Any]:
    return [col["dict"][i] for i in col["idx"]] if isinstance(col, dict) else col


def homes(tables: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """Факти про окремі будинки для паспорта: objectid → рік і роботи програми, дерева за актами."""
    out: dict[str, Any] = {"format": "kdt-homes/1", "energy": {}, "trees": {}}
    if t := tables.get("energy"):
        d = {k: unpack(v) for k, v in t["data"].items()}
        for i, b in enumerate(t["building"]):
            if b is not None:
                out["energy"].setdefault(str(b), []).append([d["year"][i], d["works"][i]])
    if t := tables.get("trees_removal"):
        d = {k: unpack(v) for k, v in t["data"].items()}
        for i, b in enumerate(t["building"]):
            if b is not None and d["cut"][i]:
                old = out["trees"].get(str(b), [0, ""])
                out["trees"][str(b)] = [old[0] + d["cut"][i], max(old[1], d["last"][i])]
    return out


MAY_BE_EMPTY = {"fairs"}   # лише майбутні дати: після свят місто ще не оголосило жодної


def build(ids: list[str]) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    todo = [t for t in TABLES if not ids or t.id in ids]
    places()  # спільний довідник адрес і районів — один раз до паралельних запитів
    failed = []
    with ThreadPoolExecutor(4) as pool:
        jobs = [(t, pool.submit(t.build)) for t in todo]
        for t, job in jobs:
            try:
                rows, updated = job.result()
                if not rows and t.id not in MAY_BE_EMPTY:
                    raise RuntimeError("джерело повернуло порожній набір")
            except Exception as e:  # noqa: BLE001 — одне недоступне джерело не зупиняє решту
                failed.append(t.id)
                print(f"{t.id}: джерело недоступне ({type(e).__name__}: {e}) — попередній файл лишається", file=sys.stderr)
                continue
            snap = encode(t, rows, updated, stamp)
            changed = write_if_changed(f"{t.id}.json", snap)
            pts = sum(v is not None for v in snap.get("lon", []))
            print(f"{t.id}: {snap['count']} рядків, {pts} на карті, {(OUT / f'{t.id}.json').stat().st_size // 1024} КБ" + ("" if changed else " (без змін)"))
    ready = {t.id: json.loads((OUT / f"{t.id}.json").read_text(encoding="utf-8")) for t in TABLES if (OUT / f"{t.id}.json").exists()}
    write_if_changed("homes.json", homes(ready))
    keep = ("id", "title", "topic", "about", "source_name", "source_url", "snapshot_at", "updated_at", "until", "count")
    index = {"format": "kdt-tables/1", "topics": TOPICS,
             "tables": [{**{k: ready[t.id][k] for k in keep if k in ready[t.id]}, "map": "lon" in ready[t.id]} for t in TABLES if t.id in ready]}
    write_if_changed("index.json", index)
    if failed and len(failed) == len(todo):
        raise SystemExit("Жодне джерело таблиць не відповіло")


if __name__ == "__main__":
    build(sys.argv[1:])
