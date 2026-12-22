"""Місто зі супутника: колір даху кожної будівлі, поверхня землі й зелень — з відкритих знімків Sentinel-2.

Навіщо: у ГІС Києва немає кольорів будівель, а в OpenStreetMap вони є лише в кількох тисяч. Тому дахи в 3D-моделі
були вигаданими (типові палітри). Супутник Copernicus Sentinel-2 бачить кожен дах: піксель 10 м, знімки безкоштовні
й відкриті для будь-якого використання з посиланням на джерело.

1. Читає безхмарні літні сцени (SCENES) з AWS Open Data (`sentinel-cogs`, без ключів) у межах Києва і бере медіану
   за датами: хмари, тіні хмар і випадкові відблиски зникають.
2. Розкладає пікселі на «дах + те, що навколо» (лінійне змішування): контури всіх будівель ГІС растеризуються з кроком
   2,5 м, частка будівлі в кожному пікселі відома, колір землі поруч — з пікселів без забудови. Колір даху — середнє
   за пікселями з вагою квадрата частки. Якщо будівля вкриває надто малу частку своїх пікселів (< MIN_PURITY), колір
   не приписується: у моделі лишається типовий для класу, і картка про це каже.
3. Пише:
   * `tiles/buildings/roofs.kdt` — gzip, 1 байт на objectid (0 — не визначено, 1…255 — номер у палітрі) і `roofs.json`
     (палітра, сцени, точність, частка визначених);
   * `tiles/ground/{z}/{x}/{y}.webp` — поверхня землі в природних кольорах без будівель (під ними — колір двору);
   * `tiles/green/{x}/{y}.png` (z13) — де дерева і де трава (NDVI + яскравість), сітка ≈12 м у Web Mercator: дерева 3D-моделі
     ростуть там, де їх бачить супутник.

Запуск: .venv/bin/python -m tools.build_satellite      (≈1,5 хв; потрібен buildings_raw.jsonl — tools.build_buildings)
Джерело: contains modified Copernicus Sentinel data 2026, processed by ESA / Element 84 (sentinel-cogs).
"""
from __future__ import annotations

import gzip
import json
import math
import os
import shutil
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from app.config import BASE_DIR, settings

RAW = BASE_DIR.parent / "data" / "buildings_raw.jsonl"
CACHE = BASE_DIR.parent / "data" / "sentinel2_kyiv.npz"
TILES = BASE_DIR.parent.parent / "frontend" / "public" / "tiles"

COGS = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/36/U"
# (супутник, дата, номер обробки для тайла 36UUA, для 36UUB): хмарність < 0,3 % над містом, сцена вкриває весь Київ
SCENES = [
    ("S2C", "20260506", 0, 0), ("S2C", "20260718", 0, 0), ("S2B", "20260802", 0, 0),
    ("S2A", "20260806", 2, 0), ("S2A", "20260816", 2, 0), ("S2B", "20260822", 0, 0),
]
BANDS = ("B02", "B03", "B04", "B08", "SCL")
BAD_SCL = (0, 1, 3, 8, 9, 10)     # немає даних, дефекти, тінь хмари, хмари
PX = 10.0                         # піксель Sentinel-2, м
SUB = 4                           # підпікселів на піксель для частки забудови (2,5 м)
SHIFT = (-2, 2)                   # зсув знімка відносно контурів ГІС, підпікселів (рядки, стовпці): найвища кореляція
MIN_PURITY = 0.35                 # найменша частка забудови в пікселях будівлі, з якою колір даху вважаємо виміряним
GAIN = 1.9                        # відбивна здатність → яскравість: як експозиція звичайного аерознімка
SATURATION = 1.3                  # компенсація серпанку й залишкового змішування
PALETTE = 255
GROUND_ZOOMS = range(10, 14)      # z13 ≈ 12 м на піксель — роздільність самого знімка
GREEN_ZOOM = 13                   # сітка зелені: піксель тайла z13/256 ≈ 12 м


