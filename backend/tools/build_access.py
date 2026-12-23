"""Доступність послуг для кожної будівлі, оцінка мешканців, тип забудови й зведення по районах.

Дає двійнику головне — відповідь «кому чого бракує і де це виправити»:

* **Мешканці** — дазиметрична оцінка: населення району (ГІС Києва) розподілено між житловими будівлями району
  пропорційно загальній площі (площа сліду × поверхи × вага класу). Це не облік, а оцінка; сума по району точна.
* **Відстані** — пішки від центру будівлі до найближчого об'єкта кожної з 13 послуг (tools/services.py) дорогами,
  стежками й дворами (tools/walk.py), крок 10 м; до парків і лісів — до найближчого входу в полігон.
* **Зелень** — частка пікселів Sentinel-2 з деревами й травою в радіусі 300 м (tools/build_satellite.py).
* **Тип забудови** — садиба, хрущовка, панельна дев'ятиповерхівка тощо: оцінка за класом ГІС, поверховістю, формою
  й розміром контуру (правила в `typology`). Рік побудови у відкритих даних ГІС відсутній, тому це саме оцінка.

Пише у frontend/public/access/:
  base.kdt      — стовпці на objectid: x, y (uint16, частки меж Києва), мешканці (uint16), район (біт 128 — від 6 поверхів,
                  біт 64 — від 3), тип, зелень (uint8);
  (tiles/buildings/types.kdt — тип забудови окремо: його беруть фасади 3D-моделі)
  <послуга>.kdt — uint8 на objectid: відстань / 10 м (255 — 2,55 км і далі);
  needs.kdt     — скільки з 13 послуг у межах норми + 1 (0 — нежитлова);
  homes/<x>_<y>.kdt — усе для паспорта будинку в клітинці HOME_CELL_M: відстані, назви й координати найближчих об'єктів,
                  мешканці, хто обслуговує (лише назви юридичних осіб). Паспорт вантажить одну клітинку (десятки КБ),
                  а не файли на все місто. cells.kdt — номер клітинки кожного objectid (1 + позиція в city.json home_cells);
  walk.kdt      — пішохідна мережа для планувальника й маршрутів (tools/walk.py);
  city.json     — послуги з нормами, показники районів, розподіл відстаней, типологія, поверховість, тривоги;
  services.json — координати й назви об'єктів послуг.
Файли .kdt стиснуто gzip (GitHub Pages не стискає невідомі типи), браузер розпаковує сам.

Запуск: .venv/bin/python -m tools.build_access   (≈4 хв, з них 2 — зрізи дворами в пішохідній мережі; потрібні buildings_raw.jsonl, тайли будівель і build_satellite)
"""
from __future__ import annotations

import csv
import gzip
import io
import json
import math
import shutil
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime, timezone

import httpx
import numpy as np
import shapely
from shapely.geometry import shape

from app.config import settings
from tools.build_buildings import PMTILES, RAW
from tools.build_buildings import OUT as TILES_OUT
from tools import walk
from tools.services import (GREEN_MIN_HA, IDS, LOW_RISE, MULTI_STOREY, SERVICES, SNAPSHOT_OF, PUBLIC, UA, green_polygons, osm_points,
                            recycling_points, shelter_registry, snapshot_points)

OUT = PUBLIC / "access"
STEP_M = 10
HOME_CELL_M = 1000
NONE = 65535
KX, KY = walk.KX, walk.KY
ALERTS = ("https://data.kyivcity.gov.ua/dataset/bb0f27d3-00e2-414a-9d6e-a8b6633f8a2a/resource/"
          "5e4fb8a8-f0c8-4a12-885f-192d1f0dba75/download/airalerts.json")
# У шарі районів ГІС немає населення Святошинського району; значення — наявне населення на 01.12.2021 з прес-бюлетеня
# № 12 за 2021 рік Головного управління статистики у м. Києві (svyat-2023.kyivcity.gov.ua/files/2022/1/27/PB_12_2021.doc)
POP_FALLBACK = {"Святошинський": 340607}
POP_NOTE = ("Населення районів — з ГІС Києва (дату там не вказано); Святошинський — Головне управління статистики у м. Києві, "
            "01.12.2021. Зміни після лютого 2022 року не враховано.")
