"""Синтетичні заглушки для джерел, до яких ще немає доступу.

Принципи:
* детермінованість (той самий запит → ті самі дані), щоб інтерфейс не «мерехтів»;
* кожен об'єкт позначено `_synthetic: true`, а відповідь — `synthetic: true`;
* формат відповіді збігається з очікуваним форматом реального API, тож
  заміна заглушки на реальний конектор не потребує змін в інтерфейсі.

Ці дані НЕ є емпіричними й не можуть використовуватися в аналітиці.
"""
from __future__ import annotations

import hashlib
import math
import random
from datetime import datetime, timezone
from typing import Any, Callable

from ..config import settings
from .base import FetchContext

CENTER = (30.5234, 50.4501)
DISTRICTS = [
    "Голосіївський", "Дарницький", "Деснянський", "Дніпровський", "Оболонський",
    "Печерський", "Подільський", "Святошинський", "Солом'янський", "Шевченківський",
]


def _rng(*parts: Any) -> random.Random:
    seed = int(hashlib.sha256("|".join(map(str, parts)).encode()).hexdigest()[:12], 16)
    return random.Random(seed)


def _bbox(ctx: FetchContext):
    if ctx.tile:
        from .arcgis import tile_to_bbox

        return tile_to_bbox(*ctx.tile)
    return ctx.bbox or settings.kyiv_bbox


def _point(lon: float, lat: float, **props) -> dict:
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": dict(props, _synthetic=True)}


def _fc(features: list[dict]) -> dict:
    return {"type": "FeatureCollection", "features": features}


def _random_points(layer_id: str, n: int, ctx: FetchContext, **props_fn) -> dict:
    r = _rng(layer_id)
    minx, miny, maxx, maxy = _bbox(ctx)
    feats = []
    for i in range(n):
        props = {k: (fn(r, i) if callable(fn) else fn) for k, fn in props_fn.items()}
        feats.append(_point(r.uniform(minx, maxx), r.uniform(miny, maxy), objectid=i + 1, _layer=layer_id, **props))
    return _fc(feats)


def _square(lon: float, lat: float, dx: float, dy: float, rot: float = 0.0) -> list[list[float]]:
    c, s = math.cos(rot), math.sin(rot)
    pts = []
    for ox, oy in ((-dx, -dy), (dx, -dy), (dx, dy), (-dx, dy), (-dx, -dy)):
        pts.append([lon + ox * c - oy * s, lat + ox * s + oy * c])
    return pts


# --------------------------------------------------------------------------- генератори

def g_air_alert(ctx: FetchContext, layer: dict) -> dict:
    now = datetime.now(timezone.utc)
    active = (now.hour * 60 + now.minute) % 180 < 25  # імітація: ~25 хв тривоги кожні 3 год
    return {"region": "м. Київ", "active": active, "since": now.replace(minute=0, second=0).isoformat(),
            "_synthetic": True}


def g_traffic(ctx: FetchContext, layer: dict) -> dict:
    r = _rng("traffic", datetime.now(timezone.utc).strftime("%Y%m%d%H"))
    feats = []
    for i in range(36):  # радіальні «магістралі» від центру
        ang = i * math.tau / 36
        length = r.uniform(0.06, 0.16)
        coords = [[CENTER[0] + math.cos(ang) * length * k / 6 * 1.55, CENTER[1] + math.sin(ang) * length * k / 6]
                  for k in range(1, 7)]
        feats.append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": coords},
                      "properties": {"segment": f"S{i:02d}", "congestion": round(r.random(), 2),
                                     "speed_kmh": r.randint(8, 60), "_synthetic": True, "_layer": "traffic"}})
    return _fc(feats)


