"""Стратегічний профіль: місто й 10 районів за шістьма напрямами та щомісячний запис тих самих показників.

Навіщо: стратегічне планування починається з питань «чим райони відрізняються» і «що змінюється». Один розрахунок
відповідає на обидва: показники однакові для міста й усіх районів, а кожен місяць лишає по собі запис.

Для запуску досить уже опублікованих файлів (будівлі, мешканці, пішохідна мережа) і свіжих точок послуг, тож сирі
дані будівель і супутник не потрібні. Точки беруться заново щомісяця: інакше запис показував би те саме число до
наступного ручного перерахунку build_access. Мешканці й будівлі при цьому лишаються тими самими, тому зміна
показника означає зміну послуг (або їх обліку в джерелі), а не населення.

Показник має напрям `better`: 1 — більше краще, -1 — менше краще, 0 — лише опис (щільність, частка промземель):
для нього немає «добре» чи «погано», доки місто не поставило цілі.

Пише у frontend/public/access/:
  profile.json — визначення показників, значення міста й районів, джерела й дати;
  history.json — bits (порядок бітів у файлах months) і по одному запису на місяць: {"month": …, "date": …, "values": {показник: [місто, район 1…10]}, "stale": […],
                 "counts": {послуга: скільки об'єктів було в джерелі}};
  months/<місяць>.kdt — те саме по будинках, щоб показати, де саме змінилося (tools/months.py).

Якщо джерело недоступне, показник рахується з попередніх опублікованих відстаней і потрапляє в `stale`; у перші дні
місяця запис тоді відкладається до наступної ночі.

Запуск: .venv/bin/python -m tools.build_profile              (≈1 хв; перезаписує поточний місяць)
        .venv/bin/python -m tools.build_profile --monthly    (лише якщо за поточний місяць запису ще немає)
"""
from __future__ import annotations

import gzip
import json
import sys
import time
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import shapely

from app.config import settings
from tools import months, walk
from tools.build_transit import ACCESS, buildings
from tools.services import (SERVICES, SNAPSHOT_OF, green_polygons, osm_points, recycling_points, snapshot_points, step_free_shelters)

PROFILE, HISTORY = ACCESS / "profile.json", ACCESS / "history.json"
W, S = settings.kyiv_bbox[:2]
KX, KY = walk.KX, walk.KY
GRACE_DAYS = 5              # стільки перших днів місяця чекаємо, доки повернеться недоступне джерело
KEEP = 0.7                  # менша частка від попередньої кількості об'єктів — ознака обірваного джерела
MANY = 10                   # «більшість послуг»: стільки з 13 у межах норми
OLD_TYPE, TALL_TYPE = 4, 8  # коди типів забудови в city.json
PLACE_CONFIDENCE = 0.5
OSM = "© учасники OpenStreetMap (ODbL)"

DIRECTIONS = [("people", "Населення й житло"), ("economy", "Економіка й земля"), ("links", "Зв’язність"),
              ("services", "Послуги поруч"), ("nature", "Довкілля"), ("safety", "Безпека і стійкість")]
