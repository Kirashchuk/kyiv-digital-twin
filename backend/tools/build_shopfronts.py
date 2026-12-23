"""Вітрини перших поверхів: де в будинках справді є крамниці, кафе, аптеки, банки й салони.

Раніше фасади історичних будинків, сталінок і новобудов отримували вітрини навмання. Тут їх розставлено за відкритим
набором Overture Maps Places (заклади з даних Meta, Foursquare, AllThePlaces, Microsoft; анонімно з S3):

1. беруться лише заклади з вулиці (STREET_FRONT) з достатньою певністю, що вони існують (`confidence`); точки, у які
   геокодер зсипав багато закладів (центр міста, «десь у районі»), відкинуто (HEAP);
2. заклад належить будинку, у контурі якого стоїть точка, або найближчому до NEAR_M;
3. фасад із вітринами — стіна, що дивиться на найближчу вулицю; на розі додається сусідня стіна, якщо й вона
   виходить на вулицю. У двір вітрини не виходять;
4. частка першого поверху під вітринами — за кількістю закладів і довжиною цих стін (SHOP_M на заклад).

Результат: `frontend/public/tiles/buildings/shopfronts.kdt` — gzip, байт на objectid:
біти 7–6 — частка (0 — вітрин немає), 5 — ще й стіна праворуч, 4 — ліворуч, 3–0 — напрямок стіни (16 румбів від
сходу проти годинникової стрілки); `shopfronts.json` — джерело й підсумки. Назви закладів не зберігаються.

    python -m tools.build_shopfronts [--refresh]
"""
from __future__ import annotations

import collections
import gzip
import json
import math
import sys
import time

import numpy as np
import shapely

from tools.build_streets import DATA, OUT, SEG_COLS, project, table

#: Заклади, що зазвичай мають вхід чи вітрину з вулиці, і найменша певність джерела.
STREET_FRONT = {
    # їжа й напої
    "restaurant": 0.5, "coffee_shop": 0.5, "cafe": 0.5, "bar": 0.5, "casual_eatery": 0.5, "fast_food_restaurant": 0.5,
    "food_and_drink": 0.6, "lounge": 0.6, "brewery": 0.6, "smoothie_juice_bar": 0.6,
    # торгівля; одяг і товари «взагалі» часто продають лише через соцмережі, тому поріг вищий
    "food_and_beverage_store": 0.5, "convenience_store": 0.5, "pharmacy_and_drug_store": 0.5, "electronics_store": 0.6,
    "flowers_and_gifts_store": 0.6, "personal_care_and_beauty_store": 0.6, "animal_and_pet_store": 0.6,
    "books_music_and_video_store": 0.6, "hardware_home_and_garden_store": 0.7, "sporting_goods_store": 0.7,
    "arts_crafts_and_hobby_store": 0.7, "toys_and_games_store": 0.7, "specialty_store": 0.7, "discount_store": 0.6,
    "second_hand_store": 0.7, "office_supply_store": 0.6, "department_store": 0.6, "superstore": 0.5,
    "warehouse_club_store": 0.6, "fashion_and_apparel_store": 0.75, "shopping": 0.8, "vehicle_parts_store": 0.7,
    # послуги першого поверху
    "bank_or_credit_union": 0.6, "shipping_or_delivery_service": 0.6, "laundry_service": 0.6, "printing_service": 0.7,
    "personal_or_beauty_service": 0.75, "dental_clinic": 0.7, "vision_or_eye_care_clinic": 0.6,
    "animal_or_pet_service": 0.7,
}
HEAP, NEAR_M = 8, 14.0
SHOP_M = 10.0                       # типова довжина фасаду одного закладу, м
SHARES = (0.0, 0.15, 0.4, 0.85)     # частка першого поверху за кодом (синхронно з building-layer.ts)
MAIN = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "pedestrian"}
WALL_M, CORNER_REACH_M = 5.0, 32.0  # найкоротша стіна з вітриною; як далеко від вулиці ще буває друга стіна з вітринами


def pick(rows: list[dict]) -> list[bytes]:
    """Точки закладів, які варто показати вітриною."""
    at = collections.Counter(r["geometry"] for r in rows)
    return [r["geometry"] for r in rows
            if at[r["geometry"]] < HEAP and r.get("operating_status") in (None, "open")
            and (r["confidence"] or 0) >= STREET_FRONT.get(r["basic_category"], 9)]


def assign(points: np.ndarray, buildings: np.ndarray) -> np.ndarray:
    """Номер будівлі для кожної точки або −1."""
    tree = shapely.STRtree(buildings)
    pi, bi = tree.query_nearest(points, max_distance=NEAR_M, all_matches=False)
    out = np.full(len(points), -1)
    out[pi] = bi
    return out


