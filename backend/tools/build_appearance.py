"""Вигляд кожної будівлі для реалістичного 3D: тип, матеріал, розмір, історичний центр, кольори з OSM.

Тайли будівель (tools/build_buildings.py) несуть лише висоту й адресу. Для реалістичного вигляду
потрібно знати, ЩО це за будівля: багатоквартирний будинок, приватний будинок, офіс, завод, гараж,
храм… Ці атрибути є в ГІС Києва (KYIV_API/Адреси_полі/0):

* `functobj` — функціональне призначення за ДК БС 018-2000 (заповнено в ~66 тис. будівель);
* `buildchar` — характеристика з топокарти: К* — кам'яна (цегла, бетон), М* — мішана,
  Н/Ж/Д — дерев'яна (невогнестійка), С-М / С-Б — металева / бетонна споруда;
* `buildmater` — код матеріалу (1, 4 — кам'яні; 3 — мішані; 5 — дерев'яні; 8 — споруди);
* `Shape__Area` — площа сліду, м²; центр будівлі — для ознаки «історичний центр».

Результат — `frontend/public/tiles/buildings/appearance.bin`: один байт на objectid (індекс = objectid),
молодші 5 біт — клас вигляду (CLASSES), старші 3 — розмір сліду (AREA_BUCKETS). 211 тис. будівель → 207 КБ,
тож файл не залежить від тайлів і не потребує їх перебудови. Колір, вікна й дах будівлі браузер виводить
з класу, розміру й поверховості (frontend/src/appearance.ts).

Рельєф під кожною будівлею — `ground.bin`: два байти на objectid. Висоти землі беруться з відкритої
цифрової моделі рельєфу Mapzen Terrarium (AWS Open Data; SRTM та інші радарні й лідарні зйомки), тієї самої,
що й шар «Рельєф» карти, з білінійною інтерполяцією в центрі будівлі та у вершинах її контуру:
* байт 0 — найнижча точка землі під контуром: 80 м + код × 0,5 м (основа стін, щоб на схилі будинок не «висів»);
* байт 1 — на скільки центр будівлі вищий за цю точку: код × 0,25 м (додається до висоти стін, щоб дах
  лишався на своїй висоті над землею в центрі).

З OpenStreetMap (tools/osm.py: Overpass, а якщо він недоступний — знімок OSM з Overture Maps) додаються справжні
кольори фасаду й даху (`building:colour`, `roof:colour`), матеріал (`building:material`, `roof:material`) і форма даху
(`roof:shape`): точка OSM-будівлі всередині контуру ГІС (або до 10 м від нього), пишеться в `appearance.json` → `osm`.

**Типові форми дахів** (`roof_defaults`) для будівель без тегу: частки форм серед будівель того самого класу й смуги
поверховості, де форму даху в OSM вказано (наприклад, садибні будинки — двоскатні, вальмові, напіввальмові;
багатоквартирні 6–8 поверхів — переважно вальмові, від 9 поверхів — пласкі). Браузер вибирає форму для кожної будівлі детерміновано за objectid
у тих самих пропорціях (frontend/src/roofs.ts).

Запуск: .venv/bin/python -m tools.build_appearance [--no-osm] [--no-ground] [--refresh-osm]
Дані OSM: © учасники OpenStreetMap, ліцензія ODbL.
"""
from __future__ import annotations

import asyncio
import json
import math
import re
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import io

import httpx
import numpy as np

from app.config import BASE_DIR, settings

URL = f"{settings.arcgis_base}/Адреси_полі/FeatureServer/0/query"
FIELDS = ["objectid", "functobj", "buildchar", "buildmater", "floors", "Shape__Area"]
PAGE = 2000
OUT = BASE_DIR.parent.parent / "frontend" / "public" / "tiles" / "buildings"

