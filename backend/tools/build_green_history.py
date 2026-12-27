"""Де в Києві стало більше чи менше зелені: стійкі зміни між 2017–2019 і 2024–2026 роками за знімками Sentinel-2.

Навіщо: щомісячний запис показників почався лише в грудні 2026 року, а супутник пам'ятає минуле. Зелень — єдиний показник
профілю, який можна чесно порахувати за попередні роки одним методом і з одного джерела.

1. Для кожного року медіана NDVI безхмарних сцен з 4 липня по 31 серпня (SCENES): той самий відрізок літа, щоб весняна трава одного
   року не порівнювалася з вигорілою іншого.
2. Піксель 10 м «втратив зелень», якщо він був зеленим у КОЖНОМУ з перших трьох років і в ЖОДНОМУ з останніх трьох, а медіана
   NDVI впала щонайменше на DROP. «Отримав зелень» — навпаки. Плями до MIN_PX пікселів відкидаються. Правило навмисно суворе:
   суха чи дощова весна його не зачіпає, але й окремі зрубані дерева воно не помічає.
3. Перевірка методу — те саме правило на роках упереміш (CONTROL): там справжніх змін бути не може, тож усе знайдене є похибкою.
4. Рік зміни — перший рік, відколи піксель лишається в новому стані.

Чого тут навмисно немає: контурів і координат змін далеко від житла. Публікуються суми по районах, зміна довкола кожного житлового
будинку й місця, поряд із якими живе щонайменше NEAR_PEOPLE людей. Причини зміни супутник не називає.

Пише у frontend/public/access/:
  green-history.json — суми, роки, місця, сцени, похибка;
  green-change.kdt   — uint8 на objectid: 0 — нежитлова, інакше 128 + зміна частки зелені в радіусі 300 м, пунктів.

Запуск: .venv/bin/python -m tools.build_green_history      (≈2 хв; раз на рік, після серпня, з новим роком у SCENES)
Джерело: contains modified Copernicus Sentinel data 2017–2026, processed by ESA / Element 84 (sentinel-cogs).
"""
from __future__ import annotations

import gzip
import json
import os
import sys
import time
import warnings
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import httpx
import numpy as np

from app.config import BASE_DIR, settings
from tools import walk
from tools.build_satellite import BAD_SCL, COGS, PX, _grid, box_mean
from tools.build_transit import ACCESS, buildings
from tools.services import UA

OUT, CHANGE = ACCESS / "green-history.json", ACCESS / "green-change.kdt"
CACHE = BASE_DIR.parent / "data" / "ndvi"
# рік: сцени «супутник, місяць і день, номери обробки тайлів 36UUA і 36UUB»; хмарність над містом до 7 %, хмари вилучено маскою SCL
SCENES = {
    2017: "B0720.00 B0730.00 B0809.00 B0816.00 B0819.00", 2018: "B0804.00 A0809.00 B0811.01 B0824.22 A0826.11",
    2019: "A0814.00 B0819.01 A0821.11 A0824.01 B0829.11", 2020: "B0711.10 A0815.00 B0820.00 B0830.11",
    2021: "B0709.01 A0731.00 B0808.10 A0810.00 B0815.10", 2022: "B0721.00 B0731.00 A0818.00 A0825.00 B0830.00",
    2023: "A0704.00 A0724.00 B0805.00", 2024: "B0713.00 A0715.00 A0817.00 B0819.00 B0829.00",
    2025: "A0801.00 A0821.10 C0829.00 A0831.00", 2026: "C0718.00 B0802.00 A0806.21 A0816.20 B0822.00",
}
YEARS = sorted(SCENES)
BEFORE, AFTER = YEARS[:3], YEARS[-3:]
CONTROL = ((2017, 2019, 2021), (2018, 2020, 2022))     # роки упереміш: зміна між ними — похибка методу
GREEN = 0.36                                           # той самий поріг NDVI, що й у build_satellite.green_classes
DROP = 0.2
MIN_PX = 10                                            # 0,1 га
WINDOW = 53                                            # квадрат 530 м: та сама площа, що круг радіусом 300 м
NOTABLE = 3                                            # пунктів: зміна довкола будинку, яку вважаємо помітною
PLACE_HA, NEAR_M, NEAR_PEOPLE, PLACES = 1.0, 500, 1000, 12