WEIGHT = {"apartment": 1.0, "house": 0.5, "wooden": 0.4, "historic": 0.6}   # частка житла в загальній площі класу

TYPES = ["інше", "садибна забудова", "історична забудова", "3–8 поверхів, широка секція (сталінки та ін.)",
         "4–5 поверхів, вузька секція (хрущовки)", "6–10 поверхів, секційна (переважно панельна)",
         "11–17 поверхів, секційна (переважно панельна)", "11–17 поверхів, вежа", "від 18 поверхів",
         "інший багатоквартирний", "виробнича чи складська", "громадська чи ділова", "гаражі й господарські"]


# ------------------------------------------------------------------ будівлі
def tile_floors(n: int) -> np.ndarray:
    """Поверховість, з якою будівля показана в 3D (ГІС → OSM → оцінка), — з готових тайлів z13."""
    import mapbox_vector_tile
    from pmtiles.reader import MmapSource, Reader
    from pmtiles.tile import tileid_to_zxy, zxy_to_tileid  # noqa: F401

    out = np.zeros(n, np.uint8)
    with PMTILES.open("rb") as fh:
        rd = Reader(MmapSource(fh))
        w, s, e, nn = settings.kyiv_bbox
        k = 2**13
        ty = lambda lat: int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * k)  # noqa: E731
        for x in range(int((w + 180) / 360 * k), int((e + 180) / 360 * k) + 1):
            for y in range(ty(nn), ty(s) + 1):
                data = rd.get(13, x, y)
                if not data:
                    continue
                for f in mapbox_vector_tile.decode(gzip.decompress(data))["buildings"]["features"]:
                    p = f["properties"]
                    out[p["objectid"]] = min(255, int(p.get("floors") or 1))
    return out


def display_class(code: int, floors: int, classes: list[str]) -> str:
    """Клас будівлі, як у браузері (appearance.ts: classOf + guess)."""
    cls, bucket = classes[code & 31], code >> 5
    if cls == "unknown":
        if bucket == 0:
            cls = "garage"
        elif floors >= 5:
            cls = "apartment"
        elif floors <= 2 and bucket <= 2:
            cls = "house"
        elif floors <= 3 and bucket >= 4:
            cls = "industrial"
        else:
            cls = "apartment"
    return "apartment" if cls == "historic" and floors > 8 else cls


def typology(cls: str, floors: int, area: float, width: float, length: float, fill: float) -> int:
    """Тип забудови за класом, поверховістю й контуром. width/length — сторони найменшого прямокутника навколо
    контуру (м), fill — частка прямокутника, яку займає контур (довгі прямі секції ≈ 1)."""
    if cls in ("house", "wooden"):
        return 1
    if cls == "historic":
        return 2
    if cls in ("industrial", "transport"):
        return 10
    if cls in ("garage", "utility", "metal"):
        return 12
    if cls != "apartment":
        return 11
    slab = width <= 17 and length >= 30 and fill >= 0.72
    if floors >= 18:
        return 8
    if floors >= 11:
        return 7 if length < 40 and area < 900 else 6
    if floors >= 6 and slab:
        return 5
    if floors in (4, 5) and slab and width <= 14.5:
        return 4
    if 3 <= floors <= 8 and width > 14.5 and area > 500:
        return 3
    return 9


def shapes_of(geoms: np.ndarray):
    """(ширина, довжина, частка заповнення) за найменшим повернутим прямокутником, м."""
    m = shapely.transform(geoms, lambda c: c * [KX, KY])
    rect = shapely.minimum_rotated_rectangle(m)
    c = shapely.get_coordinates(shapely.get_exterior_ring(rect))
    ok = shapely.get_type_id(rect) == 3
    w, l = np.full(len(geoms), 5.0), np.full(len(geoms), 5.0)
    p = c.reshape(-1, 5, 2)
    a, b = np.hypot(*(p[:, 1] - p[:, 0]).T), np.hypot(*(p[:, 2] - p[:, 1]).T)
    w[ok], l[ok] = np.minimum(a, b), np.maximum(a, b)
    area = shapely.area(m)
    return w, l, area / np.maximum(w * l, 1.0), area


