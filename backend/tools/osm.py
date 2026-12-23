"""Будівлі OpenStreetMap для 3D-моделі: поверховість, висота, форма й колір даху, матеріал.

Один набір тегів для висот (tools/heights.py) і вигляду (tools/build_appearance.py):
`building:levels`, `height`, `building:height`, `min_height`, `roof:shape`, `roof:height`, `roof:levels`,
`roof:orientation`, `building:colour`, `roof:colour`, `building:material`, `roof:material`.

Джерела за пріоритетом:
1. **Overpass API** — свіжі теги OSM (раннери GitHub його досягають).
2. **Overture Maps** (тема buildings, записи з джерелом OpenStreetMap) — щомісячний знімок OSM на AWS Open Data,
   читається анонімно з S3 лише для меж Києва (≈25 с). Overture перекладає теги OSM у свої поля
   (num_floors, height, roof_shape, facade_color…), тож результат той самий. Потрібен, коли Overpass недоступний:
   з хмарних сесій він скидає з'єднання ще на TLS (перевірено 19–20.12.2026).
3. Попередній знімок `backend/data/osm_buildings.json.gz`.

Результат — словник масивів numpy однакової довжини: точка всередині будівлі (lon, lat), числові теги (NaN — немає)
і рядкові (порожній рядок — немає). Дані OSM: © учасники OpenStreetMap, ліцензія ODbL.
"""
from __future__ import annotations

import gzip
import json
import math
import re
import sys
import time
from pathlib import Path

import httpx
import numpy as np

from app.config import BASE_DIR, settings

CACHE = BASE_DIR.parent / "data" / "osm_buildings.json.gz"
CACHE_MAX_AGE_S = 7 * 24 * 3600
OVERPASS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
OVERTURE_BUCKET = "overturemaps-us-west-2/release"
KEYS = ["building:levels", "height", "building:height", "min_height", "roof:shape", "roof:height", "roof:levels",
        "roof:orientation", "building:colour", "roof:colour", "building:material", "roof:material"]
NUM = ["levels", "height", "min_height", "roof_height", "roof_levels"]
STR = ["roof_shape", "roof_orientation", "building_colour", "roof_colour", "building_material", "roof_material"]


def _num(v) -> float:
    """Найбільше число з тегу («5;9» → 9, «12,5 m» → 12,5); NaN — немає."""
    nums = re.findall(r"\d+(?:[.,]\d+)?", str(v if v is not None else ""))
    return max((float(x.replace(",", ".")) for x in nums), default=math.nan)


def _clean(rec: dict) -> dict | None:
    lv = rec.get("levels", math.nan)
    rec["levels"] = lv if 1 <= lv <= 60 else math.nan
    h = rec.get("height", math.nan)
    rec["height"] = h if 2 <= h <= 400 else math.nan
    for k in ("min_height", "roof_height", "roof_levels"):
        v = rec.get(k, math.nan)
        rec[k] = v if 0 <= v <= 200 else math.nan
    for k in STR:
        rec[k] = str(rec.get(k) or "").strip().lower()
    if all(math.isnan(rec[k]) for k in NUM) and not any(rec[k] for k in STR):
        return None
    return rec


# ------------------------------------------------------------------ Overpass
def _from_overpass() -> list[dict]:
    w, s, e, n = settings.kyiv_bbox
    bbox = f"{s},{w},{n},{e}"
    parts = "".join(f'way["building"]["{k}"]({bbox});relation["building"]["{k}"]({bbox});' for k in KEYS)
    q = f"[out:json][timeout:300];({parts});out tags center qt;"
    last = None
    for attempt in range(2):
        for url in OVERPASS:
            try:
                r = httpx.post(url, data={"data": q}, timeout=400, headers={"User-Agent": "kyiv-digital-twin/0.5"})
                r.raise_for_status()
                if not r.content.lstrip().startswith(b"{"):
                    raise RuntimeError(r.text[:200])
                out = []
                for el in r.json()["elements"]:
                    c = el.get("center") or {}
                    if "lon" not in c:
                        continue
                    t = el.get("tags", {})
                    rec = _clean({
                        "lon": c["lon"], "lat": c["lat"], "levels": _num(t.get("building:levels")),
                        "height": _num(t.get("height") or t.get("building:height")), "min_height": _num(t.get("min_height")),
                        "roof_height": _num(t.get("roof:height")), "roof_levels": _num(t.get("roof:levels")),
                        "roof_shape": t.get("roof:shape"), "roof_orientation": t.get("roof:orientation"),
                        "building_colour": t.get("building:colour"), "roof_colour": t.get("roof:colour"),
                        "building_material": t.get("building:material"), "roof_material": t.get("roof:material"),
                    })
                    if rec:
                        out.append(rec)
                print(f"OSM (Overpass {url}): {len(out)} будівель з потрібними тегами")
                return out
            except Exception as exc:  # noqa: BLE001
                last = exc
                print(f"  Overpass {url}: {str(exc)[:120]}", file=sys.stderr)
                time.sleep(3 + 7 * attempt)
    raise RuntimeError(f"Overpass недоступний: {last}")


# ------------------------------------------------------------------ Overture Maps (S3, анонімно)
def overture_release(fs) -> str:
    import pyarrow.fs as pafs

    rels = sorted(i.path for i in fs.get_file_info(pafs.FileSelector(OVERTURE_BUCKET)) if i.type == pafs.FileType.Directory)
    return rels[-1]