# ------------------------------------------------------------------ знімки
def summer(year: int) -> np.ndarray:
    """Медіана NDVI року на сітці 10 м; пікселі без жодного чистого спостереження — 0."""
    path = CACHE / f"{year}_{SCENES[year].replace(' ', '_')}.npy"
    if path.exists():
        return np.load(path)
    import rasterio
    from rasterio.windows import from_bounds

    os.environ.update(AWS_NO_SIGN_REQUEST="YES", GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="3")
    x0, y0, x1, y1, w, h = _grid()
    scenes = SCENES[year].split()

    def read(job):
        s, band = job
        out = np.zeros((h, w), np.uint16)
        for tile, num in (("UA", s[6]), ("UB", s[7])):
            url = f"{COGS}/{tile}/{year}/{int(s[1:3])}/S2{s[0]}_36U{tile}_{year}{s[1:5]}_{num}_L2A/{band}.tif"
            with rasterio.open(url) as src:
                a = src.read(1, window=from_bounds(x0, y0, x1, y1, src.transform), boundless=True, fill_value=0, out_shape=(h, w))
            out = np.where(out == 0, a, out)
        return out

    with ThreadPoolExecutor(16) as ex:
        layers = list(ex.map(read, [(s, b) for s in scenes for b in ("B04", "B08", "SCL")]))
    stack = []
    for red, nir, scl in zip(layers[::3], layers[1::3], layers[2::3]):
        r, n = red.astype(np.float32), nir.astype(np.float32)
        v = (n - r) / np.maximum(n + r, 1)
        v[np.isin(scl, BAD_SCL) | (red == 0)] = np.nan
        stack.append(v)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)      # піксель без спостережень: nan → 0
        out = np.nan_to_num(np.nanmedian(stack, axis=0)).astype(np.float32)
    path.parent.mkdir(parents=True, exist_ok=True)
    np.save(path, out)
    return out


# ------------------------------------------------------------------ зміни
def solid(mask: np.ndarray, least: int = MIN_PX) -> np.ndarray:
    """Лише плями від least пікселів (сусідство за вісьмома напрямами)."""
    from scipy import ndimage
    lab, _ = ndimage.label(mask, np.ones((3, 3)))
    size = np.bincount(lab.ravel())
    size[0] = 0
    return size[lab] >= least


def lasting(ndvi: dict[int, np.ndarray], before, after) -> tuple[np.ndarray, np.ndarray]:
    """Стійко втрачена й стійко отримана зелень між двома групами років."""
    a, b = np.stack([ndvi[y] for y in before]), np.stack([ndvi[y] for y in after])
    diff = np.median(b, 0) - np.median(a, 0)
    lost = (a > GREEN).all(0) & ~(b > GREEN).any(0) & (diff <= -DROP)
    gained = (b > GREEN).all(0) & ~(a > GREEN).any(0) & (diff >= DROP)
    return solid(lost), solid(gained)


def since(ndvi: dict[int, np.ndarray], mask: np.ndarray, green: bool) -> np.ndarray:
    """Перший рік, відколи піксель маски незмінно в новому стані (green — чи новий стан зелений); поза маскою 0."""
    years = sorted(ndvi)
    out = np.where(mask, years[0], 0)
    for prev, y in zip(years, years[1:]):
        out[mask & ((ndvi[prev] > GREEN) != green)] = y
    return out


def places(mask: np.ndarray, year: np.ndarray, kind: str, homes: tuple[np.ndarray, np.ndarray, np.ndarray], district: np.ndarray) -> list[dict]:
    """Найбільші місця змін, поряд із якими живуть люди. homes — рядок, стовпець і мешканці кожного будинку."""
    from scipy import ndimage
    lab, _ = ndimage.label(ndimage.binary_closing(mask, np.ones((5, 5))))
    lab[~mask] = 0
    size = np.bincount(lab.ravel())
    size[0] = 0
    out = []
    for j in np.argsort(-size):
        if size[j] * PX * PX / 1e4 < PLACE_HA:
            break
        r, c = np.nonzero(lab == j)
        k = np.argmin((r - r.mean()) ** 2 + (c - c.mean()) ** 2)       # точка всередині плями, а не центр мас
        near = (np.hypot(homes[0] - r[k], homes[1] - c[k]) * PX <= NEAR_M)
        if (people := int(homes[2][near].sum())) >= NEAR_PEOPLE:
            out.append({"kind": kind, "ha": round(float(size[j]) * PX * PX / 1e4, 1), "year": int(np.median(year[r, c])), "row": int(r[k]), "col": int(c[k]),
                        "district": int(district[r[k], c[k]]), "residents": people})
    return out


def address(near: list[int]) -> str | None:
    """Адреса найближчого будинку, для якого вона є в ГІС Києва: орієнтир для місця зміни. near — від найближчого."""
    try:
        r = httpx.get(f"{settings.arcgis_base}/Адреси_полі/FeatureServer/0/query", timeout=30, headers=UA,
                      params={"where": f"objectid IN ({','.join(map(str, near))})", "outFields": "objectid,street_type_text,street_name,num_addr",
                              "returnGeometry": "false", "f": "json"})
        rows = {f["attributes"]["objectid"]: f["attributes"] for f in r.raise_for_status().json()["features"]}
    except (httpx.HTTPError, KeyError, ValueError) as exc:
        print(f"Адреси: {type(exc).__name__}", file=sys.stderr)
        return None
    for a in (rows[o] for o in near if o in rows):
        if a["street_name"] and a["num_addr"]:
            return " ".join(str(v).strip() for v in (a["street_type_text"], a["street_name"], a["num_addr"]) if v)
    return None


