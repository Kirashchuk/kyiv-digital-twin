"""Векторні тайли (Mapbox Vector Tile) усіх будівель Києва для 3D-шару.

1. Вивантажує всі будівлі з ГІС Києва (KYIV_API/Адреси_полі/0) сторінками по 2 000
   у backend/data/buildings_raw.jsonl (повторний запуск бере файл, якщо він свіжий).
2. Висота кожної будівлі: ГІС → OpenStreetMap → оцінка за сусідами й GBA; модель «поверхи → метри»,
   відкалібрована за виміряними висотами OSM (tools/heights.py).
3. Будує тайли MVT z12–z15 і пакує їх в один архів frontend/public/tiles/buildings.pmtiles
   (gzip усередині, браузер читає потрібні тайли запитами діапазонів):
   * кожна будівля потрапляє цілою в тайл свого центроїда (без розрізів на межах);
   * z12–13: спрощена геометрія, лише objectid, поверховість і джерело висоти;
   * z14–15: повна геометрія, поверховість і адреса; на z14 — LoD2: частини будівель OSM (tools/parts.py);
   * порожні тайли не зберігаються (архів сам повідомляє, що тайла немає).
4. Пише tiles/buildings/meta.json: дата знімка, кількість будівель, розміри тайлів, джерела висот
   і точність оцінки.

Запуск: .venv/Scripts/python -m tools.build_buildings [--refresh] [--no-gba]
Потрібно: pip install -r requirements-tools.txt
"""
from __future__ import annotations

import asyncio
import gzip
import json
import math
import re
import shutil
import sys
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

import httpx
import mapbox_vector_tile
import numpy as np
import shapely
from shapely.geometry import shape

from app.config import BASE_DIR, settings
from tools.coverage import shelter_distances
from tools.build_appearance import ROOF_SHAPES
from tools.heights import model_height, resolve_heights
from tools.parts import assign_parts, load_parts

URL = f"{settings.arcgis_base}/Адреси_полі/FeatureServer/0/query"
FIELDS = ["objectid", "floors", "street_type_text", "street_name", "num_addr", "district"]
PAGE = 2000
RAW = BASE_DIR.parent / "data" / "buildings_raw.jsonl"
OUT = BASE_DIR.parent.parent / "frontend" / "public" / "tiles" / "buildings"
PMTILES = OUT.parent / "buildings.pmtiles"
RAW_MAX_AGE_S = 7 * 24 * 3600
# Рівні деталізації для тайла 1024 px:
#   extent   — сітка координат тайла (2048 на z11 ≈ 2 одиниці на піксель: дельти вміщаються в 1 байт);
#   simplify — допуск спрощення в одиницях сітки; min_area_m2 — слід, менший за піксель, не показуємо;
#   attrs    — чи писати адресу (для підказки при наведенні).
#
# Тайли показуються по 1024 px (TILE_SIZE): на тому самому масштабі карти їх у 4 рази менше, ніж
# 512-піксельних, а кожен тайл — це окремі виклики малювання. Тому рівні зсунуті на один нагору
# порівняно з 0.2: z13 тепер несе повну деталізацію, яку раніше ніс z14.
TILE_SIZE = 1024
LOD = {
    11: dict(extent=2048, simplify=2.0, min_area_m2=100.0, attrs=False),
    12: dict(extent=4096, simplify=2.0, min_area_m2=40.0, attrs=False),
    13: dict(extent=4096, simplify=0.0, min_area_m2=0.0, attrs=True),
    14: dict(extent=8192, simplify=0.0, min_area_m2=0.0, attrs=True),
}


