"""LoD2: частини будівель з OpenStreetMap (`building:part`) замість однієї призми на будівлю.

У OSM складні будівлі (храми з банями, висотки зі стилобатом, вежі, галереї на опорах) описано частинами:
кожна має свій контур, висоту (`height` / `building:levels`), нижню позначку (`min_height` / `building:min_level`)
і форму даху (`roof:shape`, `roof:height`). За схемою Simple 3D Buildings висота — від землі до верху даху,
а `building:levels` рахує поверхи від землі (без даху).

Тут частини прив'язуються до будівель ГІС Києва (точка частини — усередині контуру ГІС; частина має щонайменше
на 60 % лежати в цьому контурі):
* частини покривають ≥ 75 % контуру ГІС — будівля на детальних тайлах (z14) замінюється своїми частинами;
* покривають менше — будівля лишається, а додаються лише частини, що здіймаються над нею (вежі, бані, шпилі).

Джерела, як і для будівель (tools/osm.py): Overpass API, а якщо він недоступний — Overture Maps на S3
(тема buildings/building_part, той самий OSM). Кеш — backend/data/osm_parts.json.gz.
Дані OSM: © учасники OpenStreetMap, ліцензія ODbL.
"""
from __future__ import annotations

import gzip
import json
import math
import sys
import time

import httpx
import numpy as np

from app.config import BASE_DIR, settings
from tools.build_appearance import ROOF_SHAPES  # коди форм дахів (у тайлі: код + 1, 0 — невідома)
from tools.osm import OVERPASS, _num, read_overture

CACHE = BASE_DIR.parent / "data" / "osm_parts.json.gz"
CACHE_MAX_AGE_S = 7 * 24 * 3600
M_PER_LEVEL = 3.0           # висота поверху частини, якщо в OSM лише кількість поверхів
COVER_REPLACE = 0.75        # частка контуру ГІС під частинами, з якої будівля замінюється частинами
PART_INSIDE = 0.6           # частина належить будівлі, якщо щонайменше стільки її площі — у контурі ГІС
PROTRUDE_M = 0.5            # частина «здіймається», якщо її верх вищий за будівлю ГІС хоча б на стільки


def _colour(v) -> int:
    """'#AABBCC' / 'aabbcc' / назва з кількох основних → 0xAABBCC + 1 (0 — немає)."""
    s = str(v or "").strip().lower()
    named = {"white": "ffffff", "black": "202020", "red": "a03c32", "brown": "7b4a35", "grey": "8c8c8c", "gray": "8c8c8c",
             "yellow": "e6c35a", "green": "4f7a55", "blue": "3e6f9e", "beige": "e0d2b0", "orange": "d27a3c"}
    s = named.get(s, s.lstrip("#"))
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    try:
        return int(s, 16) + 1 if len(s) == 6 else 0
    except ValueError:
        return 0


def _record(rings: list, t: dict) -> dict | None:
    """Частина з тегами OSM (ключі Overpass) → запис кешу. None — підземна або без висоти й поверхів."""
    if str(t.get("location", "")).lower() == "underground" or str(t.get("building:part", "")).lower() in ("no", "underground"):
        return None
    shape = str(t.get("roof:shape") or "").strip().lower()
    rec = {
        "rings": rings,
        "height": _num(t.get("height") or t.get("building:height")),
        "min_height": _num(t.get("min_height")),
        "levels": _num(t.get("building:levels")),
        "min_level": _num(t.get("building:min_level")),
        "roof_shape": shape if shape in ROOF_SHAPES else "",
        "roof_height": _num(t.get("roof:height")),
        "roof_levels": _num(t.get("roof:levels")),
        "wall": _colour(t.get("building:colour")),
        "roof": _colour(t.get("roof:colour")),
    }
    for k in ("height", "min_height", "levels", "min_level", "roof_height", "roof_levels"):
        if not (0 <= rec[k] <= 400):
            rec[k] = math.nan
    if math.isnan(rec["height"]) and math.isnan(rec["levels"]) and math.isnan(rec["min_height"]) and not shape:
        return None
    return rec