# ------------------------------------------------------------------ знімки
def _grid():
    from pyproj import Transformer
    t = Transformer.from_crs(4326, 32636, always_xy=True)
    w, s, e, n = settings.kyiv_bbox
    xs, ys = t.transform([w, w, e, e], [s, n, s, n])
    x0, x1 = math.floor(min(xs) / PX) * PX, math.ceil(max(xs) / PX) * PX
    y0, y1 = math.floor(min(ys) / PX) * PX, math.ceil(max(ys) / PX) * PX
    return x0, y0, x1, y1, round((x1 - x0) / PX), round((y1 - y0) / PX)


def composite(refresh: bool = False) -> dict[str, np.ndarray]:
    """Медіана безхмарних сцен: відбивна здатність (0…1) у каналах B02, B03, B04, B08."""
    if CACHE.exists() and not refresh:
        with np.load(CACHE) as z:
            return {b: z[b] for b in BANDS[:4]}
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.windows import from_bounds

    os.environ.update(AWS_NO_SIGN_REQUEST="YES", GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="3")
    x0, y0, x1, y1, w, h = _grid()

    def read(job):
        k, (sat, d, na, nb), band = job
        out = np.zeros((h, w), np.uint16)
        for tile, num in (("UA", na), ("UB", nb)):  # Київ лежить на межі двох тайлів знімка
            url = f"{COGS}/{tile}/{d[:4]}/{int(d[4:6])}/{sat}_36U{tile}_{d}_{num}_L2A/{band}.tif"
            with rasterio.open(url) as src:
                a = src.read(1, window=from_bounds(x0, y0, x1, y1, src.transform), boundless=True, fill_value=0,
                             out_shape=(h, w), resampling=Resampling.nearest)
            out = np.where(out == 0, a, out)
        return k, band, out

    stack = {b: np.zeros((len(SCENES), h, w), np.uint16) for b in BANDS}
    with ThreadPoolExecutor(10) as ex:
        for k, band, a in ex.map(read, [(k, s, b) for k, s in enumerate(SCENES) for b in BANDS]):
            stack[band][k] = a
    bad = np.isin(stack["SCL"], BAD_SCL)
    out = {}
    for b in BANDS[:4]:
        a = stack[b].astype(np.float32)
        a[bad | (a == 0)] = np.nan
        out[b] = np.nan_to_num(np.nanmedian(a, axis=0) / 10000.0, nan=0.05).astype(np.float32)
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    np.savez(CACHE, **out)
    return out


# ------------------------------------------------------------------ дахи
def footprint_labels():
    """Контури будівель на сітці 2,5 м: номер будівлі + 1 (0 — не забудова) і objectid за номером."""
    import shapely
    from pyproj import Transformer
    from rasterio.features import rasterize
    from rasterio.transform import from_origin
    from shapely.geometry import shape

    x0, _, _, y1, w, h = _grid()
    t = Transformer.from_crs(4326, 32636, always_xy=True)
    geoms, oids = [], []
    with RAW.open(encoding="utf-8") as fh:
        for line in fh:
            f = json.loads(line)
            g = shape(f["geometry"])
            if not g.is_empty:
                geoms.append(g)
                oids.append(int(f["properties"]["objectid"]))
    geoms = shapely.transform(np.array(geoms, dtype=object), lambda c: np.column_stack(t.transform(c[:, 0], c[:, 1])))
    lab = rasterize(((g, i + 1) for i, g in enumerate(geoms)), out_shape=(h * SUB, w * SUB),
                    transform=from_origin(x0, y1, PX / SUB, PX / SUB), fill=0, dtype="int32")
    return np.roll(lab, SHIFT, (0, 1)), np.array(oids)


def coverage(lab: np.ndarray) -> np.ndarray:
    h, w = lab.shape[0] // SUB, lab.shape[1] // SUB
    return (lab > 0).reshape(h, SUB, w, SUB).mean((1, 3)).astype(np.float32)


def box_mean(a: np.ndarray, size: int) -> np.ndarray:
    """Середнє у вікні size×size (інтегральне зображення; краї — повторенням)."""
    r = size // 2
    p = np.pad(a.astype(np.float64), ((r + 1, r), (r + 1, r)), mode="edge").cumsum(0).cumsum(1)
    return ((p[size:, size:] - p[:-size, size:] - p[size:, :-size] + p[:-size, :-size]) / size**2).astype(np.float32)


