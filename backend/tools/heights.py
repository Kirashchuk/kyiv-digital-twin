"""Висота кожної будівлі для 3D-моделі: ГІС Києва → OpenStreetMap → оцінка.

У ГІС Києва (KYIV_API/Адреси_полі/0) поле `floors` порожнє в ~56 % будівель, а частина
великих будинків має там «1 поверх». Тому висота береться з кількох джерел за пріоритетом:

1. **ГІС Києва** — якщо поверхів ≥ 2, або 1 для сліду до 300 м².
2. **OpenStreetMap** — `building:levels` або `height` (центр OSM-будівлі всередині контуру ГІС),
   якщо в ГІС поле порожнє або стоїть 1, а OSM каже ≥ 2.
3. **Оцінка** — для порожніх і для «1 поверху» на сліді від 300 м² (звірка з OSM показала, що там
   це помилка в 41–68 % випадків): медіана поверховості сусідніх будівель зі схожою площею сліду (до 200 м, площа ×0,5–2)
   з відомою висотою; якщо сусідів мало — типова поверховість для такої площі в Києві.
   Сліди до 50 м² (гаражі, сараї, кіоски) — 1 поверх.

Точність оцінки перевіряється на будівлях з відомою поверховістю (крос-валідація) і пишеться в meta.json.
Дані OSM: © учасники OpenStreetMap, ліцензія ODbL.
"""
from __future__ import annotations

import json
import math
import re
import sys
import time
from pathlib import Path

import httpx
import numpy as np
import shapely

from app.config import BASE_DIR, settings

OSM_RAW = BASE_DIR.parent / "data" / "osm_buildings.json"
OSM_MAX_AGE_S = 7 * 24 * 3600
OVERPASS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
M_PER_FLOOR = 3.0
NEIGHBOR_RADIUS_M = 200.0
SMALL_M2 = 50.0
SUSPICIOUS_1F_M2 = 300.0
SRC = {"gis": "ГІС Києва", "osm": "OpenStreetMap", "est": "оцінка за сусідніми будинками"}


# ------------------------------------------------------------------ OpenStreetMap
def fetch_osm(force: bool = False) -> Path:
    if not force and OSM_RAW.exists() and time.time() - OSM_RAW.stat().st_mtime < OSM_MAX_AGE_S:
        return OSM_RAW
    s, w, n, e = settings.kyiv_bbox[1], settings.kyiv_bbox[0], settings.kyiv_bbox[3], settings.kyiv_bbox[2]
    bbox = f"{s},{w},{n},{e}"
    q = (f'[out:json][timeout:300];(way["building"]["building:levels"]({bbox});way["building"]["height"]({bbox});'
         f'relation["building"]["building:levels"]({bbox});relation["building"]["height"]({bbox}););out tags center qt;')
    last = None
    for attempt in range(2):
        for url in OVERPASS:
            try:
                r = httpx.post(url, data={"data": q}, timeout=400, headers={"User-Agent": "kyiv-digital-twin/0.2"})
                r.raise_for_status()
                if not r.content.lstrip().startswith(b"{"):
                    raise RuntimeError(r.text[:200])
                OSM_RAW.parent.mkdir(parents=True, exist_ok=True)
                OSM_RAW.write_bytes(r.content)
                print(f"OSM: {len(r.json()['elements'])} будівель з поверховістю/висотою ({url})")
                return OSM_RAW
            except Exception as exc:  # noqa: BLE001
                last = exc
                print(f"  Overpass {url}: {str(exc)[:120]}", file=sys.stderr)
                time.sleep(5 + 10 * attempt)
    if OSM_RAW.exists():
        print("OSM недоступний — беру попередній знімок", file=sys.stderr)
        return OSM_RAW
    raise RuntimeError(f"Overpass недоступний: {last}")


def _max_num(v) -> float:
    nums = re.findall(r"\d+(?:[.,]\d+)?", str(v or ""))
    return max((float(x.replace(",", ".")) for x in nums), default=math.nan)


