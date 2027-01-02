"""Таблиці відкритих даних: очищення тексту, пошук будинку за адресою, цілість файлів і відсутність персональних даних."""
import json
import re
from pathlib import Path

import pytest
import shapely

from tools import build_tables as bt

DATA = Path(__file__).resolve().parents[2] / "frontend" / "public" / "open-data"
INDEX = json.loads((DATA / "index.json").read_text(encoding="utf-8"))
IDS = [t["id"] for t in INDEX["tables"]]


def load(name):
    return json.loads((DATA / f"{name}.json").read_text(encoding="utf-8"))


def test_clean_drops_contacts_and_blanks():
    assert bt.clean("  вул.  Хрещатик,\xa022 ; ") == "вул. Хрещатик, 22"
    assert bt.clean("Чергова, (044) 123-45-67") == "Чергова"
    assert bt.clean("довідка +38 067 123 45 67, info@example.com") == "довідка"
    assert bt.clean("НЕВІДОМО") is None and bt.clean("-") is None and bt.clean(None) is None
    assert bt.clean('ОСББ "Зоря"') == "ОСББ «Зоря»" and bt.clean("Солом'янський") == "Солом’янський"
    assert bt.clean("Cпортивний зал") == "Спортивний зал"          # латинська C на початку слова


def test_clean_keeps_ordinary_numbers():
    assert bt.clean("розпорядження від 12.12.2025 № 1234") == "розпорядження від 12.12.2025 № 1234"


@pytest.fixture
def places():
    streets = {"миколи закревського": [("5", 1), ("7/2", 2)], "олександра олеся": [("1", 3)], "олени олеся": [("1", 4)]}
    b, words = {}, {}
    for name, houses in streets.items():
        k = bt.street_key(name)
        for no, oid in houses:
            b[(k, bt.number_key(no))] = (oid, 30.5, 50.5)
        for w in k:
            words.setdefault(w, set()).add(k)
    return bt.Places(b, words, ["Деснянський"], [shapely.box(30, 50, 31, 51)])


def test_places_accept_a_short_street_name_only_when_unambiguous(places):
    assert places.find("вул. Закревського", "5")[0] == 1
    assert places.find("вулиця Миколи Закревського", "7/2")[0] == 2
    assert places.find("вул. Олеся", "1") is None                  # дві вулиці з таким словом
    assert places.find("вул. Невідома", "1") is None and places.find("вул. Закревського", None) is None
    assert places.district(30.5, 50.5) == "Деснянський" and places.district(29, 50) is None


def test_index_lists_every_table():
    assert INDEX["format"] == "kdt-tables/1" and len(IDS) == len(set(IDS)) >= 20
    topics = set(INDEX["topics"])
    for t in INDEX["tables"]:
        assert t["topic"] in topics and (t["count"] > 0 or t["id"] in bt.MAY_BE_EMPTY) and t["source_name"] and t["source_url"].startswith("https://"), t["id"]


@pytest.mark.parametrize("name", IDS)
def test_table_file(name):
    t = load(name)
    assert t["format"] == "kdt-table/1" and t["id"] == name
    cols = [c["id"] for c in t["columns"]]
    assert set(t["data"]) == set(cols) and t["main"] in cols
    for c, v in t["data"].items():
        values = bt.unpack(v)
        assert len(values) == t["count"], c
        assert any(x is not None for x in values) or (not t["count"] and name in bt.MAY_BE_EMPTY), f"порожній стовпець {c}"
    for k in ("lon", "lat", "building"):
        assert k not in t or len(t[k]) == t["count"]
    if "lon" in t:
        inside = [29.9e5 < x < 31.2e5 and 50.1e5 < y < 50.8e5 for x, y in zip(t["lon"], t["lat"]) if x is not None]
        assert inside and all(inside)


@pytest.mark.parametrize("name", IDS)
def test_no_personal_data(name):
    """Сайт публічний: ні телефонів, ні пошти, ні стовпців з іменами людей."""
    t = load(name)
    for c in t["columns"]:
        assert not re.search(r"автор|голова|керівник|директор|телефон|пошта|підписант", c["title"], re.I), c["title"]
        if c["type"] in ("text", "url"):
            for v in bt.unpack(t["data"][c["id"]]):
                if v and c["type"] == "text":
                    assert not bt.PHONE.search(v) and not bt.EMAIL.search(v), v


def test_homes_refer_to_real_buildings():
    h = load("homes")
    n = json.loads((DATA.parent / "access" / "city.json").read_text(encoding="utf-8"))["objectids"]
    assert h["format"] == "kdt-homes/1" and h["energy"] and h["trees"]
    for part in ("energy", "trees"):
        assert all(0 < int(k) < n for k in h[part])
    assert all(re.fullmatch(r"20\d\d", y) for rows in h["energy"].values() for y, _ in rows)
    assert all(c > 0 and re.fullmatch(r"20\d\d-\d\d-\d\d", d) for c, d in h["trees"].values())
