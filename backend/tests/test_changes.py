"""Зміни в часі: стійка зміна зелені, рік зміни, місця біля житла, запис по будинках."""
import gzip
import json

import numpy as np
import pytest

from tools import build_green_history as gh
from tools import build_profile as bp
from tools import months

YEARS = range(2017, 2027)


def series(values, size=12):
    """Рік → растр, де ліва верхня пляма 4×4 має значення values, решта зелена завжди."""
    out = {}
    for y, v in zip(YEARS, values):
        a = np.full((size, size), 0.7, np.float32)
        a[:4, :4] = v
        out[y] = a
    return out


def test_lasting_change_and_year():
    n = series([0.7] * 5 + [0.1] * 5)
    lost, gained = gh.lasting(n, (2017, 2018, 2019), (2024, 2025, 2026))
    assert lost.sum() == 16 and not gained.any()
    assert set(np.unique(gh.since(n, lost, False))) == {0, 2022}
    back, more = gh.lasting(series([0.1] * 5 + [0.7] * 5), (2017, 2018, 2019), (2024, 2025, 2026))
    assert more.sum() == 16 and not back.any()


@pytest.mark.parametrize("values", [
    [0.7] * 8 + [0.1, 0.7],                              # один сухий рік наприкінці
    [0.7, 0.1, 0.7] + [0.1] * 7,                         # не завжди була зеленою й раніше
    [0.40] * 5 + [0.33] * 5,                             # поріг перетнуто, але зміна дрібна
])
def test_weather_is_not_a_change(values):
    lost, gained = gh.lasting(series(values), (2017, 2018, 2019), (2024, 2025, 2026))
    assert not lost.any() and not gained.any()


def test_small_spots_are_dropped():
    m = np.zeros((20, 20), bool)
    m[0, :9] = m[10, :10] = True
    assert gh.solid(m).sum() == 10


def test_places_only_near_homes():
    mask = np.zeros((300, 300), bool)
    mask[10:30, 10:30] = mask[250:270, 250:270] = True   # дві плями по 4 га, люди лише біля першої
    homes = (np.array([40, 45]), np.array([20, 20]), np.array([800, 700]))
    found = gh.places(mask, np.where(mask, 2021, 0), "lost", homes, np.ones((300, 300), np.uint8))
    assert [(s["ha"], s["residents"], s["year"]) for s in found] == [(4.0, 1500, 2021)] and found[0]["row"] < 100


def test_month_bits():
    ok = {sid: np.array([False, False, True]) for sid in months.BITS}
    ok["shelter"] = np.array([True, True, True])
    bits = months.pack(ok, np.array([5, 0, 7]), np.array([1, 2, 4]), 6)
    assert bits.tolist() == [0, 1, 0, 0, 2 ** len(months.BITS) - 1, 0]


# ------------------------------------------------------------------ готові файли
def test_every_month_has_homes():
    history = json.loads(bp.HISTORY.read_text(encoding="utf-8"))
    n = json.loads((bp.ACCESS / "city.json").read_text(encoding="utf-8"))["objectids"]
    assert history["bits"] == months.BITS
    for m in history["months"]:
        bits, level = months.read(m["month"])
        assert len(bits) == len(level) == n and level.max() <= 7
        assert set(months.BITS) == set(m["counts"])


def test_green_files():
    g = json.loads(gh.OUT.read_text(encoding="utf-8"))
    v = np.frombuffer(gzip.decompress(gh.CHANGE.read_bytes()), np.uint8)
    base = np.frombuffer(gzip.decompress((bp.ACCESS / "base.kdt").read_bytes()), np.uint8)
    res = base[4 * len(v):6 * len(v)].view("<u2")
    assert ((v > 0) == (res > 0)).all()
    less = 100 * res[(v > 0) & (v <= 128 - g["notable"])].sum() / res.sum()
    assert less == pytest.approx(g["residents_less"][0], abs=0.06)
