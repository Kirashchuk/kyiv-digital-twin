"""Вітрини: які заклади враховано, на яку стіну вони лягають і чи цілі файли для браузера."""
import gzip
import json
import math
from pathlib import Path

import numpy as np
import pytest
import shapely

from tools import build_shopfronts as sf

TILES = Path(__file__).resolve().parents[2] / "frontend" / "public" / "tiles" / "buildings"


def place(xy, cat="cafe", conf=0.9, status=None):
    return {"geometry": shapely.to_wkb(shapely.Point(xy)), "basic_category": cat, "confidence": conf, "operating_status": status}


def test_pick_keeps_street_places_only():
    rows = [place((1, 1)), place((2, 1), "storage_facility"), place((3, 1), conf=0.2), place((4, 1), "fashion_and_apparel_store", 0.6),
            place((5, 1), status="permanently_closed"), place((6, 1), None)]
    assert sf.pick(rows) == [rows[0]["geometry"]]


def test_pick_drops_geocoder_heaps():
    heap = [place((30.52, 50.45))] * sf.HEAP
    assert sf.pick([*heap, place((30.6, 50.5))]) == [place((30.6, 50.5))["geometry"]]


def test_assign_inside_then_nearest():
    houses = np.array([shapely.box(0, 0, 10, 10), shapely.box(30, 0, 40, 10)])
    got = sf.assign(np.array([shapely.Point(5, 5), shapely.Point(27, 5), shapely.Point(100, 5)]), houses)
    assert got.tolist() == [0, 1, -1]


@pytest.mark.parametrize("street, turn", [(((-50, -8), (90, -8)), 12), (((48, -50), (48, 90)), 0), (((-50, 18), (90, 18)), 4)])
def test_front_faces_the_street(street, turn):
    k, right, left, m = sf.front(shapely.box(0, 0, 40, 10), shapely.STRtree([shapely.LineString(street)]))
    assert (k, right, left) == (turn, False, False)          # 0 — схід, 4 — північ, 12 — південь
    assert m == pytest.approx(10 if turn == 0 else 40)


def test_corner_house_gets_both_walls():
    # вулиці з півдня і зі сходу: головна стіна довша, південна; східна — ліворуч від неї, якщо дивитися з будинку
    streets = shapely.STRtree([shapely.LineString([(-50, -8), (90, -8)]), shapely.LineString([(48, -50), (48, 90)])])
    k, right, left, m = sf.front(shapely.box(0, 0, 40, 20), streets)
    assert (k, right, left, m) == (12, False, True, pytest.approx(60))


def test_house_far_from_streets_has_no_shops():
    assert sf.front(shapely.box(0, 0, 40, 10), shapely.STRtree([shapely.LineString([(-50, -300), (90, -300)])])) is None


def test_encode_levels():
    wall = (12, False, True, 60.0)
    assert sf.encode(0, wall) == 0 and sf.encode(3, None) == 0
    assert sf.encode(1, wall) == 1 << 6 | 16 | 12
    assert [sf.encode(n, wall) >> 6 for n in (1, 2, 3, 4, 40)] == [1, 2, 2, 3, 3]


def test_published_file():
    data = np.frombuffer(gzip.decompress((TILES / "shopfronts.kdt").read_bytes()), np.uint8)
    meta = json.loads((TILES / "shopfronts.json").read_text(encoding="utf-8"))
    assert len(data) == len((TILES / "appearance.bin").read_bytes())
    assert (data > 0).sum() == meta["buildings"] == sum(meta["levels"])
    assert not ((data > 0) & (data < 64)).any()
    assert 5000 < meta["buildings"] < 15000
    assert set(meta) == {"source", "url", "licence", "places", "matched", "buildings", "levels", "shares"}   # без назв закладів


def test_shares_match_the_shader():
    src = (TILES.parents[2] / "src" / "building-layer.ts").read_text(encoding="utf-8")
    assert "level == 1 ? 0.15 : level == 2 ? 0.4 : 0.85" in src and sf.SHARES[1:] == (0.15, 0.4, 0.85)
    assert "* 0.392699" in src and math.isclose(math.pi / 8, 0.392699, abs_tol=1e-6)