def districts():
    r = httpx.get(f"{settings.arcgis_base}/Адреси_полі/FeatureServer/1/query", timeout=90, headers=UA,
                  params={"where": "1=1", "outFields": "name,naselenya,ploshcha", "outSR": 4326, "f": "geojson"}).raise_for_status()
    out: dict[str, dict] = {}
    for f in r.json()["features"]:           # Дніпровський район у шарі — двома записами: полігони об'єднуються
        p, name = f["properties"], str(f["properties"]["name"]).strip()
        g = shape(f["geometry"])
        d = out.setdefault(name, {"population": p.get("naselenya") or POP_FALLBACK.get(name), "area_km2": 0.0, "geom": g})
        d["geom"] = shapely.union(d["geom"], g if g.is_valid else g.buffer(0))
    for d in out.values():
        d["area_km2"] = round(d["geom"].area * KX * KY / 1e6, 1)
    return dict(sorted(out.items()))


def residents(dist: np.ndarray, weight_area: np.ndarray, pops: list[int]) -> np.ndarray:
    """Населення району → будівлі пропорційно зваженій площі; дробові частини зберігають суму (найбільші залишки)."""
    out = np.zeros(len(dist), np.int64)
    for i, pop in enumerate(pops, 1):
        m = np.nonzero((dist == i) & (weight_area > 0))[0]
        if not len(m) or not pop:
            continue
        x = weight_area[m] / weight_area[m].sum() * pop
        f = np.floor(x).astype(np.int64)
        rest = int(pop - f.sum())
        f[np.argsort(-(x - f))[:rest]] += 1
        out[m] = f
    return out


# ------------------------------------------------------------------ зведення
def weighted_quantiles(v: np.ndarray, w: np.ndarray, qs) -> list[int]:
    o = np.argsort(v)
    c = np.cumsum(w[o]) / max(w.sum(), 1)
    return [int(v[o][min(np.searchsorted(c, q), len(v) - 1)]) for q in qs]


def alert_stats() -> dict | None:
    """Повітряні тривоги з лютого 2022: кількість і години за місяцями, розподіл за годинами доби."""
    try:
        rows = httpx.get(ALERTS, headers=UA, timeout=90, follow_redirects=True).raise_for_status().json()
    except Exception as exc:  # noqa: BLE001
        print(f"Тривоги: {str(exc)[:120]}", file=sys.stderr)
        return None
    months: dict[str, list[float]] = defaultdict(lambda: [0, 0.0])
    grid = np.zeros((7, 24))      # день тижня × година: хвилини тривоги
    causes: Counter[str] = Counter()
    longest = 0.0
    for r in rows:
        try:
            a, b = (datetime.fromisoformat(r[k]) for k in ("dateTimeStart", "dateTimeEnd"))
        except (ValueError, TypeError):
            continue
        minutes = (b - a).total_seconds() / 60
        if not 0 < minutes < 24 * 60:
            continue
        months[a.strftime("%Y-%m")][0] += 1
        months[a.strftime("%Y-%m")][1] += minutes / 60
        longest = max(longest, minutes / 60)
        if r.get("cause") not in (None, "null", ""):
            causes[r["cause"]] += 1
        t = a.timestamp()
        while t < b.timestamp():      # розкладаємо тривалість по годинах доби
            d = datetime.fromtimestamp(t, a.tzinfo)
            end = min(b.timestamp(), t + 3600 - d.minute * 60 - d.second)
            grid[d.weekday(), d.hour] += (end - t) / 60
            t = end
    last = max(r["dateTimeEnd"] for r in rows if r.get("dateTimeEnd") not in (None, "null"))
    return {"count": int(sum(v[0] for v in months.values())), "hours": round(sum(v[1] for v in months.values()), 1),
            "longest_h": round(longest, 1), "until": last[:10], "months": {k: [int(v[0]), round(v[1], 1)] for k, v in sorted(months.items())},
            "weekday_hour_min": np.round(grid).astype(int).tolist(), "causes": dict(causes),
            "source": "Портал даних Києва, «Статистика повітряних тривог у місті Києві»"}


