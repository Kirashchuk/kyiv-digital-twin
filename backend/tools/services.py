"""Послуги, доступність яких рахує двійник: де розташовані, з якого джерела і яка норма відстані.

Норма (`near`) — відстань, м: [нижча забудова, вища забудова]; межа між ними — `tall_from` поверхів. Де державна норма є,
вона береться дослівно (`norm`); де її немає, стоїть орієнтир платформи — інтерфейс так і пише, щоб орієнтир
не сприймали як вимогу.

Відстань — пішки (tools/walk.py). ДБН В.2.2-5 прямо говорить про «радіус пішохідної доступності» укриттів, а рекомендації
для зупинок — про «дальність пішохідних підходів». Додаток Е.5 задає «радіус обслуговування» й не каже, як його міряти:
для таких послуг (`radius_norm`) інтерфейс показує поруч і пряму відстань, якщо за нею послуга в межах норми.

Точки: знімки ГІС Києва (`snapshots/points/*.json`), Портал даних Києва (контейнери), полігони «Київзеленбуду»
(парки, сквери, лісопарки) і OpenStreetMap — через тайли OpenFreeMap (шар poi), бо Overpass з хмарних сесій недоступний.
"""
from __future__ import annotations

import csv
import io
import json
import math
import re
from concurrent.futures import ThreadPoolExecutor

import httpx
import numpy as np

from app.config import BASE_DIR, settings

PUBLIC = BASE_DIR.parent.parent / "frontend" / "public"
UA = {"User-Agent": "Mozilla/5.0 (compatible; kyiv-digital-twin tools)"}
OSM = "© учасники OpenStreetMap (ODbL), через OpenFreeMap"
GIS = "ГІС Києва"
DBN_PLAN = "ДБН Б.2.2-12:2019, додаток Е.5"
DBN_OLD = "ДБН Б.2.2-1-01 (рекомендації)"
MULTI_STOREY = 6      # ДБН В.2.2-5: 300 м — «багатоповерхова» забудова, 500 м — «середньо- та малоповерхова» (до 5 поверхів)
LOW_RISE = 3          # додаток Е.5: м'якший радіус — лише для «одно- та двоповерхової забудови»

SERVICES: list[dict] = [
    dict(id="shelter", title="Цілодобове укриття", near=[500, 300], tall_from=MULTI_STOREY, norm="ДБН В.2.2-5:2023, п. 5.5", src=GIS, group="Безпека",
         note="Лише діючі укриття, відкриті для всіх цілодобово. Укриття шкіл і садків, куди пускають тільки учнів, не враховано."),
    dict(id="heating", title="Пункт незламності", near=[1000, 1000], norm=None, src=GIS, group="Безпека"),
    dict(id="water", title="Бювет", near=[1000, 1000], norm=None, src=GIS, group="Безпека"),
    dict(id="stop", title="Зупинка", near=[600, 500], tall_from=LOW_RISE, norm=DBN_OLD, src=GIS, group="Транспорт"),
    dict(id="metro", title="Метро", near=[1000, 1000], norm=None, src=GIS, group="Транспорт"),
    dict(id="kindergarten", title="Дитячий садок", near=[500, 300], tall_from=LOW_RISE, radius_norm=True, norm=DBN_PLAN, src=OSM, group="Щоденне життя"),
    dict(id="school", title="Школа", near=[800, 800], tall_from=LOW_RISE, radius_norm=True, norm=DBN_PLAN, src=OSM, group="Щоденне життя"),
    dict(id="clinic", title="Поліклініка чи лікарня", near=[1000, 1000], radius_norm=True, norm=DBN_OLD, src=OSM, group="Щоденне життя"),
    dict(id="pharmacy", title="Аптека", near=[800, 500], tall_from=LOW_RISE, radius_norm=True, norm=DBN_PLAN, src=OSM, group="Щоденне життя"),
    dict(id="grocery", title="Продуктовий магазин", near=[800, 500], tall_from=LOW_RISE, radius_norm=True, norm=DBN_PLAN, src=OSM, group="Щоденне життя"),
    dict(id="playground", title="Дитячий майданчик", near=[300, 300], norm=None, src=f"{GIS}, {OSM}", group="Двір і довкілля"),
    dict(id="park", title="Парк чи ліс від 1 га", near=[300, 300], norm="Правило 3-30-300 (Конейнендейк, 2022)",
         src="ГІС Києва, «Київзеленбуд»", group="Двір і довкілля"),
    dict(id="recycling", title="Роздільний збір сміття", near=[300, 300], norm=None, src="Портал даних Києва", group="Двір і довкілля"),
]
for _s in SERVICES:
    _s.setdefault("tall_from", MULTI_STOREY)
