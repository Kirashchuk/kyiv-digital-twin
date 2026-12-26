"""Транспортна доступність кожної будівлі: чим, як часто й звідки можна виїхати вранці в будень.

Послуга «Зупинка» каже лише, чи далеко до знака. Двом будинкам за 200 м від зупинки може бути зовсім по-різному: з одної
їде десять маршрутів, з іншої — автобус раз на годину. Тут рахується те, що лондонський транспорт називає PTAL
(Public Transport Accessibility Level): пішки до зупинки + очікування, по всіх маршрутах поруч.

* **Досяжність:** зупинка наземного транспорту — до 640 м пішки (8 хв), вхід у метро чи платформа електрички — до 960 м
  (12 хв); відстань — пішохідною мережею двійника (tools/walk.py), округлена до 10 м.
* **Час до посадки** маршрутом: d / 80 м/хв + половина інтервалу + запас на нерегулярність (наземний 2 хв, рейковий 0,75 хв).
* **Внесок маршруту:** 30 / час. Для кожного маршруту береться зупинка, з якої виїхати найшвидше, і частіший напрямок.
* **Індекс:** у кожній групі видів (автобусна, трамвай, метро, електричка) найкращий маршрут рахується повністю, решта —
  наполовину; групи додаються. Рівень 0–6 — за межами індексу 5, 10, 15, 20, 25.

Відхилення від лондонської методики: вікно 7:00–9:00 замість 8:15–9:15; тролейбуси, автобуси й маршрутки — одна група, бо
людині однаково, що з них приїде; трамвай — як автобус (640 м, 2 хв), бо в Києві він переважно йде вулицею.

**Звідки частота.** Розклад КП «Київпастранс» (GTFS) має час лише на контрольних точках, 2–8 на рейс. Їх прив'язано до
ланцюжка зупинок маршруту з ГІС Києва (snapshots/routes.json), тож видно, які зупинки обслуговує кожен рейс, зокрема
укорочений. Маршрутки розкладу не мають: Портал даних дає лише інтервал «10–20 хв», береться середина. Метро — погодинні
інтервали, електричка — розклад за станціями (таблиці open-data).

**Електрика.** У розкладі поруч лежать і трамваї з тролейбусами, і автобуси, що замінюють їх під час знеструмлення («3Т»,
«16ТР»). Додати їх — порахувати маршрут двічі. Тому рівнів два: звичайний (замінники не рахуються, крім тих, чий трамвай
рейсів не має зовсім) і «без трамваїв і тролейбусів» (замість них — замінники). Метро в обох випадках працює.

Пише у frontend/public/access/:
  transit.json        — джерела, маршрути, межі рівнів, показники міста й районів;
  transit.kdt         — uint8 × 2 на objectid: рівень + 1 і рівень без електротранспорту + 1 (0 — будівлі немає);
  transit/<x>_<y>.kdt — для паспорта: зупинки клітинки з маршрутами й частотами та, для кожної будівлі, які з них і за
                        скільки метрів. Індекс паспорт рахує сам (frontend/src/transit-core.ts), їх звіряє тест.

Запуск: .venv/bin/python -m tools.build_transit [--gtfs файл.zip] [--date РРРР-ММ-ДД]     (≈20 с; інших підготовчих кроків не треба)
"""
from __future__ import annotations

import csv
import gzip
import io
import json
import re
import shutil
import sys
import time
import zipfile
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone

import httpx
import numpy as np

from app.config import settings
from tools import walk
from tools.build_access import weighted_quantiles
from tools.services import PUBLIC, UA

ACCESS = PUBLIC / "access"
OUT = ACCESS / "transit"
# Місто віддає розклад лише по HTTP за IP-адресою (http://193.23.225.211:8002/export-gtfs-static); той самий файл щодня
# зберігає каталог Mobility Database
GTFS = "https://storage.googleapis.com/mobilitydata-datasets-prod/mdb-3230/latest.zip"
MINIBUS = ("https://data.kyivcity.gov.ua/dataset/7b958c05-43ba-4ae5-b541-01904d658030/resource/"
           "e9d7590e-55ff-4d5d-8b5a-251900ef1967/download/routes.csv")