# paint — що показати на карті по будинках; без нього карта фарбує райони за значенням
INDICATORS: list[dict] = [
    dict(id="density", dir="people", title="Щільність населення", unit="тис. на км²", better=0, digits=1, src="ГІС Києва",
         about="Тисяч мешканців на квадратний кілометр району разом із лісами й водою"),
    dict(id="old_housing", dir="people", title="Живуть у хрущовках", unit="%", better=0, digits=1, paint="types", src="ГІС Києва",
         about="Частка мешканців у будинках на 4–5 поверхів із вузькою секцією. Тип визначено за формою й поверховістю: це оцінка потреби в оновленні житла"),
    dict(id="tall_housing", dir="people", title="Живуть у будинках від 18 поверхів", unit="%", better=0, digits=1, paint="types", src="ГІС Києва",
         about="Частка мешканців у найвищих будинках, які найбільше залежать від електрики: ліфти й насоси"),
    dict(id="industrial", dir="economy", title="Промислові землі", unit="%", better=0, digits=1, src=f"{OSM}, через Overture Maps",
         about="Частка площі району, позначена в OpenStreetMap як промислова. Лише сума по району, без назв підприємств"),
    dict(id="places", dir="economy", title="Заклади й компанії", unit="на 1000 осіб", better=1, digits=1, src="Overture Maps",
         about="Магазини, послуги, офіси та установи з відкритої бази Overture Maps. Орієнтовно: база неповна"),
    dict(id="transit", dir="links", title="Добрий громадський транспорт", unit="%", better=1, digits=1, paint="transit", src="КП «Київпастранс», Портал даних Києва",
         about="Частка мешканців із рівнем транспортної доступності 4–6 із 6 у будень із 7:00 до 9:00"),
    dict(id="metro", dir="links", title="Метро до 1 км", unit="%", better=1, digits=1, paint="svc:metro", service="metro", src="ГІС Києва",
         about="Частка мешканців, які живуть не далі за кілометр пішки від станції"),
    dict(id="no_power", dir="links", title="Втрачають транспорт без електрики", unit="%", better=-1, digits=1, paint="transit:off", src="КП «Київпастранс»",
         about="Частка мешканців, у яких рівень доступності падає, коли стоять трамваї й тролейбуси"),
    dict(id="kindergarten", dir="services", title="Дитячий садок поруч", unit="%", better=1, digits=1, paint="svc:kindergarten", service="kindergarten", src=OSM),
    dict(id="school", dir="services", title="Школа поруч", unit="%", better=1, digits=1, paint="svc:school", service="school", src=OSM),
    dict(id="clinic", dir="services", title="Поліклініка чи лікарня поруч", unit="%", better=1, digits=1, paint="svc:clinic", service="clinic", src=OSM),
    dict(id="many", dir="services", title=f"Щонайменше {MANY} із 13 послуг", unit="%", better=1, digits=1, paint="needs", src=f"ГІС Києва, {OSM}",
         about=f"Частка мешканців, які мають у межах норми щонайменше {MANY} із 13 послуг"),
    dict(id="green", dir="nature", title="Зелень біля дому", unit="%", better=1, digits=0, paint="green", src="Copernicus Sentinel-2",
         about="Яку частку площі в радіусі 300 м від дому вкрито зеленню, медіана для мешканців"),
    dict(id="park", dir="nature", title="Парк чи ліс поруч", unit="%", better=1, digits=1, paint="svc:park", service="park", src="ГІС Києва, «Київзеленбуд»"),
    dict(id="recycling", dir="nature", title="Роздільний збір сміття поруч", unit="%", better=1, digits=1, paint="svc:recycling", service="recycling", src="Портал даних Києва"),
    dict(id="shelter", dir="safety", title="Цілодобове укриття поруч", unit="%", better=1, digits=1, paint="svc:shelter", service="shelter", src="ГІС Києва"),
    dict(id="step_free", dir="safety", title="Укриття з доступом для візка", unit="%", better=1, digits=1, src="ГІС Києва",
         about="Частка мешканців, які мають у межах норми цілодобове укриття, де реєстр указує пандус, ліфт чи інший доступ. Стан пандусів не перевірено"),
    dict(id="heating", dir="safety", title="Пункт незламності поруч", unit="%", better=1, digits=1, paint="svc:heating", service="heating", src="ГІС Києва"),
]


# ------------------------------------------------------------------ розрахунок
def shares(mask: np.ndarray, res: np.ndarray, dist: np.ndarray, n: int) -> list[float]:
    """Частка мешканців, %, для яких умова виконується: місто, потім райони 1…n."""
    parts = [np.ones(len(res), bool)] + [dist == i for i in range(1, n + 1)]
    return [float(100 * res[p & mask].sum() / max(res[p].sum(), 1)) for p in parts]


def norm_of(service: dict, level: np.ndarray) -> np.ndarray:
    """Норма для кожного будинку; level — байт району з base.kdt (біт 128 — від 6 поверхів, біт 64 — від 3)."""
    return np.where(level & (128 if service["tall_from"] >= 6 else 64), service["near"][1], service["near"][0])


def published(sid: str, oids: np.ndarray) -> np.ndarray:
    return np.frombuffer(gzip.decompress((ACCESS / f"{sid}.kdt").read_bytes()), np.uint8)[oids].astype(int) * 10