def read_overture(kind: str, columns: list[str], theme: str = "buildings"):
    """Таблиця Overture (напр. buildings/building_part чи transportation/segment) у межах Києва за статистикою bbox груп рядків."""
    import pyarrow.compute as pc
    import pyarrow.dataset as ds
    import pyarrow.fs as pafs

    fs = pafs.S3FileSystem(anonymous=True, region="us-west-2")
    rel = overture_release(fs)
    w, s, e, n = settings.kyiv_bbox
    f = lambda k: pc.field(("bbox", k))  # noqa: E731
    flt = (f("xmin") < e) & (f("xmax") > w) & (f("ymin") < n) & (f("ymax") > s)
    d = ds.dataset(f"{rel}/theme={theme}/type={kind}", filesystem=fs, format="parquet")
    t = time.time()
    tab = d.to_table(columns=columns, filter=flt)
    print(f"Overture {rel.rsplit('/', 1)[-1]} {kind}: {tab.num_rows} записів у межах Києва за {time.time() - t:.0f} с")
    return tab, rel.rsplit("/", 1)[-1]


def _from_overture() -> list[dict]:
    import shapely

    cols = ["sources", "num_floors", "height", "min_height", "roof_shape", "roof_height", "roof_orientation",
            "facade_color", "roof_color", "facade_material", "roof_material", "geometry"]
    tab, _ = read_overture("building", cols)
    d = tab.to_pydict()
    geoms = shapely.from_wkb(d["geometry"])
    pts = shapely.point_on_surface(geoms)
    lon, lat = shapely.get_x(pts), shapely.get_y(pts)
    out = []
    for i in range(tab.num_rows):
        src = d["sources"][i] or []
        if not src or src[0].get("dataset") != "OpenStreetMap":
            continue
        g = lambda k: d[k][i]  # noqa: E731
        rec = _clean({
            "lon": float(lon[i]), "lat": float(lat[i]),
            "levels": float(g("num_floors")) if g("num_floors") is not None else math.nan,
            "height": float(g("height")) if g("height") is not None else math.nan,
            "min_height": float(g("min_height")) if g("min_height") is not None else math.nan,
            "roof_height": float(g("roof_height")) if g("roof_height") is not None else math.nan,
            "roof_levels": math.nan,
            "roof_shape": g("roof_shape"), "roof_orientation": g("roof_orientation"),
            "building_colour": g("facade_color"), "roof_colour": g("roof_color"),
            "building_material": g("facade_material"), "roof_material": g("roof_material"),
        })
        if rec:
            out.append(rec)
    print(f"OSM (через Overture): {len(out)} будівель з потрібними тегами")
    return out


# ------------------------------------------------------------------ головна функція
def load_osm_buildings(refresh: bool = False) -> dict[str, np.ndarray]:
    recs, source = None, None
    if not refresh and CACHE.exists() and time.time() - CACHE.stat().st_mtime < CACHE_MAX_AGE_S:
        payload = json.loads(gzip.decompress(CACHE.read_bytes()))
        recs, source = payload["records"], payload["source"]
    if recs is None:
        for name, fn in (("Overpass API", _from_overpass), ("Overture Maps", _from_overture)):
            try:
                recs, source = fn(), name
                break
            except Exception as exc:  # noqa: BLE001
                print(f"OSM з {name} не отримано: {str(exc)[:160]}", file=sys.stderr)
        if recs is not None:
            CACHE.parent.mkdir(parents=True, exist_ok=True)
            CACHE.write_bytes(gzip.compress(json.dumps({"source": source, "records": recs}, separators=(",", ":"))
                                            .encode(), mtime=0))
        elif CACHE.exists():
            print("OSM недоступний — беру попередній знімок", file=sys.stderr)
            payload = json.loads(gzip.decompress(CACHE.read_bytes()))
            recs, source = payload["records"], payload["source"]
        else:
            raise RuntimeError("OSM недоступний: ні Overpass, ні Overture")
    out: dict[str, np.ndarray] = {
        "lon": np.array([r["lon"] for r in recs], dtype=float),
        "lat": np.array([r["lat"] for r in recs], dtype=float),
    }
    for k in NUM:
        out[k] = np.array([r[k] if r[k] is not None else math.nan for r in recs], dtype=float)
    for k in STR:
        out[k] = np.array([r[k] for r in recs], dtype=object)
    out["source"] = source  # type: ignore[assignment]
    return out


def match_to_buildings(geoms: np.ndarray, osm: dict, max_dist_m: float = 10.0) -> tuple[np.ndarray, np.ndarray]:
    """Пари (індекс OSM, індекс будівлі ГІС): точка OSM усередині контуру; якщо ні — найближчий контур до max_dist_m."""
    import shapely

    pts = shapely.points(osm["lon"], osm["lat"])
    tree = shapely.STRtree(geoms)
    oi, gi = tree.query(pts, predicate="within")
    rest = np.setdiff1d(np.arange(len(pts)), oi)
    if len(rest):
        deg = max_dist_m / 111_320.0 / math.cos(math.radians(50.45))
        ri, rg = tree.query_nearest(pts[rest], max_distance=deg, all_matches=False)
        oi = np.r_[oi, rest[ri]]
        gi = np.r_[gi, rg]
    return oi, gi