WINDOW = (7, 9)                                    # години доби
WALK_M_MIN = 80
STEP_M = 10
REACH_M = {"bus": 640, "tram": 640, "metro": 960, "rail": 960}
SPARE_MIN = {"bus": 2.0, "tram": 2.0, "metro": 0.75, "rail": 0.75}
GROUPS = list(REACH_M)
GROUP_OF = {"tram": "tram", "trolleybus": "bus", "bus": "bus", "minibus": "bus", "metro": "metro", "rail": "rail"}
BANDS = [5, 10, 15, 20, 25]                        # верхні межі рівнів 1–5
ALWAYS, POWER, OUTAGE = 0, 1, 2                    # коли їздить: завжди; лише з електрикою; лише замість електротранспорту
MATCH_M, END_M, SKIP_M = 350, 1300, 700            # контрольна точка розкладу ↔ зупинка маршруту: межі й ціна пропуску, м
METRO_EXITS = f"{settings.arcgis_base}/transport_public/FeatureServer/3/query"
GTFS_MODE = {"0": "tram", "11": "trolleybus", "3": "bus"}
LINE_SHORT = {"Святошинсько-Броварська": "М1", "Оболонсько-Теремківська": "М2", "Сирецько-Печерська": "М3"}


# ------------------------------------------------------------------ методика
def edf(d_m, per_hour, group: str):
    """Внесок маршруту: 30 / (пішки + очікування + запас), хв."""
    return 30 / (np.asarray(d_m) / WALK_M_MIN + 30 / np.asarray(per_hour) + SPARE_MIN[group])


def level(index):
    """Рівень 0–6: 0 — жодного маршруту в межах досяжності."""
    index = np.asarray(index)
    return np.where(index <= 0, 0, 1 + np.searchsorted(BANDS, index, side="left"))


# ------------------------------------------------------------------ розклад Київпастрансу
def _csv(z: zipfile.ZipFile, name: str) -> list[dict]:
    return list(csv.DictReader(io.TextIOWrapper(z.open(name), "utf-8-sig")))


def _seconds(t: str) -> int:
    h, m, s = t.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def active_services(z: zipfile.ZipFile, day: date) -> set[str]:
    d, wd = day.strftime("%Y%m%d"), day.strftime("%A").lower()
    out = {c["service_id"] for c in _csv(z, "calendar.txt") if c[wd] == "1" and c["start_date"] <= d <= c["end_date"]}
    for c in _csv(z, "calendar_dates.txt"):
        if c["date"] == d:
            (out.add if c["exception_type"] == "1" else out.discard)(c["service_id"])
    return out


def substitute_of(mode: str, number: str) -> tuple[str, str] | None:
    """«3Т» замінює трамвай 3, «16ТР» — тролейбус 16, «50КР» — тролейбус 50К. «1М», «22ТЛ» — самостійні автобуси."""
    m = re.fullmatch(r"(\d+)(Т|ТР|КР)", number) if mode == "bus" else None
    return m and {"Т": ("tram", m[1]), "ТР": ("trolleybus", m[1]), "КР": ("trolleybus", m[1] + "К")}[m[2]]


def match(points: np.ndarray, chain: np.ndarray) -> tuple[float, list[int]]:
    """Контрольні точки рейсу → номери зупинок маршруту, зі збереженням порядку. Точка, що не лягла (депо), коштує SKIP_M
    і дістає −1. Кінцеві в розкладі часом стоять за розворотом, тож перша точка може бути далі від першої зупинки
    (і остання від останньої), до END_M. Повертає (ціна, номери)."""
    d = np.hypot(points[:, None, 0] - chain[None, :, 0], points[:, None, 1] - chain[None, :, 1])
    k, n = d.shape
    cost = np.where(d <= MATCH_M, d, np.inf)
    for i, j in ((0, 0), (k - 1, n - 1)):
        if d[i, j] <= END_M:
            cost[i, j] = min(d[i, j], MATCH_M)
    best = np.zeros(n + 1)                         # best[j] — ціна, коли використано лише зупинки до j
    back = []
    for i in range(k):
        take = best[:-1] + cost[i]
        new, frm = best + SKIP_M, np.full(n + 1, -1)
        run, at = np.inf, -1
        for j in range(n):
            if take[j] < run:
                run, at = take[j], j
            if run < new[j + 1]:
                new[j + 1], frm[j + 1] = run, at
        back.append(frm)
        best = new
    out, j = [], n
    for frm in reversed(back):
        out.append(int(frm[j]))
        if frm[j] >= 0:
            j = int(frm[j])
    return float(best[n]), out[::-1]


