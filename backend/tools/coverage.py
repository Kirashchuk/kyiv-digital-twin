"""Покриття укриттями для всього міста: відстань від кожної будівлі до найближчого укриття.

Укриття — живий шар ГІС Києва (KYIV_API/stiykist/FeatureServer/0). Відстань рахується по прямій
від центроїда будівлі (локальна проєкція в метрах, KD-дерево STRtree), записується в тайли (`sd`, м)
і дає миттєвий сценарій «будинки далі за радіус» для всього міста в браузері. Для статистики
беруться будівлі від 100 м² (без гаражів і сараїв); гістограми відстаней по місту й районах
пишуться в meta.json, тож частку будинків поза будь-яким радіусом браузер рахує без завантаження тайлів.
"""
from __future__ import annotations

import math
import time
from datetime import datetime, timezone

import httpx
import numpy as np
import shapely
import shapely.geometry

from app.config import settings

URL = f"{settings.arcgis_base}/stiykist/FeatureServer/0/query"
STEP_M = 50
MAX_M = 3000
MIN_AREA_M2 = 100.0


def fetch_shelters() -> tuple[np.ndarray, np.ndarray]:
    lon, lat = [], []
    offset = 0
    with httpx.Client(timeout=90) as client:
        while True:
            r = client.get(URL, params={"where": "1=1", "outFields": "objectid", "outSR": 4326, "f": "geojson",
                                        "resultOffset": offset, "resultRecordCount": 2000, "orderByFields": "objectid"})
            r.raise_for_status()
            feats = r.json().get("features", [])
            for f in feats:
                g = f.get("geometry") or {}
                if g.get("type") == "Point":
                    lon.append(g["coordinates"][0]); lat.append(g["coordinates"][1])
            if len(feats) < 2000:
                break
            offset += len(feats)
    return np.array(lon), np.array(lat)


def district_names(geoms: np.ndarray) -> list[str]:
    """Район кожної будівлі — за центроїдом у полігонах районів ГІС (у шарі будівель поле district порожнє)."""
    r = httpx.get(f"{settings.arcgis_base}/Адреси_полі/FeatureServer/1/query",
                  params={"where": "1=1", "outFields": "name", "outSR": 4326, "f": "geojson"}, timeout=90)
    r.raise_for_status()
    polys, names = [], []
    for f in r.json().get("features", []):
        if f.get("geometry"):
            polys.append(shapely.geometry.shape(f["geometry"]))
            names.append(str((f.get("properties") or {}).get("name") or "").strip())
    out = [""] * len(geoms)
    if not polys:
        return out
    tree = shapely.STRtree(np.array(polys, dtype=object))
    bi, pi = tree.query(shapely.centroid(geoms), predicate="within")
    for b, p in zip(bi, pi):
        out[b] = names[p]
    return out


def _xy(lon, lat):
    k = math.cos(math.radians(50.45))
    return np.asarray(lon) * 111_320.0 * k, np.asarray(lat) * 110_540.0


def shelter_distances(geoms: np.ndarray, districts: list[str]):
    """Повертає (відстань до найближчого укриття для кожної будівлі, м; звіт для meta.json)."""
    t = time.time()
    slon, slat = fetch_shelters()
    cent = shapely.centroid(geoms)
    bx, by = _xy(shapely.get_x(cent), shapely.get_y(cent))
    sx, sy = _xy(slon, slat)
    tree = shapely.STRtree(shapely.points(sx, sy))
    idx, dist = tree.query_nearest(shapely.points(bx, by), return_distance=True, all_matches=False)
    d = np.full(len(geoms), 9999.0)
    d[idx[0]] = dist
    sd = np.minimum(np.round(d), 9999).astype(int)

    k = math.cos(math.radians(50.45)) * (math.pi * 6371008.8 / 180) ** 2
    big = shapely.area(geoms) * k >= MIN_AREA_M2
    radii = list(range(STEP_M, MAX_M + 1, STEP_M))

    def beyond(mask):
        d = np.sort(sd[mask])
        return [int(len(d) - np.searchsorted(d, r, side="right")) for r in radii]

    if not any(districts):
        districts = district_names(geoms)
    dist_names = np.array([d or "—" for d in districts], dtype=object)
    by_district = {}
    for name in sorted(set(dist_names[big]) - {"—"}):
        m = big & (dist_names == name)
        by_district[name] = {"total": int(m.sum()), "beyond": beyond(m)}
    report = {
        "shelters": int(len(slon)),
        "shelters_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": "ГІС Києва, KYIV_API/stiykist/FeatureServer/0",
        "min_area_m2": MIN_AREA_M2,
        "radii_m": radii,
        "city": {"total": int(big.sum()), "beyond": beyond(big)},
        "districts": by_district,
        "median_m": int(np.median(sd[big])) if big.any() else None,
    }
    i500 = radii.index(500)
    print(f"Укриття: {len(slon)}; будівель від {MIN_AREA_M2:.0f} м² далі 500 м: "
          f"{report['city']['beyond'][i500]} з {report['city']['total']} — {time.time() - t:.0f} с")
    return sd, report