# ------------------------------------------------------------------ Overpass
def _rings_from_relation(el: dict) -> list:
    """Кільця мультиполігона з геометрії членів (лише замкнені лінії; зовнішні — першими)."""
    outer, inner = [], []
    for m in el.get("members", []):
        g = m.get("geometry") or []
        if len(g) >= 4 and g[0] == g[-1]:
            (outer if m.get("role") != "inner" else inner).append([[p["lon"], p["lat"]] for p in g])
    return outer[:1] + inner if outer else []


def _from_overpass() -> list[dict]:
    w, s, e, n = settings.kyiv_bbox
    bbox = f"{s},{w},{n},{e}"
    q = f'[out:json][timeout:300];(way["building:part"]({bbox});relation["building:part"]({bbox}););out tags geom qt;'
    last = None
    for url in OVERPASS:
        try:
            r = httpx.post(url, data={"data": q}, timeout=400, headers={"User-Agent": "kyiv-digital-twin/0.5"})
            r.raise_for_status()
            out = []
            for el in r.json()["elements"]:
                if el["type"] == "way":
                    g = el.get("geometry") or []
                    rings = [[[p["lon"], p["lat"]] for p in g]] if len(g) >= 4 and g[0] == g[-1] else []
                else:
                    rings = _rings_from_relation(el)
                rec = _record(rings, el.get("tags", {})) if rings else None
                if rec:
                    out.append(rec)
            print(f"Частини будівель OSM (Overpass {url}): {len(out)}")
            return out
        except Exception as exc:  # noqa: BLE001
            last = exc
            print(f"  Overpass {url}: {str(exc)[:120]}", file=sys.stderr)
    raise RuntimeError(f"Overpass недоступний: {last}")


# ------------------------------------------------------------------ Overture Maps
def _from_overture() -> list[dict]:
    import shapely

    cols = ["is_underground", "height", "min_height", "num_floors", "min_floor", "roof_shape", "roof_height",
            "facade_color", "roof_color", "geometry"]
    tab, _ = read_overture("building_part", cols)
    d = tab.to_pydict()
    geoms = shapely.from_wkb(d["geometry"])
    out = []
    for i, g in enumerate(geoms):
        if d["is_underground"][i]:
            continue
        polys = list(g.geoms) if g.geom_type == "MultiPolygon" else [g] if g.geom_type == "Polygon" else []
        tags = {"height": d["height"][i], "min_height": d["min_height"][i], "building:levels": d["num_floors"][i],
                "building:min_level": d["min_floor"][i], "roof:shape": d["roof_shape"][i], "roof:height": d["roof_height"][i],
                "building:colour": d["facade_color"][i], "roof:colour": d["roof_color"][i]}
        for p in polys:
            rings = [[list(c) for c in p.exterior.coords]] + [[list(c) for c in r.coords] for r in p.interiors]
            rec = _record(rings, tags)
            if rec:
                out.append(rec)
    print(f"Частини будівель OSM (через Overture): {len(out)}")
    return out


def load_parts(refresh: bool = False) -> tuple[list[dict], str]:
    if not refresh and CACHE.exists() and time.time() - CACHE.stat().st_mtime < CACHE_MAX_AGE_S:
        p = json.loads(gzip.decompress(CACHE.read_bytes()))
        return p["records"], p["source"]
    for name, fn in (("Overpass API", _from_overpass), ("Overture Maps", _from_overture)):
        try:
            recs = fn()
        except Exception as exc:  # noqa: BLE001
            print(f"Частини OSM з {name} не отримано: {str(exc)[:160]}", file=sys.stderr)
            continue
        CACHE.parent.mkdir(parents=True, exist_ok=True)
        CACHE.write_bytes(gzip.compress(json.dumps({"source": name, "records": recs}, separators=(",", ":")).encode(), mtime=0))
        return recs, name
    if CACHE.exists():
        print("Частини OSM недоступні — беру попередній знімок", file=sys.stderr)
        p = json.loads(gzip.decompress(CACHE.read_bytes()))
        return p["records"], p["source"]
    raise RuntimeError("частини будівель OSM недоступні")


