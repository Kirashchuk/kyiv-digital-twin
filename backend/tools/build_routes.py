"""Знімок маршрутів громадського транспорту Києва для шару «Маршрути» (обидві версії сайту).

Джерело — відкрита ГІС Києва, сервіс KYIV_API/Транспорт (без токена):
  2 — автобус, 3 — тролейбус, 4 — трамвай, 6 — маршрутне таксі, 5 — міська електричка,
  0 — зупинки (code1, назва).
Кожен маршрут у ГІС — це ланцюжок ділянок «зупинка → наступна зупинка» для кожного напрямку
(поля num_route, napryamok, order_, from_code1, to_code1). Інструмент:

1. вивантажує всі ділянки і зупинки (≈12 тис. ділянок, ≈25 с);
2. збирає кожен напрямок маршруту в порядку order_, відкидає службові ділянки на кінцях
   (napryamok2 = «… (службовий)» — рейси в депо без пасажирів);
3. об'єднує однакові ділянки різних маршрутів (та сама пара зупинок) — так рахується, скільки
   маршрутів проходить кожною ділянкою мережі;
4. спрощує геометрію (≈1 м) і пише компактний JSON у frontend/public/snapshots/routes.json:
   зупинки, ділянки (цілі дельти координат × 1e5), маршрути (індекси ділянок), підсумки
   за видами транспорту і районами (зупинок, маршрутів, зупинок на км² і на 10 тис. мешканців).

Коли трамваї й тролейбуси стоять, місто показує в ГІС аварійну мережу: їхні шари порожні, а серед автобусів з'являються
замінники («3Т», «16ТР»). Так було з 23.12.2026, а з 29.12.2026 місто
повернуло лише одиниці маршрутів (4 напрямки трамвая з 46). Тому вид вважається зупиненим, і коли в ГІС менше половини його
звичайних маршрутів. На цей час лишається знімок звичайної мережі, а в snapshots/paused.json
пишеться, яких видів немає й відколи: паспорт будинку й «Дані» кажуть про це людині. Порожній шар автобусів, маршруток
чи електрички — збій джерела.

Запуск: .venv/bin/python -m tools.build_routes [вихідний файл]
Потрібно: pip install -r requirements-tools.txt
"""
from __future__ import annotations

import json
import sys
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

import httpx
import shapely
from shapely.geometry import LineString, Point, shape

from app.config import BASE_DIR, settings
from tools.build_population import DISTRICTS

SERVICE = f"{settings.arcgis_base}/Транспорт/FeatureServer"
DISTRICTS_URL = f"{settings.arcgis_base}/Адреси_полі/FeatureServer/1/query"
OUT = BASE_DIR.parent.parent / "frontend" / "public" / "snapshots" / "routes.json"
PAGE = 2000
# Порядок видів — також порядок категоріальних кольорів у легенді (перевірено на розрізнення при дальтонізмі).
MODES = [
    ("tram", 4, "Трамвай"),
    ("trolleybus", 3, "Тролейбус"),
    ("bus", 2, "Автобус"),
    ("minibus", 6, "Маршрутне таксі"),
    ("rail", 5, "Міська електричка"),
]
STOPS_LAYER = 0
ELECTRIC = {"tram", "trolleybus"}   # лише ці шари місто спорожнює навмисно
FIELDS = ["objectid", "num_route", "napryamok", "napryamok2", "order_", "from_code1", "to_code1", "route_type"]
SIMPLIFY_DEG = 1e-5          # ≈0,7–1,1 м: на вигляд не змінює лінії, але прибирає зайві вершини
SCALE = 100_000              # координати як цілі числа з кроком 1e-5° (≈1 м)


def fetch_all(client: httpx.Client, url: str, fields: list[str] | None = None) -> list[dict]:
    feats: list[dict] = []
    offset = 0
    while True:
        q = {"where": "1=1", "outFields": ",".join(fields) if fields else "*", "orderByFields": "objectid",
             "outSR": 4326, "geometryPrecision": 6, "f": "geojson", "resultOffset": offset, "resultRecordCount": PAGE}
        for attempt in range(4):
            try:
                r = client.get(url, params=q)
                r.raise_for_status()
                payload = r.json()
                if "error" in payload:
                    raise RuntimeError(payload["error"])
                break
            except Exception:  # noqa: BLE001
                if attempt == 3:
                    raise
                time.sleep(2 * (attempt + 1))
        batch = payload.get("features", [])
        feats.extend(batch)
        exceeded = payload.get("exceededTransferLimit") or (payload.get("properties") or {}).get("exceededTransferLimit")
        if not exceeded or not batch:
            return feats
        offset += len(batch)


def _service(p: dict) -> bool:
    return "служб" in str(p.get("napryamok2") or "")


def _coords(geom: dict) -> list[list[float]]:
    if geom["type"] == "LineString":
        return geom["coordinates"]
    # MultiLineString: частини йдуть одна за одною — зшиваємо в одну лінію
    out: list[list[float]] = []
    for part in geom["coordinates"]:
        out.extend(part if not out or out[-1] != part[0] else part[1:])
    return out