def city_schedule(z: zipfile.ZipFile, day: date, gis: dict, stops: np.ndarray) -> tuple[dict, dict]:
    """{(вид, номер): {зупинка: рейсів за годину}} і звіт про прив'язку. gis — {(вид, номер): [ланцюжок зупинок, …]}."""
    live = active_services(z, day)
    routes = {r["route_id"]: (GTFS_MODE[r["route_type"]], r["route_short_name"].strip().upper()) for r in _csv(z, "routes.txt")}
    trips = {t["trip_id"]: routes[t["route_id"]] for t in _csv(z, "trips.txt") if t["service_id"] in live}
    at = {s["stop_id"]: ((float(s["stop_lon"]) - W) * walk.KX, (float(s["stop_lat"]) - S) * walk.KY) for s in _csv(z, "stops.txt")}
    times: dict[str, list] = defaultdict(list)
    for r in _csv(z, "stop_times.txt"):
        if r["trip_id"] in trips:
            times[r["trip_id"]].append((int(r["stop_sequence"]), r["stop_id"], _seconds(r["departure_time"])))
    a, b = (h * 3600 for h in WINDOW)
    count: dict = defaultdict(Counter)             # (маршрут) → (ланцюжок, зупинка) → рейсів у вікні
    known: dict = {}
    seen, lost, off = Counter(), Counter(), []
    for tid, key in trips.items():
        rows = sorted(times[tid])
        seen[key] += 1
        home = key if key in gis else substitute_of(*key)
        if home not in gis:
            lost[key] += 1
            continue
        pattern = tuple(s for _, s, _ in rows)
        if (home, pattern) not in known:
            pts = np.array([at[s] for s in pattern])
            known[home, pattern] = min(((*match(pts, stops[c]), c) for c in gis[home]), key=lambda v: v[0])
        _, ix, chain = known[home, pattern]
        got = [(j, t) for j, (_, _, t) in zip(ix, rows) if j >= 0]
        if len(got) < 2:
            lost[key] += 1
            continue
        off.append(sum(j < 0 for j in ix))
        # між контрольними точками час розподілено за відстанню; на останній зупинці рейсу не сідають
        way = np.r_[0, np.cumsum(np.hypot(*np.diff(stops[chain], axis=0).T))]
        j = np.arange(got[0][0], got[-1][0])
        t = np.interp(way[j], [way[q] for q, _ in got], [t for _, t in got])
        for q in j[(t >= a) & (t < b)]:
            count[key][chain[q]] += 1
    hours = WINDOW[1] - WINDOW[0]
    return ({k: {s: round(v / hours, 1) for s, v in c.items()} for k, c in count.items()},
            {"trips": len(trips), "matched": len(trips) - sum(lost.values()), "lost": dict(lost), "seen": seen,
             "routes": set(routes.values())})


# ------------------------------------------------------------------ решта видів
def minibus_rates(text: str) -> dict[str, float]:
    """Портал даних: «Частота відправлення 10-20 хв» → рейсів за годину за серединою проміжку."""
    out = {}
    for r in csv.DictReader(io.StringIO(text)):
        m = re.search(r"астота відправлення\D*(\d+)(?:\s*[-–]\s*(\d+))?", r["description"])
        if m:
            out[r["shortName"].strip().upper()] = round(120 / (int(m[1]) + int(m[2] or m[1])), 1)
    return out


def _table(name: str) -> tuple[dict, list[dict]]:
    t = json.loads((PUBLIC / "open-data" / f"{name}.json").read_text(encoding="utf-8"))
    cols = {k: [v["dict"][i] for i in v["idx"]] if isinstance(v, dict) else v for k, v in t["data"].items()}
    for k in ("lon", "lat"):
        if k in t:
            cols[k] = t[k]
    return t, [dict(zip(cols, row)) for row in zip(*cols.values())]


def metro_rates() -> dict[str, float]:
    """Лінія → поїздів за годину: середній інтервал («6:00–3:30») у годинах вікна, частіший напрямок."""
    got: dict = defaultdict(lambda: defaultdict(list))
    for r in _table("metro_intervals")[1]:
        if WINDOW[0] <= int(r["period"][:2]) < WINDOW[1]:
            for way in ("wd_to", "wd_back"):
                sec = [int(m) * 60 + int(s) for m, s in re.findall(r"(\d+):(\d+)", r[way])]
                got[r["line"]][way].append(3600 / (sum(sec) / len(sec)))
    return {k: round(max(sum(v) / len(v) for v in w.values()), 1) for k, w in got.items()}