IDS = [s["id"] for s in SERVICES]

SNAPSHOT_OF = {"shelter": "shelters", "heating": "heating_points", "water": "pump_rooms", "stop": "stops", "metro": "metro_stations"}
POI = {  # клас OpenMapTiles (class, subclass) → послуга
    ("school", "kindergarten"): "kindergarten", ("school", "school"): "school",
    ("hospital", "clinic"): "clinic", ("hospital", "hospital"): "clinic", ("doctors", "doctors"): "clinic",
    ("pharmacy", "pharmacy"): "pharmacy", ("grocery", "supermarket"): "grocery", ("shop", "convenience"): "grocery",
    ("playground", "playground"): "playground",
}
CONTAINERS = ("https://data.kyivcity.gov.ua/dataset/7c3f3f34-8edd-484f-84c8-cfe16fc9f754/resource/"
              "7db5d553-5db2-4bd8-aba0-7bf489495055/download/containers.csv")
GREEN_URL = "https://gis.kyivcity.gov.ua/server/rest/services/Zelenbud/RZZK/FeatureServer"
GREEN_LAYERS = {6: "ліс", 9: "бульвар", 10: "парк", 11: "сквер"}
GREEN_MIN_HA = 1.0


# Чи придатний об'єкт для будь-кого й будь-коли: у реєстрах ГІС є недіючі об'єкти й укриття лише для учнів закладу
USABLE = {
    "shelters": lambda p: p["actual"] != 0 and "цілодобово" in str(p["working_time"]).lower(),
    "heating_points": lambda p: p["actual"] == 1,
    "pump_rooms": lambda p: p["actual_buv"] == 1,
}
PUPILS = ("освітнього процесу",)      # режим роботи укриття, куди пускають лише учнів і працівників закладу


def _undelta(d):
    return np.cumsum(np.array(d, dtype=np.int64))


def _columns(layer: str) -> tuple[dict, dict[str, list]]:
    s = json.loads((PUBLIC / "snapshots" / "points" / f"{layer}.json").read_text(encoding="utf-8"))
    out = {}
    for name, c in s["props"].items():
        if isinstance(c, list):
            out[name] = c
        elif "dict" in c:
            out[name] = [c["dict"][i] for i in c["idx"]]
        elif "delta" in c:
            out[name] = _undelta(c["delta"]).tolist()
    return s, out


def snapshot_points(layer: str) -> list[tuple[float, float, str]]:
    s, cols = _columns(layer)
    x, y = _undelta(s["x"]) / s["scale"], _undelta(s["y"]) / s["scale"]
    name = cols.get("name") or cols.get("address") or cols.get("name_po") or [""] * len(x)
    addr = cols.get("address") or name
    usable = USABLE.get(layer)
    keep = [usable({k: v[i] for k, v in cols.items()}) for i in range(len(x))] if usable else [True] * len(x)
    return [(float(a), float(b), str(n or t or "").strip()) for a, b, n, t, ok in zip(x, y, name, addr, keep) if ok]


def shelter_registry() -> dict[str, int]:
    """Скільки укриттів у реєстрі й скільки з них справді доступні будь-кому вночі."""
    _, c = _columns("shelters")
    hours = [str(h or "").lower() for h in c["working_time"]]
    active = [a != 0 for a in c["actual"]]
    return {"total": len(hours), "active": sum(active), "open": sum(a and "цілодобово" in h for a, h in zip(active, hours)),
            "pupils_only": sum(a and "цілодобово" not in h and any(p in h for p in PUPILS) for a, h in zip(active, hours))}


_NO_ACCESS = re.compile(r"^\s*(ні\b|не\b|від\w*сут|відуст|немає)", re.I)
_ACCESS = re.compile(r"наявн|забезпеч|обладн|пандус|доступ|ліфт", re.I)


def step_free(note, kind) -> bool:
    """Чи вказано в реєстрі доступ для людей на візку. Поле `invalid` заповнюють вільним текстом (є й чужі дані, навіть
    телефони): відмова — ні, ствердна відповідь — так, порожнє чи незрозуміле — за видом укриття («… з пандусом»)."""
    note = str(note or "")
    if _NO_ACCESS.search(note):
        return False
    return bool(_ACCESS.search(note)) or "з пандусом" in str(kind or "").lower()


