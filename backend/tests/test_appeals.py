"""Звернення 1551: облік без повторів, теми, район за адресою; у готовому файлі — лише суми."""
import json
import re
from datetime import datetime

import shapely

from tools.build_appeals import OTHER, OUT, THEMES, count, finder, latest, previous, theme_of, tidy
from tools.build_tables import Places, number_key, street_key


def row(i, uid, kind="Опалення", content="Відсутність опалення ", street="вул. Нова (Стара)", no="1"):
    return {"Id": i, "uid": uid, "kind": kind, "content": content, "addressThoroughfare": street, "addressLocatorDesignator": no}


def where():
    b = {(street_key("вул. Стара"), number_key("1")): (7, 0.5, 0.5), (street_key("вул. Довга"), number_key("1")): (8, 0.5, 0.5),
         (street_key("вул. Довга"), number_key("9")): (9, 1.5, 0.5)}
    streets = {}
    for k, _ in b:
        for w in k:
            streets.setdefault(w, set()).add(k)
    return finder(Places(b, streets, ["А", "Б"], [shapely.box(0, 0, 1, 1), shapely.box(1, 0, 2, 1)]))


def test_a_question_passed_between_executors_counts_once():
    assert [r["Id"] for r in latest([row(5, "a/1"), row(9, "a/1"), row(6, "a/2")])] == [9, 6]


def test_district_by_address_then_by_street():
    find = where()
    assert find("вул. Нова (Стара)", "1") == 1        # стара назва в дужках
    assert find("вул. Стара", "77") == 1              # будинку немає, але вулиця вся в одному районі
    assert find("вул. Довга", "9") == 2
    assert find("вул. Довга", "77") == 0              # вулиця у двох районах
    assert find("null", "") == find(None, None) == 0


def test_themes_and_skipped_contents():
    themes, contents = count([row(1, "a"), row(2, "b", street=None), row(3, "c", "Інші питання", "Пошкодження будинків внаслідок обстрілів"),
                              row(4, "d", "Подяки", "Інші Подяки ")], where(), 2)
    assert themes["heat"] == [1, 1, 0] and themes[OTHER] == [0, 1, 0]
    assert contents["heat", "Відсутність опалення"] == 2 and sum(map(sum, themes.values())) == 3
    assert theme_of("Транспорт", "Зберігання транспортних засобів, порушення правил паркування") == "parking"
    assert theme_of("Транспорт", "Незадовільний графік роботи") == "transit"
    assert tidy("Ремонт під'їзду;  дах ") == "Ремонт під’їзду, дах"


def test_previous_full_months():
    assert previous(datetime(2026, 2, 3), 3) == ["2025-11", "2025-12", "2026-01"]


def test_published_file_has_only_sums():
    a = json.loads(OUT.read_text(encoding="utf-8"))
    assert [t["id"] for t in a["themes"]] == [t[0] for t in THEMES]
    assert set(a["months"][0]) == {"month", "all", "themes", "contents"}
    text = " ".join(c for _, c in a["contents"])
    assert not re.search(r"\b(вул|просп|бульв|пров)\.|обстріл|\d-\d{5,}", text)
