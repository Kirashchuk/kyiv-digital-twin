"""Офлайн-тести (усі джерела — заглушки). Живі тести: KDT_LIVE_TESTS=1 pytest -k live."""
import os

os.environ.setdefault("KDT_FORCE_STUB", "1")

import pytest
from fastapi.testclient import TestClient

LIVE = os.getenv("KDT_LIVE_TESTS") == "1"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    from app import config
    monkeypatch.setattr(config.settings, "db_path", tmp_path / "t.sqlite", raising=False)
    from app.main import app
    return TestClient(app)


def test_catalog(client):
    r = client.get("/api/catalog").json()
    ids = {layer["id"] for layer in r["layers"]}
    assert {"buildings", "shelters", "vehicles", "proposals"} <= ids
    assert all("params" not in layer for layer in r["layers"])


def test_stub_layers_are_marked_synthetic(client):
    for lid in ("shelters", "traffic", "power_outages", "vehicles"):
        r = client.get(f"/api/layers/{lid}").json()
        assert r["synthetic"] is True and r["mode_used"] == "stub"
        assert r["data"]["features"]


def test_tile_endpoint(client):
    assert client.get("/api/tiles/buildings/12/2393/1383").json()["mode_used"] == "skipped"
    r = client.get("/api/tiles/buildings/15/19148/11067").json()
    assert r["data"]["features"]


def test_catalog_exposes_vector_tiles(client):
    b = next(layer for layer in client.get("/api/catalog").json()["layers"] if layer["id"] == "buildings")
    vt = b["vector_tiles"]
    assert vt["url"].endswith(".pmtiles") and vt["format"] == "pmtiles"
    assert vt["minzoom"] <= 12 and vt["maxzoom"] >= 14 and vt["tile_size"] in (512, 1024)


def test_routes_snapshot_layer(client):
    r = next(layer for layer in client.get("/api/catalog").json()["layers"] if layer["id"] == "routes")
    assert r["snapshot"]["url"] == "snapshots/routes.json" and r["style"]["kind"] == "routes"
    status = {s["layer_id"]: s for s in client.get("/api/sources/status").json()}
    assert status["routes"]["mode_used"] == "snapshot"


def test_routes_snapshot_file_is_consistent():
    """Знімок маршрутів (tools/build_routes.py): ланцюжки ділянок і посилання на зупинки цілі."""
    import json
    from pathlib import Path
    snap = json.loads((Path(__file__).resolve().parents[2] / "frontend/public/snapshots/routes.json").read_text(encoding="utf-8"))
    stops, segs, routes = snap["stops"], snap["segments"], snap["routes"]
    assert {r["m"] for r in routes} == {"tram", "trolleybus", "bus", "minibus", "rail"}
    assert snap["totals"]["routes"] == len({(r["m"], r["n"]) for r in routes}) > 200
    assert all(0 <= a < len(stops) and 0 <= b < len(stops) and len(c) >= 4 and len(c) % 2 == 0 for a, b, c in segs)
    for r in routes:
        assert r["s"] and segs[r["s"][0]][0] == r["a"] and segs[r["s"][-1]][1] == r["b"]
    breaks = sum(segs[x][1] != segs[y][0] for r in routes for x, y in zip(r["s"], r["s"][1:]))
    assert breaks == snap["totals"]["chain_breaks"] < 20


def test_paused_transport_keeps_the_normal_network():
    """Порожні шари трамваїв і тролейбусів — це зупинка електротранспорту, інші порожні шари — збій джерела."""
    from tools.build_routes import paused_modes
    full = {"tram": 23, "trolleybus": 45, "bus": 100, "minibus": 90, "rail": 1}
    seen = {"tram": "2026-12-23"}
    assert paused_modes(full, full, seen, "2026-12-26") == {}                        # рух відновлено
    off = {**full, "tram": 0, "trolleybus": 0}
    both = {"tram": "2026-12-23", "trolleybus": "2026-12-26"}
    assert paused_modes(off, full, seen, "2026-12-26") == both
    assert paused_modes({**full, "tram": 2, "trolleybus": 4}, full, seen, "2026-12-26") == both   # їздять одиниці
    assert paused_modes({**full, "tram": 15, "bus": 40}, full, {}, "2026-12-26") == {}            # звичайні зміни мережі
    assert paused_modes(off, {}, seen, "2026-12-26") == both                         # знімка ще немає
    with pytest.raises(RuntimeError):
        paused_modes({**off, "bus": 0}, full, {}, "2026-12-26")


def test_air_alert_without_token_is_stub(client, monkeypatch):
    from app import config
    monkeypatch.setattr(config.settings, "alerts_in_ua_token", None)
    monkeypatch.setattr(config.settings, "force_stub", False)
    r = client.get("/api/layers/air_alert").json()
    assert r["mode_used"] == "stub" and r["synthetic"] is True and "active" in r["data"]