def _encode(coords: list[list[float]]) -> list[int]:
    """[lon, lat, …] → цілі дельти × 1e5: перша точка абсолютна, далі — різниці (JSON у 3–4 рази менший)."""
    line = LineString(coords)
    simple = shapely.simplify(line, SIMPLIFY_DEG, preserve_topology=False)
    pts = [(round(x * SCALE), round(y * SCALE)) for x, y in simple.coords]
    flat: list[int] = []
    px = py = 0
    for i, (x, y) in enumerate(pts):
        if i and x == px and y == py:
            continue
        flat += [x - px, y - py] if flat else [x, y]
        px, py = x, y
    if len(flat) < 4:  # ділянка коротша за 1 м — дві однакові точки
        flat += [0, 0]
    return flat


def _length_m(coords: list[list[float]]) -> float:
    import math

    total = 0.0
    for (x1, y1), (x2, y2) in zip(coords, coords[1:]):
        k = math.cos(math.radians((y1 + y2) / 2))
        total += math.hypot((x2 - x1) * k, y2 - y1) * 111_195.0
    return total


def paused_modes(counts: dict[str, int], normal: dict[str, int], before: dict[str, str], today: str) -> dict[str, str]:
    """Види транспорту, яких місто зараз не показує зовсім або показує менше половини: {вид: коли це помічено вперше}.
    counts і normal — скільки маршрутів виду в ГІС зараз і в знімку звичайної мережі."""
    empty = [m for m, n in counts.items() if not n]
    if set(empty) - ELECTRIC:
        raise RuntimeError(f"ГІС віддала порожній шар: {', '.join(empty)}")
    return {m: before.get(m, today) for m, n in counts.items() if m in ELECTRIC and (not n or n < normal.get(m, 0) / 2)}


