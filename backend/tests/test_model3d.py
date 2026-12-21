"""3D-модель будівель: модель висоти, форми дахів і узгодженість файлів, які читає фронтенд."""
import json
import re
from pathlib import Path

import numpy as np

from tools import build_appearance, heights

ROOT = Path(__file__).resolve().parents[2]
TILES = ROOT / "frontend" / "public" / "tiles" / "buildings"


def test_lad_is_robust_to_outliers():
    rng = np.random.default_rng(1)
    f = rng.integers(3, 25, 300).astype(float)
    h = 1.5 + 3.1 * f + rng.normal(0, 0.5, f.size)
    h[:20] = 3 * h[:20]  # «висота» іншої частини комплексу — грубі викиди
    a, b = heights._lad(f, h)
    assert abs(b - 3.1) < 0.1 and abs(a - 1.5) < 1.0


def test_model_height_below_and_above_threshold():
    mh = heights.model_height(np.array([1, 2, 3, 9]), 1.53, 3.155)
    assert list(mh[:2]) == [3.0, 6.0]                      # до 2 поверхів — 3 м на поверх
    assert np.allclose(mh[2:], [1.53 + 3.155 * 3, 1.53 + 3.155 * 9])


def test_floors_band_matches_frontend():
    # appearance.ts → floorsBand: 1–2, 3–5, 6–8, 9+
    assert [build_appearance.floors_band(f) for f in (1, 2, 3, 5, 6, 8, 9, 25)] == [1, 1, 2, 2, 3, 3, 4, 4]


def test_roof_shapes_in_sync_with_frontend():
    ts = (ROOT / "frontend" / "src" / "roofs-geometry.ts").read_text(encoding="utf-8")
    block = re.search(r"ROOF_SHAPES = \[(.*?)\] as const", ts, re.S).group(1)
    assert re.findall(r"'(\w+)'", block) == build_appearance.ROOF_SHAPES


def test_tiles_meta_and_appearance_for_roofs():
    meta = json.loads((TILES / "meta.json").read_text(encoding="utf-8"))
    model = meta["heights"]["model"]
    assert 2.6 < model["b"] < 3.6 and model["min_floors"] == 3
    app = json.loads((TILES / "appearance.json").read_text(encoding="utf-8"))
    assert app["roof_shapes"] == build_appearance.ROOF_SHAPES
    assert app["ground"] is not None
    for cls, d in app["roof_defaults"].items():
        assert abs(sum(d["all"].values()) - 1) < 0.02, cls
        assert set(d["all"]) <= set(build_appearance.ROOF_SHAPES)
    shapes = {v.split(",")[2] for v in app["osm"].values()} - {""}
    assert shapes <= set(build_appearance.ROOF_SHAPES)


def test_part_heights_follow_simple_3d_buildings():
    from tools.parts import part_heights

    nan = float("nan")
    rec = dict(height=nan, min_height=nan, levels=nan, min_level=nan, roof_height=nan, roof_levels=nan)
    # висота і нижня позначка з OSM
    assert part_heights({**rec, "height": 40.0, "min_height": 30.0}, 12.0)[:2] == (40.0, 30.0)
    # поверхи рахуються від землі, дах — зверху; низ — за building:min_level
    top, low, rh = part_heights({**rec, "levels": 5.0, "min_level": 2.0, "roof_height": 2.0}, 12.0)
    assert (top, low, rh) == (17.0, 6.0, 2.0)
    # без висоти й поверхів — висота будівлі ГІС; вироджена частина відкидається
    assert part_heights(rec, 12.0)[0] == 12.0
    assert part_heights({**rec, "height": 10.0, "min_height": 10.0}, 12.0) is None


def test_part_colours():
    from tools.parts import _colour

    assert _colour("#FFD700") == 0xFFD700 + 1
    assert _colour("fff") == 0xFFFFFF + 1
    assert _colour("white") == 0xFFFFFF + 1
    assert _colour("") == 0 and _colour("not-a-colour") == 0


def test_tiles_meta_reports_parts():
    meta = json.loads((TILES / "meta.json").read_text(encoding="utf-8"))
    parts = meta.get("parts")
    assert parts and parts["parts_used"] > 0 and parts["buildings_replaced_by_parts"] > 0