# ------------------------------------------------------------------ вивантаження
async def _page(client: httpx.AsyncClient, sem: asyncio.Semaphore, offset: int) -> list[dict]:
    q = {
        "where": "1=1", "outFields": ",".join(FIELDS), "orderByFields": "objectid", "outSR": 4326,
        "geometryPrecision": 7, "f": "geojson", "resultOffset": offset, "resultRecordCount": PAGE,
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


async def download() -> int:
    async with httpx.AsyncClient(timeout=90) as client:
        r = await client.get(URL, params={"where": "1=1", "returnCountOnly": "true", "f": "json"})
        total = r.json()["count"]
        print(f"У ГІС Києва {total} будівель, вивантажую сторінками по {PAGE}…")
        sem = asyncio.Semaphore(6)
        t = time.time()
        pages = await asyncio.gather(*[_page(client, sem, off) for off in range(0, total, PAGE)])
    RAW.parent.mkdir(parents=True, exist_ok=True)
    n = 0
    seen: set[int] = set()
    with RAW.open("w", encoding="utf-8") as fh:
        for page in pages:
            for f in page:
                oid = (f.get("properties") or {}).get("objectid")
                if not f.get("geometry") or oid in seen:
                    continue
                seen.add(oid)
                fh.write(json.dumps(f, ensure_ascii=False) + "\n")
                n += 1
    print(f"Вивантажено {n} будівель за {time.time() - t:.0f} с → {RAW}")
    return n


# LoD2 — частини будівель OSM замість однієї призми (tools/parts.py), лише на найдетальнішому рівні
PARTS_ZOOM = 14
# Властивості частини в тайлі: mh — низ, м; rs — форма даху (код ROOF_SHAPES + 1); rh — висота даху, м;
# wc, rc — кольори стін і даху (0xRRGGBB + 1); part = 1. Верх частини (до верху даху) — у h, як виміряна висота.
PART_KEYS = ("mh", "rs", "rh", "wc", "rc", "part")


# ------------------------------------------------------------------ тайли
def _floors(v) -> int:
    try:
        return max(0, int(float(str(v).replace(",", "."))))
    except (TypeError, ValueError):
        return 0


def _mercator(lon: np.ndarray, lat: np.ndarray, n: int) -> tuple[np.ndarray, np.ndarray]:
    x = (lon + 180.0) / 360.0 * n
    y = (1.0 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2.0 * n
    return x, y


def _tile_range(z: int) -> tuple[range, range]:
    minx, miny, maxx, maxy = settings.kyiv_bbox
    n = 2**z
    x0, y1 = _mercator(np.array([minx]), np.array([miny]), n)
    x1, y0 = _mercator(np.array([maxx]), np.array([maxy]), n)
    return range(int(x0[0]), int(x1[0]) + 1), range(int(y0[0]), int(y1[0]) + 1)


def drop_typed_numbers(geoms: np.ndarray, props: list[dict]) -> list[int]:
    """Номер будинку, вписаний у поле поверховості: «вул. Карпатська 65-А» — садиба на 154 м² із «65 поверхами».

    Помилкою вважаємо від 30 поверхів на сліді до 450 м² (таких веж у Києві немає) і від 15 — на сліді до 200 м², якщо
    число збігається з номером будинку. Секції справжніх багатоповерхівок теж бувають вузькі, але мають власну адресу
    рідко, а число в них з номером не збігається. Поверховість стає невідомою, далі її оцінює tools/heights.py.
    """
    area = shapely.area(geoms) * 71_100 * 111_200                    # м² на широті Києва
    fixed = []
    for p, a in zip(props, area):
        number = re.search(r"(\d+)[^\d/]*(?:/.*)?$", p["addr"])
        same = number is not None and int(number.group(1)) == p["floors"]
        if (p["floors"] >= 30 and a < 450) or (p["floors"] >= 15 and a < 200 and same):
            p["floors"] = 0
            fixed.append(p["objectid"])
    return fixed


def load_raw():
    geoms, props = [], []
    with RAW.open(encoding="utf-8") as fh:
        for line in fh:
            f = json.loads(line)
            try:
                g = shape(f["geometry"])
            except Exception:  # noqa: BLE001
                continue
            if g.is_empty:
                continue
            p = f["properties"]
            addr = " ".join(str(p[k]).strip() for k in ("street_type_text", "street_name", "num_addr") if p.get(k))
            geoms.append(g)
            props.append({"objectid": int(p["objectid"]), "floors": _floors(p.get("floors")), "addr": addr,
                          "district": (p.get("district") or "").strip()})
    out = np.array(geoms, dtype=object)
    drop_typed_numbers(out, props)
    return out, props


def build_tiles(geoms: np.ndarray, props: list[dict], zooms: list[int]) -> tuple[dict, dict]:
    """Повертає (тайли {(z, x, y): MVT}, статистика). Порожні тайли не зберігаються."""
    tiles: dict[tuple[int, int, int], bytes] = {}
    cent = shapely.centroid(geoms)
    lon, lat = shapely.get_x(cent), shapely.get_y(cent)
    # площа сліду в м² (локальна рівнопроміжна апроксимація біля широти Києва)
    k = math.cos(math.radians(50.45)) * (math.pi * 6371008.8 / 180) ** 2
    area_m2 = shapely.area(geoms) * k
    stats: dict = {}
    for z in zooms:
        lod = LOD[z]
        extent = lod["extent"]
        t = time.time()
        n = 2**z
        tx, ty = _mercator(lon, lat, n)
        keep = area_m2 >= lod["min_area_m2"]
        groups: dict[tuple[int, int], list[int]] = defaultdict(list)
        for i in np.nonzero(keep)[0]:
            groups[(int(tx[i]), int(ty[i]))].append(int(i))
        xr, yr = _tile_range(z)
        sizes = []
        written = 0
        for x in xr:
            for y in yr:
                idx = groups.pop((x, y), [])
                if not idx:
                    continue

                def to_tile(coords: np.ndarray, x=x, y=y) -> np.ndarray:
                    mx, my = _mercator(coords[:, 0], coords[:, 1], n)
                    return np.column_stack(((mx - x) * extent, (my - y) * extent))

                gs = shapely.transform(geoms[idx], to_tile)
                if lod["simplify"]:
                    gs = shapely.simplify(gs, lod["simplify"], preserve_topology=True)
                gs = shapely.set_precision(gs, 1.0)
                feats = []
                for g, i in zip(gs, idx):
                    if g is None or g.is_empty or g.geom_type not in ("Polygon", "MultiPolygon"):
                        continue
                    p = props[i]
                    fp = {"objectid": p["objectid"], "floors": p["floors"]}
                    if p.get("h") is not None:  # виміряна висота з OSM (інакше — модель з meta.json)
                        fp["h"] = p["h"]
                    if p.get("src", "gis") != "gis":  # osm | est — звідки взято висоту
                        fp["src"] = p["src"]
                    if p.get("sd") is not None:  # відстань до найближчого укриття, м
                        fp["sd"] = p["sd"]
                    if lod["attrs"] and p["addr"]:
                        fp["addr"] = p["addr"]
                    for key in PART_KEYS:  # частина будівлі OSM (LoD2, лише z14): низ, форма й висота даху, кольори
                        if p.get(key):
                            fp[key] = p[key]
                    feats.append({"geometry": g, "properties": fp})
                data = mapbox_vector_tile.encode(
                    [{"name": "buildings", "features": feats}],
                    default_options={"extents": extent, "y_coord_down": True},
                ) if feats else b""
                if not data:
                    continue
                tiles[(z, x, y)] = data
                sizes.append(len(data))
                written += len(feats)
        if groups:
            print(f"  z{z}: {sum(len(v) for v in groups.values())} будівель поза межами Києва пропущено")
        stats[z] = {
            "tiles": len(xr) * len(yr), "non_empty": len(sizes), "features": written,
            "total_kb": round(sum(sizes) / 1024), "max_tile_kb": round(max(sizes) / 1024) if sizes else 0,
            "mean_tile_kb": round(sum(sizes) / len(sizes) / 1024, 1) if sizes else 0,
        }
        print(f"  z{z}: {stats[z]} — {time.time() - t:.0f} с")
    return tiles, stats


def write_pmtiles(tiles: dict[tuple[int, int, int], bytes], path: Path) -> int:
    """Один архів PMTiles v3 із gzip усередині: GitHub Pages не стискає .pbf, а браузер читає
    потрібні тайли HTTP-запитами діапазонів (Range)."""
    from pmtiles.tile import Compression, TileType, zxy_to_tileid
    from pmtiles.writer import Writer

    minx, miny, maxx, maxy = settings.kyiv_bbox
    tmp = path.with_suffix(".tmp")
    with tmp.open("wb") as fh:
        w = Writer(fh)
        for tid, data in sorted((zxy_to_tileid(z, x, y), d) for (z, x, y), d in tiles.items()):
            w.write_tile(tid, gzip.compress(data, compresslevel=9, mtime=0))
        e7 = lambda v: int(round(v * 1e7))  # noqa: E731
        w.finalize({
            "tile_type": TileType.MVT, "tile_compression": Compression.GZIP,
            "min_lon_e7": e7(minx), "min_lat_e7": e7(miny), "max_lon_e7": e7(maxx), "max_lat_e7": e7(maxy),
            "center_zoom": 11, "center_lon_e7": e7(30.5234), "center_lat_e7": e7(50.4501),
        }, {
            "name": "Будівлі Києва", "attribution": "ГІС Києва; висоти частково © учасники OpenStreetMap (ODbL)",
            "vector_layers": [{"id": "buildings", "fields": {"objectid": "Number", "floors": "Number", "h": "Number",
                                                             "src": "String", "sd": "Number", "addr": "String",
                                                             "mh": "Number", "rs": "Number", "rh": "Number",
                                                             "wc": "Number", "rc": "Number", "part": "Number"}}],
        })
    tmp.replace(path)
    return path.stat().st_size


def main() -> None:
    refresh = "--refresh" in sys.argv
    zooms = sorted(LOD)
    if refresh or not RAW.exists() or time.time() - RAW.stat().st_mtime > RAW_MAX_AGE_S:
        asyncio.run(download())
    if "--raw-only" in sys.argv:  # лише вивантаження ГІС — для build_satellite і build_access без перебудови тайлів
        return
    snapshot_at = datetime.fromtimestamp(RAW.stat().st_mtime, timezone.utc).isoformat(timespec="seconds")
    t = time.time()
    geoms, props = load_raw()
    print(f"Завантажено {len(props)} будівель з {RAW.name} за {time.time() - t:.0f} с")
    floors, explicit_h, src, hrep = resolve_heights(geoms, np.array([p["floors"] for p in props]), refresh_osm=refresh,
                                                    use_gba="--no-gba" not in sys.argv)
    for p, f, h, s in zip(props, floors, explicit_h, src):
        p["floors"], p["src"] = int(f), s
        p["h"] = float(h) if np.isfinite(h) else None  # виміряна висота OSM; інакше браузер рахує за моделлю
    try:
        sd, crep = shelter_distances(geoms, [p["district"] for p in props])
        for p, d in zip(props, sd):
            p["sd"] = int(d)
    except Exception as exc:  # noqa: BLE001 — без укриттів тайли все одно корисні
        print(f"Покриття укриттями не пораховано: {exc}", file=sys.stderr)
        crep = None
    # LoD2: частини будівель OSM (tools/parts.py) — на тайлах z14 замість цілої будівлі або над нею
    preport = None
    geoms_d, props_d = geoms, props
    try:
        m = hrep["model"]
        tops = np.where(np.isfinite(explicit_h), explicit_h, model_height(floors, m["a"], m["b"]))
        parts, psrc = load_parts(refresh)
        replaced, pfeat, preport = assign_parts(geoms, tops, parts)
        preport["source"] = psrc
        keep = np.array([i not in replaced for i in range(len(props))])
        extra_g, extra_p = [], []
        for g, gi, top, low, rh, rec in pfeat:
            par = props[gi]
            lv = rec["levels"]
            extra_g.append(g)
            extra_p.append({**par, "floors": int(lv) if lv == lv and lv >= 1 else par["floors"], "h": round(top, 1),
                            "mh": round(low, 1), "rs": ROOF_SHAPES.index(rec["roof_shape"]) + 1 if rec["roof_shape"] else 0,
                            "rh": round(rh, 1) if rh == rh else 0, "wc": rec["wall"], "rc": rec["roof"], "part": 1})
        geoms_d = np.concatenate([geoms[keep], np.array(extra_g, dtype=object)])
        props_d = [p for p, k in zip(props, keep) if k] + extra_p
        print(f"Частини будівель ({psrc}): {preport['parts_used']} частин; замінено будівель — "
              f"{preport['buildings_replaced_by_parts']}, з частинами над будівлею — {preport['buildings_with_protruding_parts']}")
    except Exception as exc:  # noqa: BLE001 — без частин лишається LoD1
        print(f"Частини будівель OSM не додано: {str(exc)[:200]}", file=sys.stderr)
    print(f"Будую тайли z{zooms}…")
    tiles, stats = build_tiles(geoms, props, [z for z in zooms if z < PARTS_ZOOM])
    t14, s14 = build_tiles(geoms_d, props_d, [z for z in zooms if z >= PARTS_ZOOM])
    tiles.update(t14)
    stats.update(s14)
    OUT.mkdir(parents=True, exist_ok=True)
    for old_dir in [d for d in OUT.iterdir() if d.is_dir() and d.name.isdigit()]:  # тайли-файли версії 0.2
        shutil.rmtree(old_dir)
    size = write_pmtiles(tiles, PMTILES)
    print(f"PMTiles: {len(tiles)} тайлів, {size / 2**20:.1f} МБ → {PMTILES}")
    meta_path = OUT / "meta.json"
    meta = {
        "layer": "buildings", "snapshot_at": snapshot_at, "count": len(props),
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "archive": PMTILES.name, "archive_mb": round(size / 2**20, 1), "tiles": len(tiles),
        "minzoom": min(LOD), "maxzoom": max(LOD), "bounds": list(settings.kyiv_bbox), "tile_size": TILE_SIZE,
        "source": "ГІС Києва, KYIV_API/Адреси_полі/FeatureServer/0", "lod": {str(z): v for z, v in LOD.items()},
        "zooms": {str(z): v for z, v in stats.items()},
        "heights": hrep,
        "parts": preport,
        "coverage": crep,
    }
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Готово → {OUT}")


if __name__ == "__main__":
    main()