def step_free_shelters() -> list[tuple[float, float, str]]:
    """Цілодобові укриття для всіх, де реєстр указує пандус, ліфт чи інший доступ. Назв не повертає."""
    s, c = _columns("shelters")
    x, y = _undelta(s["x"]) / s["scale"], _undelta(s["y"]) / s["scale"]
    ok = USABLE["shelters"]
    return [(float(a), float(b), "") for a, b, act, h, note, kind in zip(x, y, c["actual"], c["working_time"], c["invalid"], c["kind"])
            if ok({"actual": act, "working_time": h}) and step_free(note, kind)]


def osm_points() -> dict[str, list[tuple[float, float, str]]]:
    """Об'єкти OSM з векторних тайлів OpenFreeMap z14 (без повторів на межах тайлів)."""
    import mapbox_vector_tile

    w, s, e, n = settings.kyiv_bbox
    z = 14
    k = 2**z
    tx = lambda lon: int((lon + 180) / 360 * k)  # noqa: E731
    ty = lambda lat: int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * k)  # noqa: E731
    out: dict[str, dict] = {}
    with httpx.Client(timeout=60, headers=UA) as c:
        url = c.get("https://tiles.openfreemap.org/planet").raise_for_status().json()["tiles"][0]

        def tile(t):
            for attempt in range(4):
                try:
                    r = c.get(url.format(z=z, x=t[0], y=t[1]))
                    if r.status_code in (204, 404):
                        return t, b""
                    r.raise_for_status()
                    return t, r.content
                except httpx.HTTPError:
                    if attempt == 3:
                        raise
            return t, b""

        tiles = [(x, y) for x in range(tx(w), tx(e) + 1) for y in range(ty(n), ty(s) + 1)]
        with ThreadPoolExecutor(8) as ex:
            for (x, y), data in ex.map(tile, tiles):
                layer = mapbox_vector_tile.decode(data, default_options={"y_coord_down": True}).get("poi") if data else None
                for f in (layer or {}).get("features", []):
                    p = f["properties"]
                    sid = POI.get((p.get("class"), p.get("subclass")))
                    if not sid or f["geometry"]["type"] != "Point":
                        continue
                    px, py = f["geometry"]["coordinates"]
                    mx, my = (x + px / layer["extent"]) / k, (y + py / layer["extent"]) / k
                    lon, lat = mx * 360 - 180, math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * my))))
                    name = str(p.get("name:uk") or p.get("name") or "").strip()
                    out.setdefault(sid, {})[(round(lon, 4), round(lat, 4), name)] = (lon, lat, name)
    return {k_: list(v.values()) for k_, v in out.items()}


def recycling_points() -> list[tuple[float, float, str]]:
    r = httpx.get(CONTAINERS, headers=UA, timeout=90, follow_redirects=True).raise_for_status()
    out = []
    for row in csv.DictReader(io.StringIO(r.content.decode("utf-8-sig"))):
        if row.get("isRecycling") != "true":
            continue
        try:
            lat, lon = float(row["lat"]), float(row["lon"])
        except ValueError:
            continue
        if 50 < lat < 51 and 30 < lon < 31:
            out.append((lon, lat, f"{row['addressThoroughfare']}, {row['addressLocatorDesignator']}".replace(", null", "")))
    return out


def green_polygons():
    """Парки, сквери, бульвари й лісопаркові масиви «Київзеленбуду» від 1 га: (полігон, назва)."""
    from shapely.geometry import shape
    out = []
    with httpx.Client(timeout=90, headers=UA) as c:
        for layer, kind in GREEN_LAYERS.items():
            off = 0
            while True:
                r = c.get(f"{GREEN_URL}/{layer}/query", params={
                    "where": "1=1", "outFields": "objectid,name_obj,type_obj,class_obj", "outSR": 4326, "geometryPrecision": 6,
                    "f": "geojson", "resultOffset": off, "resultRecordCount": 1000, "orderByFields": "objectid"}).raise_for_status()
                feats = r.json().get("features", [])
                for f in feats:
                    if f.get("geometry"):
                        g = shape(f["geometry"])
                        ha = g.area * math.cos(math.radians(50.45)) * (math.pi * 6371008.8 / 180) ** 2 / 1e4
                        if ha >= GREEN_MIN_HA:
                            out.append((g if g.is_valid else g.buffer(0), str(f["properties"].get("name_obj") or kind).strip()))
                if len(feats) < 1000:
                    break
                off += len(feats)
    return out
