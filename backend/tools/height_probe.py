"""Діагностика висот біля адреси: .venv/Scripts/python -m tools.height_probe "Юлії Здановської" [радіус_м]

Показує для будівель поруч поверховість у ГІС, що дав OSM/оцінка і підсумок у 3D-моделі.
"""
from __future__ import annotations

import math
import sys

import numpy as np
import shapely

from tools.build_buildings import load_raw
from tools.heights import resolve_heights

street = sys.argv[1] if len(sys.argv) > 1 else "Юлії Здановської"
radius = float(sys.argv[2]) if len(sys.argv) > 2 else 400.0
geoms, props = load_raw()
gis = np.array([p["floors"] for p in props])
floors, height, src, _ = resolve_heights(geoms, gis)
c = shapely.centroid(geoms)
lon, lat = shapely.get_x(c), shapely.get_y(c)
on = [i for i, p in enumerate(props) if street in p["addr"]]
if not on:
    raise SystemExit(f"Немає будівель з «{street}»")
clon, clat = float(np.median(lon[on])), float(np.median(lat[on]))
dx = (lon - clon) * 111_320 * math.cos(math.radians(clat))
dy = (lat - clat) * 110_540
k = math.cos(math.radians(50.45)) * (math.pi * 6371008.8 / 180) ** 2
area = shapely.area(geoms) * k
near = np.flatnonzero((np.hypot(dx, dy) < radius) & (area > 250))
print(f"Центр «{street}»: {clat:.5f}, {clon:.5f}; будівель > 250 м² у радіусі {radius:.0f} м: {len(near)}")
print("src  ГІС→3D  площа  адреса")
for i in sorted(near, key=lambda i: (src[i], -area[i]))[:80]:
    print(f"{src[i]:4} {gis[i]:>3}→{floors[i]:<3} {area[i]:6.0f}  {props[i]['addr'] or '#' + str(props[i]['objectid'])}")