# Порядок = код класу в appearance.bin (0…31). Синхронно з frontend/src/appearance.ts.
CLASSES = [
    "unknown", "house", "apartment", "historic", "office", "retail", "industrial", "garage",
    "utility", "school", "medical", "public", "religious", "transport", "wooden", "metal",
]
CLS = {name: i for i, name in enumerate(CLASSES)}
FUNCT = {
    "110101": "house",
    "110102": "apartment", "110103": "apartment", "110104": "apartment",
    "110201": "office", "110202": "office", "110210": "office", "110602": "office",
    "110203": "retail", "110205": "retail", "110208": "retail", "110215": "retail",
    "110207": "medical",
    "110211": "school", "110212": "school", "110213": "school",
    "110216": "public",
    "110302": "industrial", "110303": "industrial", "110401": "industrial", "110402": "industrial",
    "110501": "utility", "110502": "utility", "110504": "utility", "110306": "utility", "110307": "utility",
    "110309": "utility",
    "110305": "religious",
    "110601": "transport", "110604": "transport", "110605": "transport",
    "110603": "garage",
}
# Межі розмірів сліду, м²: код 0 — до 50 м² (кіоски, сараї), …, 7 — від 10 000 м².
AREA_BUCKETS = [50, 120, 250, 600, 1500, 4000, 10000]
# Історична забудова (Верхнє місто, Хрещатик, Липки, Поділ, Печерськ, район університету):
# кола (довгота, широта, радіус у м). Наближення — для вибору палітри фасадів, не для аналітики.
HISTORIC = [
    (30.5150, 50.4500, 1600), (30.5160, 50.4640, 900), (30.5420, 50.4380, 1200), (30.5060, 50.4410, 900),
]
# Назви кольорів OSM → RGB (найуживаніші в Києві; решта — #rrggbb або пропуск).
CSS = {
    "white": "f2f0ea", "whitesmoke": "f0efeb", "ivory": "f4f0dc", "beige": "dccbaa", "cream": "efe3c4",
    "wheat": "e6d3a8", "yellow": "e8cf6a", "lightyellow": "f1e7b4", "khaki": "d6c98d", "orange": "d9904a",
    "brown": "8a5a3b", "maroon": "7a3b2e", "red": "b5523f", "darkred": "8a3226", "pink": "e3b7b0",
    "salmon": "d99a84", "tan": "c9a77f", "sandybrown": "d8a36c", "peru": "b9824e", "gray": "8f9296",
    "grey": "8f9296", "lightgray": "c8c9cb", "lightgrey": "c8c9cb", "darkgray": "6b6e72",
    "darkgrey": "6b6e72", "silver": "b9bcc0", "black": "2e3033", "blue": "4f6f99", "lightblue": "a9c3d6",
    "skyblue": "8fb8d8", "darkblue": "34496b", "navy": "2c3d5e", "green": "5e8a5a", "lightgreen": "a8c79a",
    "darkgreen": "3d5e3a", "olive": "7d7a45", "teal": "3f7f7c", "turquoise": "5fb3ad", "gold": "c9a43a",
    "golden": "c9a43a", "purple": "6e4e7e", "violet": "8a6aa0", "terracotta": "b0613f",
}
MATERIAL = {  # building:material → колір фасаду, якщо колір не вказано
    "brick": "a8604a", "plaster": "e4d8bf", "concrete": "b4b3ad", "panels": "d8d6cf", "glass": "6f8796",
    "metal": "a4a8ad", "wood": "8d6a48", "stone": "cbbfa8", "sandstone": "d4bf95", "timber_framing": "e8dcc4",
    "mirror": "7d93a3", "cement_block": "bdbab2", "masonry": "b88c70", "tiles": "d6cfc2",
}
ROOF_MATERIAL = {"metal": "8a9096", "roof_tiles": "a24d36", "tar_paper": "4a4c50", "concrete": "9a9a96",
                 "slate": "55595f", "copper": "5c9a86", "gravel": "8c8a84", "glass": "7a95a8", "grass": "6f8f52"}