def rail_rates() -> dict[tuple[str, float, float], float]:
    """Платформа міської електрички → поїздів за годину в будень, частіший напрямок."""
    c: Counter = Counter()
    for r in _table("city_train")[1]:
        if r["departure"] and WINDOW[0] <= int(r["departure"][:2]) < WINDOW[1] and r["lon"]:
            c[r["name"], r["direction"], r["lon"], r["lat"]] += 1
    out: dict = {}
    for (name, _, lon, lat), n in c.items():
        k = (name, lon / 1e5, lat / 1e5)
        out[k] = max(out.get(k, 0), n / (WINDOW[1] - WINDOW[0]))
    return out


W, S, E, N = settings.kyiv_bbox


def network(z: zipfile.ZipFile, day: date, minibus_csv: str, exits: list[dict]):
    """Зупинки [назва, довгота, широта, група] і маршрути [вид, номер, коли їздить, {зупинка: рейсів за годину}].
    exits — входи станцій метро (GeoJSON з ГІС): станція велика, тож відстань рахується до входу, а не до її середини."""
    snap = json.loads((PUBLIC / "snapshots" / "routes.json").read_text(encoding="utf-8"))
    k = snap["scale"]
    places = [(name or code, x / k, y / k) if x else (name or code, None, None) for code, name, x, y in snap["stops"]]
    xy = np.array([((x - W) * walk.KX, (y - S) * walk.KY) if x else (-1e6, -1e6) for _, x, y in places])
    gis: dict = defaultdict(list)
    for r in snap["routes"]:
        if r["m"] != "rail":
            gis[r["m"], r["n"].strip().upper()].append(np.array([snap["segments"][r["s"][0]][0], *(snap["segments"][s][1] for s in r["s"])]))
    rates, info = city_schedule(z, day, gis, xy)
    mini = minibus_rates(minibus_csv)
    stops = [[n, x, y, "bus"] for n, x, y in places]
    routes = []
    for (m, n), at in rates.items():
        origin = substitute_of(m, n)
        when = POWER if m in ("tram", "trolleybus") else OUTAGE if origin and rates.get(origin) else ALWAYS
        routes.append([m, n, when, at])
    for (m, n), chains in gis.items():
        if m == "minibus" and n in mini:
            routes.append([m, n, ALWAYS, {int(s): mini[n] for c in chains for s in c}])
    for line, f in metro_rates().items():
        at = {}
        for x in exits:
            p = x["properties"]
            if p["line"] == line and p["type"] != "вихід":
                at[len(stops)] = f
                stops.append([p["name_st"].strip(), *x["geometry"]["coordinates"][:2], "metro"])
        routes.append(["metro", LINE_SHORT[line], ALWAYS, at])
    at = {}
    for (name, lon, lat), f in rail_rates().items():
        at[len(stops)] = f
        stops.append([name, lon, lat, "rail"])
    routes.append(["rail", "Міська електричка", ALWAYS, at])
    served = {(m, n) for m, n, _, _ in routes}
    info["silent"] = sorted({q for q in set(gis) | info["routes"] if q not in served and not info["seen"].get(q)})
    info["no_interval"] = sorted(n for m, n in gis if m == "minibus" and n not in mini)
    info["minibus_without_stops"] = sorted(set(mini) - {n for m, n in gis if m == "minibus"})
    order = ["metro", "rail", "tram", "trolleybus", "bus", "minibus"]
    routes.sort(key=lambda r: (order.index(r[0]), int(re.match(r"\D*(\d*)", r[1])[1] or 0), r[1]))
    return stops, routes, info


# ------------------------------------------------------------------ будівлі
def reach(net: walk.Net, stops: list, used: set[int], px, py):
    """Пари (будівля, зупинка, метри з кроком STEP_M) у межах досяжності групи зупинки."""
    parts = []
    for rail, limit in ((False, REACH_M["bus"]), (True, REACH_M["metro"])):
        ids = np.array([i for i in sorted(used) if stops[i][1] and (stops[i][3] != "bus") == rail])
        lon, lat = np.array([stops[i][1] for i in ids]), np.array([stops[i][2] for i in ids])
        p, s, d = net.pairs((lon - W) * walk.KX, (lat - S) * walk.KY, px, py, limit)
        parts.append((p, ids[s], np.round(d / STEP_M).astype(int)))
    return tuple(np.concatenate(v) for v in zip(*parts))


