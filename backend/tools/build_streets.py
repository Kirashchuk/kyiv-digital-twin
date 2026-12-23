"""Вулиці й дороги Києва площинами: проїжджа частина, тротуари, переходи, розмітка, мости.

Підкладка OpenFreeMap дає лише осьові лінії. Зблизька з них не зробити перехрестя: кінці ліній круглі, розмітка
сусідніх вулиць перетинається, переходів немає. Тут із тих самих даних OpenStreetMap (через Overture Maps, теми
transportation і base, анонімно з S3) складаються справжні контури, і браузер лише зафарбовує їх:

* **Проїжджа частина** — смуга навколо осі з прямими кінцями. Ширина: виміряна в OSM (`width`) → кількість смуг
  з OSM (`data/osm_lanes.json`, якщо є) → типова для класу дороги. Типова ширина не буває більшою, ніж є місця:
  до сусідньої проїжджої частини, намальованого тротуару й стіни будинку (FIT_*).
* **Перехрестя** — смуги об'єднано, стики закрито, роги заокруглено (радіус за класом: CORNER_M).
* **Тротуари й доріжки** — усі пішохідні лінії OSM; де вздовж міської вулиці тротуару в даних немає, додано типову
  смугу (лише поряд із будинками від TALL_FLOORS поверхів: у садибній забудові її здебільшого й немає).
* **Переходи** — лише ті, що позначені в OSM як розмічені (`crossing` = marked, zebra, uncontrolled, traffic_signals).
* **Розмітка** — типова за ДСТУ 2587 для класу й кількості смуг; переривається на перехрестях і переходах, перед
  світлофором має суцільну ділянку й стоп-лінію. Це не зйомка наявної розмітки.
* **Мости** — окремий верхній шар із краєм мосту; тунелі не малюються.

Результат: `frontend/public/tiles/streets.pmtiles` (z13–15, полігони) і `street-marks.pmtiles` (z16, розмітка).

    python -m tools.build_streets [--refresh] [--near 30.562,50.441,1500]    # --near — лише ділянка, для налагодження
"""
from __future__ import annotations

import gzip
import hashlib
import json
import math
import multiprocessing as mp
import sys
import time
from collections import defaultdict
from pathlib import Path

import mapbox_vector_tile
import numpy as np
import shapely
from scipy.spatial import cKDTree
from shapely.ops import substring

from app.config import BASE_DIR, settings

DATA = BASE_DIR.parent / "data"
OUT = BASE_DIR.parent.parent / "frontend" / "public" / "tiles"
LANES = DATA / "osm_lanes.json"        # {"<id лінії OSM>": {"lanes": 4, "width": 14.0}}, необов'язковий

# ------------------------------------------------------------------ типові розміри, м
#          клас: (ранг, смуг двосторонньої, смуг односторонньої, ширина смуги)
CAR = {
    "motorway": (0, 6, 3, 3.75), "trunk": (0, 6, 3, 3.6), "primary": (0, 4, 3, 3.5), "secondary": (0, 4, 2, 3.4),
    "tertiary": (0, 2, 2, 3.6), "unclassified": (1, 2, 1, 3.3), "residential": (1, 2, 1, 3.0),
    "living_street": (1, 2, 1, 2.6), "service": (2, 1, 1, 3.6),
}
SERVICE_W = {"driveway": 3.2, "parking_aisle": 5.0, "alley": 3.2}
LINK_W = 5.0
EDGE_M = 0.5                                # узбіччя від крайової лінії до бордюру, з кожного боку
WALK = {"footway": 2.2, "pedestrian": 5.0, "steps": 2.4, "path": 1.4, "track": 2.6, "cycleway": 2.4, "bridleway": 1.6}
STRIP_M = {0: 3.0, 1: 2.0}                  # типовий тротуар: головні вулиці, місцеві
TALL_FLOORS, TALL_NEAR_M = 4, 60.0
MIN_HALF = {0: 2.4, 1: 1.7, 2: 1.25}
FIT_WALL, FIT_WALK, FIT_LANE = 1.0, 1.4, 0.15
CORNER_M = {0: 8.0, 1: 6.0, 2: 3.5}
UNPAVED = {"unpaved", "dirt", "gravel"}
MARKED = {"marked", "zebra", "uncontrolled", "traffic_signals", "uncontrolled;marked", "marked;uncontrolled"}
SKIP_FLAGS = {"is_under_construction", "is_abandoned", "is_indoor"}

# вид полігона в тайлі (властивість k)
STREET, SERVICE, PARKING, WALKWAY, CYCLE, DIRT, STEPS, DECK, PARAPET, SHADOW = range(10)
# вид розмітки
LINE, STOP = 0, 1

Z_AREA, Z_MARK = (13, 14, 15), 16          # z13–14 — для далекого плану нахиленої карти, простіші
EXTENT, PAD = 8192, 96
GAP_M = 1.3                                 # проїжджі частини ближче ніж за 2 × GAP_M — одна (Хрещатик в OSM — дві осі)
SHADE = (2.2, 4.2)                          # куди падає тінь мосту (полудень: сонце з півдня), м

# ------------------------------------------------------------------ проєкція: Меркатор, приведений до метрів на 50,45°
_R = 6378137.0
_C = math.cos(math.radians(50.45))
_W = 2 * math.pi * _R * _C                  # довжина екватора в цих метрах
_X0, _Y0 = _W * (30.5234 / 360), 0.5 * _W / math.pi * math.log(math.tan(math.pi / 4 + math.radians(50.45) / 2))


def project(geoms):
    def f(c):
        return np.c_[_W * c[:, 0] / 360 - _X0,
                     0.5 * _W / math.pi * np.log(np.tan(np.pi / 4 + np.radians(c[:, 1]) / 2)) - _Y0]
    return shapely.transform(geoms, f)