def build(out: Path) -> dict:
    t0 = time.time()
    with httpx.Client(timeout=60) as client:
        raw = {mode: fetch_all(client, f"{SERVICE}/{lid}/query", FIELDS) for mode, lid, _ in MODES}
        stops_raw = fetch_all(client, f"{SERVICE}/{STOPS_LAYER}/query", ["objectid", "code1", "name"])
        districts = fetch_all(client, DISTRICTS_URL, ["objectid", "name", "ploshcha"])
    print(f"вивантажено за {time.time() - t0:.0f} с: " + ", ".join(f"{m} {len(v)}" for m, v in raw.items())
          + f", зупинок {len(stops_raw)}, районів {len(districts)}")

    pause_file = out.with_name("paused.json")
    before = json.loads(pause_file.read_text(encoding="utf-8")) if pause_file.exists() else {}
    usual = {m: v["routes"] for m, v in json.loads(out.read_text(encoding="utf-8"))["modes"].items()} if out.exists() else {}
    now = {m: len({f["properties"]["num_route"] for f in v}) for m, v in raw.items()}
    paused = paused_modes(now, usual, before, datetime.now(timezone.utc).date().isoformat())
    out.parent.mkdir(parents=True, exist_ok=True)
    pause_file.write_text(json.dumps(paused), encoding="utf-8")
    if paused and out.exists():
        print(f"немає в ГІС або менше половини маршрутів: {paused}; лишено знімок звичайної мережі {out}")
        return json.loads(out.read_text(encoding="utf-8"))

    stop_info = {f["properties"]["code1"]: f for f in stops_raw if f.get("geometry")}
    stop_index: dict[str, int] = {}
    stops: list[list] = []

    def stop_id(code: str) -> int:
        if code not in stop_index:
            f = stop_info.get(code)
            lon, lat = f["geometry"]["coordinates"][:2] if f else (None, None)
            name = (f["properties"].get("name") or "").strip() if f else ""
            stop_index[code] = len(stops)
            stops.append([code, name, round(lon * SCALE) if lon else None, round(lat * SCALE) if lat else None])
        return stop_index[code]

    seg_index: dict[tuple[int, int], int] = {}
    segments: list[list] = []
    seg_len: list[float] = []
    routes: list[dict] = []
    broken = 0
    for mode, _, _ in MODES:
        groups: dict[tuple[str, str], list[dict]] = defaultdict(list)
        for f in raw[mode]:
            if f.get("geometry"):
                groups[(f["properties"]["num_route"], f["properties"]["napryamok"])].append(f)
        for (num, direction), feats in sorted(groups.items(), key=lambda kv: kv[0]):
            feats.sort(key=lambda f: f["properties"]["order_"] or 0)
            # службові ділянки (рейс у депо) відкидаємо лише на кінцях, щоб не розірвати маршрут
            while feats and _service(feats[-1]["properties"]):
                feats.pop()
            while feats and _service(feats[0]["properties"]):
                feats.pop(0)
            if not feats:
                continue
            seg_ids: list[int] = []
            length = 0.0
            for i, f in enumerate(feats):
                p = f["properties"]
                if i and feats[i - 1]["properties"]["to_code1"] != p["from_code1"]:
                    broken += 1
                key = (stop_id(p["from_code1"]), stop_id(p["to_code1"]))
                coords = _coords(f["geometry"])
                if key not in seg_index:
                    seg_index[key] = len(segments)
                    segments.append([key[0], key[1], _encode(coords)])
                    seg_len.append(_length_m(coords))
                seg_ids.append(seg_index[key])
                length += _length_m(coords)
            first, last = feats[0]["properties"], feats[-1]["properties"]
            routes.append({
                "m": mode, "n": num, "d": direction, "t": first.get("route_type"),
                "a": stop_id(first["from_code1"]), "b": stop_id(last["to_code1"]),
                "s": seg_ids, "km": round(length / 1000, 2),
            })

    # ------------------------------------------------------------------ підсумки
    by_mode: dict[str, dict] = {}
    for mode, lid, title in MODES:
        rs = [r for r in routes if r["m"] == mode]
        nums = {r["n"] for r in rs}
        seg_set = {s for r in rs for s in r["s"]}
        stop_set = {segments[s][0] for s in seg_set} | {segments[s][1] for s in seg_set}
        by_mode[mode] = {
            "title": title, "layer": lid, "routes": len(nums), "directions": len(rs), "stops": len(stop_set),
            "route_km_avg": round(sum(r["km"] for r in rs) / len(rs), 1) if rs else 0,
        }

    # районні показники: зупинки (з маршрутами), маршрути, що заходять у район
    seg_routes: dict[int, set] = defaultdict(set)
    for r in routes:
        for s in r["s"]:
            seg_routes[s].add((r["m"], r["n"]))
    stop_routes: dict[int, set] = defaultdict(set)
    for s, rs in seg_routes.items():
        stop_routes[segments[s][0]] |= rs
        stop_routes[segments[s][1]] |= rs
    district_stats: dict[str, dict] = {}
    # район може складатися з кількох полігонів (Дніпровський — два): об'єднуємо за назвою;
    # площа в ГІС записана на весь район, тож береться з першого полігона; населення — статистика, та сама, що в tools/build_access.py
    parts: dict[str, tuple[dict, list]] = {}
    for d in districts:
        if d.get("geometry"):
            parts.setdefault(d["properties"]["name"], (d["properties"], []))[1].append(shape(d["geometry"]))
    for props, geoms in parts.values():
        poly = shapely.union_all(geoms)
        shapely.prepare(poly)
        inside = [i for i, s in enumerate(stops) if s[2] is not None and poly.contains(Point(s[2] / SCALE, s[3] / SCALE))]
        rset = set().union(*(stop_routes[i] for i in inside)) if inside else set()
        area = float(props.get("ploshcha") or 0) or None
        name = str(props.get("name") or "").replace(" район", "").strip()
        pop = float(DISTRICTS[name][0]) if name in DISTRICTS else None
        district_stats[name] = {
            "stops": len(inside), "routes": len(rset), "area_km2": area, "population": pop,
            "stops_per_km2": round(len(inside) / area, 2) if area else None,
            "stops_per_10k": round(len(inside) / pop * 10_000, 2) if pop else None,
        }

    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    snapshot = {
        "snapshot_at": now,
        "source": "ГІС Києва, KYIV_API/Транспорт",
        "source_url": SERVICE.replace("/FeatureServer", "/MapServer"),
        "scale": SCALE,
        "modes": by_mode,
        "totals": {
            "routes": sum(m["routes"] for m in by_mode.values()), "directions": len(routes), "segments": len(segments),
            "stops": len(stops), "stops_without_geometry": sum(1 for s in stops if s[2] is None),
            "network_km": round(sum(seg_len) / 1000, 1), "chain_breaks": broken,
        },
        "districts": district_stats,
        "stops": stops,
        "segments": segments,
        "routes": routes,
    }
    # дані не змінилися — лишаємо старий файл (з його датою), щоб нічне оновлення не робило порожніх комітів
    if out.exists():
        old = json.loads(out.read_text(encoding="utf-8"))
        fresh = json.loads(json.dumps(snapshot, ensure_ascii=False))
        if {k: v for k, v in old.items() if k != "snapshot_at"} == {k: v for k, v in fresh.items() if k != "snapshot_at"}:
            print(f"маршрути без змін з {old.get('snapshot_at')}: {out}")
            return old
    out.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"маршрутів {snapshot['totals']['routes']} ({len(routes)} напрямків), ділянок {len(segments)}, "
          f"зупинок {len(stops)}, розрив ланцюжків {broken}; {out} — {out.stat().st_size / 1e6:.2f} МБ")
    return snapshot


if __name__ == "__main__":
    build(Path(sys.argv[1]) if len(sys.argv) > 1 else OUT)