PORTAL = "https://data.kyivcity.gov.ua/dataset/"
MANAGERS = (  # (файл, поле з назвою): спершу керуючі компанії, потім об'єднання співвласників — вони точніші
    ("b424650f-c5b1-4a0c-bffb-51c63fd99560/resource/970637ef-ff5e-42d9-8d51-9ac3893af9d6/download/areaserved.csv", "providerName"),
    ("32003b24-4af7-4f8a-80f0-0a79131d2adb/resource/44486b77-c141-4dd2-811a-32c26793c1ad/download/organization.csv", "entityName"),
)


def managers(geoms, oids) -> dict[int, str]:
    """Хто обслуговує будинок: керуюча компанія або ОСББ/ЖБК (Портал даних Києва). Береться лише назва юридичної
    особи; прізвища голів, телефони й пошта з файла не читаються. Збіг — точка в контурі будівлі або до 15 м від нього."""
    out: dict[int, str] = {}
    tree = shapely.STRtree(shapely.transform(geoms, lambda c: c * [KX, KY]))
    for path, field in MANAGERS:
        try:
            r = httpx.get(PORTAL + path, headers=UA, timeout=90, follow_redirects=True).raise_for_status()
        except Exception as exc:  # noqa: BLE001
            print(f"Керуючі організації: {str(exc)[:120]}", file=sys.stderr)
            continue
        names, xy = [], []
        for row in csv.DictReader(io.StringIO(r.content.decode("utf-8-sig"))):
            try:
                xy.append((float(row["lon"]) * KX, float(row["lat"]) * KY))
            except (TypeError, ValueError):
                continue
            nm = " ".join(row[field].split())
            nm = nm.replace("Комунальне підприємство", "КП").replace("Керуюча компанія з обслуговування житлового фонду", "Керуюча компанія")
            names.append(nm)
        q = shapely.points(xy)
        i, d = tree.query_nearest(q, return_distance=True, all_matches=False, max_distance=15)
        for src, dst in zip(*i):
            out[int(oids[dst])] = names[src]
        print(f"  {field}: {len(names)} записів з координатами, прив'язано {len(i[0])}")
    return out


def write_kdt(name: str, *cols: np.ndarray, folder=OUT) -> int:
    data = gzip.compress(b"".join(c.tobytes() for c in cols), compresslevel=9, mtime=0)
    (folder / f"{name}.kdt").write_bytes(data)
    return len(data)


def homes(oids, px, py, fx, fy, level, typ, green, res, needs, d10, straight, who, places, mgr) -> tuple[np.ndarray, list[str], list[float]]:
    """Паспортні клітинки: gzip(uint32 довжина заголовка, JSON-заголовок, стовпці). Номер об'єкта в стовпці послуги —
    позиція у списку цієї послуги в заголовку клітинки [довгота, широта, назва]; NONE — далі за 2,5 км."""
    folder = OUT / "homes"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    cell = np.floor(px / HOME_CELL_M).astype(int) * 1000 + np.floor(py / HOME_CELL_M).astype(int)
    kb = []
    cells, index = np.unique(cell, return_inverse=True)
    keys = [f"{c // 1000}_{c % 1000}" for c in cells]
    for key, c in zip(keys, cells):
        m = np.nonzero(cell == c)[0]
        m = m[np.argsort(oids[m])]
        head, local = {"n": len(m), "places": {}}, []
        for sid in IDS:
            w_ = who[sid][m]
            u, inv = np.unique(w_[w_ >= 0], return_inverse=True)
            x_, y_, names_ = places[sid]
            head["places"][sid] = [[round(float(x_[k]), 5), round(float(y_[k]), 5), names_[k]] for k in u]
            col = np.full(len(m), NONE, "<u2")
            col[w_ >= 0] = inv
            local.append(col)
        names = [mgr.get(int(oids[i])) for i in m]
        uniq = sorted({v for v in names if v})
        head["managers"] = uniq
        mcol = np.array([uniq.index(v) if v else NONE for v in names], "<u2")
        h = json.dumps(head, ensure_ascii=False, separators=(",", ":")).encode()
        h += b" " * (-(len(h) + 4) % 4)                                  # стовпці починаються з межі 4 байтів
        o = oids[m]
        body = [np.array([len(h)], "<u4").tobytes(), h, o.astype("<u4").tobytes()]
        body += [a.astype("<u2").tobytes() for a in (fx[o], fy[o], np.minimum(res[m], 65535), mcol, *local)]
        body += [a[m].astype(np.uint8).tobytes() for a in (level, typ, green, needs, *(d10[s] for s in IDS), *(straight[s] for s in IDS))]
        data = gzip.compress(b"".join(body), compresslevel=9, mtime=0)
        (folder / f"{key}.kdt").write_bytes(data)
        kb.append(len(data) / 1024)
    return index, keys, kb


