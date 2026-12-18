"""Мінімальна геометрія без важких залежностей (у продуктиві — PostGIS/Shapely)."""
from __future__ import annotations

import math

R = 6371008.8


def haversine_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(a))


def ring_area_m2(ring: list[list[float]]) -> float:
    """Площа кільця (лон/лат) у м² через локальну рівнокутну проєкцію; достатньо для будівель."""
    if len(ring) < 4:
        return 0.0
    lat0 = math.radians(sum(p[1] for p in ring) / len(ring))
    kx, ky = math.cos(lat0) * math.pi * R / 180, math.pi * R / 180
    s = 0.0
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        s += (x1 * kx) * (y2 * ky) - (x2 * kx) * (y1 * ky)
    return abs(s) / 2


def polygon_area_m2(geom: dict) -> float:
    if geom["type"] == "Polygon":
        rings = geom["coordinates"]
        return ring_area_m2(rings[0]) - sum(ring_area_m2(r) for r in rings[1:])
    if geom["type"] == "MultiPolygon":
        return sum(polygon_area_m2({"type": "Polygon", "coordinates": p}) for p in geom["coordinates"])
    return 0.0


def centroid(geom: dict) -> tuple[float, float]:
    t = geom["type"]
    if t == "Point":
        return tuple(geom["coordinates"][:2])  # type: ignore[return-value]
    if t == "Polygon":
        pts = geom["coordinates"][0]
    elif t == "MultiPolygon":
        pts = [p for poly in geom["coordinates"] for p in poly[0]]
    elif t == "LineString":
        pts = geom["coordinates"]
    else:
        pts = [p for part in geom["coordinates"] for p in part]
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))


class PointIndex:
    """Сітковий індекс для пошуку найближчої точки (замість R-дерева)."""

    def __init__(self, features: list[dict], cell_deg: float = 0.01):
        self.cell = cell_deg
        self.grid: dict[tuple[int, int], list[tuple[float, float, dict]]] = {}
        for f in features:
            g = f.get("geometry")
            if not g:
                continue
            lon, lat = centroid(g)
            self.grid.setdefault(self._key(lon, lat), []).append((lon, lat, f))

    def _key(self, lon: float, lat: float) -> tuple[int, int]:
        return (int(lon // self.cell), int(lat // self.cell))

    def nearest(self, lon: float, lat: float, max_rings: int = 6) -> tuple[float, dict] | None:
        kx, ky = self._key(lon, lat)
        best: tuple[float, dict] | None = None
        for ring in range(max_rings + 1):
            for i in range(kx - ring, kx + ring + 1):
                for j in range(ky - ring, ky + ring + 1):
                    if max(abs(i - kx), abs(j - ky)) != ring:
                        continue
                    for plon, plat, f in self.grid.get((i, j), []):
                        d = haversine_m(lon, lat, plon, plat)
                        if best is None or d < best[0]:
                            best = (d, f)
            if best is not None and best[0] < ring * self.cell * 70000:
                break
        return best
