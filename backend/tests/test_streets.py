"""Контури вулиць: проєкція, арифметика розмітки, перехрестя й те, що записано в архіви для браузера."""
import gzip
import json
from pathlib import Path

import mapbox_vector_tile
import numpy as np
import pytest
import shapely

from tools import build_streets as bs

TILES = Path(__file__).resolve().parents[2] / "frontend" / "public" / "tiles"


def car(coords, half=3.5, rank=0, **extra):
    line = shapely.linestrings(coords)
    return {"line": line, "len": line.length, "half": half, "rank": rank, "cls": "secondary" if rank == 0 else "residential",
            "sub": None, "bridge": False, "n": 2, "oneway": 0, **extra}


def test_projection_is_metric_and_matches_tiles():
    a, b = bs.project(shapely.points([[30.5234, 50.4501], [30.5234, 50.4591]]))
    assert shapely.distance(a, b) == pytest.approx(1001, abs=4)          # 0,009° широти ≈ 1 км
    x0, y0, x1, y1 = bs.tile_rect(15, 19164, 11042)
    assert x1 - x0 == pytest.approx(y1 - y0) == pytest.approx(778.7, abs=2)


def test_marking_is_interrupted_and_dashed():
    assert bs._minus([(0, 100)], [(20, 30), (90, 120)]) == [(0, 20), (30, 90)]
    dashes = bs._dash(0, 100, 2, 6)
    assert all(b - a == pytest.approx(2) for a, b in dashes)
    assert dashes[0][0] == pytest.approx(100 - dashes[-1][1])            # штрихи симетричні щодо країв


def test_junction_has_rounded_corners_and_no_marking():
    cars = [car([(-60, 0), (0, 0), (60, 0)]), car([(0, 0), (0, 60)])]
    nodes = {"x": [(0, 60.0), (1, 0.0)]}
    bs.G.update(cars=cars, nodes=nodes)
    shapes = bs._junctions(["x"])
    corners = shapely.union_all([g for g, *_ in shapes])
    road = shapely.union_all([c["line"].buffer(c["half"], cap_style="flat") for c in cars])
    extra = shapely.difference(corners, road)
    assert 15 < extra.area < 40                                          # два роги радіусом 8 м: 2 × (1 − π/4) × 64 ≈ 27
    assert extra.contains(shapely.Point(4.2, 4.2)) and not extra.contains(shapely.Point(9, 9))
    bs.G.update(cross_cuts=bs.cross_cuts(cars, nodes), crossings={})
    lines, _ = bs._marks([0])
    gap = shapely.box(-3.5, -3.5, 3.5, 3.5)
    assert lines and not any(g.intersects(gap) for g, *_ in lines)


def test_crossing_stripes_stay_on_the_road():
    cars = [car([(0, 0), (100, 0)], half=5)]
    bs.G.update(cars=cars, nodes={}, cross_cuts={}, crossings={0: [(50.0, True, True)]})
    lines, bars = bs._marks([0])
    assert 8 <= len(bars) <= 10
    assert max(abs(shapely.get_coordinates(g)[:, 1]).max() for g, _ in bars) < 5
    assert sum(kind == bs.STOP for _, kind, _ in lines) == 2             # двостороння вулиця: стоп-лінія з кожного боку


@pytest.fixture(scope="module")
def archives():
    from pmtiles.reader import MmapSource, Reader

    files = [(TILES / f"{n}.pmtiles").open("rb") for n in ("streets", "street-marks")]
    yield [Reader(MmapSource(f)) for f in files]
    for f in files:
        f.close()


def test_archives_show_khreshchatyk(archives):
    """Хрещатик біля Головпоштамту: асфальт, тротуар і розмітка на місці."""
    from pmtiles.tile import TileType

    lon, lat = 30.5222, 50.4480
    for reader, z, layer in zip(archives, (15, 16), ("street", "mark")):
        assert reader.header()["tile_type"] == TileType.MVT
        p = shapely.get_coordinates(bs.project(shapely.points([[lon, lat]])))[0]
        x0, _, _, y1 = bs.tile_rect(z, 0, 0)
        side = bs._W / 2**z
        data = reader.get(z, int((p[0] - x0) // side), int((y1 - p[1]) // side))
        tile = mapbox_vector_tile.decode(gzip.decompress(data))
        kinds = {f["properties"]["k"] for f in tile[layer]["features"]}
        assert kinds >= ({bs.STREET, bs.SERVICE, bs.WALKWAY} if layer == "street" else {bs.LINE})


def test_meta_is_plausible():
    meta = json.loads((TILES / "streets.json").read_text(encoding="utf-8"))
    assert meta["roads"] > 60_000 and meta["crossings"] > 6_000
    assert all(t["mb"] < 25 for t in meta["tiles"].values())
    assert np.isfinite(meta["measured_width"])
