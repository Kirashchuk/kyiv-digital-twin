"""Контакти людей не потрапляють ні у відповіді конекторів, ні в жоден опублікований текстовий файл."""
import json
from pathlib import Path

import pytest

from app.privacy import clean_features, has_contacts, strip_contacts

PUBLIC = Path(__file__).resolve().parents[2] / "frontend" / "public"
FILES = sorted(p for p in PUBLIC.rglob("*") if p.suffix in {".json", ".geojson", ".csv"})


@pytest.mark.parametrize("text", ["  123-45-67", "044-123-45-67", " (044) 1234567", "0441234567", "+380 44 123 45 67",
                                  '<a href="tel:0441234567">0441234567</a>', "info@example.com"])
def test_a_bare_contact_becomes_empty(text):
    assert strip_contacts(text) is None


def test_text_around_a_contact_stays():
    assert strip_contacts("Пандус, тел. 123-45-67") == "Пандус, тел"
    assert strip_contacts("ТОВ «Приклад», info@example.com") == "ТОВ «Приклад»"


@pytest.mark.parametrize("value", ["Відсутній", "вул. Садова, 12-14", "2026-12-27T07:44:12+00:00", "ПП Код 12345678",
                                   "Проводяться ремонтні роботи до 31.12.2026", "8000000000:12:345:0067", None, 1234567])
def test_ordinary_values_are_untouched(value):
    assert strip_contacts(value) == value


def test_features_are_cleaned():
    f = [{"properties": {"objectid": 1, "invalid": "123-45-67", "address": "вул. Садова, 1"}}, {"properties": None}]
    assert clean_features(f)[0]["properties"] == {"objectid": 1, "invalid": None, "address": "вул. Садова, 1"}


def _strings(o):
    if isinstance(o, dict):
        for v in o.values():
            yield from _strings(v)
    elif isinstance(o, list):
        for v in o:
            yield from _strings(v)
    elif isinstance(o, str):
        yield o


def test_published_files_have_no_contacts():
    assert len(FILES) > 20
    bad = {}
    for p in FILES:
        text = p.read_text(encoding="utf-8")
        n = sum(map(has_contacts, text.splitlines() if p.suffix == ".csv" else _strings(json.loads(text))))
        if n:
            bad[p.relative_to(PUBLIC).as_posix()] = n      # лише кількість: самі контакти не друкуємо
    assert not bad
