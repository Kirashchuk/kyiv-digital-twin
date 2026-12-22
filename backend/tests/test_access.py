"""Доступність послуг і супутникові шари: формат файлів, які читає браузер, і узгодженість чисел у них."""
import gzip
import json
import re
from pathlib import Path

import numpy as np
import pytest

from tools import build_access, services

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
    return {"x": u16(0), "y": u16(1), "res": u16(2), "dist": u8(0) & 127, "tall": u8(0) >= 128, "type": u8(1), "green": u8(2)}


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
        ok = d.astype(int) * city["step_m"] <= np.where(base["tall"], s["near"][1], s["near"][0])
        met += ok
        assert abs(res[ok].sum() / res.sum() - s["within"]) < 0.002, s["id"]
        assert s["near"][1] <= s["near"][0]                          # для високої забудови норма не м'якша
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


def test_managers_hold_only_organisations(city):
    m = json.loads((ACCESS / "managers.json").read_text(encoding="utf-8"))
    assert set(m) == {"names", "oid", "n"}                           # жодних телефонів, пошт і прізвищ голів ОСББ
    assert len(m["oid"]) == len(m["n"]) and max(m["n"]) < len(m["names"]) and sum(m["oid"]) < city["objectids"]
    assert not [x for x in m["names"] if "@" in x or re.search(r"\d{9,}", x)]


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
