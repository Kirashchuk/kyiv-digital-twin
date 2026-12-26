"""Транспортна доступність: прив'язка розкладу до зупинок, формули рівня і узгодженість готових файлів."""
import gzip
import json
import re
from pathlib import Path

import numpy as np
import pytest

from tools import build_transit as bt
from tools import walk

ACCESS = Path(__file__).resolve().parents[2] / "frontend" / "public" / "access"


def kdt(name: str) -> np.ndarray:
    return np.frombuffer(gzip.decompress((ACCESS / name).read_bytes()), np.uint8)


@pytest.fixture(scope="module")
def transit():
    return json.loads((ACCESS / "transit.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def city():
    return json.loads((ACCESS / "city.json").read_text(encoding="utf-8"))


# ------------------------------------------------------------------ розрахунок
def test_index_and_level():
    assert bt.edf(400, 6, "bus") == pytest.approx(30 / (5 + 5 + 2))            # автобус кожні 10 хв за 400 м
    assert bt.edf(400, 20, "metro") == pytest.approx(30 / (5 + 1.5 + 0.75))
    assert bt.level([0, 0.1, 5, 5.1, 10, 15, 20, 25, 25.1]).tolist() == [0, 1, 1, 2, 2, 3, 4, 5, 6]


def test_substitute_buses():
    """Автобус-замінник рахується лише замість свого трамвая чи тролейбуса; самостійні маршрути з літерою — завжди."""
    assert bt.substitute_of("bus", "3Т") == ("tram", "3")
    assert bt.substitute_of("bus", "16ТР") == ("trolleybus", "16")
    assert bt.substitute_of("bus", "50КР") == ("trolleybus", "50К")
    for n in ("1М", "22ТЛ", "50К", "101"):
        assert bt.substitute_of("bus", n) is None
    assert bt.substitute_of("tram", "3") is None


def test_control_points_keep_order():
    chain = np.array([[x, 0.0] for x in range(0, 5001, 500)])                  # зупинки через 500 м
    assert bt.match(np.array([[20.0, 30], [2480, 0], [4990, 10]]), chain)[1] == [0, 5, 10]
    assert bt.match(np.array([[-900.0, 0], [2500, 0], [5000, 0]]), chain)[1] == [0, 5, 10]      # кінцева за розворотом
    assert bt.match(np.array([[9000.0, 9000], [500, 0], [5000, 0]]), chain)[1] == [-1, 1, 10]    # депо осторонь маршруту
    backwards = bt.match(np.array([[5000.0, 0], [2500, 0], [0, 0]]), chain)
    assert backwards[0] > 700 and backwards[1] != [10, 5, 0]                   # зворотний рейс цим ланцюжком не йде


def test_minibus_interval_midpoint():
    text = ("shortName,description\n"
            '223,"Час роботи 6:00-22:00. Частота відправлення 10-20 хв"\n'
            "401а,Частота відправлення 15 хв\n"
            "500,без інтервалу\n")
    assert bt.minibus_rates(text) == {"223": 4.0, "401А": 4.0}


def test_best_route_counts_fully_and_twins_do_not_add_up():
    routes = [["tram", "3", bt.POWER, {0: 6.0, 1: 6.0}], ["bus", "3Т", bt.OUTAGE, {0: 3.0}], ["bus", "9", bt.ALWAYS, {1: 4.0}],
              ["minibus", "223", bt.ALWAYS, {1: 2.0}]]
    pairs = (np.array([0, 0]), np.array([0, 1]), np.array([10, 40]))           # одна будівля: зупинка 0 за 100 м, 1 за 400 м
    index, near, kept = bt.score(2, pairs, routes)
    tram, twin = bt.edf(100, 6, "tram"), bt.edf(100, 3, "bus")
    nine, mini = bt.edf(400, 4, "bus"), bt.edf(400, 2, "bus")
    assert index[0, 0] == pytest.approx(tram + nine + mini / 2)                # трамвай 3 — з ближчої зупинки
    assert index[0, 1] == pytest.approx(max(twin, nine) + (min(twin, nine) + mini) / 2)
    assert index[1].tolist() == [0, 0] and near.tolist() == [[3, 3], [0, 0]]
    assert len(kept[0]) == 2


# ------------------------------------------------------------------ пішохідна мережа
def test_network_file_round_trip_and_pairs(tmp_path):
    net = walk.read(ACCESS / "walk.kdt")
    walk.write(net, tmp_path / "again.kdt")
    assert (tmp_path / "again.kdt").read_bytes() == (ACCESS / "walk.kdt").read_bytes()
    rng = np.random.default_rng(3)
    k = rng.integers(0, net.n, 40)
    sx, sy = net.x[k] + 15, net.y[k] - 10
    q = rng.integers(0, net.n, 3000)
    px, py = net.x[q] + 8, net.y[q] + 5
    p, s, d = net.pairs(sx, sy, px, py, 900)
    near, _ = net.nearest(sx, sy, px, py)
    best = np.full(len(px), np.inf)
    np.minimum.at(best, p, d)
    assert len(p) > 20 and (d <= 900).all() and len(set(zip(p.tolist(), s.tolist()))) == len(p)
    ok = near <= 900
    assert np.array_equal(np.isfinite(best), ok)
    straight = np.hypot(px[:, None] - sx, py[:, None] - sy).min(1)
    far = ok & (straight > walk.DIRECT_M)
    assert np.allclose(best[far], near[far], atol=0.01)                        # найближчий об'єкт — той самий, що дає nearest
    assert np.allclose(best[ok & ~far], straight[ok & ~far], atol=0.01)        # зовсім поруч — навпростець


# ------------------------------------------------------------------ готові файли
def test_every_building_has_a_level(transit, city):
    n = city["objectids"]
    raw = kdt("transit.kdt")
    assert raw.size == 2 * n and raw.max() <= 7
    level, off = raw[:n], raw[n:]
    cells = np.frombuffer(gzip.decompress((ACCESS / "cells.kdt").read_bytes()), "<u2")
    assert np.array_equal(level > 0, cells > 0) and np.array_equal(off > 0, cells > 0)
    assert sorted(p.stem for p in (ACCESS / "transit").glob("*.kdt")) == sorted(city["home_cells"])

    base = kdt("base.kdt")
    res = base[4 * n:6 * n].view("<u2").astype(np.int64)
    dist = base[6 * n:7 * n] & 63
    groups = [("місто", transit["residents"], np.ones(n, bool)), *((k, transit["districts"][k], dist == i) for i, k in enumerate(city["districts"], 1))]
    for name, want, m in groups:
        assert [int(res[m & (level == v + 1)].sum()) for v in range(7)] == want["levels"], name
        assert [int(res[m & (off == v + 1)].sum()) for v in range(7)] == want["levels_no_power"], name
        assert int(res[m & (off < level)].sum()) == want["worse_no_power"], name
    assert sum(transit["residents"]["levels"]) == city["population"]


def test_sources_are_whole(transit):
    """Обірваний розклад або порожній перелік маршруток видно з цих чисел."""
    assert transit["trips"] > 3000 and transit["trips_matched"] >= 0.9 * transit["trips"]
    count = {m: sum(r[0] == m for r in transit["routes"]) for m in bt.GROUP_OF}
    assert count["metro"] == 3 and count["rail"] == 1 and count["bus"] > 40 and count["minibus"] > 30
    assert len({(m, n) for m, n, _ in transit["routes"]}) == len(transit["routes"])
    electric = {(m, n) for m, n, when in transit["routes"] if when == bt.POWER}
    assert all((m in ("tram", "trolleybus")) == ((m, n) in electric) for m, n, _ in transit["routes"])
    assert all(bt.substitute_of(m, n) in electric for m, n, when in transit["routes"] if when == bt.OUTAGE)
    assert len(transit["index_quantiles"]) == 21 and transit["index_quantiles"] == sorted(transit["index_quantiles"])


def test_no_personal_data(transit):
    """Опис маршруток на порталі містить телефони перевізників: у файли двійника вони не потрапляють."""
    contact = re.compile(r"[\w.+-]+@[\w-]+\.\w|\+?380\d{9}|\b0\d{9}\b|\(0\d\d\)\s?\d{3}")
    assert not contact.search(json.dumps(transit, ensure_ascii=False))
    for f in (ACCESS / "transit").glob("*.kdt"):
        raw = gzip.decompress(f.read_bytes())
        assert not contact.search(raw[4:4 + int.from_bytes(raw[:4], "little")].decode()), f.name