def fresh_points(counts: dict[str, int]) -> tuple[dict[str, list], list[str]]:
    """Точки послуг зі свіжих джерел і перелік послуг, для яких джерело недоступне чи обірване."""
    pts: dict[str, list] = {k: snapshot_points(v) for k, v in SNAPSHOT_OF.items()}

    def add(fetch: Callable[[], dict[str, list]]) -> None:
        try:
            pts.update(fetch())
        except Exception as exc:  # noqa: BLE001 — будь-яка відмова джерела означає «взяти попереднє»
            print(f"Джерело недоступне: {type(exc).__name__} {str(exc)[:120]}", file=sys.stderr)
    add(osm_points)
    if "playground" in pts:
        pts["playground"] = pts["playground"] + snapshot_points("playgrounds")
    add(lambda: {"recycling": recycling_points()})
    add(lambda: {"park": green_polygons()})
    stale = [k for k, n in counts.items() if len(pts.get(k, [])) < KEEP * n]
    return {k: v for k, v in pts.items() if k not in stale}, stale


def distances(pts: dict[str, list], net: walk.Net, px, py) -> dict[str, np.ndarray]:
    """Метри пішки з кроком 10 м, як у build_access."""
    out = {}
    for sid, v in pts.items():
        if sid == "park":
            shapes = shapely.transform(np.array([g for g, _ in v], dtype=object), lambda c: (c - [W, S]) * [KX, KY])
            sx, sy, _ = walk.park_entries(net, shapes)
        else:
            p = np.array([(a, b) for a, b, _ in v])
            sx, sy = (p[:, 0] - W) * KX, (p[:, 1] - S) * KY
            shapes = shapely.points(sx, sy)
        d = walk.on_foot(net, sx, sy, shapes, px, py)[0]
        out[sid] = np.minimum(np.round(np.minimum(d, 1e6) / 10), 255).astype(int) * 10
    return out


def overture(polys: list, population: list[int]) -> dict[str, list[float]]:
    """Частка промислових земель і заклади на 1000 мешканців. Лише суми: назви й контури не зберігаються."""
    from tools.build_access import KX as kx, KY as ky
    from tools.osm import read_overture

    metric = lambda g: shapely.transform(g, lambda c: c * [kx, ky])  # noqa: E731
    areas = metric(np.array(polys, dtype=object))
    city = shapely.union_all(areas)
    tab, _ = read_overture("land_use", ["class", "geometry"], theme="base")
    g = shapely.from_wkb(tab["geometry"].to_numpy(zero_copy_only=False))
    g = g[(np.array(tab["class"].to_pylist(), dtype=object) == "industrial") & np.isin(shapely.get_type_id(g), (3, 6))]
    land = shapely.union_all(shapely.make_valid(metric(g)))      # контури в OSM накладаються: площа рахується один раз
    tab, _ = read_overture("place", ["confidence", "geometry"], theme="places")
    conf = np.array([v or 0.0 for v in tab["confidence"].to_pylist()])
    q = metric(shapely.from_wkb(tab["geometry"].to_numpy(zero_copy_only=False))[conf >= PLACE_CONFIDENCE])
    if land.is_empty or len(q) < 10_000:
        raise RuntimeError("Overture: неповні дані")
    where = [city, *areas]
    return {"industrial": [100 * shapely.area(shapely.intersection(land, a)) / shapely.area(a) for a in where],
            "places": [1000 * int(shapely.contains_xy(a, shapely.get_x(q), shapely.get_y(q)).sum()) / p
                       for a, p in zip(where, [sum(population), *population])]}


def standing(values: list[float], better: int) -> list[int]:
    """Місце району серед районів, 1 — найкраще (для описових показників — найбільше значення); рівні ділять місце."""
    key = [v if better >= 0 else -v for v in values]
    return [1 + sum(o > k for o in key) for k in key]


def put_month(history: dict, record: dict) -> dict:
    """Один запис на місяць: повторний розрахунок замінює лише свій місяць, минулі не переписуються."""
    months = [m for m in history.get("months", []) if m["month"] != record["month"]]
    return {**history, "months": sorted([*months, record], key=lambda m: m["month"])}