def background(rgb: np.ndarray, cov: np.ndarray) -> np.ndarray:
    """Колір землі без будівель: середнє незабудованих пікселів поруч, вікно росте, доки їх вистачає."""
    free = (cov < 0.08).astype(np.float32)
    out = np.where(free > 0, rgb, np.nan)
    for size in (3, 5, 9, 17, 41, 121):
        need = np.isnan(out[0])
        if not need.any():
            break
        w = box_mean(free, size)
        ok = need & (w > 0.06)
        for i in range(3):
            m = box_mean(rgb[i] * free, size)
            out[i][ok] = m[ok] / w[ok]
    return np.nan_to_num(out, nan=0.08)


def unmix(rgb: np.ndarray, ground: np.ndarray, lab: np.ndarray, cov: np.ndarray, n: int):
    """Колір даху кожної будівлі (відбивна здатність) і чистота (частка забудови в її пікселях, 0…1).

    Модель пікселя: I = c·roof + (1 − c)·ground, c — частка забудови. Оцінка — зважене середнє (I − (1 − c)·ground) / c
    з вагою f² (f — частка саме цієї будівлі в пікселі).
    """
    h, w = cov.shape
    yy, xx = np.nonzero(lab)
    key = (lab[yy, xx].astype(np.int64) - 1) * (h * w) + (yy // SUB) * w + xx // SUB
    u, cnt = np.unique(key, return_counts=True)
    b, p = (u // (h * w)).astype(np.int64), (u % (h * w)).astype(np.int64)
    w2 = (cnt / SUB**2) ** 2
    c = cov.ravel()[p]
    den = np.bincount(b, w2 * c, n)
    roof = np.stack([np.bincount(b, w2 * (rgb[i].ravel()[p] - (1 - c) * ground[i].ravel()[p]), n) for i in range(3)], 1)
    roof /= np.maximum(den, 1e-9)[:, None]
    purity = den / np.maximum(np.bincount(b, w2, n), 1e-9)
    return roof.astype(np.float32), purity.astype(np.float32)


def to_srgb(refl: np.ndarray, gain: float = GAIN, saturation: float = SATURATION) -> np.ndarray:
    """Відбивна здатність (…, 3) → sRGB 0…255 з експозицією й легким підсиленням насиченості."""
    v = np.clip(refl, 0.0, None) * gain
    lum = v @ np.array([0.2126, 0.7152, 0.0722], dtype=v.dtype)
    v = lum[..., None] + (v - lum[..., None]) * saturation
    v = np.clip(v, 0.0, None)
    v = v / (1.0 + np.clip(v - 0.6, 0.0, None))            # світлі дахи не «вигорають» у чисто білий
    v = np.clip(v, 0.0, 1.0)
    return 255.0 * np.where(v <= 0.0031308, 12.92 * v, 1.055 * np.power(v, 1 / 2.4) - 0.055)


def quantize(rgb: np.ndarray, k: int = PALETTE, seed: int = 7) -> tuple[np.ndarray, np.ndarray]:
    """Палітра k кольорів (k-means на вибірці) і номер кольору для кожного рядка."""
    rng = np.random.default_rng(seed)
    sample = rgb[rng.choice(len(rgb), min(20000, len(rgb)), replace=False)]
    cent = sample[rng.choice(len(sample), k, replace=False)].copy()

    def nearest(a):
        out = np.empty(len(a), np.int64)
        c2 = (cent**2).sum(1)
        for i in range(0, len(a), 20000):
            q = a[i:i + 20000]
            out[i:i + 20000] = np.argmin(c2 - 2 * q @ cent.T, axis=1)
        return out

    for _ in range(12):
        near = nearest(sample)
        cnt = np.bincount(near, minlength=k)
        for ch in range(3):
            s = np.bincount(near, sample[:, ch], k)
            cent[:, ch] = np.where(cnt > 0, s / np.maximum(cnt, 1), cent[:, ch])
    return np.clip(np.round(cent), 0, 255).astype(np.uint8), nearest(rgb)


def write_roofs(roof: np.ndarray, purity: np.ndarray, oids: np.ndarray) -> dict:
    known = (purity >= MIN_PURITY) & (roof.min(1) > 0.005) & (roof.max(1) < 0.9)
    # ближче до порога — обережніше: насиченість приглушується, щоб колір двору не ставав кольором даху
    trust = np.clip((purity[known] - MIN_PURITY) / 0.3, 0.35, 1.0)[:, None]
    r = roof[known]
    grey = r.mean(1, keepdims=True)
    srgb = to_srgb(grey + (r - grey) * trust)
    pal, idx = quantize(srgb)
    codes = np.zeros(int(oids.max()) + 1, np.uint8)
    codes[oids[known]] = idx + 1
    out = TILES / "buildings"
    (out / "roofs.kdt").write_bytes(gzip.compress(codes.tobytes(), compresslevel=9, mtime=0))
    red = (srgb[:, 0] - srgb[:, 2] > 28) & (srgb[:, 0] - srgb[:, 1] > 10)
    light = srgb.mean(1) > 165
    meta = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": "Copernicus Sentinel-2 L2A (AWS Open Data, sentinel-cogs): медіана безхмарних сцен",
        "attribution": "contains modified Copernicus Sentinel data 2026",
        "scenes": [f"{s} {d[:4]}-{d[4:6]}-{d[6:]}" for s, d, *_ in SCENES],
        "pixel_m": PX, "min_purity": MIN_PURITY, "buildings": int(len(oids)), "measured": int(known.sum()),
        "share_measured": round(float(known.mean()), 3),
        "median_purity": round(float(np.median(purity[known])), 2),
        "reddish_share": round(float(red.mean()), 3), "light_share": round(float(light.mean()), 3),
        "palette": ["%02x%02x%02x" % tuple(c) for c in pal],
    }
    (out / "roofs.json").write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return meta


# ------------------------------------------------------------------ земля й зелень
def _to_mercator(a: np.ndarray, zoom: int, size: int = 256, nearest: bool = False):
    """Растр UTM (…, h, w) → пікселі тайлів Web Mercator для меж Києва: (масив, x0, y0) — перший тайл."""
    from rasterio.crs import CRS
    from rasterio.transform import from_origin
    from rasterio.warp import Resampling, reproject

    x0u, _, _, y1u, _, _ = _grid()
    w, s, e, n = settings.kyiv_bbox
    k = 2**zoom
    tx = lambda lon: int((lon + 180) / 360 * k)  # noqa: E731
    ty = lambda lat: int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * k)  # noqa: E731
    xa, xb, ya, yb = tx(w), tx(e), ty(n), ty(s)
    world = 2 * math.pi * 6378137.0
    res = world / k / size
    dst = np.zeros((a.shape[0], (yb - ya + 1) * size, (xb - xa + 1) * size), np.float32)
    reproject(a, dst, src_transform=from_origin(x0u, y1u, PX, PX), src_crs=CRS.from_epsg(32636),
              dst_transform=from_origin(xa * res * size - world / 2, world / 2 - ya * res * size, res, res),
              dst_crs=CRS.from_epsg(3857), resampling=(Resampling.nearest if nearest else
                                                            Resampling.average if res > PX * 1.5 else Resampling.cubic),
              src_nodata=None, dst_nodata=0)
    return dst, xa, ya