def load_osm(path: Path):
    el = json.loads(path.read_text(encoding="utf-8"))["elements"]
    lon, lat, lv, h = [], [], [], []
    for e in el:
        c = e.get("center") or {}
        if "lon" not in c:
            continue
        t = e.get("tags", {})
        levels = _max_num(t.get("building:levels"))
        height = _max_num(t.get("height") or t.get("building:height"))
        levels = levels if 1 <= levels <= 60 else math.nan
        height = height if 2 <= height <= 400 else math.nan
        if math.isnan(levels) and math.isnan(height):
            continue
        lon.append(c["lon"]); lat.append(c["lat"]); lv.append(levels); h.append(height)
    return np.array(lon), np.array(lat), np.array(lv), np.array(h)


# ------------------------------------------------------------------ оцінка за сусідами
def _local_xy(lon: np.ndarray, lat: np.ndarray):
    lat0 = math.radians(50.45)
    return lon * 111_320.0 * math.cos(lat0), lat * 110_540.0


def _neighbor_median(q_idx: np.ndarray, k_idx: np.ndarray, xy, area, floors, exclude_self: bool):
    """Медіана поверховості відомих сусідів зі схожою площею для кожного q_idx (NaN, якщо їх < 3)."""
    pts = shapely.points(xy[0], xy[1])
    tree = shapely.STRtree(pts[k_idx])
    pairs = tree.query(pts[q_idx], predicate="dwithin", distance=NEIGHBOR_RADIUS_M)
    qi, kj = q_idx[pairs[0]], k_idx[pairs[1]]
    ratio = area[kj] / np.maximum(area[qi], 1.0)
    keep = (ratio >= 0.5) & (ratio <= 2.0)
    if exclude_self:
        keep &= qi != kj
    qi, kj = qi[keep], kj[keep]
    out = np.full(len(area), np.nan)
    if not len(qi):
        return out[q_idx]
    order = np.argsort(qi, kind="stable")
    qi, vals = qi[order], floors[kj[order]]
    starts = np.flatnonzero(np.r_[True, qi[1:] != qi[:-1]])
    ends = np.r_[starts[1:], len(qi)]
    for s, e in zip(starts, ends):
        if e - s >= 3:
            out[qi[s]] = np.median(vals[s:e])
    return out[q_idx]


def _area_default(area: np.ndarray, known: np.ndarray, floors: np.ndarray):
    """Типова поверховість за площею сліду (медіана серед відомих будівель Києва)."""
    bins = np.array([0, 50, 100, 200, 400, 700, 1000, 1500, 2500, 5000, 1e12])
    table = {}
    for a, b in zip(bins[:-1], bins[1:]):
        m = known & (area >= a) & (area < b)
        table[(a, b)] = float(np.median(floors[m])) if m.any() else 1.0
    out = np.ones(len(area))
    for (a, b), v in table.items():
        out[(area >= a) & (area < b)] = v
    return out, {f"{int(a)}–{int(b) if b < 1e11 else '∞'} м²": v for (a, b), v in table.items()}