def test_air_alert_with_token(monkeypatch):
    import asyncio
    import httpx
    from app import config
    from app.cache import cache
    from app.connectors.registry import connector_for
    monkeypatch.setattr(config.settings, "alerts_in_ua_token", "t0k")
    monkeypatch.setattr(config.settings, "force_stub", False)
    cache.clear()
    seen = {}

    def handler(request: httpx.Request):
        seen["auth"], seen["url"] = request.headers["Authorization"], str(request.url)
        return httpx.Response(200, json="A")
    real = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw))
    res = asyncio.run(connector_for("air_alert").fetch(__import__("app.connectors.base", fromlist=["FetchContext"]).FetchContext()))
    assert res.mode_used == "live" and res.data["active"] is True and res.data["status"] == "A"
    assert seen["auth"] == "Bearer t0k" and seen["url"].endswith("/active_air_raid_alerts/31.json")


def test_geocode_where_is_safe_and_formatted():
    from app.geocode import build_where
    assert build_where("Хрещатик 22") == "UPPER(full_addr) LIKE UPPER('%Хрещатик, 22%')"
    assert build_where("вул. Прорізна, 10-А") == "UPPER(full_addr) LIKE UPPER('%Прорізна, 10-А%')"
    assert "''" in build_where("Солом'янська 5")           # апостроф екранується
    assert ";" not in build_where("x'; DROP TABLE t; --")  # сторонні символи прибрано


def test_object_by_id_offline(client):
    r = client.get("/api/objects/buildings/123").json()
    assert r["mode_used"] == "stub" and r["feature"] is None
    assert client.get("/api/objects/nope/1").status_code == 404
    assert client.get("/api/objects/playgrounds/1").status_code == 400


def test_twin_object_has_four_dimensions(client):
    r = client.post("/api/twin/object", json={"layer": "buildings", "properties": {"objectid": 1, "floors": "9"},
                                              "lon": 30.52, "lat": 50.45}).json()
    assert r["object_class"] == "Будівля"
    assert r["relations"] and r["state"]
    assert any(rel["kind"] == "nearest_shelter" for rel in r["relations"])


def test_solar():
    from app.simulations.solar import SolarParams, solar_potential
    sq = {"type": "Polygon", "coordinates": [[[30.5, 50.45], [30.5014, 50.45], [30.5014, 50.4509], [30.5, 50.4509], [30.5, 50.45]]]}
    out = solar_potential(SolarParams(geometry=sq))
    assert 9000 < out["roof_area_m2"] < 11000  # ~100 x 100 м
    assert out["annual_kwh_estimate"] > 0


def test_shelter_coverage(client):
    r = client.get("/api/simulations/shelter-coverage", params={"bbox": "30.50,50.44,30.53,50.46"}).json()
    assert r["buildings"] > 0 and 0 <= r["uncovered_share"] <= 1
    assert client.get("/api/simulations/shelter-coverage", params={"bbox": "30.2,50.2,30.8,50.6"}).status_code == 400


def _login(client, alias, role="resident"):
    t = client.post("/api/auth/dev/login", json={"alias": alias, "role": role}).json()["token"]
    return {"Authorization": f"Bearer {t}"}


def test_participation_flow(client):
    body = {"title": "Укриття біля школи", "body": "Пропоную облаштувати укриття.",
            "category": "безпека", "lon": 30.52, "lat": 50.45}
    assert client.post("/api/proposals", json=body).status_code == 401
    res = _login(client, "Мешканка")
    p = client.post("/api/proposals", headers=res, json={"title": "Укриття біля школи", "body": "Пропоную облаштувати укриття.",
                                            "category": "безпека", "lon": 30.52, "lat": 50.45}).json()
    assert p["status"] == "подано" and len(p["history"]) == 1 and p["author_alias"] == "Мешканка"
    assert "author_uid" not in p
    assert client.post(f"/api/proposals/{p['id']}/vote", headers=res).json()["votes"] == 1
    assert client.post(f"/api/proposals/{p['id']}/vote", headers=res).json()["votes"] == 1  # один голос
    assert client.post(f"/api/proposals/{p['id']}/decision", headers=res, json={"status": "враховано", "actor": "x" * 3,
                       "justification": "Достатньо обґрунтовано."}).status_code == 403
    off = _login(client, "ДЖКІ", "official")
    bad = client.post(f"/api/proposals/{p['id']}/decision", headers=off, json={"status": "відхилено", "actor": "ДЖКІ",
                                                                  "justification": "   "})
    assert bad.status_code == 422
    ok = client.post(f"/api/proposals/{p['id']}/decision", headers=off,
                     json={"status": "на розгляді", "actor": "Департамент ЖКІ", "justification": "Передано на обстеження підвалу."}).json()
    assert ok["status"] == "на розгляді" and len(ok["history"]) == 2
    assert client.get("/api/proposals").json()["features"]


@pytest.mark.skipif(not LIVE, reason="потрібен доступ до gis.kyivcity.gov.ua")
def test_live_shelters(monkeypatch):
    import asyncio
    from app import config
    monkeypatch.setattr(config.settings, "force_stub", False, raising=False)
    from app.connectors.base import FetchContext
    from app.connectors.registry import connector_for
    res = asyncio.run(connector_for("shelters").fetch(FetchContext()))
    assert res.mode_used == "live" and len(res.data["features"]) > 1000