def g_water_outages(ctx: FetchContext, layer: dict) -> dict:
    r = _rng("water", datetime.now(timezone.utc).strftime("%Y%m%d"))
    feats = []
    for i in range(6):
        lon, lat = r.uniform(30.35, 30.72), r.uniform(50.35, 50.53)
        feats.append({"type": "Feature",
                      "geometry": {"type": "Polygon", "coordinates": [_square(lon, lat, 0.006, 0.004, r.random())]},
                      "properties": {"reason": r.choice(["аварійні роботи", "планові роботи"]),
                                     "until": "орієнтовно до 20:00", "district": r.choice(DISTRICTS),
                                     "_synthetic": True, "_layer": "water_outages"}})
    return _fc(feats)


def g_power_outages(ctx: FetchContext, layer: dict) -> dict:
    r = _rng("power", datetime.now(timezone.utc).strftime("%Y%m%d%H"))
    minx, miny, maxx, maxy = settings.kyiv_bbox
    feats = []
    nx, ny = 8, 6
    for i in range(nx):
        for j in range(ny):
            if r.random() > 0.35:
                continue
            x0 = minx + (maxx - minx) * i / nx
            y0 = miny + (maxy - miny) * j / ny
            x1, y1 = x0 + (maxx - minx) / nx, y0 + (maxy - miny) / ny
            feats.append({"type": "Feature",
                          "geometry": {"type": "Polygon", "coordinates": [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]]},
                          "properties": {"queue": f"{r.randint(1, 6)}.{r.randint(1, 2)}", "off_now": True,
                                         "_synthetic": True, "_layer": "power_outages"}})
    return _fc(feats)


def g_vehicles(ctx: FetchContext, layer: dict) -> dict:
    t = datetime.now(timezone.utc).timestamp()
    r = _rng("vehicles")
    feats = []
    for i in range(350):
        ang0, rad = r.uniform(0, math.tau), r.uniform(0.01, 0.13)
        speed = r.uniform(0.00002, 0.00008) * (1 if i % 2 else -1)
        ang = ang0 + speed * t / rad
        kind = r.choice(["tram", "trolleybus", "bus", "bus"])
        feats.append(_point(CENTER[0] + math.cos(ang) * rad * 1.55, CENTER[1] + math.sin(ang) * rad,
                            id=f"stub{i}", label=str(r.randint(1, 120)), kind=kind,
                            bearing=(math.degrees(-ang) + (90 if speed > 0 else -90)) % 360,
                            speed_ms=round(r.uniform(2, 14), 1), timestamp=int(t), _layer="vehicles"))
    return _fc(feats)


def g_buildings(ctx: FetchContext, layer: dict) -> dict:
    minx, miny, maxx, maxy = _bbox(ctx)
    r = _rng("buildings", ctx.tile or (minx, miny))
    feats = []
    for i in range(120):
        lon, lat = r.uniform(minx, maxx), r.uniform(miny, maxy)
        floors = r.choice([2, 5, 5, 9, 9, 9, 12, 16, 16, 25])
        feats.append({"type": "Feature",
                      "geometry": {"type": "Polygon", "coordinates": [_square(lon, lat, 0.00025, 0.00012, r.random())]},
                      "properties": {"objectid": r.randint(10**6, 10**7), "floors": str(floors),
                                     "district": r.choice(DISTRICTS), "_synthetic": True, "_layer": "buildings"}})
    return _fc(feats)


def g_districts(ctx: FetchContext, layer: dict) -> dict:
    minx, miny, maxx, maxy = settings.kyiv_bbox
    feats = []
    for k, name in enumerate(DISTRICTS):
        i, j = k % 5, k // 5
        x0, x1 = minx + (maxx - minx) * i / 5, minx + (maxx - minx) * (i + 1) / 5
        y0, y1 = miny + (maxy - miny) * j / 2, miny + (maxy - miny) * (j + 1) / 2
        feats.append({"type": "Feature",
                      "geometry": {"type": "Polygon", "coordinates": [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]]},
                      "properties": {"name": name, "_synthetic": True, "_layer": "districts"}})
    return _fc(feats)