def main() -> None:
    t = time.time()
    OUT.mkdir(parents=True, exist_ok=True)
    geoms, oids = [], []
    with RAW.open(encoding="utf-8") as fh:
        for line in fh:
            f = json.loads(line)
            g = shape(f["geometry"])
            if not g.is_empty:
                geoms.append(g)
                oids.append(int(f["properties"]["objectid"]))
    geoms, oids = np.array(geoms, dtype=object), np.array(oids)
    n = int(oids.max()) + 1
    codes = np.frombuffer((TILES_OUT / "appearance.bin").read_bytes(), np.uint8)
    classes = json.loads((TILES_OUT / "appearance.json").read_text(encoding="utf-8"))["classes"]
    floors = tile_floors(n)[oids]
    floors = np.maximum(floors, 1)
    cls = [display_class(int(codes[o]) if o < len(codes) else 0, int(fl), classes) for o, fl in zip(oids, floors)]
    width, length, fill, area = shapes_of(geoms)
    typ = np.array([typology(c, int(fl), a, w, l, q) for c, fl, a, w, l, q in zip(cls, floors, area, width, length, fill)], np.uint8)
    cent = shapely.centroid(geoms)
    lon, lat = shapely.get_x(cent), shapely.get_y(cent)

    ds = districts()
    names = list(ds)
    dist = np.zeros(len(oids), np.uint8)
    b, p = shapely.STRtree(np.array([d["geom"] for d in ds.values()], dtype=object)).query(cent, predicate="within")
    dist[b] = p + 1
    weight = np.array([WEIGHT.get(c, 0.0) for c in cls]) * area * floors * (area >= 40)
    pops = [ds[k]["population"] for k in names]
    res = residents(dist, weight, pops)
    print(f"Мешканці: {res.sum():,} у {int((res > 0).sum()):,} будівлях; м² на особу: "
          + ", ".join(f"{k} {weight[dist == i].sum() / pops[i - 1]:.0f}" for i, k in enumerate(names, 1)))

    # --- послуги
    pts = {k: snapshot_points(v) for k, v in SNAPSHOT_OF.items()}
    osm = osm_points()
    for sid, v in osm.items():
        pts[sid] = v + pts.get(sid, [])
    pts["playground"] = pts.get("playground", []) + snapshot_points("playgrounds")
    pts["recycling"] = recycling_points()
    green = green_polygons()
    pts["park"] = [(g.representative_point().x, g.representative_point().y, nm.strip('"')) for g, nm in green]
    wb, sb, eb, nb = settings.kyiv_bbox
    area_ = shapely.buffer(shapely.union_all([d["geom"] for d in ds.values()]), 0.015)
    net, info = walk.build(area_, refresh="--refresh" in sys.argv)
    print(f"Пішохідна мережа: {info}; {walk.write(net, OUT / 'walk.kdt') // 1024} КБ")
    px, py = (lon - wb) * KX, (lat - sb) * KY
    q = shapely.points(px, py)
    d10, straight, who, places = {}, {}, {}, {}
    for s in SERVICES:
        sid = s["id"]
        if sid == "park":                  # входи: усі вузли мережі всередині полігона; парк без стежок — його найближчий край
            polys = shapely.transform(np.array([g for g, _ in green], dtype=object), lambda c: (c - [wb, sb]) * [KX, KY])
            own, inside = shapely.STRtree(shapely.points(net.x, net.y)).query(shapely.buffer(polys, 8), predicate="contains")
            rest = np.setdiff1d(np.arange(len(polys)), own)
            edge_pts = shapely.get_coordinates(shapely.get_point(shapely.get_exterior_ring(shapely.get_geometry(polys[rest], 0)), 0))
            sx, sy = np.r_[net.x[inside], edge_pts[:, 0]], np.r_[net.y[inside], edge_pts[:, 1]]
            owner = np.r_[own, rest]
            tree = shapely.STRtree(polys)
        else:
            p_ = np.array([(a_, b_) for a_, b_, _ in pts[sid]])
            sx, sy, owner = (p_[:, 0] - wb) * KX, (p_[:, 1] - sb) * KY, np.arange(len(p_))
            tree = shapely.STRtree(shapely.points(sx, sy))
        d, w_ = net.nearest(sx, sy, px, py)
        ix, dd = tree.query_nearest(q, return_distance=True, all_matches=False)
        st = np.full(len(oids), 9e9)
        st[ix[0]] = dd
        direct = st <= walk.DIRECT_M
        d = np.where(direct, st, np.maximum(d, st))
        if sid != "park":
            near_ix = np.zeros(len(oids), int)
            near_ix[ix[0]] = ix[1]
            w_ = np.where(direct, near_ix, w_)
        d10[sid] = np.minimum(np.round(np.minimum(d, 1e6) / STEP_M), 255).astype(np.uint8)
        straight[sid] = np.minimum(np.round(np.minimum(st, 1e6) / STEP_M), 255).astype(np.uint8)
        who[sid] = np.where(d < walk.MAX_M, w_, -1)
        places[sid] = (sx / KX + wb, sy / KY + sb, [pts[sid][k][2] for k in owner])

    # --- зелень у радіусі 300 м (сітка Sentinel-2, 10 м)
    from pyproj import Transformer

    from tools.build_satellite import CACHE, PX, _grid, box_mean
    gc = np.load(CACHE.with_name("green_classes.npz"))["classes"]
    share = box_mean((gc > 0).astype(np.float32), 53)      # квадрат 530 м — та сама площа, що круг радіусом 300 м
    x0, _, _, y1, w_, h_ = _grid()
    ux, uy = Transformer.from_crs(4326, 32636, always_xy=True).transform(lon, lat)
    gi = np.clip(((y1 - uy) / PX).astype(int), 0, h_ - 1), np.clip(((ux - x0) / PX).astype(int), 0, w_ - 1)
    gshare = np.clip(np.round(share[gi] * 100), 0, 100).astype(np.uint8)

    # --- файли на objectid
    def full(v, dtype):
        a = np.zeros(n, dtype)
        a[oids] = v
        return a
    fx = full(np.clip(np.round((lon - wb) / (eb - wb) * 65535), 0, 65535), "<u2")
    fy = full(np.clip(np.round((lat - sb) / (nb - sb) * 65535), 0, 65535), "<u2")
    level = (dist | (floors >= MULTI_STOREY) * 128 | (floors >= LOW_RISE) * 64).astype(np.uint8)
    sizes = {"base": write_kdt("base", fx, fy, full(np.minimum(res, 65535), "<u2"), full(level, np.uint8),
                               full(typ, np.uint8), full(gshare, np.uint8))}
    sizes["types"] = write_kdt("types", full(typ, np.uint8), folder=TILES_OUT)
    for sid in IDS:
        sizes[sid] = write_kdt(sid, full(d10[sid], np.uint8))

    # --- зведення
    near_m = {s["id"]: np.where(floors >= s["tall_from"], s["near"][1], s["near"][0]) for s in SERVICES}
    qs = [i / 20 for i in range(21)]
    services = []
    for s in SERVICES:
        v = d10[s["id"]].astype(int) * STEP_M
        ok = v <= near_m[s["id"]]
        ok_straight = straight[s["id"]].astype(int) * STEP_M <= near_m[s["id"]]
        by = {}
        for i, k in enumerate(names, 1):
            m = dist == i
            by[k] = {"within": round(float(res[m & ok].sum() / max(res[m].sum(), 1)), 4),
                     "median_m": weighted_quantiles(v[m], res[m], [0.5])[0]}
        services.append({**s, "count": len(pts[s["id"]]), "within": round(float(res[ok].sum() / res.sum()), 4),
                         "within_straight": round(float(res[ok_straight].sum() / res.sum()), 4),
                         "beyond_residents": int(res[~ok].sum()), "quantiles_m": weighted_quantiles(v, res, qs), "districts": by})
        print(f"  {s['title']}: {len(pts[s['id']])} об'єктів; у межах норми пішки {services[-1]['within']:.1%}, по прямій {services[-1]['within_straight']:.1%} мешканців")
    met = sum((d10[s["id"]].astype(int) * STEP_M <= near_m[s["id"]]).astype(int) for s in SERVICES)
    sizes["needs"] = write_kdt("needs", full(np.where(res > 0, met + 1, 0), np.uint8))   # 0 — нежитлова, інакше потреб у межах норми + 1
    typ_counts = [[int((typ == i).sum()), int(res[typ == i].sum())] for i in range(len(TYPES))]
    fb = [1, 2, 3, 5, 6, 9, 10, 16, 17, 25, 26, 60]
    city = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "population": int(res.sum()), "population_note": POP_NOTE, "buildings": int(len(oids)), "residential_buildings": int((res > 0).sum()),
        "bbox": list(settings.kyiv_bbox), "objectids": n, "step_m": STEP_M, "home_cell_m": HOME_CELL_M, "walk": info,
        "types": TYPES, "type_counts": typ_counts, "services": services,
        "needs_met": {"histogram": [int(res[met == k].sum()) for k in range(len(SERVICES) + 1)], "median": weighted_quantiles(met, res, [0.5])[0]},
        "green_quantiles": weighted_quantiles(gshare, res, qs), "park_min_ha": GREEN_MIN_HA,
        "districts": {k: {"population": pops[i - 1], "area_km2": ds[k]["area_km2"], "buildings": int((dist == i).sum()),
                          "center": [round(ds[k]["geom"].centroid.x, 4), round(ds[k]["geom"].centroid.y, 4)],
                          "bounds": [round(c, 4) for c in ds[k]["geom"].bounds],
                          "green_median": weighted_quantiles(gshare[dist == i], res[dist == i], [0.5])[0],
                          "needs_median": weighted_quantiles(met[dist == i], res[dist == i], [0.5])[0],
                          "types": [int(res[(dist == i) & (typ == j)].sum()) for j in range(len(TYPES))]}
                      for i, k in enumerate(names, 1)},
        "floors": [[a, b_, int(((floors >= a) & (floors <= b_) & (res > 0)).sum()), int(res[(floors >= a) & (floors <= b_)].sum())]
                   for a, b_ in zip(fb[::2], fb[1::2])],
        "shelters": shelter_registry(), "alerts": alert_stats(),
        "sources": ["ГІС Києва", "Портал даних Києва", "© учасники OpenStreetMap (ODbL)", "contains modified Copernicus Sentinel data 2026"],
    }
    sj = {}
    for sid in IDS:
        v = sorted(pts[sid], key=lambda a: (round(a[0], 3), a[1]))
        names_ = list(dict.fromkeys(a[2] for a in v))
        ix = {k: i for i, k in enumerate(names_)}
        sj[sid] = {"x": np.diff([round(a[0] * 1e5) for a in v], prepend=0).tolist(), "y": np.diff([round(a[1] * 1e5) for a in v], prepend=0).tolist(),
                   "names": names_, "n": [ix[a[2]] for a in v]}
    (OUT / "services.json").write_text(json.dumps(sj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    needs = np.where(res > 0, met + 1, 0)
    cell, city["home_cells"], kb = homes(oids, px, py, fx, fy, level, typ, gshare, res, needs, d10, straight, who, places, managers(geoms, oids))
    sizes["cells"] = write_kdt("cells", full(cell + 1, "<u2"))
    print(f"Паспорти: {len(kb)} клітинок, у середньому {np.mean(kb):.0f} КБ, найбільша {max(kb):.0f} КБ")
    (OUT / "city.json").write_text(json.dumps(city, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print("КБ:", {k: round(v / 1024) for k, v in sizes.items()}, "city", (OUT / "city.json").stat().st_size // 1024,
          "services", (OUT / "services.json").stat().st_size // 1024)
    print("Типи:", {TYPES[i]: c for i, c in enumerate(typ_counts)})
    print(f"Потреб у межах норми (медіана): {city['needs_met']['median']} з {len(SERVICES)}; {time.time() - t:.0f} с")


if __name__ == "__main__":
    main()