# ------------------------------------------------------------------ прив'язка до будівель ГІС
def _nan(v: float) -> bool:
    return v is None or (isinstance(v, float) and math.isnan(v))


def part_heights(rec: dict, parent_top: float) -> tuple[float, float, float] | None:
    """(верх, низ, висота даху; NaN — невідома) частини, м. None — частина вироджена."""
    rh = rec["roof_height"] if not _nan(rec["roof_height"]) else (
        rec["roof_levels"] * M_PER_LEVEL if not _nan(rec["roof_levels"]) else math.nan)
    low = rec["min_height"] if not _nan(rec["min_height"]) else (
        rec["min_level"] * M_PER_LEVEL if not _nan(rec["min_level"]) else 0.0)
    if not _nan(rec["height"]):
        top = rec["height"]
    elif not _nan(rec["levels"]):
        top = rec["levels"] * M_PER_LEVEL + (0.0 if _nan(rh) else rh)
    else:
        top = parent_top
    if top < low + 0.5 or top > 400:
        return None
    return float(top), float(low), float(rh)


def assign_parts(geoms: np.ndarray, tops: np.ndarray, parts: list[dict]) -> tuple[set[int], list[tuple], dict]:
    """Частини → (індекси будівель ГІС, що замінюються частинами, [(геометрія, індекс будівлі, верх, низ, дах, запис)], звіт).

    tops — висота кожної будівлі ГІС у 3D-моделі (до карниза), м: для частин без висоти й поверхів і для перевірки,
    чи здіймається частина над будівлею, яку не замінено.
    """
    import shapely
    from shapely.geometry import Polygon

    polys, recs = [], []
    for r in parts:
        try:
            p = Polygon(r["rings"][0], r["rings"][1:])
            if not p.is_valid:
                p = p.buffer(0)
            if p.is_empty or p.area <= 0:
                continue
        except Exception:  # noqa: BLE001
            continue
        polys.append(p)
        recs.append(r)
    polys = np.array(polys, dtype=object)
    tree = shapely.STRtree(geoms)
    pi, gi = tree.query(shapely.point_on_surface(polys), predicate="within")
    inside = shapely.area(shapely.intersection(polys[pi], geoms[gi])) / np.maximum(shapely.area(polys[pi]), 1e-18)
    ok = inside >= PART_INSIDE
    pi, gi = pi[ok], gi[ok]
    groups: dict[int, list[int]] = {}
    for p, g in zip(pi, gi):
        groups.setdefault(int(g), []).append(int(p))
    replaced: set[int] = set()
    out: list[tuple] = []
    partial = 0
    for g, idx in groups.items():
        cover = shapely.area(shapely.intersection(shapely.union_all(polys[idx]), geoms[g])) / max(shapely.area(geoms[g]), 1e-18)
        full = cover >= COVER_REPLACE
        added = 0
        for p in idx:
            hs = part_heights(recs[p], float(tops[g]))
            if hs is None:
                continue
            if not full and hs[0] < tops[g] + PROTRUDE_M:
                continue  # схована всередині будівлі, яку не замінено
            out.append((polys[p], g, *hs, recs[p]))
            added += 1
        if full and added:
            replaced.add(g)
        elif added:
            partial += 1
    report = {
        "parts_total": len(recs), "parts_matched": int(len(pi)), "parts_used": len(out),
        "buildings_replaced_by_parts": len(replaced), "buildings_with_protruding_parts": partial,
        "rules": f"частина ≥{int(PART_INSIDE * 100)} % у контурі ГІС; заміна, якщо частини вкривають ≥{int(COVER_REPLACE * 100)} % контуру; "
                 f"інакше — лише частини, вищі за будівлю; поверх частини — {M_PER_LEVEL} м",
    }
    return replaced, out, report
