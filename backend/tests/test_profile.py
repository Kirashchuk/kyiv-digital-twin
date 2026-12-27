"""Стратегічний профіль: доступні укриття, місця районів, запис за місяць і узгодженість готових файлів."""
import json
import re

import numpy as np
import pytest

from tools import build_profile as bp
from tools.services import step_free


@pytest.fixture(scope="module")
def profile():
    return json.loads(bp.PROFILE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def history():
    return json.loads(bp.HISTORY.read_text(encoding="utf-8"))


# ------------------------------------------------------------------ розрахунок
@pytest.mark.parametrize("note, kind, expected", [
    ("В наявності", "Підвал", True), ("Внаявності", None, True), ("Забезпечено ", "Підвал", True), ("ліфт", "Паркінг", True),
    ("Відсутній", "Підземний паркінг з пандусом", False), ("Відустній", "", False), ("Не забезпечено", "Підвал", False),
    ("НЕ обладнано засоби доступу для маломобільних груп", "Підвал", False), ("Ні", "Підвал", False), ("відсутнє", None, False),
    (None, "Підвал з пандусом ОЗ", True), ("<Null>", "Підвал", False), ("000-00-00", "Підвал", False), ("Комунальна", "Підвал", False),
])
def test_step_free(note, kind, expected):
    assert step_free(note, kind) is expected


def test_shares_and_norm():
    res, dist = np.array([10, 30, 60]), np.array([1, 1, 2])
    assert bp.shares(np.array([True, False, True]), res, dist, 2) == [70.0, 25.0, 100.0]
    service = {"tall_from": 6, "near": [500, 300]}
    assert bp.norm_of(service, np.array([1, 1 | 64, 1 | 64 | 128])).tolist() == [500, 500, 300]
    assert bp.norm_of({**service, "tall_from": 3}, np.array([1, 1 | 64])).tolist() == [500, 300]


def test_standing():
    assert bp.standing([10, 30, 30, 20], 1) == [4, 1, 1, 3]
    assert bp.standing([10, 30, 30, 20], -1) == [1, 3, 3, 2]


def test_month_is_replaced_and_past_is_kept():
    h = {"districts": ["А"], "months": [{"month": "2026-12", "values": 1}, {"month": "2027-01", "values": 2}]}
    out = bp.put_month(h, {"month": "2027-01", "values": 3})
    assert out["districts"] == ["А"] and [(m["month"], m["values"]) for m in out["months"]] == [("2026-12", 1), ("2027-01", 3)]
    assert [m["month"] for m in bp.put_month({}, {"month": "2027-02"})["months"]] == ["2027-02"]


def test_broken_source_falls_back(monkeypatch):
    def fail():
        raise OSError("немає мережі")
    monkeypatch.setattr(bp, "snapshot_points", lambda layer: [(30.5, 50.4, "")] * 10)
    monkeypatch.setattr(bp, "osm_points", fail)
    monkeypatch.setattr(bp, "recycling_points", lambda: [(30.5, 50.4, "")] * 3)          # обірваний файл
    monkeypatch.setattr(bp, "green_polygons", lambda: ["полігон"] * 9)
    pts, stale = bp.fresh_points({"shelter": 10, "school": 10, "recycling": 10, "park": 10})
    assert sorted(stale) == ["recycling", "school"] and {"shelter", "park"} <= pts.keys()


# ------------------------------------------------------------------ готові файли
def test_profile_file(profile):
    n = len(profile["districts"])
    assert n == 10 and {i["dir"] for i in profile["indicators"]} == {d for d, _ in profile["directions"]}
    assert [i["id"] for i in profile["indicators"]] == [i["id"] for i in bp.INDICATORS]
    for i in profile["indicators"]:
        city, by = i["values"][0], i["values"][1:]
        assert len(by) == len(i["rank"]) == n and min(by) <= city <= max(by), i["id"]
        assert i["unit"] != "%" or all(0 <= v <= 100 for v in by), i["id"]
        assert i["rank"] == bp.standing(by, i["better"]) and i["about"] and i["src"]


def test_profile_agrees_with_access(profile):
    """Свіжий розрахунок і паспорти будинків користуються одними правилами: відрізнятися їх може лише склад об'єктів."""
    city = json.loads((bp.ACCESS / "city.json").read_text(encoding="utf-8"))
    values = {i["id"]: i["values"][0] for i in profile["indicators"]}
    for s in city["services"]:
        if s["id"] in values:
            assert values[s["id"]] == pytest.approx(100 * s["within"], abs=6), s["id"]
    assert values["step_free"] <= values["shelter"]


def test_history_file(profile, history):
    months = [m["month"] for m in history["months"]]
    assert months == sorted(set(months)) and months[-1] == profile["month"]
    assert history["districts"] == profile["districts"]
    assert history["months"][-1]["values"] == {i["id"]: i["values"] for i in profile["indicators"]}
    for m in history["months"]:
        assert re.fullmatch(r"\d{4}-\d{2}", m["month"]) and all(len(v) == 11 for v in m["values"].values())