def score(n: int, pairs, routes: list):
    """Індекс (n × 2: звичайний і без електротранспорту), маршрутів поруч і пари, з яких складається паспорт."""
    p, s, d = pairs
    o = np.lexsort((p, s))
    p, s, d = p[o], s[o], d[o]
    n_stops = int(s.max()) + 1 if len(s) else 0
    lo = np.searchsorted(s, np.arange(n_stops + 1))
    index = np.zeros((n, 2))
    near = np.zeros((n, 2), int)
    keep = np.zeros(len(p), bool)
    for g in GROUPS:
        total, best = np.zeros((n, 2)), np.zeros((n, 2))
        for m, _, when, at in routes:
            if GROUP_OF[m] != g:
                continue
            sel = [np.arange(lo[q], lo[q + 1]) for q in at if q < n_stops]
            sel = np.concatenate(sel) if sel else np.zeros(0, int)
            if not len(sel):
                continue
            f = np.repeat([at[q] for q in at if q < n_stops], [lo[q + 1] - lo[q] for q in at if q < n_stops])
            v = edf(d[sel] * STEP_M, f, g)
            o = np.lexsort((d[sel], -v, p[sel]))
            first = np.r_[True, np.diff(p[sel][o]) != 0]
            pick = sel[o][first]
            keep[pick] = True
            b, v = p[pick], v[o][first]
            for k in ((0, 1) if when == ALWAYS else (0,) if when == POWER else (1,)):
                total[b, k] += v
                best[b, k] = np.maximum(best[b, k], v)
                near[b, k] += 1
        index += (total + best) / 2
    return index, near, (p[keep], s[keep], d[keep])


def write_cells(oids, cell, names, pairs, stops, routes) -> list[float]:
    """gzip(uint32 довжина заголовка, JSON, uint32 objectid[n], uint8 зупинок[n], uint16 зупинка[…], uint8 метри/10[…])."""
    shutil.rmtree(OUT, ignore_errors=True)
    OUT.mkdir(parents=True)
    by_stop: dict[int, list] = defaultdict(list)
    for r, (_, _, _, at) in enumerate(routes):
        for q, f in at.items():
            by_stop[q].append([r, f])
    p, s, d = pairs
    o = np.lexsort((d, oids[p], cell[p]))
    p, s, d = p[o], s[o], d[o]
    kb = []
    for c in np.unique(cell):
        m = np.nonzero(cell == c)[0]
        m = m[np.argsort(oids[m])]
        a, b = np.searchsorted(cell[p], [c, c + 1])
        ids, local = np.unique(s[a:b], return_inverse=True)
        head = {"n": len(m), "stops": [[stops[q][0], round(stops[q][1], 5), round(stops[q][2], 5), by_stop[int(q)]] for q in ids]}
        cnt = np.bincount(np.searchsorted(oids[m], oids[p[a:b]]), minlength=len(m))
        h = json.dumps(head, ensure_ascii=False, separators=(",", ":")).encode()
        h += b" " * (-(4 + len(h)) % 4)
        raw = b"".join([np.array([len(h)], "<u4").tobytes(), h, oids[m].astype("<u4").tobytes(), cnt.astype(np.uint8).tobytes(),
                        local.astype("<u2").tobytes(), d[a:b].astype(np.uint8).tobytes()])
        data = gzip.compress(raw, compresslevel=9, mtime=0)
        (OUT / f"{names[c - 1]}.kdt").write_bytes(data)
        kb.append(len(data) / 1024)
    return kb


def buildings():
    """Будівлі з готових файлів доступності: objectid, метри від кута меж, мешканці, номер району, клітинка паспорта."""
    city = json.loads((ACCESS / "city.json").read_text(encoding="utf-8"))
    raw, n = np.frombuffer(gzip.decompress((ACCESS / "base.kdt").read_bytes()), np.uint8), city["objectids"]
    x, y, res = (raw[2 * n * k:2 * n * (k + 1)].view("<u2") for k in range(3))
    cells = np.frombuffer(gzip.decompress((ACCESS / "cells.kdt").read_bytes()), "<u2")
    oids = np.nonzero(cells)[0]
    return (city, oids, x[oids] / 65535 * (E - W) * walk.KX, y[oids] / 65535 * (N - S) * walk.KY, res[oids].astype(np.int64),
            raw[6 * n:7 * n][oids] & 63, cells[oids].astype(int))