def write_ground(ground: np.ndarray) -> dict:
    from PIL import Image
    out = TILES / "ground"
    if out.exists():
        shutil.rmtree(out)
    n = size = 0
    for z in GROUND_ZOOMS:
        a, xa, ya = _to_mercator(ground, z)
        img = to_srgb(np.moveaxis(a, 0, -1), gain=2.0, saturation=1.15).round().astype(np.uint8)
        for j in range(img.shape[0] // 256):
            for i in range(img.shape[1] // 256):
                t = img[j * 256:(j + 1) * 256, i * 256:(i + 1) * 256]
                empty = (a[:, j * 256:(j + 1) * 256, i * 256:(i + 1) * 256].max(0) <= 0)
                if empty.all():
                    continue
                rgba = np.dstack([t, np.where(empty, 0, 255).astype(np.uint8)])
                p = out / str(z) / str(xa + i) / f"{ya + j}.webp"
                p.parent.mkdir(parents=True, exist_ok=True)
                Image.fromarray(rgba if empty.any() else t).save(p, "WEBP", quality=72, method=6)
                n += 1
                size += p.stat().st_size
    return {"tiles": n, "mb": round(size / 2**20, 2), "minzoom": min(GROUND_ZOOMS), "maxzoom": max(GROUND_ZOOMS)}


def green_classes(comp: dict[str, np.ndarray], cov: np.ndarray) -> np.ndarray:
    """0 — без зелені, 1 — трава й рідка зелень, 2 — окремі дерева, 3 — щільні крони. NDVI — густота зелені,
    відбиття в зеленому каналі — дерева темніші за траву. Пороги звірено з ESA WorldCover 2021 (10 м): класи 2–3
    знаходять ≈90 % її пікселів «дерева». У забудові крона займає лише частину пікселя, тож поріг NDVI там нижчий:
    на Оболоні класи 2–3 дають ≈ту саму частку дерев, що й WorldCover (23 %)."""
    nir, red, green = comp["B08"], comp["B04"], comp["B03"]
    ndvi = (nir - red) / np.maximum(nir + red, 1e-3)
    yards = box_mean(cov, 7) > 0.08          # забудова: будинки займають понад 8 % околиці 150 м
    c = np.zeros(ndvi.shape, np.uint8)
    c[(ndvi > 0.36) & (nir > 0.12)] = 1
    c[(ndvi > 0.52) & (green < 0.075) & (nir > 0.14)] = 2
    c[yards & (ndvi > 0.42) & (green < 0.085) & (nir > 0.13)] = 2
    c[(ndvi > 0.68) & (green < 0.062) & (nir > 0.18)] = 3
    c[cov > 0.6] = 0
    return c


def write_green(classes: np.ndarray) -> dict:
    """Тайли 256×256 з 2 бітами на піксель: браузер бере лише кілька довкола центру виду."""
    from PIL import Image
    # найближчий піксель, а не кубічна інтерполяція: класи не змішуються на межах
    a, xa, ya = _to_mercator(classes[None].astype(np.float32), GREEN_ZOOM, nearest=True)
    img = np.clip(np.round(a[0]), 0, 3).astype(np.uint8)
    out = TILES / "green"
    if out.exists():
        shutil.rmtree(out)
    n = size = 0
    for j in range(img.shape[0] // 256):
        for i in range(img.shape[1] // 256):
            t = img[j * 256:(j + 1) * 256, i * 256:(i + 1) * 256]
            if not t.any():
                continue
            im = Image.fromarray(t, "P")
            im.putpalette([v for g in (0, 85, 170, 255) for v in (g, g, g)])
            p = out / str(xa + i) / f"{ya + j}.png"
            p.parent.mkdir(parents=True, exist_ok=True)
            im.save(p, bits=2, optimize=True)
            n += 1
            size += p.stat().st_size
    return {"zoom": GREEN_ZOOM, "tiles": n, "mb": round(size / 2**20, 2)}


def main() -> None:
    t = time.time()
    comp = composite("--refresh" in sys.argv)
    print(f"Знімки: {len(SCENES)} сцен, {comp['B04'].shape} — {time.time() - t:.0f} с")
    lab, oids = footprint_labels()
    cov = coverage(lab)
    rgb = np.stack([comp["B04"], comp["B03"], comp["B02"]])
    ground = background(rgb, cov)
    roof, purity = unmix(rgb, ground, lab, cov, len(oids))
    meta = write_roofs(roof, purity, oids)
    print(f"Дахи: виміряно {meta['measured']} з {meta['buildings']} ({meta['share_measured']:.0%}), "
          f"червонуватих {meta['reddish_share']:.0%}, світлих {meta['light_share']:.0%}")
    g = write_ground(ground)
    green = green_classes(comp, cov)
    gr = write_green(green)
    np.savez_compressed(CACHE.with_name("green_classes.npz"), classes=green)
    path = TILES / "buildings" / "roofs.json"
    meta = {**json.loads(path.read_text(encoding="utf-8")), "ground": g, "green": gr}
    path.write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Земля: {g}; зелень: {gr}; усього {time.time() - t:.0f} с")


if __name__ == "__main__":
    main()