def walls(poly) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Стіни найбільшої частини контуру: середини, зовнішні нормалі, довжини."""
    if poly.geom_type != "Polygon":
        poly = max(poly.geoms, key=lambda g: g.area)
    c = shapely.get_coordinates(shapely.geometry.polygon.orient(poly).exterior)   # проти годинникової стрілки
    d = np.diff(c, axis=0)
    n = np.hypot(d[:, 0], d[:, 1])
    keep = n > 0.3
    d, n, a = d[keep], n[keep], c[:-1][keep]
    return a + d / 2, np.c_[d[:, 1], -d[:, 0]] / n[:, None], n


def front(poly, streets: shapely.STRtree) -> tuple[int, bool, bool, float] | None:
    """Стіна до вулиці: (румб 0…15, праворуч, ліворуч, довжина стін під вітрини, м) або None, якщо вулиці поруч немає."""
    mid, nor, length = walls(poly)
    probe = shapely.points(mid + nor)
    near = streets.geometries[streets.nearest(probe)]
    foot = shapely.get_coordinates(shapely.line_interpolate_point(near, shapely.line_locate_point(near, probe)))
    way = foot - mid
    dist = np.hypot(way[:, 0], way[:, 1])
    facing = (way * nor).sum(axis=1) > 0.55 * dist
    # стіни одного напрямку — один фасад: довжина важить не менше за близькість
    ang = np.arctan2(nor[:, 1], nor[:, 0])
    best, score = None, -1.0
    for i in np.flatnonzero(facing & (length >= min(WALL_M, length.max()))):
        same = facing & (np.cos(ang - ang[i]) > 0.92)
        s = length[same].sum() / (8.0 + dist[i])
        if s > score:
            best, score = i, s
    if best is None or dist[best] > 120:
        return None
    a = ang[best]
    total = length[facing & (np.cos(ang - a) > 0.92)].sum()
    sides = []
    for turn in (-math.pi / 2, math.pi / 2):                        # праворуч, ліворуч (якщо дивитися з будинку)
        ok = facing & (np.cos(ang - a - turn) > 0.92) & (dist < min(CORNER_REACH_M, dist[best] * 2 + 8))
        sides.append(bool(length[ok].sum() >= WALL_M))
        total += length[ok].sum() if sides[-1] else 0.0
    return round(a / (math.pi / 8)) % 16, sides[0], sides[1], float(total)


def encode(count: int, wall: tuple[int, bool, bool, float] | None) -> int:
    if not count or wall is None:
        return 0
    k, right, left, m = wall
    share = count * SHOP_M / max(m, 1.0)
    level = 1 if share < 0.25 else 2 if share < 0.6 else 3
    return level << 6 | right << 5 | left << 4 | k


def main() -> None:
    from tools.build_buildings import load_raw

    t = time.time()
    refresh = "--refresh" in sys.argv
    tab, release = table("places", "place", ["basic_category", "confidence", "operating_status", "geometry"], "places", refresh)
    pts = pick(tab.to_pylist())
    seg, _ = table("street_segments", "segment", SEG_COLS, "transportation", refresh)
    lines = [g for g, s, c in zip(seg["geometry"].to_pylist(), seg["subtype"].to_pylist(), seg["class"].to_pylist())
             if s == "road" and c in MAIN]
    streets = shapely.STRtree(project(shapely.from_wkb(lines)))
    geoms, props = load_raw()
    b = project(geoms)
    shapely.prepare(b)
    owner = assign(project(shapely.from_wkb(pts)), b)
    per = collections.Counter(owner[owner >= 0].tolist())
    out = np.zeros(max(p["objectid"] for p in props) + 1, np.uint8)
    for i, n in per.items():
        out[props[i]["objectid"]] = encode(n, front(b[i], streets))
    data = gzip.compress(out.tobytes(), compresslevel=9, mtime=0)
    folder = OUT / "buildings"
    (folder / "shopfronts.kdt").write_bytes(data)
    lv = np.bincount(out >> 6, minlength=4)
    meta = {"source": f"Overture Maps Places {release}", "url": "https://docs.overturemaps.org/guides/places/",
            "licence": "CDLA-Permissive-2.0, Apache-2.0, CC0-1.0", "places": len(pts), "matched": int((owner >= 0).sum()),
            "buildings": int((out > 0).sum()), "levels": lv[1:].tolist(), "shares": list(SHARES)}
    (folder / "shopfronts.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(json.dumps(meta, ensure_ascii=False), f"{len(data) / 1024:.0f} КБ, {time.time() - t:.0f} с")


if __name__ == "__main__":
    main()