def g_weather(ctx: FetchContext, layer: dict) -> dict:
    return {"current": {"temperature_2m": 0.0, "wind_speed_10m": 10.0, "relative_humidity_2m": 80,
                        "cloud_cover": 90, "shortwave_radiation": 40.0},
            "daily": {"shortwave_radiation_sum": [2.0]}, "_synthetic": True}


def g_air_quality(ctx: FetchContext, layer: dict) -> dict:
    return _random_points("air_quality", 25, FetchContext(bbox=settings.kyiv_bbox),
                          european_aqi=lambda r, i: r.randint(15, 70), pm2_5=lambda r, i: round(r.uniform(4, 30), 1))


def g_open_data_catalog(ctx: FetchContext, layer: dict) -> dict:
    return {"count": 0, "items": [], "_synthetic": True}


def g_shelters(ctx, layer):
    return _random_points("shelters", 400, ctx, type=lambda r, i: r.choice(["Найпростіші укриття", "Сховище", "ПРУ"]),
                          district=lambda r, i: r.choice(DISTRICTS))


def g_heating_points(ctx, layer):
    return _random_points("heating_points", 120, ctx, name_po="Пункт обігріву (синтетичний)", generator="Так")


def g_pump_rooms(ctx, layer):
    return _random_points("pump_rooms", 40, ctx, organizationname="Бювет (синтетичний)")


def g_stops(ctx, layer):
    return _random_points("stops", 600, ctx)


def g_metro_stations(ctx, layer):
    return _random_points("metro_stations", 52, ctx, name=lambda r, i: f"Станція {i + 1}")


def g_metro_lines(ctx, layer):
    return _fc([])


def g_property_lease(ctx, layer):
    return _random_points("property_lease", 200, ctx,
                          status_object=lambda r, i: r.choice(["Вільно", "Виставлена на аукціон", "Укладений договір"]),
                          square=lambda r, i: r.randint(2, 400))


def g_playgrounds(ctx, layer):
    return _random_points("playgrounds", 300, ctx, type=lambda r, i: r.choice(["дитячий", "спортивний", "дитячий та спортивний"]))


GENERATORS: dict[str, Callable[[FetchContext, dict], Any]] = {
    k[2:]: v for k, v in globals().items() if k.startswith("g_") and callable(v)
}


def generate_stub(generator: str, ctx: FetchContext, layer: dict) -> Any:
    fn = GENERATORS.get(generator)
    if fn is None:
        return _fc([])
    return fn(ctx, layer)


# --------------------------------------------------------------------------- збагачення об'єктів

def mayno_record(object_key: str) -> dict:
    """Імітація картки ІАС «Майно» для будівлі (балансоутримувач, стан, використання)."""
    r = _rng("mayno", object_key)
    communal = r.random() < 0.35
    return {
        "inventory_no": f"КМ-{r.randint(100000, 999999)}" if communal else None,
        "ownership": "комунальна" if communal else r.choice(["приватна", "державна", "невизначено"]),
        "balance_holder": r.choice(["КП «Керуюча компанія з ОЖФ»", "Департамент освіти", "Департамент охорони здоров'я",
                                    "КП «Київжитлоспецексплуатація»"]) if communal else None,
        "technical_state": r.choice(["задовільний", "потребує ремонту", "аварійний", "після реконструкції"]),
        "usage": r.choice(["житло", "освіта", "медицина", "офіс", "торгівля", "не використовується"]),
        "restrictions": r.sample(["охоронна зона пам'ятки", "зона санітарної охорони", "червоні лінії",
                                  "обмеження висотності", "захисна споруда в підвалі"], k=r.randint(0, 2)),
        "_synthetic": True,
    }


def heating_record(object_key: str) -> dict:
    r = _rng("heating", object_key, datetime.now(timezone.utc).strftime("%Y%m%d"))
    status = r.choices(["подається", "обмежено", "відключено"], weights=[85, 10, 5])[0]
    return {"status": status, "supply_temp_c": None if status == "відключено" else r.randint(55, 85),
            "operator": "Київтеплоенерго", "_synthetic": True}