DEM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
DEM_Z = 13                      # ≈12 м на піксель у Києві; вихідні дані ~30 м, тож z14 не додає точності
GROUND_OFFSET_M, GROUND_STEP_M, EXTRA_STEP_M = 80.0, 0.5, 0.25
# Синхронно з frontend/src/roofs.ts (код форми = індекс)
ROOF_SHAPES = ["flat", "gabled", "hipped", "pyramidal", "dome", "onion", "skillion", "mansard", "round",
               "half_hipped", "gambrel", "saltbox"]
ROOF_MIN_SAMPLE = 25         # менше будівель з відомою формою в групі — беремо частки всього класу
ROOF_MIN_SHARE = 0.08        # рідкісні форми в групі не призначаємо


# ------------------------------------------------------------------ ГІС Києва
async def _page(client: httpx.AsyncClient, sem: asyncio.Semaphore, offset: int) -> list[dict]:
    q = {
        "where": "1=1", "outFields": ",".join(FIELDS), "orderByFields": "objectid", "returnGeometry": "true",
        "maxAllowableOffset": 0.00002, "geometryPrecision": 6,  # контур спрощено до ~1,5 м — лише для рельєфу
        "returnCentroid": "true", "outSR": 4326, "f": "json", "resultOffset": offset, "resultRecordCount": PAGE,
    }
    async with sem:
        for attempt in range(4):
            try:
                r = await client.get(URL, params=q)
                r.raise_for_status()
                payload = r.json()
                if "error" in payload:
                    raise RuntimeError(payload["error"])
                return payload.get("features", [])
            except Exception as exc:  # noqa: BLE001
                if attempt == 3:
                    raise
                print(f"  сторінка {offset}: {exc} — повтор", file=sys.stderr)
                await asyncio.sleep(2 * (attempt + 1))
    return []


async def download() -> list[dict]:
    async with httpx.AsyncClient(timeout=90) as client:
        r = await client.get(URL, params={"where": "1=1", "returnCountOnly": "true", "f": "json"})
        total = r.json()["count"]
        print(f"У ГІС Києва {total} будівель, вивантажую атрибути сторінками по {PAGE}…")
        sem = asyncio.Semaphore(6)
        t = time.time()
        pages = await asyncio.gather(*[_page(client, sem, off) for off in range(0, total, PAGE)])
    rows = {}
    for page in pages:
        for f in page:
            a = f["attributes"]
            c = f.get("centroid") or {}
            a["lon"], a["lat"] = c.get("x"), c.get("y")
            rings = (f.get("geometry") or {}).get("rings") or []
            a["ring"] = rings[0] if rings else []
            rows[int(a["objectid"])] = a
    print(f"Отримано {len(rows)} будівель за {time.time() - t:.0f} с")
    return list(rows.values())


def _floors(v) -> int:
    m = re.findall(r"\d+", str(v or ""))
    return max((int(x) for x in m), default=0)


def _historic(lon: float | None, lat: float | None) -> bool:
    if lon is None or lat is None:
        return False
    kx = math.cos(math.radians(50.45)) * 111320.0
    return any(math.hypot((lon - x) * kx, (lat - y) * 110540.0) <= r for x, y, r in HISTORIC)


def classify(a: dict) -> str:
    """Клас вигляду будівлі: призначення з ГІС → матеріал → розмір і розташування."""
    cls = FUNCT.get(str(a.get("functobj") or ""), "unknown")
    char = str(a.get("buildchar") or "").strip().upper()
    mat = a.get("buildmater")
    area = float(a.get("Shape__Area") or 0)
    floors = _floors(a.get("floors"))
    if char.startswith("С-М"):
        return "metal"
    if cls == "unknown":
        if mat == 5 or char in ("Н", "Ж", "Д"):
            cls = "house" if char == "Ж" and area >= 40 else "wooden"
        elif char in ("М", "МН") and area < 250:
            cls = "house"
    # Історичний центр: багатоквартирні, громадські й невідомі будівлі до 7 поверхів (за ГІС)
    if cls in ("apartment", "unknown", "office", "public", "retail") and area >= 150 and floors <= 7 \
            and _historic(a.get("lon"), a.get("lat")):
        return "historic"
    return cls