def tile_rect(z, x, y, pad=0.0):
    s = _W / 2**z
    return x * s - _W / 2 - _X0 - pad, _W / 2 - (y + 1) * s - _Y0 - pad, (x + 1) * s - _W / 2 - _X0 + pad, _W / 2 - y * s - _Y0 + pad


def tile_range(z):
    w, s, e, n = settings.kyiv_bbox
    p = shapely.get_coordinates(project(shapely.points([[w, s], [e, n]])))
    t = _W / 2**z
    return (range(int((p[0, 0] + _X0 + _W / 2) // t), int((p[1, 0] + _X0 + _W / 2) // t) + 1),
            range(int((_W / 2 - p[1, 1] - _Y0) // t), int((_W / 2 - p[0, 1] - _Y0) // t) + 1))


# ------------------------------------------------------------------ дані
def near() -> object | None:
    """Ділянка налагодження (--near довгота,широта,радіус) у метрах проєкції."""
    if "--near" not in sys.argv:
        return None
    lon, lat, rad = map(float, sys.argv[sys.argv.index("--near") + 1].split(","))
    return shapely.box(*shapely.buffer(project(shapely.points([[lon, lat]])), rad)[0].bounds)


def table(name: str, kind: str, cols: list[str], theme: str, refresh: bool):
    import pyarrow.parquet as pq

    path = DATA / f"{name}.parquet"
    if refresh or not path.exists():
        from tools.osm import read_overture
        tab, release = read_overture(kind, cols, theme=theme)
        DATA.mkdir(parents=True, exist_ok=True)
        pq.write_table(tab.replace_schema_metadata({"release": release}), path)
    tab = pq.read_table(path)
    return tab, (tab.schema.metadata or {}).get(b"release", b"").decode()


SEG_COLS = ["id", "subtype", "class", "subclass", "connectors", "road_surface", "road_flags", "width_rules", "level_rules",
            "access_restrictions", "sources", "geometry"]
INFRA_COLS = ["id", "subtype", "class", "surface", "source_tags", "geometry"]
LANDUSE_COLS = ["id", "subtype", "class", "surface", "source_tags", "geometry"]


def _spans(rules, pick) -> list[tuple[float, float, object]]:
    """Правила Overture «на частині відрізка» → [(від, до, значення)]."""
    out = []
    for r in rules or []:
        v = pick(r)
        if v is not None:
            a, b = r.get("between") or (0.0, 1.0)
            out.append((float(a or 0.0), float(1.0 if b is None else b), v))
    return out


def _at(spans, t, default):
    v = default
    for a, b, x in spans:
        if a - 1e-9 <= t <= b + 1e-9:
            v = x
    return v


def _oneway(rows) -> int:
    for r in rows or []:
        w = r.get("when") or {}
        if r["access_type"] == "denied" and w.get("heading") and not any(w.get(k) for k in ("during", "using", "recognized", "mode", "vehicle")):
            return 1 if w["heading"] == "backward" else -1
    return 0


class Pieces:
    """Шматки доріг з однаковими властивостями (міст, рівень): відрізок OSM розрізано там, де вони змінюються."""


def load_pieces(refresh: bool):
    tab, release = table("street_segments", "segment", SEG_COLS, "transportation", refresh)
    lanes = json.loads(LANES.read_text(encoding="utf-8")) if LANES.exists() else {}
    d = tab.to_pydict()
    lines = project(shapely.from_wkb(d["geometry"]))
    length = shapely.length(lines)
    window = near()
    if window is not None:
        length[~shapely.intersects(lines, window)] = 0
    cars, walks = [], []
    nodes: dict[str, list[tuple[int, float]]] = defaultdict(list)
    used = {"width": 0, "lanes": 0, "typical": 0}
    for i, cls in enumerate(d["class"]):
        if d["subtype"][i] != "road" or (cls not in CAR and cls not in WALK) or length[i] < 0.5:
            continue
        flags = _spans([{"between": r.get("between"), "v": set(r["values"] or [])} for r in d["road_flags"][i] or []], lambda r: r["v"])
        levels = _spans(d["level_rules"][i], lambda r: r["value"])
        cuts = sorted({0.0, 1.0, *(x for a, b, _ in flags + levels for x in (a, b))})
        width = next((float(r["value"]) for r in d["width_rules"][i] or [] if r.get("value")), None)
        surface = next((r["value"] for r in d["road_surface"][i] or []), None)
        for a, b in zip(cuts, cuts[1:]):
            L = length[i]
            if (b - a) * L < 0.3:
                continue
            mid = (a + b) / 2
            fl = set().union(*[v for x, y, v in flags if x - 1e-9 <= mid <= y + 1e-9]) if flags else set()
            if fl & SKIP_FLAGS or "is_tunnel" in fl:
                continue
            line = lines[i] if len(cuts) == 2 else substring(lines[i], a * L, b * L)
            level = int(_at(levels, mid, 0))
            rec = {"line": line, "cls": cls, "sub": d["subclass"][i], "bridge": "is_bridge" in fl, "level": level,
                   "len": (b - a) * L, "surface": surface}
            if cls not in CAR:
                if d["subclass"][i] == "crosswalk" and not rec["bridge"]:
                    rec["cls"] = "footway"
                rec["w"] = min(12.0, max(0.8, width)) if width else WALK[cls]
                walks.append(rec)
                continue
            rank, n2, n1, lw = CAR[cls]
            ow = _oneway(d["access_restrictions"][i])
            way = ((d["sources"][i] or [{}])[0].get("record_id") or "").lstrip("w").split("@")[0]
            tag = lanes.get(way) or {}
            n = n1 if ow else n2
            if d["subclass"][i] == "link":
                n, w = 1, LINK_W
            elif cls == "service":
                n, w = 1, SERVICE_W.get(d["subclass"][i], lw)
            else:
                w = n * lw + (2 * EDGE_M if rank == 0 else 0.0)
            fixed = False
            if tag.get("lanes") and cls != "service":
                n = int(min(10, max(1, tag["lanes"])))
                w, fixed = n * lw + (2 * EDGE_M if rank == 0 else 0.0), True
                if n == 1:
                    w = max(w, 4.0)
            measured = width or tag.get("width")
            if measured and 2.0 <= float(measured) <= 40.0:
                w, fixed = float(measured), True
            used["width" if measured else "lanes" if tag.get("lanes") and cls != "service" else "typical"] += 1
            rec.update(rank=rank, n=n, lw=lw, oneway=ow, half=w / 2, fixed=fixed)
            k = len(cars)
            cars.append(rec)
            for c in d["connectors"][i] or []:
                if a - 1e-6 <= c["at"] <= b + 1e-6:
                    nodes[c["connector_id"]].append((k, (min(max(c["at"], a), b) - a) * L))
    print(f"Overture {release}: {len(cars)} шматків проїжджих доріг, {len(walks)} пішохідних; ширина: {used}")
    return cars, walks, nodes, release


def load_buildings():
    """Контури будівель ГІС (стіни обмежують ширину) і висота в поверхах."""
    from tools.build_buildings import RAW, load_raw

    if not RAW.exists():
        print("  buildings_raw.jsonl немає: ширина доріг без урахування стін, типові тротуари лише на головних вулицях")
        return np.array([], dtype=object), np.zeros((0, 2))
    geoms, props = load_raw()
    g = project(geoms)
    floors = np.array([p["floors"] or 0 for p in props])
    c = shapely.centroid(g[floors >= TALL_FLOORS])
    return g, np.c_[shapely.get_x(c), shapely.get_y(c)]


# ------------------------------------------------------------------ скільки місця для дороги
def _parts(lines, owner):
    """Лінії → окремі прямі відрізки: (x1, y1, x2, y2), номер лінії."""
    xy, idx = shapely.get_coordinates(lines, return_index=True)
    same = idx[1:] == idx[:-1]
    return np.c_[xy[:-1][same], xy[1:][same]], np.asarray(owner)[idx[1:][same]]


def _ray(tree, seg, own, p, q, me, along, min_cos):
    """Відстань від p до найближчого відрізка вздовж променя p→q; лише майже паралельні дорозі й не власні."""
    out = np.full(len(p), np.inf)
    i, j = tree.query(shapely.linestrings(np.stack([p, q], 1)), predicate="intersects")
    if me is not None:
        keep = own[j] != me[i]
        i, j = i[keep], j[keep]
    d = seg[j, 2:] - seg[j, :2]
    d /= np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-9)[:, None]
    keep = np.abs((d * along[i]).sum(1)) >= min_cos
    i, j, d = i[keep], j[keep], d[keep]
    r = q[i] - p[i]
    e = seg[j, :2] - p[i]
    det = r[:, 0] * d[:, 1] - r[:, 1] * d[:, 0]
    t = (e[:, 0] * d[:, 1] - e[:, 1] * d[:, 0]) / np.where(np.abs(det) < 1e-9, 1e-9, det)
    np.minimum.at(out, i, np.abs(t) * np.hypot(r[:, 0], r[:, 1]))
    return out


def fit(cars, walks, buildings, tall):
    """Звузити типові ширини до наявного місця; з'ясувати, з якого боку бракує тротуару."""
    lines = np.array([c["line"] for c in cars], dtype=object)
    L = np.array([c["len"] for c in cars])
    n = np.clip(np.round(L / 18), 1, 60).astype(int)
    pid = np.repeat(np.arange(len(cars)), n)
    frac = (np.arange(len(pid)) - np.repeat(np.r_[0, np.cumsum(n)[:-1]], n) + 0.5) / n[pid]
    m = frac * L[pid]
    P = shapely.get_coordinates(shapely.line_interpolate_point(lines[pid], m))
    a = shapely.get_coordinates(shapely.line_interpolate_point(lines[pid], np.maximum(m - 1, 0)))
    b = shapely.get_coordinates(shapely.line_interpolate_point(lines[pid], m + 1))
    D = b - a
    D /= np.maximum(np.hypot(D[:, 0], D[:, 1]), 1e-9)[:, None]
    N = np.c_[-D[:, 1], D[:, 0]]           # ліворуч від напрямку
    level = np.array([c["level"] for c in cars])

    w_seg, _ = _parts(np.array([w["line"] for w in walks if w["cls"] != "path" and w["sub"] != "crosswalk" and not w["bridge"]], dtype=object),
                      np.arange(sum(1 for w in walks if w["cls"] != "path" and w["sub"] != "crosswalk" and not w["bridge"])))
    w_tree = shapely.STRtree(shapely.linestrings(w_seg.reshape(-1, 2, 2)))
    ck = np.array([k for k, c in enumerate(cars) if c["rank"] <= 1])
    c_seg, c_own = _parts(lines[ck], ck)
    c_tree = shapely.STRtree(shapely.linestrings(c_seg.reshape(-1, 2, 2)))
    b_seg = np.zeros((0, 4))
    if len(buildings):
        rings = shapely.get_rings(shapely.get_parts(buildings))
        b_seg, _ = _parts(rings, np.arange(len(rings)))
    b_tree = shapely.STRtree(shapely.linestrings(b_seg.reshape(-1, 2, 2))) if len(b_seg) else None

    REACH = 18.0
    sides = []
    for s in (1, -1):
        q = P + s * N * REACH
        walk = _ray(w_tree, w_seg, None, P, q, None, D, 0.9)
        lane = _ray(c_tree, c_seg, c_own, P, q, pid, D, 0.95)
        wall = _ray(b_tree, b_seg, None, P, q, None, D, 0.0) if b_tree is not None else np.full(len(P), np.inf)
        sides.append((walk, lane, wall))
    ground = level[pid] == 0
    room = np.full(len(P), np.inf)
    for walk, lane, wall in sides:
        room = np.minimum(room, np.where(ground, np.minimum(np.where(wall > 1.0, wall - FIT_WALL, np.inf), np.where(walk > 1.8, walk - FIT_WALK, np.inf)), np.inf))
        room = np.minimum(room, np.where(lane > 3.0, lane / 2 - FIT_LANE, np.inf))
    near_tall = np.zeros(len(P), bool)
    if len(tall):
        near_tall = cKDTree(tall).query(P, distance_upper_bound=TALL_NEAR_M)[0] < TALL_NEAR_M
    start = np.r_[0, np.cumsum(n)[:-1]]
    narrowed = 0
    for k, c in enumerate(cars):
        sl = slice(start[k], start[k] + n[k])
        r = np.sort(room[sl])[int(0.3 * (n[k] - 1))]
        if not c["fixed"] and r < c["half"]:
            c["half"] = max(MIN_HALF[c["rank"]], float(r))
            narrowed += 1
        if c["rank"] == 0 and not c["fixed"] and c["sub"] != "link":   # скільки смуг справді влазить
            fits = int((2 * c["half"] - 2 * EDGE_M + 0.35) // 3.0)
            c["n"] = max(1, min(c["n"], fits if c["oneway"] else max(fits // 2 * 2, 1)))
        c["strip"] = [False, False]
        if c["rank"] <= 1 and not c["bridge"] and c["sub"] != "link" and near_tall[sl].mean() > 0.3:
            c["strip"] = [bool((np.minimum(sides[s][0][sl], sides[s][1][sl]) > 15).mean() > 0.5) for s in (0, 1)]
    print(f"  звужено до наявного місця: {narrowed}; типовий тротуар: {sum(sum(c['strip']) for c in cars)} боків вулиць")


# ------------------------------------------------------------------ перехрестя
G: dict = {}                                # спільні дані для робочих процесів (fork)


def _arms(refs):
    out = []
    for k, m in refs:
        c = G["cars"][k]
        for s in (1, -1):
            rem = c["len"] - m if s > 0 else m
            if rem < 0.6:
                continue
            step = min(6.0, rem)
            p = c["line"].interpolate(m)
            q = c["line"].interpolate(m + s * step)
            h = math.hypot(q.x - p.x, q.y - p.y) or 1.0
            other = m if s > 0 else c["len"] - m
            out.append({"k": k, "m": m, "s": s, "d": ((q.x - p.x) / h, (q.y - p.y) / h), "half": c["half"], "rank": c["rank"],
                        "end": other < 0.6, "p": (p.x, p.y), "bridge": c["bridge"], "aisle": c["sub"] == "parking_aisle"})
    return out


def _junctions(ids):
    """Закриті стики й заокруглені роги: [(полігон, вид, міст)]."""
    out = []
    for nid in ids:
        arms = _arms(G["nodes"][nid])
        if len(arms) < 2:
            continue
        ranks = sorted(a["rank"] for a in arms)
        kind = STREET if ranks[1] <= 1 else SERVICE
        bridge = all(a["bridge"] for a in arms)
        ended = [a for a in arms if a["end"]]
        patch = None
        if len(ended) >= 2:
            pts = []
            for a in ended:
                h = min(a["half"], max(x["half"] for x in ended if x is not a) + 0.5)
                pts += [(a["p"][0] - a["d"][1] * h, a["p"][1] + a["d"][0] * h), (a["p"][0] + a["d"][1] * h, a["p"][1] - a["d"][0] * h)]
            patch = shapely.convex_hull(shapely.multipoints(pts))
            if patch.geom_type == "Polygon" and patch.area > 0.05:
                out.append((patch, kind, bridge))
        straight = len(arms) == 2 and arms[0]["d"][0] * arms[1]["d"][0] + arms[0]["d"][1] * arms[1]["d"][1] < -0.9
        if straight or bridge:
            continue
        r = 2.0 if sum(a["aisle"] for a in arms) and ranks[1] == 2 else CORNER_M[ranks[1]]
        R = max(a["half"] for a in arms) + r + 6
        polys = [] if patch is None else [patch]
        for a in arms:
            c = G["cars"][a["k"]]
            seg = substring(c["line"], a["m"], a["m"] + a["s"] * R) if a["s"] > 0 else substring(c["line"], max(0, a["m"] - R), a["m"])
            polys.append(seg.buffer(a["half"], cap_style="flat"))
        u = shapely.union_all(polys)
        closed = shapely.buffer(shapely.buffer(u, r, quad_segs=5), -r - 0.01, quad_segs=5)
        corner = shapely.difference(closed, u)
        corner = shapely.intersection(corner, shapely.buffer(shapely.points(arms[0]["p"]), R - 1.0, quad_segs=6))
        if corner.area > 0.2:
            out.append((corner.buffer(0.02, join_style="mitre"), kind, False))
    return out


# ------------------------------------------------------------------ розмітка: 1-вимірно вздовж осі
def _minus(spans, cuts):
    for a, b in cuts:
        nxt = []
        for x, y in spans:
            if b <= x or a >= y:
                nxt.append((x, y))
                continue
            if a > x:
                nxt.append((x, a))
            if b < y:
                nxt.append((b, y))
        spans = nxt
    return spans


def _dash(a, b, on, off):
    n = int((b - a + off) // (on + off))
    if n < 1:
        return []
    s = a + ((b - a) - (n * (on + off) - off)) / 2
    return [(s + i * (on + off), s + i * (on + off) + on) for i in range(n)]


def _marks(ks):
    """Розмітка однієї дороги: ([(лінія, вид, міст)], [(смуга зебри, міст)])."""
    lines, bars = [], []
    for k in ks:
        c = G["cars"][k]
        L, h, line, br = c["len"], c["half"], c["line"], c["bridge"]
        cuts, stops = [], []
        for m, other in G["cross_cuts"].get(k, []):
            cuts.append((m - other, m + other))
        # переходи
        for m, signals, own in G["crossings"].get(k, []):
            deep = 2.0 if c["rank"] == 0 else 1.6
            cuts.append((m - deep - 0.7, m + deep + 0.7))
            if own:
                p, q = line.interpolate(max(0, m - 0.5)), line.interpolate(min(L, m + 0.5))
                n = math.hypot(q.x - p.x, q.y - p.y) or 1.0
                dx, dy, cx, cy = (q.x - p.x) / n, (q.y - p.y) / n, (p.x + q.x) / 2, (p.y + q.y) / 2
                u = np.arange(-h + 0.55, h - 0.5, 1.0)
                u += (0 - (u[0] + u[-1]) / 2) if len(u) else 0
                for v in u:
                    ox, oy = cx - dy * v, cy + dx * v
                    bars.append((shapely.polygons([(ox + dx * i * deep - dy * j * 0.24, oy + dy * i * deep + dx * j * 0.24)
                                                   for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]), br))
            if signals and c["rank"] <= 1:
                stops.append((m, deep + 1.0))
        if c["rank"] == 0 or (c["cls"] == "unclassified" and c["oneway"] == 0 and h >= 3):
            spans = [(a, b) for a, b in _minus([(0.0, L)], cuts) if b - a > (10 if a > 0 and b < L else 3)]
        else:
            spans = []
        rev = c["oneway"] < 0
        n, twoway = c["n"], c["oneway"] == 0
        lane_w = (2 * h - 2 * EDGE_M) / max(n, 1)
        offs = []                                              # (зсув ліворуч, вид)
        if c["rank"] == 0 and c["sub"] != "link" and n > 1:
            for i in range(1, n):
                o = -h + EDGE_M + i * lane_w
                if twoway and n % 2 == 0 and i == n // 2:
                    offs += [(-0.13, "solid"), (0.13, "solid")] if n >= 4 else [(0.0, "dash")]
                else:
                    offs.append((o, "lane"))
        elif spans and c["rank"] == 1:
            offs.append((0.0, "dash"))
        if c["cls"] in ("motorway", "trunk", "primary") and h > 2.6:
            offs += [(h - EDGE_M * 0.7, "solid"), (-h + EDGE_M * 0.7, "solid")]
        if spans and offs:
            ends = {round(m - x, 2) for m, x in G["cross_cuts"].get(k, [])} | {round(m - 2.7, 2) for m, sig, _ in G["crossings"].get(k, []) if sig}
            ends_b = {round(m + x, 2) for m, x in G["cross_cuts"].get(k, [])} | {round(m + 2.7, 2) for m, sig, _ in G["crossings"].get(k, []) if sig}
            for o, kind in offs:
                g = shapely.offset_curve(line, o, join_style="mitre", mitre_limit=2) if abs(o) > 1e-6 else line
                if g.is_empty or g.geom_type != "LineString" or g.length < 1:
                    continue
                f = g.length / L
                for a, b in spans:
                    parts = []
                    if kind == "solid":
                        parts = [(a, b)]
                    else:
                        # остання ділянка перед перехрестям — суцільна (рух: праворуч уздовж лінії, ліворуч назустріч)
                        fwd = (not rev) if not twoway else o <= 0
                        solid = 15.0 if kind == "lane" and b - a > 45 else 0.0
                        if solid and fwd and round(b, 2) in ends:
                            parts.append((b - solid, b))
                            b -= solid + 2
                        elif solid and not fwd and round(a, 2) in ends_b:
                            parts.append((a, a + solid))
                            a += solid + 2
                        parts += _dash(a, b, 2.0, 5.0) if kind == "lane" else _dash(a, b, 2.0, 4.0)
                    for x, y in parts:
                        s = substring(g, x * f, y * f)
                        if s.geom_type == "LineString" and s.length > 0.3:
                            lines.append((s, LINE, br))
        for m, gap in stops:
            for sgn in (1, -1):
                # вздовж лінії їдуть праворуч (зсув < 0), назустріч — ліворуч
                if not twoway and (sgn == 1) == rev:
                    continue
                at = m - sgn * gap
                if not 0.5 < at < L - 0.5:
                    continue
                p, q = line.interpolate(at - 0.4), line.interpolate(at + 0.4)
                ln = math.hypot(q.x - p.x, q.y - p.y) or 1.0
                dx, dy, cx, cy = (q.x - p.x) / ln, (q.y - p.y) / ln, (p.x + q.x) / 2, (p.y + q.y) / 2
                lo, hi = (-h + 0.4, h - 0.4) if not twoway else ((-h + 0.4, -0.2) if sgn == 1 else (0.2, h - 0.4))
                lines.append((shapely.linestrings([(cx - dy * lo, cy + dx * lo), (cx - dy * hi, cy + dx * hi)]), STOP, br))
    return lines, bars


def cross_cuts(cars, nodes):
    """Де розмітка вулиці переривається: перетин з іншою вулицею (не з двором), ± половина її ширини."""
    out = defaultdict(list)
    for refs in nodes.values():
        if len(refs) < 2 or sum(cars[k]["rank"] <= 1 for k, _ in refs) < 2:
            continue
        arms = [a for a in _arms(refs) if a["rank"] <= 1]
        if len(arms) < 3:
            continue
        for k, m in refs:
            c = cars[k]
            if c["rank"] > 1:
                continue
            own = next((a for a in arms if a["k"] == k and a["m"] == m), None)
            if own is None:
                continue
            reach = 0.0
            for a in arms:
                if a["k"] == k:
                    continue
                sin = abs(own["d"][0] * a["d"][1] - own["d"][1] * a["d"][0])
                if sin < 0.4:
                    continue
                reach = max(reach, min(24.0, (a["half"] + c["half"] * math.sqrt(1 - min(1, sin) ** 2)) / sin + 1.0))
            if reach:
                out[k].append((m, reach))
    return out


def crossings(infra, cars):
    """Розмічені переходи OSM → дорога, місце на ній, чи є світлофор."""
    pts, sig = [], []
    for cls, tags, g in zip(infra["class"], infra["source_tags"], infra["geometry"]):
        t = dict(tags or [])
        kind = t.get("crossing") if cls == "crossing" else ("traffic_signals" if cls == "traffic_signals" and t.get("crossing") else None)
        marks = t.get("crossing:markings")
        if marks == "no" or not (kind in MARKED or marks not in (None, "no")):
            continue
        pts.append(g)
        sig.append(kind == "traffic_signals")
    P = project(shapely.from_wkb(pts))
    ok = shapely.get_type_id(P) == 0
    P, sig = P[ok], np.array(sig)[ok]
    lines = np.array([c["line"] for c in cars], dtype=object)
    i, j = shapely.STRtree(lines).query(P, predicate="dwithin", distance=1.2)
    m = shapely.line_locate_point(lines[j], P[i])
    by = defaultdict(list)
    for a, b, x in zip(i, j, m):
        by[a].append((b, float(x)))
    out, drawn = defaultdict(list), 0
    for a, refs in by.items():
        inner = [min(x, cars[k]["len"] - x) for k, x in refs]
        order = np.argsort([-v + 100 * cars[k]["rank"] for v, (k, _) in zip(inner, refs)])
        main = refs[order[0]]
        # точка на самому перехресті двох вулиць — неточність даних: зебра лягла б упоперек перехрестя
        for n, o in enumerate(order):
            k, x = refs[o]
            own = n == 0 and cars[k]["sub"] != "parking_aisle"
            drawn += own
            out[k].append((x, bool(sig[a]), own))
        del main
    print(f"  розмічених переходів у OSM {len(P)}, лягли на дорогу {drawn}")
    return out


# ------------------------------------------------------------------ тайли
def _rings_ok(g):
    return [p for p in shapely.get_parts(g) if p.geom_type == "Polygon" and p.area > 0.4]


def _to_tile(g, z, x, y):
    x0, _, _, y1 = tile_rect(z, x, y)
    k = EXTENT / (_W / 2**z)
    return shapely.transform(g, lambda c: np.c_[(c[:, 0] - x0) * k, (y1 - c[:, 1]) * k])


def _snap(g):
    """Округлити до сітки тайла; де GEOS не може зберегти топологію — просто округлити вершини."""
    try:
        return shapely.set_precision(g, 1.0)
    except shapely.errors.GEOSException:
        return shapely.set_precision(g, 1.0, mode="pointwise")


def _encode(layers):
    out = [{"name": n, "features": f} for n, f in layers if f]
    if not out:
        return b""
    return mapbox_vector_tile.encode(out, default_options={"extents": EXTENT, "y_coord_down": True})


def _area_tile(key):
    z, x, y = key
    coarse = {13: 1.2, 14: 0.4}.get(z)
    rect = tile_rect(z, x, y, PAD / EXTENT * _W / 2**z)
    idx = G["tree"].query(shapely.box(*tile_rect(z, x, y, 14)))
    if not len(idx):
        return key, b""
    if coarse:                                                     # далеко видно лише вулиці, проїзди й мости
        idx = idx[np.isin(G["kind"][idx], (STREET, DECK) if z == 13 else (STREET, SERVICE, DECK))]
    kind, br = G["kind"][idx], G["br"][idx]
    pick = lambda ks, b: shapely.union_all(shapely.clip_by_rect(G["poly"][idx[np.isin(kind, ks) & (br == b)]], *rect), grid_size=0.02)  # noqa: E731
    feats = []

    def add(g, k, b, tol=0.12, lines=False):
        g = shapely.simplify(shapely.clip_by_rect(g, *rect), coarse or tol)
        parts = [p for p in shapely.get_parts(g) if p.geom_type == "LineString" and p.length > 0.5] if lines else _rings_ok(g)
        if not parts:
            return
        t = _snap(_to_tile(shapely.multilinestrings(parts) if lines else shapely.multipolygons(parts), z, x, y))
        if not t.is_empty:
            feats.append({"geometry": t, "properties": {"k": k, "b": b}})
    street, service = pick([STREET], 0), pick([SERVICE], 0)
    street = shapely.buffer(shapely.buffer(street, GAP_M, join_style="mitre", mitre_limit=2), -GAP_M, join_style="mitre", mitre_limit=2)
    service = shapely.difference(service, street)
    paved = shapely.union_all([street, service])
    add(shapely.difference(pick([PARKING], 0), paved), PARKING, 0, 0.2)
    for k in (DIRT, WALKWAY, CYCLE, STEPS):
        add(shapely.difference(pick([k], 0), paved), k, 0)
    add(service, SERVICE, 0)
    add(street, STREET, 0)
    if (br == 1).any():
        add(pick([SHADOW], 1), SHADOW, 1)
        add(pick([DECK], 1), DECK, 1)
        s = pick([STREET], 1)
        sv = shapely.difference(pick([SERVICE], 1), s)
        for k in (WALKWAY, CYCLE):
            add(shapely.difference(pick([k], 1), shapely.union_all([s, sv])), k, 1)
        add(sv, SERVICE, 1)
        add(s, STREET, 1)
        j = G["rail_tree"].query(shapely.box(*rect))
        if len(j) and not coarse:
            add(shapely.difference(shapely.union_all(G["rails"][j]), shapely.union_all([s, sv]).buffer(0.25)), PARAPET, 1, lines=True)
    return key, _encode([("street", feats)])


def _mark_tile(key):
    z, x, y = key
    rect = tile_rect(z, x, y, PAD / EXTENT * _W / 2**z)
    box = shapely.box(*rect)
    i, j = G["mline_tree"].query(box), G["bar_tree"].query(box)
    lines, bars = [], []
    for k in (LINE, STOP):
        for b in (0, 1):
            sel = i[(G["mkind"][i] == k) & (G["mbr"][i] == b)]
            if len(sel):
                g = [p for p in shapely.get_parts(shapely.clip_by_rect(G["mline"][sel], *rect)) if p.geom_type == "LineString"]
                if g:
                    t = shapely.set_precision(_to_tile(np.array(g, dtype=object), z, x, y), 1.0, mode="pointwise")
                    t = [p for p in t if not p.is_empty and p.length >= 1]
                    if t:
                        lines.append({"geometry": shapely.multilinestrings(t), "properties": {"k": k, "b": b}})
    for b in (0, 1):
        sel = j[G["bbr"][j] == b]
        if len(sel):
            t = shapely.set_precision(_to_tile(G["bar"][sel], z, x, y), 1.0, mode="pointwise")
            bars.append({"geometry": shapely.multipolygons([p for p in t if not p.is_empty]), "properties": {"b": b}})
    return key, _encode([("mark", lines), ("zebra", bars)])


def write(tiles, path: Path, name: str, fields: dict) -> int:
    from pmtiles.tile import Compression, TileType, zxy_to_tileid
    from pmtiles.writer import Writer

    minx, miny, maxx, maxy = settings.kyiv_bbox
    e7 = lambda v: int(round(v * 1e7))  # noqa: E731
    tmp = path.with_suffix(".tmp")
    with tmp.open("wb") as fh:
        w = Writer(fh)
        for tid, data in sorted((zxy_to_tileid(z, x, y), d) for (z, x, y), d in tiles.items()):
            w.write_tile(tid, gzip.compress(data, compresslevel=9, mtime=0))
        w.finalize({"tile_type": TileType.MVT, "tile_compression": Compression.GZIP,
                    "min_lon_e7": e7(minx), "min_lat_e7": e7(miny), "max_lon_e7": e7(maxx), "max_lat_e7": e7(maxy),
                    "center_zoom": max(k[0] for k in tiles), "center_lon_e7": e7(30.5234), "center_lat_e7": e7(50.4501)},
                   {"name": name, "attribution": "© учасники OpenStreetMap (ODbL), Overture Maps",
                    "vector_layers": [{"id": k, "fields": v} for k, v in fields.items()]})
    tmp.replace(path)
    return path.stat().st_size


def _stretch(line, by):
    """Подовжити лінію в обидва боки."""
    c = shapely.get_coordinates(line)
    a, b = c[0] - c[1], c[-1] - c[-2]
    return shapely.linestrings(np.r_[[c[0] + a / max(np.hypot(*a), 1e-9) * by], c[1:-1], [c[-1] + b / max(np.hypot(*b), 1e-9) * by]])


def _chunks(items, n):
    items = list(items)
    return [items[i:i + n] for i in range(0, len(items), n)]


def main() -> None:
    refresh = "--refresh" in sys.argv
    clock = time.time()

    def tick(what):
        print(f"[{time.time() - clock:5.0f} с] {what}", flush=True)

    cars, walks, nodes, release = load_pieces(refresh)
    infra = table("street_infra", "infrastructure", INFRA_COLS, "base", refresh)[0].to_pydict()
    landuse = table("street_landuse", "land_use", LANDUSE_COLS, "base", refresh)[0].to_pydict()
    tick("дані завантажено")
    buildings, tall = load_buildings()
    fit(cars, walks, buildings, tall)
    tick("ширини узгоджено")

    G.update(cars=cars, nodes=nodes)
    G["cross_cuts"] = cross_cuts(cars, nodes)
    G["crossings"] = crossings(infra, cars)
    ctx = mp.get_context("fork")
    ids = [k for k, v in nodes.items() if v]
    marked = [k for k, c in enumerate(cars) if c["rank"] == 0 or c["cls"] == "unclassified" or k in G["crossings"]]
    with ctx.Pool() as pool:
        junc = [x for r in pool.imap_unordered(_junctions, _chunks(ids, 400)) for x in r]
        tick(f"перехрестя: {len(junc)} латок і заокруглень")
        ml, bars = [], []
        for a, b in pool.imap_unordered(_marks, _chunks(marked, 200)):
            ml += a
            bars += b
    tick(f"розмітка: {len(ml)} ліній, {len(bars)} смуг зебри")

    # усі полігони разом із видом
    poly, kind, br = [], [], []

    def put(gs, ks, bs):
        poly.append(np.asarray(gs, dtype=object))
        kind.append(np.broadcast_to(ks, len(gs)))
        br.append(np.broadcast_to(bs, len(gs)))
    cl = np.array([c["line"] for c in cars], dtype=object)
    half = np.array([c["half"] for c in cars])
    cb = np.array([c["bridge"] for c in cars])
    # міст трохи заходить на дорогу, щоб на стику не було видно бордюру
    long = np.array([_stretch(l, 0.7) if b else l for l, b in zip(cl, cb)], dtype=object)
    ck = np.array([STREET if c["rank"] <= 1 else SERVICE for c in cars])
    rough = np.array([c["rank"] == 2 and c["surface"] in UNPAVED for c in cars])
    put(shapely.buffer(long, half, cap_style="flat", quad_segs=4), np.where(rough, DIRT, ck), cb.astype(int))
    if junc:
        put([j[0] for j in junc], np.array([j[1] for j in junc]), np.array([int(j[2]) for j in junc]))
    put(shapely.buffer(cl[cb], half[cb] + 1.1, cap_style="flat", quad_segs=4), DECK, 1)
    under = [(substring(l, 6, l.length - 6), h) for l, h in zip(cl[cb], half[cb]) if l.length > 16]
    if under:
        shade = shapely.buffer(np.array([u[0] for u in under], dtype=object), np.array([u[1] + 1.1 for u in under]), cap_style="flat", quad_segs=4)
        put(shapely.transform(shade, lambda c: c + SHADE), SHADOW, 1)
    rails = [shapely.offset_curve(l, s * (h + 0.95)) for l, h in zip(cl[cb], half[cb]) for s in (1, -1)]
    # пішохідні
    wk = {"steps": STEPS, "cycleway": CYCLE, "track": DIRT, "bridleway": DIRT}
    kinds = np.array([wk.get(w["cls"], DIRT if (w["surface"] in UNPAVED or (w["cls"] == "path" and w["surface"] is None)) else WALKWAY) for w in walks])
    wl, ww, wb = np.array([w["line"] for w in walks], dtype=object), np.array([w["w"] for w in walks]), np.array([w["bridge"] for w in walks])
    put(shapely.buffer(wl, ww / 2, cap_style="round", quad_segs=2), np.where(wb & (kinds != CYCLE), WALKWAY, kinds), wb.astype(int))
    put(shapely.buffer(wl[wb], ww[wb] / 2 + 0.4, cap_style="flat"), DECK, 1)
    rails += [shapely.offset_curve(l, s * (w / 2 + 0.3)) for l, w in zip(wl[wb], ww[wb]) for s in (1, -1)]
    # типові тротуари: смуга з одного боку
    for s, sgn in ((0, 1), (1, -1)):
        sel = [c for c in cars if c["strip"][s]]
        if sel:
            put(shapely.buffer(np.array([c["line"] for c in sel], dtype=object),
                               sgn * np.array([c["half"] + STRIP_M[c["rank"]] for c in sel]), cap_style="flat", single_sided=True), WALKWAY, 0)
    # пішохідні площі й паркінги
    lg = project(shapely.from_wkb(landuse["geometry"]))
    put(lg[[i for i, c in enumerate(landuse["class"]) if c in ("pedestrian", "plaza") and shapely.get_dimensions(lg[i]) == 2]], WALKWAY, 0)
    ig = project(shapely.from_wkb(infra["geometry"]))
    lots = [i for i, c in enumerate(infra["class"]) if c in ("parking", "parking_space") and shapely.get_dimensions(ig[i]) == 2
            and dict(infra["source_tags"][i] or []).get("parking") not in ("underground", "multi-storey", "rooftop")
            and not dict(infra["source_tags"][i] or []).get("building")]
    put(shapely.make_valid(ig[lots]), PARKING, 0)
    # місця на паркінгах: межі намальованих в OSM місць
    spaces = [i for i in lots if infra["class"][i] == "parking_space"]
    ml += [(g, LINE, False) for g in shapely.get_exterior_ring(shapely.get_parts(ig[spaces])) if g is not None]

    G["poly"], G["kind"], G["br"] = np.concatenate(poly), np.concatenate(kind).astype(int), np.concatenate(br).astype(int)
    G["tree"] = shapely.STRtree(G["poly"])
    G["rails"] = np.array([r for r in rails if not r.is_empty], dtype=object)
    G["rail_tree"] = shapely.STRtree(G["rails"])
    G["mline"], G["mkind"], G["mbr"] = np.array([m[0] for m in ml], dtype=object), np.array([m[1] for m in ml]), np.array([int(m[2]) for m in ml])
    G["mline_tree"] = shapely.STRtree(G["mline"])
    G["bar"], G["bbr"] = np.array([b[0] for b in bars], dtype=object), np.array([int(b[1]) for b in bars])
    G["bar_tree"] = shapely.STRtree(G["bar"])
    tick(f"полігонів {len(G['poly'])}")
    stats = {}
    with ctx.Pool() as pool:
        for zooms, f, file, name, fields in (
                (Z_AREA, _area_tile, "streets.pmtiles", "Вулиці Києва", {"street": {"k": "Number", "b": "Number"}}),
                ((Z_MARK,), _mark_tile, "street-marks.pmtiles", "Розмітка вулиць Києва", {"mark": {"k": "Number", "b": "Number"}, "zebra": {"b": "Number"}})):
            keys = [(z, x, y) for z in zooms for x in tile_range(z)[0] for y in tile_range(z)[1]]
            if near() is not None:
                keys = [k for k in keys if near().intersects(shapely.box(*tile_rect(*k)))]
            tiles = {k: d for k, d in pool.imap_unordered(f, keys, chunksize=4) if d}
            size = write(tiles, OUT / file, name, fields)
            big = max(len(gzip.compress(d)) for d in tiles.values())
            stats[file] = {"tiles": len(tiles), "mb": round(size / 1e6, 1), "max_tile_kb": round(big / 1024)}
            tick(f"{file}: {stats[file]}")
    digest = hashlib.sha256(b"".join((OUT / f).read_bytes() for f in stats)).hexdigest()[:12]    # версія для кешу браузера
    meta = {"id": digest, "source": f"OpenStreetMap через Overture Maps {release}", "tiles": stats,
            "roads": len(cars), "crossings": sum(o for v in G["crossings"].values() for *_, o in v),
            "measured_width": sum(c["fixed"] for c in cars)}
    (OUT / "streets.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    print(meta)


if __name__ == "__main__":
    main()