def read(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def main(argv: list[str]) -> None:
    t0 = time.time()
    now = datetime.now(ZoneInfo("Europe/Kyiv"))
    month, history = now.strftime("%Y-%m"), read(HISTORY)
    if "--monthly" in argv and any(m["month"] == month for m in history.get("months", [])):
        print(f"Запис за {month} уже є")
        return
    city, oids, px, py, res, dist, _ = buildings()
    n = city["objectids"]
    raw = np.frombuffer(gzip.decompress((ACCESS / "base.kdt").read_bytes()), np.uint8)
    level, typ = raw[6 * n:7 * n][oids], raw[7 * n:8 * n][oids]
    names = list(city["districts"])
    k = len(names)
    population = [city["districts"][d]["population"] for d in names]
    share = lambda mask: shares(mask, res, dist, k)  # noqa: E731

    pts, stale = fresh_points({s["id"]: s["count"] for s in city["services"]})
    net = walk.read(ACCESS / "walk.kdt")
    pts["step_free"] = step_free_shelters()
    d = distances(pts, net, px, py)
    d.update({sid: published(sid, oids) for sid in stale})
    norm = {s["id"]: norm_of(s, level) for s in SERVICES}
    ok = {sid: d[sid] <= norm[sid] for sid in norm}

    v: dict[str, list[float]] = {i["id"]: share(ok[i["service"]]) for i in INDICATORS if "service" in i}
    step_free = d["step_free"] <= norm["shelter"]
    v["step_free"] = share(step_free)
    v["many"] = share(sum(m.astype(int) for m in ok.values()) >= MANY)
    v["old_housing"], v["tall_housing"] = share(typ == OLD_TYPE), share(typ == TALL_TYPE)
    area = [city["districts"][x]["area_km2"] for x in names]
    v["density"] = [sum(population) / sum(area) / 1000, *(p / a / 1000 for p, a in zip(population, area))]
    v["green"] = [city["green_quantiles"][10], *(city["districts"][x]["green_median"] for x in names)]
    tr = read(ACCESS / "transit.json")
    rows = [tr["residents"], *(tr["districts"][x] for x in names)]
    v["transit"] = [100 * sum(r["levels"][4:]) / sum(r["levels"]) for r in rows]
    v["no_power"] = [100 * r["worse_no_power"] / sum(r["levels"]) for r in rows]
    try:
        from tools.build_access import districts
        ds = districts()
        v.update(overture([ds[x]["geom"] for x in names], population))
    except Exception as exc:  # noqa: BLE001
        print(f"Overture: {type(exc).__name__} {str(exc)[:120]}", file=sys.stderr)
        old = {i["id"]: i["values"] for i in read(PROFILE).get("indicators", [])}
        if not {"industrial", "places"} <= old.keys():
            raise SystemExit("Немає ні свіжих даних Overture, ні попереднього профілю") from exc
        v.update({i: old[i] for i in ("industrial", "places")})
        stale += ["industrial", "places"]
    if set(stale) & {s["id"] for s in SERVICES}:
        stale.append("many")
    if "--monthly" in argv and stale and now.day <= GRACE_DAYS:
        raise SystemExit(f"Недоступні джерела для {', '.join(stale)}: запис за {month} відкладено до завтра")

    titles = {s["id"]: s for s in SERVICES}
    out = []
    for i in INDICATORS:
        vals = [round(float(x), i["digits"] or None) for x in v[i["id"]]]
        about = i.get("about") or "Частка мешканців, для яких відстань пішки в межах норми. " + (titles[i["service"]]["norm"] or "Відстань узято як орієнтир платформи")
        out.append({**{a: b for a, b in i.items() if a != "service"}, "about": about, "values": vals, "rank": standing(vals[1:], i["better"])})
    stale = sorted({*stale} & {i["id"] for i in INDICATORS})
    profile = {"generated_at": now.isoformat(timespec="seconds"), "month": month, "districts": names, "directions": DIRECTIONS,
               "indicators": out, "stale": stale,
               "dates": {"buildings": city["generated_at"][:10], "transit": tr["day"]}, "population_note": city["population_note"]}
    record = {"month": month, "date": now.date().isoformat(), "values": {i["id"]: i["values"] for i in out}, "stale": stale,
              "counts": {**{s["id"]: s["count"] for s in city["services"]}, **{sid: len(p) for sid, p in pts.items()}}}
    dump = lambda o: json.dumps(o, ensure_ascii=False, separators=(",", ":"))  # noqa: E731
    PROFILE.write_text(dump(profile), encoding="utf-8")
    HISTORY.write_text(dump(put_month({"districts": names, **history, "bits": months.BITS}, record)), encoding="utf-8")
    kb = months.write(month, months.pack({**ok, "step_free": step_free}, res, oids, n)) / 1024
    print(f"Запис по будинках за {month}: {kb:.0f} КБ")
    for i in out:
        print(f"{i['title'][:36]:36} {i['values'][0]:>8} | " + " ".join(f"{x:>7}" for x in i["values"][1:]))
    print(f"Застарілі: {stale or 'немає'}; {time.time() - t0:.0f} с")


if __name__ == "__main__":
    main(sys.argv[1:])