def area_bucket(area: float) -> int:
    return int(np.searchsorted(AREA_BUCKETS, area, side="right"))


# ------------------------------------------------------------------ рельєф (Terrarium)
def _tile_xy(lon: np.ndarray, lat: np.ndarray, z: int) -> tuple[np.ndarray, np.ndarray]:
    """Глобальні пікселі (256 на тайл) у проєкції Web Mercator."""
    n = 2**z * 256
    x = (lon + 180.0) / 360.0 * n
    la = np.radians(lat)
    y = (1.0 - np.log(np.tan(la) + 1.0 / np.cos(la)) / math.pi) / 2.0 * n
    return x, y


def load_dem() -> tuple[np.ndarray, int, int]:
    """Мозаїка висот (м) на межі Києва з тайлів Terrarium: (масив, x0, y0 у глобальних пікселях)."""
    from PIL import Image

    w, s, e, n = settings.kyiv_bbox
    x0, y1 = _tile_xy(np.array([w]), np.array([s]), DEM_Z)
    x1, y0 = _tile_xy(np.array([e]), np.array([n]), DEM_Z)
    tx0, tx1, ty0, ty1 = int(x0[0] // 256), int(x1[0] // 256), int(y0[0] // 256), int(y1[0] // 256)
    dem = np.zeros(((ty1 - ty0 + 1) * 256, (tx1 - tx0 + 1) * 256), dtype=np.float32)
    t = time.time()
    with httpx.Client(timeout=60) as client:
        for ty in range(ty0, ty1 + 1):
            for tx in range(tx0, tx1 + 1):
                for attempt in range(3):
                    try:
                        r = client.get(DEM_URL.format(z=DEM_Z, x=tx, y=ty))
                        r.raise_for_status()
                        break
                    except Exception:  # noqa: BLE001
                        if attempt == 2:
                            raise
                        time.sleep(2)
                rgb = np.asarray(Image.open(io.BytesIO(r.content)).convert("RGB"), dtype=np.float32)
                h = rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768
                dem[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = h
    print(f"Рельєф: {(tx1 - tx0 + 1) * (ty1 - ty0 + 1)} тайлів Terrarium z{DEM_Z} за {time.time() - t:.0f} с, "
          f"висоти {dem.min():.0f}…{dem.max():.0f} м")
    return dem, tx0 * 256, ty0 * 256


def sample_dem(dem: np.ndarray, x0: int, y0: int, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    """Білінійна інтерполяція висоти в точках (як у шарі рельєфу MapLibre)."""
    x, y = _tile_xy(lon, lat, DEM_Z)
    x = np.clip(x - x0 - 0.5, 0, dem.shape[1] - 1.001)
    y = np.clip(y - y0 - 0.5, 0, dem.shape[0] - 1.001)
    ix, iy = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy = x - ix, y - iy
    a, b = dem[iy, ix], dem[iy, ix + 1]
    c, d = dem[iy + 1, ix], dem[iy + 1, ix + 1]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def ground_codes(rows: list[dict], max_id: int) -> tuple[np.ndarray, dict]:
    """[основа, підйом центру] на objectid (див. опис модуля) і зведення для паспорта."""
    dem, x0, y0 = load_dem()
    codes = np.zeros((max_id + 1, 2), dtype=np.uint8)
    bases, extras = [], []
    for r in rows:
        if r.get("lon") is None:
            continue
        ring = r.get("ring") or []
        step = max(1, len(ring) // 24)
        pts = [(r["lon"], r["lat"])] + [tuple(p[:2]) for p in ring[::step]]
        lon = np.array([p[0] for p in pts]); lat = np.array([p[1] for p in pts])
        h = sample_dem(dem, x0, y0, lon, lat)
        base, extra = float(h.min()), float(h[0] - h.min())
        oid = int(r["objectid"])
        codes[oid, 0] = int(np.clip(round((base - GROUND_OFFSET_M) / GROUND_STEP_M), 0, 255))
        codes[oid, 1] = int(np.clip(round(extra / EXTRA_STEP_M), 0, 255))
        bases.append(base); extras.append(extra)
    b, e = np.array(bases), np.array(extras)
    rep = {
        "source": f"Mapzen Terrarium (AWS Open Data: SRTM, інші радарні й лідарні зйомки), z{DEM_Z}, білінійно",
        "offset_m": GROUND_OFFSET_M, "step_m": GROUND_STEP_M, "extra_step_m": EXTRA_STEP_M,
        "base_min_m": round(float(b.min()), 1), "base_max_m": round(float(b.max()), 1),
        "slope_extra_p95_m": round(float(np.percentile(e, 95)), 1),
        "clipped": int(((b - GROUND_OFFSET_M) / GROUND_STEP_M > 255).sum() + (b < GROUND_OFFSET_M).sum()),
    }
    print(f"Рельєф під будівлями: {rep['base_min_m']}…{rep['base_max_m']} м, підйом на схилі (95-й процентиль) "
          f"{rep['slope_extra_p95_m']} м, поза діапазоном коду: {rep['clipped']}")
    return codes, rep


# ------------------------------------------------------------------ OpenStreetMap (необов'язково)
def _colour(v: str | None) -> str | None:
    if not v:
        return None
    v = v.strip().lower().split(";")[0].replace(" ", "")
    if re.fullmatch(r"#?[0-9a-f]{6}", v):
        return v.lstrip("#")
    if re.fullmatch(r"#?[0-9a-f]{3}", v):
        return "".join(ch * 2 for ch in v.lstrip("#"))
    return CSS.get(v)


def _polygons(rows: list[dict]):
    import shapely

    polys = []
    for r in rows:
        ring = r.get("ring") or []
        try:
            g = shapely.Polygon([p[:2] for p in ring]) if len(ring) >= 4 else None
            if g is not None and not g.is_valid:
                g = g.buffer(0)
        except Exception:  # noqa: BLE001
            g = None
        if g is None or g.is_empty:
            g = shapely.Point(r["lon"], r["lat"]).buffer(0.00003) if r.get("lon") is not None else shapely.Point(0, 0)
        polys.append(g)
    return np.array(polys, dtype=object)


def osm_overrides(rows: list[dict], osm: dict) -> tuple[dict[str, str], dict[int, tuple[str, float]]]:
    """({objectid: "фасад,дах,форма_даху"}, {індекс рядка: (форма даху, поверхи OSM)}) — з OSM для будівель ГІС."""
    from tools.osm import match_to_buildings

    oi, gi = match_to_buildings(_polygons(rows), osm)
    out: dict[str, str] = {}
    shapes: dict[int, tuple[str, float]] = {}
    for o, g in zip(oi, gi):
        wall = _colour(osm["building_colour"][o]) or MATERIAL.get(osm["building_material"][o])
        roof = _colour(osm["roof_colour"][o]) or ROOF_MATERIAL.get(osm["roof_material"][o])
        shape_ = osm["roof_shape"][o]
        shape_ = shape_ if shape_ in ROOF_SHAPES else ""
        if not (wall or roof or shape_):
            continue
        key = str(int(rows[g]["objectid"]))
        prev = out.get(key, ",,").split(",")
        out[key] = f"{wall or prev[0]},{roof or prev[1]},{shape_ or prev[2]}"
        if shape_:
            shapes[int(g)] = (shape_, float(osm["levels"][o]))
    return out, shapes


def floors_band(f: float) -> int:
    """Смуга поверховості для типових форм дахів: 1 — 1–2 поверхи, 2 — 3–5, 3 — 6–8, 4 — 9 і більше (0 — невідомо)."""
    return 0 if not f or f != f or f < 1 else 1 if f <= 2 else 2 if f <= 5 else 3 if f <= 8 else 4


def roof_defaults(rows: list[dict], shapes: dict[int, tuple[str, float]]) -> dict:
    """Частки форм дахів за класом вигляду й смугою поверховості серед будівель з тегом roof:shape.

    Поверховість — з ГІС, а якщо там порожньо — з OSM. Звірка 20.12.2026 показала, що саме поверховість розділяє
    форми: багатоквартирні 6–8 поверхів — переважно вальмові дахи, від 9 поверхів — пласкі (98 %)."""
    groups: dict[tuple[str, int], Counter] = {}
    for g, (shape_, osm_levels) in shapes.items():
        r = rows[g]
        cls = classify(r)
        band = floors_band(_floors(r.get("floors")) or osm_levels)
        groups.setdefault((cls, -1), Counter())[shape_] += 1
        if band:
            groups.setdefault((cls, band), Counter())[shape_] += 1

    def shares(cnt: Counter) -> dict[str, float]:
        tot = sum(cnt.values())
        keep = {k: v / tot for k, v in cnt.items() if v / tot >= ROOF_MIN_SHARE}
        s = sum(keep.values())
        return {k: round(v / s, 3) for k, v in sorted(keep.items(), key=lambda kv: -kv[1])}

    out: dict = {}
    for name in CLASSES:
        allc = groups.get((name, -1))
        if not allc or sum(allc.values()) < ROOF_MIN_SAMPLE:
            continue
        entry = {"all": shares(allc), "n": sum(allc.values()), "by_floors": {}}
        for band in (1, 2, 3, 4):
            cnt = groups.get((name, band))
            if cnt and sum(cnt.values()) >= ROOF_MIN_SAMPLE // 2:
                entry["by_floors"][str(band)] = shares(cnt)
        out[name] = entry
    return out


# ------------------------------------------------------------------ запуск
def main() -> None:
    use_osm = "--no-osm" not in sys.argv
    use_ground = "--no-ground" not in sys.argv
    rows = asyncio.run(download())
    max_id = max(int(r["objectid"]) for r in rows)
    codes = np.zeros(max_id + 1, dtype=np.uint8)
    counts: Counter[str] = Counter()
    for r in rows:
        cls = classify(r)
        counts[cls] += 1
        codes[int(r["objectid"])] = CLS[cls] | (area_bucket(float(r.get("Shape__Area") or 0)) << 5)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "appearance.bin").write_bytes(codes.tobytes())
    ground_rep = None
    if use_ground:
        gcodes, ground_rep = ground_codes(rows, max_id)
        (OUT / "ground.bin").write_bytes(gcodes.tobytes())
    overrides: dict[str, str] = {}
    defaults: dict = {}
    osm_source = None
    if use_osm:
        try:
            from tools.osm import load_osm_buildings
            osm = load_osm_buildings("--refresh-osm" in sys.argv)
            osm_source = osm["source"]
            overrides, shapes = osm_overrides(rows, osm)
            defaults = roof_defaults(rows, shapes)
            print(f"OSM ({osm_source}): кольори/форма даху для {len(overrides)} будівель ГІС, форма даху — {len(shapes)}; "
                  f"типові форми для класів: {', '.join(defaults)}")
        except Exception as exc:  # noqa: BLE001 — без OSM вигляд усе одно корисний
            print(f"OSM недоступний: {str(exc)[:160]}", file=sys.stderr)
    meta = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": "ГІС Києва, KYIV_API/Адреси_полі/FeatureServer/0 (functobj, buildchar, buildmater, Shape__Area)"
                  + (f"; кольори фасадів, дахів і форми дахів © учасники OpenStreetMap (ODbL), через {osm_source}"
                     if overrides else ""),
        "count": len(rows), "max_objectid": max_id, "classes": CLASSES, "area_buckets_m2": AREA_BUCKETS,
        "class_counts": {k: counts.get(k, 0) for k in CLASSES},
        "ground": ground_rep,
        "roof_shapes": ROOF_SHAPES,
        "roof_defaults": defaults,
        "osm": overrides,
    }
    (OUT / "appearance.json").write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print("Класи:", ", ".join(f"{k} {counts.get(k, 0)}" for k in CLASSES))
    print(f"Готово → {OUT / 'appearance.bin'} ({codes.nbytes / 1024:.0f} КБ), appearance.json")


if __name__ == "__main__":
    main()
