"""Кольори стін за фото: вимірювання на намальованих сценах, прив'язка споруд, вибір фото і файли для браузера."""
import json
from pathlib import Path

import numpy as np
import pytest
import shapely
from PIL import Image, ImageDraw

from tools import build_walls as bw
from tools.build_streets import project
from tools.wall_colour import measure, paint, to_lab, to_rgb

TILES = Path(__file__).resolve().parents[2] / "frontend" / "public" / "tiles" / "buildings"
rng = np.random.default_rng(5)


def scene(wall, sky=(120, 160, 215)) -> Image.Image:
    """Вулиця: небо, дерево збоку, будинок з темними вікнами, асфальт."""
    im = Image.new("RGB", (330, 240), sky)
    d = ImageDraw.Draw(im)
    d.rectangle((50, 45, 285, 200), wall)
    for x in range(65, 270, 28):
        for y in range(60, 180, 34):
            d.rectangle((x, y, x + 11, y + 19), (38, 42, 50))
    d.rectangle((0, 200, 330, 240), (118, 118, 120))
    for x, y in rng.integers((0, 70), (48, 200), (500, 2)):
        d.ellipse((x - 3, y - 3, x + 3, y + 3), tuple(int(v) for v in np.array([60, 95, 35]) + rng.integers(-25, 45)))
    return Image.fromarray(np.clip(np.asarray(im) + rng.normal(0, 5, (240, 330, 3)), 0, 255).astype(np.uint8))


def lab(rgb):
    return to_lab(np.array(rgb, np.uint8).reshape(1, 1, 3))[0, 0]


@pytest.mark.parametrize("wall", [(214, 178, 104), (168, 78, 62), (205, 150, 140), (196, 190, 178), (150, 195, 180)])
def test_measure_finds_the_wall(wall):
    got, sure = measure(scene(wall))
    assert np.hypot(*(lab(got) - lab(wall))[1:]) < 9
    assert sure > bw.MIN_SURE


def test_measure_refuses_night_and_black_and_white():
    im = scene((214, 178, 104))
    assert measure(im.convert("L")) is None
    assert measure(im.point(lambda v: v // 6)) is None


def test_paint_is_calm_and_lab_round_trips():
    assert np.abs(np.array(to_rgb(lab((200, 120, 60)))) - (200, 120, 60)).max() <= 1
    for c in [(255, 40, 0), (10, 10, 12), (255, 255, 255), (40, 90, 255)]:
        L, a, b = lab(paint(c))
        assert 44 < L < 88 and np.hypot(a, b) < 36


def item(q, xy, v):
    return {"i": {"value": f"http://www.wikidata.org/entity/{q}"}, "c": {"value": f"Point({xy[0]} {xy[1]})"}, "v": {"value": v}}


def test_houses_and_match():
    photo = "http://commons.wikimedia.org/wiki/Special:FilePath/%D0%B1%D1%83%D0%B4%D0%B8%D0%BD%D0%BE%D0%BA%201.jpg"
    at = (30.52, 50.45)
    rows = {"kind": [item("Q1", at, "http://www.wikidata.org/entity/Q41176"), item("Q2", at, "http://www.wikidata.org/entity/Q41176")],
            "label": [item("Q1", at, "Прибутковий будинок"), item("Q2", at, "Меморіальна дошка"), item("Q3", at, "Озеро")],
            "img": [item(q, at, photo) for q in ("Q1", "Q1", "Q2", "Q3")]}
    items = bw.houses(rows)
    assert items == {"Q1": (at, ["Будинок_1.jpg"])}
    x, y = shapely.get_coordinates(project(shapely.points([at])))[0]
    b = np.array([shapely.box(x + 5, y, x + 25, y + 20), shapely.box(x - 4, y - 4, x - 1, y - 1)])      # другий — кіоск
    assert bw.match(items, b, np.array([11, 12])) == [("Будинок_1.jpg", 11, 5.0)]


def test_choose_prefers_reviewed_and_drops_rejected():
    red, grey = (170, 90, 80), (150, 150, 150)
    photos = [("a.jpg", red, 0.3, 0.0), ("b.jpg", grey, 0.4, 0.0), ("c.jpg", grey, 0.05, 0.0)]
    assert bw.choose(photos, {}) == (grey, "b.jpg")
    assert bw.choose(photos, {"b.jpg": None}) == (red, "a.jpg")
    assert bw.choose(photos, {"c.jpg": "aabbcc"}) == ((170, 187, 204), "c.jpg")
    assert bw.choose(photos[2:], {}) is None


def test_files_for_the_browser():
    d = json.loads((TILES / "walls.json").read_text(encoding="utf-8"))
    names = json.loads((TILES / "wall-photos.json").read_text(encoding="utf-8"))
    fixes = json.loads(bw.FIXES.read_text(encoding="utf-8"))["fixes"]
    assert d["buildings"] == len(d["walls"]) > 1200 and names.keys() == d["walls"].keys()
    paints = np.array([list(bytes.fromhex(c)) for c in d["walls"].values()])
    assert paints.shape == (len(paints), 3)
    assert not {n for n in names.values() if fixes.get(n, "") is None}                  # відкинуті на око фото не потрапляють на карту
    top = TILES.joinpath("types.kdt")
    assert top.exists() and all(k.isdigit() for k in d["walls"])