def main(argv: list[str]) -> None:
    t0 = time.time()
    arg = lambda k: argv[argv.index(k) + 1] if k in argv else None  # noqa: E731
    with httpx.Client(timeout=120, headers=UA, follow_redirects=True) as c:
        data = open(arg("--gtfs"), "rb").read() if arg("--gtfs") else c.get(GTFS).raise_for_status().content
        minibus_csv = c.get(MINIBUS).raise_for_status().content.decode("utf-8-sig")
        exits = c.get(METRO_EXITS, params={"where": "1=1", "outFields": "name_st,line,type", "outSR": 4326, "f": "geojson"}).raise_for_status().json()["features"]
    z = zipfile.ZipFile(io.BytesIO(data))
    feed = _csv(z, "feed_info.txt")[0]
    since = datetime.strptime(feed["feed_start_date"], "%Y%m%d").date()
    day = date.fromisoformat(arg("--date")) if arg("--date") else since
    while day.weekday() > 4:
        day += timedelta(days=1)
    stops, routes, info = network(z, day, minibus_csv, exits)
    print(f"Розклад {since}, день {day}: рейсів {info['trips']}, прив'язано {info['matched']}; втрачено {info['lost']}")
    print("Без рейсів:", info["silent"], "| маршрутки без зупинок у ГІС:", info["minibus_without_stops"])

    # Порожній або обірваний розклад не має стерти справжній розрахунок
    if info["trips"] < 3000 or info["matched"] < 0.9 * info["trips"] or not exits or sum(m == "minibus" for m, *_ in routes) < 30:
        raise SystemExit("Джерела неповні: попередній розрахунок лишено без змін")

    city, oids, px, py, res, dist, cell = buildings()
    net = walk.read(ACCESS / "walk.kdt")
    pairs = reach(net, stops, {q for r in routes for q in r[3]}, px, py)
    index, near, kept = score(len(oids), pairs, routes)
    lv = level(index)
    print(f"Пар {len(pairs[0]):,}, у паспортах {len(kept[0]):,}; {time.time() - t0:.0f} с")

    full = np.zeros((2, city["objectids"]), np.uint8)
    full[:, oids] = lv.T + 1
    (ACCESS / "transit.kdt").write_bytes(gzip.compress(full.tobytes(), compresslevel=9, mtime=0))
    kb = write_cells(oids, cell, city["home_cells"], kept, stops, routes)
    share = lambda m, k: [int(res[m & (lv[:, k] == v)].sum()) for v in range(7)]  # noqa: E731
    names = list(city["districts"])
    every = np.ones(len(oids), bool)
    out = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "schedule_from": since.isoformat(), "day": day.isoformat(),
        "window": list(WINDOW), "walk_m_min": WALK_M_MIN, "step_m": STEP_M, "reach_m": REACH_M, "spare_min": SPARE_MIN, "bands": BANDS,
        "groups": GROUP_OF, "routes": [[m, n, when] for m, n, when, _ in routes],
        "silent": [list(q) for q in info["silent"]], "minibus_without_stops": info["minibus_without_stops"],
        "trips": info["trips"], "trips_matched": info["matched"],
        "residents": {"levels": share(every, 0), "levels_no_power": share(every, 1),
                      "worse_no_power": int(res[lv[:, 1] < lv[:, 0]].sum())},
        "index_quantiles": [round(v / 100, 2) for v in weighted_quantiles(np.round(index[:, 0] * 100), res, [i / 20 for i in range(21)])],
        "districts": {k: {"levels": share(dist == i, 0), "levels_no_power": share(dist == i, 1),
                          "worse_no_power": int(res[(dist == i) & (lv[:, 1] < lv[:, 0])].sum())} for i, k in enumerate(names, 1)},
        "sources": ["КП «Київпастранс», розклад GTFS (CC BY 4.0), через Mobility Database", "Портал даних Києва", "ГІС Києва",
                    "© учасники OpenStreetMap (ODbL)"],
    }
    (ACCESS / "transit.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Клітинок {len(kb)}, разом {sum(kb) / 1024:.1f} МБ, середня {np.mean(kb):.1f} КБ, найбільша {max(kb):.0f} КБ")
    pc = lambda k: " ".join(f"{v / res.sum():.1%}" for v in out["residents"][k])  # noqa: E731
    print("Мешканці за рівнями 0–6:", pc("levels"), "| без електротранспорту:", pc("levels_no_power"),
          f"| гірше стане {out['residents']['worse_no_power']:,}; {time.time() - t0:.0f} с")


if __name__ == "__main__":
    main(sys.argv[1:])
