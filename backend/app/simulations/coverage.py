"""Аналітика «покриття укриттями»: які будівлі у видимій області далі за N м
від найближчого укриття. Обидва шари — реальні дані ГІС Києва (якщо доступні).

Відстань — по прямій (не пішохідна); пішохідну доступність додамо через
маршрутизатор (OSRM/Valhalla) у наступній фазі.
"""
from __future__ import annotations

from ..connectors.base import FetchContext
from ..connectors.registry import connector_for
from ..geo import PointIndex, centroid

MAX_SPAN_DEG = 0.06  # обмеження розміру області, щоб не тягнути 200 тис. будівель


async def shelter_coverage(bbox: tuple[float, float, float, float], threshold_m: float = 500.0) -> dict:
    minx, miny, maxx, maxy = bbox
    if (maxx - minx) > MAX_SPAN_DEG or (maxy - miny) > MAX_SPAN_DEG:
        raise ValueError("Область завелика: наблизьте карту (масштаб ≥ 14).")
    b = await connector_for("buildings").fetch(FetchContext(bbox=bbox))
    s = await connector_for("shelters").fetch(FetchContext())
    idx = PointIndex((s.data or {}).get("features", []))
    feats, far = [], 0
    for f in (b.data or {}).get("features", []):
        lon, lat = centroid(f["geometry"])
        hit = idx.nearest(lon, lat, max_rings=10)
        d = hit[0] if hit else None
        covered = d is not None and d <= threshold_m
        far += 0 if covered else 1
        f = {**f, "properties": {**f["properties"], "shelter_distance_m": round(d, 1) if d else None,
                                 "covered": covered}}
        feats.append(f)
    n = len(feats)
    return {
        "threshold_m": threshold_m,
        "buildings": n,
        "uncovered": far,
        "uncovered_share": round(far / n, 3) if n else None,
        "sources": {"buildings": b.mode_used, "shelters": s.mode_used},
        "synthetic": b.synthetic or s.synthetic,
        "data": {"type": "FeatureCollection", "features": feats},
    }