# ------------------------------------------------------------------ головна функція
def resolve_heights(geoms: np.ndarray, gis_floors: np.ndarray, refresh_osm: bool = False):
    """Повертає (floors, height_m, src, звіт) для кожної будівлі."""
    t = time.time()
    k = math.cos(math.radians(50.45)) * (math.pi * 6371008.8 / 180) ** 2
    area = shapely.area(geoms) * k
    cent = shapely.centroid(geoms)
    clon, clat = shapely.get_x(cent), shapely.get_y(cent)
    n = len(geoms)

    # OSM → ГІС: центр OSM-будівлі всередині контуру ГІС; кілька — медіана
    olon, olat, olv, oh = load_osm(fetch_osm(refresh_osm))
    tree = shapely.STRtree(geoms)
    pairs = tree.query(shapely.points(olon, olat), predicate="within")
    osm_lv = np.full(n, np.nan)
    osm_h = np.full(n, np.nan)
    if pairs.shape[1]:
        oi, gi = pairs
        o_floor = np.where(np.isnan(olv[oi]), np.round(oh[oi] / M_PER_FLOOR), olv[oi])
        order = np.argsort(gi, kind="stable")
        gi, o_floor, o_hgt = gi[order], o_floor[order], oh[oi][order]
        starts = np.flatnonzero(np.r_[True, gi[1:] != gi[:-1]])
        ends = np.r_[starts[1:], len(gi)]
        for s, e in zip(starts, ends):
            osm_lv[gi[s]] = np.nanmedian(o_floor[s:e])
            hv = o_hgt[s:e]
            if not np.all(np.isnan(hv)):
                osm_h[gi[s]] = np.nanmedian(hv)

    floors = gis_floors.astype(float).copy()
    src = np.full(n, "gis", dtype=object)
    has_osm = ~np.isnan(osm_lv) & (osm_lv >= 1)
    use_osm = has_osm & ((floors <= 0) | ((floors == 1) & (osm_lv >= 2)))
    floors[use_osm] = osm_lv[use_osm]
    src[use_osm] = "osm"

    # «1 поверх» у ГІС для великих слідів ненадійний: там, де є OSM, він вищий у 41 % (300–700 м²)
    # і 68 % (понад 700 м²) випадків. Без OSM такі будівлі оцінюємо за сусідами, як і порожні.
    suspicious = (src == "gis") & (floors == 1) & (area >= SUSPICIOUS_1F_M2)
    floors[suspicious] = 0

    known = floors >= 1
    unknown = ~known
    small = unknown & (area < SMALL_M2)
    floors[small] = 1
    src[small] = "est"

    xy = _local_xy(clon, clat)
    k_idx = np.flatnonzero(known)
    q_idx = np.flatnonzero(unknown & ~small)
    est = _neighbor_median(q_idx, k_idx, xy, area, floors, exclude_self=False)
    default, table = _area_default(area, known, floors)
    est = np.where(np.isnan(est), default[q_idx], est)
    floors[q_idx] = np.maximum(1, np.round(est))
    src[q_idx] = "est"

    # Перевірка оцінки: ховаємо відому поверховість будівель ≥ 100 м² і передбачаємо її тим самим способом
    rng = np.random.default_rng(7)
    cv = rng.choice(np.flatnonzero(known & (area >= 100)), size=min(20_000, int((known & (area >= 100)).sum())), replace=False)
    pred = _neighbor_median(cv, k_idx, xy, area, floors, exclude_self=True)
    pred = np.where(np.isnan(pred), default[cv], pred)
    err = np.abs(np.round(pred) - floors[cv])
    base_err = np.abs(1 - floors[cv])

    height = floors * M_PER_FLOOR
    osm_height = (src == "osm") & ~np.isnan(osm_h)
    height[osm_height] = osm_h[osm_height]
    height = np.round(height, 1)

    counts = {s: int((src == s).sum()) for s in SRC}
    report = {
        "sources": {SRC[s]: c for s, c in counts.items()},
        "gis_floors_missing": int((gis_floors <= 0).sum()),
        "osm_buildings_with_levels": int(len(olon)),
        "osm_matched": int(has_osm.sum()),
        "gis_1_floor_corrected_by_osm": int((use_osm & (gis_floors == 1)).sum()),
        "gis_1_floor_large_reestimated": int(suspicious.sum()),
        "estimate_check": {
            "sample": int(len(cv)),
            "mae_floors": round(float(err.mean()), 2),
            "within_1_floor": round(float((err <= 1).mean()), 3),
            "within_2_floors": round(float((err <= 2).mean()), 3),
            "mae_if_all_1_floor": round(float(base_err.mean()), 2),
        },
        "area_defaults": table,
        "osm_license": "© OpenStreetMap contributors, ODbL",
    }
    print(f"Висоти: {report['sources']}; OSM виправив «1 поверх» у {report['gis_1_floor_corrected_by_osm']}; "
          f"оцінка: похибка {report['estimate_check']['mae_floors']} пов., ±2 пов. у "
          f"{report['estimate_check']['within_2_floors']:.0%} — {time.time() - t:.0f} с")
    return floors.astype(int), height, src, report
