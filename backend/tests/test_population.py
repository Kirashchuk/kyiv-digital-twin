"""Населення й місткість: арифметика, порядок варіантів, перевірка на відомих роках, готовий файл."""
import json
from pathlib import Path

from tools import build_access
from tools import build_population as m


def test_districts_add_up_to_official_total():
    assert sum(d[0] for d in m.DISTRICTS.values()) == m.STAT_2022


def test_population_balance():
    v = "mid"
    path, b, a = m.population(v), m.births(v), m.abroad(v)
    deaths = 1000 * m.UA_DEATHS[v][0] * m.DEATHS_2025 / m.DEATHS_2025_UA
    assert abs(path[1] - path[0] - (b[2026] - deaths + a[2026] + sum(m.INTERNAL) / 10)) < 1e-6


def test_migration_adds_up_to_source_total():
    for v in m.VARIANTS:
        known = sum(m.UA_MIGRATION[v])
        per_year = m.abroad(v)[2034] * m.UA_2026 / m.base()[v] / 1000
        assert abs(known + 9 * per_year - m.UA_MIGRATION_SUM[v]) < 1e-6


def test_two_estimates_agree_and_lie_between_bounds():
    e = m.estimates()
    assert abs(e["pupils"] / e["deaths"] - 1) < 0.05
    assert all(m.STAT_2022 < x < m.CITY_CLAIM for x in e.values())


def test_kindergarten_rule_predicts_years_it_has_not_seen():
    assert all(abs(x) < 5 for x in m.kindergarten_check().values())


def test_pupils_start_from_the_known_number():
    assert all(abs(m.pupils(v)[0] - m.PUPILS_2026) < 1 for v in m.VARIANTS)


def test_senior_assumption_hardly_matters():
    a, b = m.pupils("mid", 0.5)[-1], m.pupils("mid", 0.8)[-1]
    assert abs(b / a - 1) < 0.1


def test_published_file_matches_the_tool():
    out = json.loads(m.OUT.read_text(encoding="utf-8"))
    for v in m.VARIANTS:
        assert out["population"][v] == [round(x, -3) for x in m.population(v)]
        assert out["school"][v] == [round(x, -2) for x in m.pupils(v)]
        assert out["kindergarten"][v] == [round(x, -2) for x in m.kindergarten(v)]


def test_homes_follow_official_population():
    """Мешканці будинків і прогноз беруть населення районів з одного місця."""
    city = json.loads((Path(__file__).resolve().parents[2] / "frontend/public/access/city.json").read_text(encoding="utf-8"))
    assert {k: d["population"] for k, d in city["districts"].items()} == {k: v[0] for k, v in m.DISTRICTS.items()}
    assert city["population_note"] == build_access.POP_NOTE