def main() -> None:
    import shapely
    from pyproj import Transformer
    from rasterio.features import rasterize
    from rasterio.transform import from_origin

    from tools.build_access import districts

    t0 = time.time()
    x0, _, _, y1, w, h = _grid()
    ndvi = {y: summer(y) for y in YEARS}
    print(f"Знімки: {sum(len(s.split()) for s in SCENES.values())} сцен за {len(YEARS)} років — {time.time() - t0:.0f} с")

    city, oids, px, py, res, dist, _ = buildings()
    names, ds = list(city["districts"]), districts()
    utm = Transformer.from_crs(4326, 32636, always_xy=True)
    back = Transformer.from_crs(32636, 4326, always_xy=True)
    shapes = [shapely.transform(ds[n]["geom"], lambda c: np.column_stack(utm.transform(c[:, 0], c[:, 1]))) for n in names]
    zone = rasterize([(g, i + 1) for i, g in enumerate(shapes)], out_shape=(h, w), transform=from_origin(x0, y1, PX, PX), fill=0, dtype="uint8")

    lost, gained = lasting(ndvi, BEFORE, AFTER)
    noise = max(float((m & (zone > 0)).sum()) * PX * PX / 1e4 for m in lasting(ndvi, *CONTROL))
    ha = lambda m: [round(float(m[zone > 0].sum()) * PX * PX / 1e4, 1), *(round(float(m[zone == i].sum()) * PX * PX / 1e4, 1) for i in range(1, len(names) + 1))]  # noqa: E731
    year_lost, year_gained = since(ndvi, lost, False), since(ndvi, gained, True)

    # зміна частки зелені довкола кожного будинку
    lon, lat = settings.kyiv_bbox[0] + px / walk.KX, settings.kyiv_bbox[1] + py / walk.KY
    ux, uy = utm.transform(lon, lat)
    row, col = np.clip(((y1 - uy) / PX).astype(int), 0, h - 1), np.clip(((ux - x0) / PX).astype(int), 0, w - 1)
    delta = np.round(100 * box_mean(gained.astype(np.float32) - lost.astype(np.float32), WINDOW)[row, col]).astype(int)
    code = np.zeros(city["objectids"], np.uint8)
    code[oids] = np.where(res > 0, np.clip(128 + delta, 1, 255), 0)
    CHANGE.write_bytes(gzip.compress(code.tobytes(), compresslevel=9, mtime=0))
    share = lambda m: [round(float(100 * res[p & m].sum() / res[p].sum()), 1) for p in [res > 0, *((dist == i) for i in range(1, len(names) + 1))]]  # noqa: E731

    live = res > 0
    homes = (row[live], col[live], res[live])
    spots = [s for m, y, kind in ((lost, year_lost, "lost"), (gained, year_gained, "gained"))
             for s in places(m & (zone > 0), y, kind, homes, zone)[:PLACES]]
    for s in spots:
        r, c = s.pop("row"), s.pop("col")
        x, y = back.transform(x0 + (c + 0.5) * PX, y1 - (r + 0.5) * PX)
        near = oids[live][np.argsort(np.hypot(homes[0] - r, homes[1] - c))[:60]]
        s.update(lon=round(x, 4), lat=round(y, 4), near=address(near.tolist()))

    out = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "districts": names,
        "before": [BEFORE[0], BEFORE[-1]], "after": [AFTER[0], AFTER[-1]],
        "lost_ha": ha(lost), "gained_ha": ha(gained), "noise_ha": round(noise, 1),
        "lost_by_year": {str(y): ha(year_lost == y) for y in YEARS[3:-2]},
        "gained_by_year": {str(y): ha(year_gained == y) for y in YEARS[3:-2]},
        "residents_less": share(delta <= -NOTABLE), "residents_more": share(delta >= NOTABLE), "notable": NOTABLE,
        "places": spots, "near_people": NEAR_PEOPLE,
        "scenes": {str(y): [f"S2{s[0]} {y}-{s[1:3]}-{s[3:5]}" for s in v.split()] for y, v in SCENES.items()},
        "attribution": f"contains modified Copernicus Sentinel data {YEARS[0]}–{YEARS[-1]}",
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Втрачено {out['lost_ha'][0]} га, отримано {out['gained_ha'][0]} га, похибка {out['noise_ha']} га; {CHANGE.stat().st_size / 1024:.0f} КБ; {time.time() - t0:.0f} с")
    for i, n in enumerate(names, 1):
        print(f"{n:18} −{out['lost_ha'][i]:>5} +{out['gained_ha'][i]:>5} га; менше зелені в {out['residents_less'][i]} % мешканців, більше в {out['residents_more'][i]} %")
    print("за роками", {y: v[0] for y, v in out["lost_by_year"].items()}, {y: v[0] for y, v in out["gained_by_year"].items()})
    for s in spots:
        print(s)


if __name__ == "__main__":
    main()
