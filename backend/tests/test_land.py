"""Територія для розвитку: порядок класів, обмеження, закриті об'єкти, готові файли."""
import gzip
import json

import numpy as np

from tools import build_land as bl

EMPTY = ("vacant", "wood", "garages", "industry", "building", "closed", "green", "nature", "water")


def masks(**on):
    m = {k: np.zeros((1, 4), bool) for k in EMPTY} | {"city": np.array([[True, True, True, False]])}
    for k, v in on.items():
        m[k] = np.array([v], bool)
    return m


def test_protection_beats_reserve():
    m = masks(industry=[1, 1, 1, 1], nature=[1, 0, 0, 0], closed=[0, 1, 0, 0])
    assert bl.classify(m).tolist() == [[bl.NATURE, bl.USED, bl.INDUSTRY, 0]]


def test_plots_drop_strips_and_scraps():
    m = np.zeros((60, 60), bool)
    m[5:25, 5:25] = True            # 4 га
    m[40:43, :] = True              # смуга 30 м завширшки
    m[50:57, 50:57] = True          # 0,49 га
    kept = bl.plots(m)
    assert kept[5:25, 5:25].sum() > 370 and kept.sum() == kept[5:25, 5:25].sum()


def test_setback_does_not_bind_industry_itself():
    cls = np.array([[bl.INDUSTRY, bl.VACANT, bl.USED]], np.uint8)
    no = np.zeros((1, 3), bool)
    f = bl.limits(cls, no, no, np.array([[0, 90, 90]]), np.full((1, 3), 1e6))
    assert f.tolist() == [[0, bl.SANITARY, 0]]
    assert bl.limits(cls, no, no, np.array([[0, 90, 90]]), np.full((1, 3), 1e6), 50).sum() == 0


def test_published_files():
    d = json.loads(bl.OUT.read_text(encoding="utf-8"))
    city = json.loads((bl.ACCESS / "city.json").read_text(encoding="utf-8"))
    assert d["districts"] == list(city["districts"])
    for i, name in enumerate(d["districts"], 1):       # растр збігається з площею району в ГІС; контури сусідів трохи накладаються
        assert abs(d["city_ha"][i] / 100 / city["districts"][name]["area_km2"] - 1) < 0.02
    raw = gzip.decompress(bl.CELLS.read_bytes())
    n = d["grid"]["nx"] * d["grid"]["ny"]
    assert len(raw) == 8 * n
    c = np.frombuffer(raw, np.uint8).reshape(8, n)
    assert c[1:6].max() <= 100 and c[6].max() <= 6 and c[7].max() <= 15 and c[0].max() == 10


def test_closed_sites_are_not_mentioned():
    text = bl.OUT.read_text(encoding="utf-8").lower()
    assert not any(w in text for w in ("military", "power", "airport", "військ", "closed", "закрит"))
