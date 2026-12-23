"""Доступність послуг і супутникові шари: формат файлів, які читає браузер, і узгодженість чисел у них."""
import gzip
import json
import re
from pathlib import Path

import numpy as np
import pytest

from tools import build_access, services, walk

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "frontend" / "public"
ACCESS = PUBLIC / "access"
SRC = ROOT / "frontend" / "src"


def kdt(path: Path) -> np.ndarray:
    return np.frombuffer(gzip.decompress(path.read_bytes()), np.uint8)


@pytest.fixture(scope="module")
def city():
    return json.loads((ACCESS / "city.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def base(city):
    raw, n = kdt(ACCESS / "base.kdt"), city["objectids"]
    assert raw.size == 9 * n
    u16 = lambda k: raw[2 * n * k:2 * n * (k + 1)].view("<u2")  # noqa: E731
    u8 = lambda k: raw[6 * n + k * n:6 * n + (k + 1) * n]       # noqa: E731
    return {"x": u16(0), "y": u16(1), "res": u16(2), "dist": u8(0) & 63, "level": u8(0), "type": u8(1), "green": u8(2)}


def test_residents_match_district_population(city, base):
    assert int(base["res"].astype(np.int64).sum()) == city["population"]
    for i, (name, d) in enumerate(city["districts"].items(), 1):
        got = int(base["res"][base["dist"] == i].astype(np.int64).sum())
        assert abs(got - d["population"]) <= max(50, d["population"] * 0.001), name
    assert list(city["districts"]) == sorted(city["districts"])      # номер району у base.kdt = місце в цьому списку
    assert int((base["res"] > 0).sum()) == city["residential_buildings"]


def test_distances_and_norm_shares(city, base):
    res = base["res"].astype(np.int64)
    met = np.zeros(res.size, int)
    assert [s["id"] for s in city["services"]] == services.IDS
    for s in city["services"]:
        d = kdt(ACCESS / f"{s['id']}.kdt")
        assert d.size == city["objectids"]
        ok = d.astype(int) * city["step_m"] <= np.where(base["level"] & (128 if s["tall_from"] >= 6 else 64), s["near"][1], s["near"][0])
        met += ok
        assert abs(res[ok].sum() / res.sum() - s["within"]) < 0.002, s["id"]
        assert s["near"][1] <= s["near"][0]                          # для високої забудови норма не м'якша
        assert s["within"] <= s["within_straight"] + 1e-6            # шлях не коротший за пряму
        assert len(s["quantiles_m"]) == 21 and s["quantiles_m"] == sorted(s["quantiles_m"])
    needs = kdt(ACCESS / "needs.kdt")
    assert np.array_equal(needs, np.where(res > 0, met + 1, 0))
    assert [int(res[needs == k + 1].sum()) for k in range(len(services.IDS) + 1)] == city["needs_met"]["histogram"]


def test_service_points_inside_kyiv(city):
    pts = json.loads((ACCESS / "services.json").read_text(encoding="utf-8"))
    w, s, e, n = city["bbox"]
    for srv in city["services"]:
        p = pts[srv["id"]]
        lon, lat = np.cumsum(p["x"]) / 1e5, np.cumsum(p["y"]) / 1e5
        assert len(lon) == len(lat) == len(p["n"]) and max(p["n"]) < len(p["names"])
        # об'єкти за межею міста теж враховано: сусідня школа в Софіївській Борщагівці ближча за київську
        assert ((lon > w - 0.1) & (lon < e + 0.1) & (lat > s - 0.1) & (lat < n + 0.1)).all(), srv["id"]


def test_alert_statistics_add_up(city):
    a = city["alerts"]
    assert sum(c for c, _ in a["months"].values()) == a["count"]
    assert abs(sum(h for _, h in a["months"].values()) - a["hours"]) < a["hours"] * 0.01
    grid = np.array(a["weekday_hour_min"])
    assert grid.shape == (7, 24) and abs(grid.sum() / 60 - a["hours"]) < a["hours"] * 0.01


def home_cell(city, key):
    raw = gzip.decompress((ACCESS / "homes" / f"{key}.kdt").read_bytes())
    k = int(np.frombuffer(raw, "<u4", 1)[0])
    head = json.loads(raw[4:4 + k])
    n, s = head["n"], len(city["services"])
    u16 = np.frombuffer(raw, "<u2", (4 + s) * n, 4 + k + 4 * n).reshape(4 + s, n)
    u8 = np.frombuffer(raw, np.uint8, -1, 4 + k + 4 * n + 2 * (4 + s) * n).reshape(4 + 2 * s, n)
    return head, np.frombuffer(raw, "<u4", n, 4 + k), u16, u8


def test_passport_cells_repeat_city_files(city, base):
    """Паспорт читає одну клітинку: числа в ній — ті самі, що й у файлах на все місто."""
    cells = kdt(ACCESS / "cells.kdt").view("<u2")
    files = {s["id"]: kdt(ACCESS / f"{s['id']}.kdt") for s in city["services"]}
    assert sorted(p.stem for p in (ACCESS / "homes").glob("*.kdt")) == sorted(city["home_cells"])
    seen = 0
    for i, key in enumerate(city["home_cells"], 1):
        head, oid, u16, u8 = home_cell(city, key)
        assert (cells[oid] == i).all()
        seen += len(oid)
        if i % 40:
            continue
        assert np.array_equal(u16[2], base["res"][oid]) and np.array_equal(u8[0], base["level"][oid])
        for j, s in enumerate(city["services"]):
            assert np.array_equal(u8[4 + j], files[s["id"]][oid]), s["id"]
            assert (u8[4 + j].astype(int) + 1 >= u8[4 + len(city["services"]) + j]).all()     # пішки не ближче, ніж по прямій
            k = u16[4 + j]
            assert k[k != 65535].max(initial=0) < max(1, len(head["places"][s["id"]]))
        assert not [x for x in head["managers"] if "@" in x or re.search(r"\d{9,}", x)]       # жодних телефонів і пошт
    assert seen == (base["x"] > 0).sum()


def test_walking_goes_around_obstacles(tmp_path):
    """Дві вулиці за 100 м одна від одної, з'єднані лише в кінці: по прямій поруч, пішки — ні."""
    net = walk.Net([0, 1000, 1000, 0], [0, 0, 100, 100], [0, 1, 2], [1, 2, 3], [False] * 3)
    d, who = net.nearest(np.array([100.0, 900.0]), np.array([100.0, 0.0]), np.array([100.0, 850.0]), np.array([0.0, 0.0]))
    assert np.allclose(d, [800, 50]) and who.tolist() == [1, 1]
    assert walk.write(net, tmp_path / "net.kdt") > 0
    assert np.frombuffer(gzip.decompress((tmp_path / "net.kdt").read_bytes()), "<u4", 2).tolist() == [4, 3]


def test_walkable_roads():
    assert walk.walkable("footway", None, None)
    assert not walk.walkable("motorway", None, None)
    assert not walk.walkable("service", [{"access_type": "denied"}], None)
    assert walk.walkable("service", [{"access_type": "denied"}, {"access_type": "allowed", "when": {"mode": ["foot"]}}], None)
    assert not walk.walkable("residential", None, [{"values": ["is_under_construction"]}])


def test_building_types_in_sync_with_frontend(city, base):
    assert city["types"] == build_access.TYPES
    ts = (SRC / "appearance.ts").read_text(encoding="utf-8")
    codes = re.search(r"export const TYPE = \{(.*?)\} as const", ts, re.S).group(1)
    assert [int(v) for v in re.findall(r"\w+: (\d+)", codes)] == list(range(len(build_access.TYPES)))
    types = kdt(PUBLIC / "tiles" / "buildings" / "types.kdt")
    assert np.array_equal(types, base["type"])
    # кожен житловий тип має свій колір у легенді (paint.ts)
    groups = re.findall(r"codes: \[([\d, ]+)\]", (SRC / "paint.ts").read_text(encoding="utf-8"))
    assert sorted(int(c) for g in groups for c in g.split(",")) == list(range(1, 10))


def test_typology_examples():
    t = build_access.typology
    names = build_access.TYPES
    assert names[t("house", 1, 90, 9, 10, 1.0)] == "садибна забудова"
    assert names[t("apartment", 5, 900, 12, 75, 1.0)].startswith("4–5 поверхів")
    assert names[t("apartment", 9, 1500, 12, 120, 0.9)].startswith("6–10 поверхів")
    assert names[t("apartment", 24, 700, 25, 28, 0.9)] == "від 18 поверхів"


def test_satellite_files():
    tiles = PUBLIC / "tiles"
    meta = json.loads((tiles / "buildings" / "roofs.json").read_text(encoding="utf-8"))
    codes = kdt(tiles / "buildings" / "roofs.kdt")
    assert len(meta["palette"]) <= 255 and codes.max() <= len(meta["palette"])
    assert int((codes > 0).sum()) == meta["measured"]
    assert "Copernicus Sentinel" in meta["attribution"]               # вимога ліцензії
    assert len(list((tiles / "ground").rglob("*.webp"))) == meta["ground"]["tiles"]
    assert len(list((tiles / "green").rglob("*.png"))) == meta["green"]["tiles"]


def test_only_shelters_open_to_everyone():
    """Укриття, куди пускають лише учнів, і недіючі не рахуються доступними."""
    from tools.services import USABLE, shelter_registry, snapshot_points
    ok = USABLE["shelters"]
    assert ok({"actual": 1, "working_time": "Цілодобово "})
    assert not ok({"actual": 0, "working_time": "Цілодобово"})
    assert not ok({"actual": 1, "working_time": "Протягом навчального дня укриття доступне лише для учасників освітнього процесу"})
    assert not ok({"actual": 1, "working_time": None})
    reg = shelter_registry()
    assert reg["open"] == len(snapshot_points("shelters"))
    assert reg["open"] + reg["pupils_only"] <= reg["active"] <= reg["total"]
