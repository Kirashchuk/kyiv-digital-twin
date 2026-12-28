"""Територія для розвитку: де місто може рости, а де ні.

Кожен квадрат 10×10 м у межах міста належить до одного класу:
  вода; природно-заповідний фонд; ліси, парки й сквери — місту там рости не можна;
  промзона, гаражі, вільна ділянка — можливий резерв; уже будується; решта — зайнято.

Для резерву окремо перевіряється, чи є обмеження (берег, межі пам'яток, відступ від промзон і кладовищ) і чи дістає
туди добрий громадський транспорт. Резерв тут означає лише «відкриті дані не забороняють»: власника, цільове
призначення, зонування й мережі відкриті дані не показують, тож це підстава для перевірки, а не дозвіл.

Воєнний час: військові, енергетичні, водогінні та авіаційні об'єкти зараховано до «зайнято» разом із житлом і вулицями, окремого
класу чи числа для них немає. Промзони подаються лише часткою в квадратах 250×250 м, без назв, адрес і контурів.

Джерела: ГІС Києва (межі районів, «Київзеленбуд», пам'ятки), OpenStreetMap через Overture Maps, готові файли двійника
(мешканці, рівень транспорту). Пише у frontend/public/access/: land.json — площі й мешканці; land.kdt — квадрати 250 м.

Запуск: .venv/bin/python -m tools.build_land   (≈1 хв)
"""
from __future__ import annotations

import gzip
import json
import time
from datetime import datetime
from zoneinfo import ZoneInfo

import httpx
import numpy as np
import shapely
from rasterio.features import rasterize
from rasterio.transform import Affine
from scipy import ndimage
from shapely.geometry import shape

from app.config import settings
from tools.build_access import districts
from tools.build_transit import ACCESS, buildings
from tools.osm import read_overture
from tools.services import GREEN_URL, UA
from tools.walk import KX, KY

OUT, CELLS = ACCESS / "land.json", ACCESS / "land.kdt"
W, S, E, N = settings.kyiv_bbox
STEP, CELL = 10, 250                    # м: крок розрахунку й квадрат на карті
K = CELL // STEP
HA = STEP * STEP / 1e4
WATER, NATURE, GREEN, USED, BUILDING, INDUSTRY, GARAGES, VACANT = range(1, 9)
NO_GO, RESERVE = (WATER, NATURE, GREEN), (INDUSTRY, GARAGES, VACANT)

SHORE, HERITAGE, SANITARY, CEMETERY = 1, 2, 4, 8
SHORES = {"large": 100, "middle": 50, "small": 25}      # Водний кодекс, ст. 88
POND_HA = 3.0
AROUND_MONUMENT = 20                    # м навколо забудови пам'ятки архітектури, доки меж не затверджено
AWAY_INDUSTRY = 100                     # відступ від промзони, м; клас підприємств невідомий, тож поруч рахуємо 50 і 300
AWAY_RANGE = (50, 300)
AWAY_CEMETERY = 300
GOOD_LEVEL, LEVEL_RANGE = 4, (3, 5)     # «добрий транспорт», як у профілі
NEAR_BUILDING = 400                     # далі від будівель рівень транспорту невідомий: вважаємо, що його немає
FREE_FROM = 20                          # м від будівлі, з яких ділянка вважається вільною
MIN_HALF_WIDTH, MIN_HA = 30, 1.0        # вужчі за 60 м смуги й менші за 1 га клапті — узбіччя та двори, а не ділянки
NEAR_INDUSTRY = (50, 100, 300, 500)     # для скількох мешканців промзона так близько

MONUMENTS = f"{settings.arcgis_base}/landmarks/FeatureServer/0"
VACANT_LAND = {"grassland", "scrub", "heath", "sand", "grass"}
VACANT_USE = {"farmland", "meadow", "greenfield"}
INDUSTRY_USE = {"industrial", "works", "brownfield"}
# об'єкти, які не показуємо й не рахуємо окремо: зливаються з рештою зайнятих земель
CLOSED_USE = {"military"}
CLOSED_INFRA = {"power", "utility", "airport", "communication"}
CLOSED_CLASS = {"wastewater_plant", "water_works", "storage_tank", "reservoir_covered"}
CLOSED_SHARE = 0.03                     # промислова ділянка з такою часткою закритих об'єктів виключається цілою
CLOSED_AROUND = 100                     # м навколо таких об'єктів


# ------------------------------------------------------------------ чисті кроки, їх перевіряють тести
def classify(m: dict[str, np.ndarray]) -> np.ndarray:
    """Маски → клас кожного квадрата. Порядок важливий: пізніший рядок сильніший за попередній."""
    out = np.where(m["city"], USED, 0).astype(np.uint8)
    for mask, cls in ((m["vacant"], VACANT), (m["wood"], GREEN), (m["garages"], GARAGES), (m["industry"], INDUSTRY), (m["building"], BUILDING),
                      (m["closed"], USED), (m["green"], GREEN), (m["nature"], NATURE), (m["water"], WATER)):
        out[mask & m["city"]] = cls
    return out


def plots(mask: np.ndarray) -> np.ndarray:
    """Лише справжні ділянки: без вузьких смуг і дрібних клаптів."""
    r = MIN_HALF_WIDTH // STEP
    yy, xx = np.ogrid[-r:r + 1, -r:r + 1]
    opened = ndimage.binary_opening(mask, xx * xx + yy * yy <= r * r)
    lab, n = ndimage.label(opened)
    big = ndimage.sum_labels(opened, lab, np.arange(n + 1)) * HA >= MIN_HA
    return big[lab] & opened


def away(mask: np.ndarray) -> np.ndarray:
    """Метри до найближчого квадрата маски."""
    return ndimage.distance_transform_edt(~mask, sampling=STEP) if mask.any() else np.full(mask.shape, 1e6)


def limits(cls: np.ndarray, shore: np.ndarray, monuments: np.ndarray, to_industry: np.ndarray, to_cemetery: np.ndarray, setback: int = AWAY_INDUSTRY) -> np.ndarray:
    """Які обмеження знайдено для резерву. Відступ від промзони не стосується самої промзони: вона зникає разом із нею."""
    f = np.where(shore, SHORE, 0) | np.where(monuments, HERITAGE, 0) | np.where(to_cemetery <= AWAY_CEMETERY, CEMETERY, 0)
    f |= np.where((to_industry <= setback) & (cls != INDUSTRY), SANITARY, 0)
    return np.where(np.isin(cls, RESERVE), f, 0).astype(np.uint8)


def by_district(mask: np.ndarray, dist: np.ndarray, n: int) -> list[float]:
    """Гектари: місто, потім райони 1…n."""
    c = np.bincount(dist[mask], minlength=n + 1)[1:n + 1] * HA
    return [round(float(c.sum()), 1), *(round(float(x), 1) for x in c)]


def share(mask: np.ndarray) -> np.ndarray:
    """Частка площі кожного квадрата 250 м, %."""
    h, w = mask.shape
    return np.round(100 * mask.reshape(h // K, K, w // K, K).mean((1, 3))).astype(np.uint8)


# ------------------------------------------------------------------ джерела
def gis(url: str, where: str = "1=1", fields: str = "*") -> list[tuple[dict, shapely.Geometry]]:
    out: list = []
    while True:
        r = httpx.get(f"{url}/query", timeout=90, headers=UA, params={"where": where, "outFields": fields, "outSR": 4326, "f": "geojson", "resultOffset": len(out)})
        got = r.raise_for_status().json()["features"]
        out += got
        if not got or len(got) < 500:
            break
    return [(f["properties"], metric(shape(f["geometry"]))) for f in out if f["geometry"]]


def metric(g):
    return shapely.make_valid(shapely.transform(g, lambda c: (c - [W, S]) * [KX, KY]))


def overture(kind: str):
    """Полігони й лінії Overture: клас, підтип і геометрія в метрах від кута меж міста."""
    tab, release = read_overture(kind, ["subtype", "class", "geometry"], theme="base")
    g = metric(shapely.from_wkb(tab["geometry"].to_numpy(zero_copy_only=False)))
    if len(g) < 1000:
        raise RuntimeError(f"Overture {kind}: неповні дані")
    return np.array(tab["subtype"].to_pylist(), object), np.array(tab["class"].to_pylist(), object), g, release


def collect() -> tuple[dict[str, np.ndarray], dict, np.ndarray, list[str], dict]:
    nx, ny = (int(np.ceil(v / CELL)) * K for v in ((E - W) * KX, (N - S) * KY))
    grid = Affine(STEP, 0, 0, 0, STEP, 0)

    def paint(shapes, touched: bool = False) -> np.ndarray:
        shapes = [g for g in shapes if not g.is_empty]
        if not shapes:
            return np.zeros((ny, nx), bool)
        return rasterize(((g, 1) for g in shapes), (ny, nx), transform=grid, all_touched=touched, dtype=np.uint8).astype(bool)

    ds = districts()
    names = list(ds)
    dist = np.zeros((ny, nx), np.uint8)
    for i, d in enumerate(names, 1):
        dist[paint([metric(ds[d]["geom"])]) & (dist == 0)] = i

    ust, ucl, ug, release = overture("land_use")
    lst, lcl, lg, _ = overture("land")
    wst, wcl, wg, _ = overture("water")
    ist, icl, ig, _ = overture("infrastructure")
    poly = lambda g: np.isin(shapely.get_type_id(g), (3, 6))  # noqa: E731

    # закриті об'єкти: промислова ділянка, на якій вони стоять, виключається цілою
    closed = [*ug[np.isin(ust, list(CLOSED_USE)) & poly(ug)], *ig[(np.isin(ist, list(CLOSED_INFRA)) | np.isin(icl, list(CLOSED_CLASS))) & poly(ig)]]
    zone = shapely.union_all(np.array(closed, object))
    ind = ug[np.isin(ucl, list(INDUSTRY_USE)) & poly(ug)]
    hit = shapely.area(shapely.intersection(ind, zone)) >= CLOSED_SHARE * shapely.area(ind)
    big = [g for g in closed if g.area >= 5000]
    closed_mask = paint([*closed, *ind[hit]]) | (away(paint(big)) <= CLOSED_AROUND)

    wood = (np.isin(lst, ["forest"]) & poly(lg))
    park = (ucl == "park") & poly(ug)
    rzzk = {k: gis(f"{GREEN_URL}/{k}") for k in (4, 5, 6, 8)}
    if len(rzzk[4]) < 10 or len(rzzk[8]) < 700:
        raise RuntimeError("«Київзеленбуд»: неповні дані")
    monuments = gis(MONUMENTS, fields="objectid,type_object")
    if len(monuments) < 800:
        raise RuntimeError("Пам'ятки: неповні дані")

    city, oids, px, py, res, home_dist, _ = buildings()
    ix, iy = np.clip((px / STEP).astype(int), 0, nx - 1), np.clip((py / STEP).astype(int), 0, ny - 1)
    built = np.zeros((ny, nx), bool)
    built[iy, ix] = True

    # зайняте: усі позначені землекористування, крім самих резервів, газонів (вони бувають усюди) й охоронних меж
    skip = VACANT_USE | INDUSTRY_USE | {"garages", "construction", "park", "grass", "logging"}
    taken = paint(ug[poly(ug) & ~np.isin(ucl, list(skip)) & (ust != "protected")]) | paint(ig[poly(ig) & np.isin(icl, ["parking", "platform", "bus_station"])])
    vacant = paint([*lg[np.isin(lcl, list(VACANT_LAND)) & poly(lg)], *ug[np.isin(ucl, list(VACANT_USE)) & poly(ug)]])
    area = shapely.area(wg) / 1e4
    wp = poly(wg) & (wcl != "swimming_pool") & (wst != "human_made")
    large = wp & (np.isin(wst, ["river", "lake", "reservoir"]) & (area >= POND_HA))
    middle, small = wp & ~large & (area >= POND_HA), wp & ~large & (area < POND_HA)
    streams = ~poly(wg) & np.isin(wst, ["river", "stream"])          # русла без контура; труби Overture позначає так само
    shore = np.zeros((ny, nx), bool)
    for m, key in ((large, "large"), (middle, "middle"), (small | streams, "small")):
        shore |= away(paint(wg[m], touched=True)) <= SHORES[key]

    m = {"city": dist > 0, "water": paint(wg[wp]), "nature": paint([*(g for k in (4, 5) for _, g in rzzk[k]), *ug[(ust == "protected") & poly(ug)]]),
         "green": paint([g for k in (6, 8) for _, g in rzzk[k]]), "wood": paint([*lg[wood], *ug[park]]),
         "industry": paint(ind[~hit]), "garages": paint(ug[(ucl == "garages") & poly(ug)]), "building": paint(ug[(ucl == "construction") & poly(ug)]), "closed": closed_mask,
         "vacant": vacant & ~taken & (away(built) > FREE_FROM)}
    # клапті відкидаємо після того, як відомо, що лишилося від ділянки
    cls = classify(m)
    m["vacant"] = plots(cls == VACANT)
    extra = {"shore": shore, "monuments": away(paint([g for p, g in monuments], touched=True)) <= AROUND_MONUMENT,
             "cemetery": away(paint(ug[(ust == "cemetery") & poly(ug)]))}
    homes = {"ix": ix, "iy": iy, "oids": oids, "res": res, "dist": home_dist, "n": city["objectids"], "city": city, "names": list(city["districts"])}
    return m, extra, dist, names, {"homes": homes, "release": release, "monuments": len(monuments)}


def main() -> None:
    t0 = time.time()
    m, extra, dist, names, src = collect()
    cls, homes, n = classify(m), src["homes"], len(names)
    if homes["names"] != names:
        raise RuntimeError("Райони в ГІС і city.json різні")

    # рівень транспорту квадрата — рівень найближчої будівлі
    raw = np.frombuffer(gzip.decompress((ACCESS / "transit.kdt").read_bytes()), np.uint8)
    lv = raw[homes["oids"]].astype(int)
    known = lv > 0
    seed = np.zeros(cls.shape, np.uint8)
    seed[homes["iy"][known], homes["ix"][known]] = lv[known]
    far, (ny, nx) = ndimage.distance_transform_edt(seed == 0, sampling=STEP, return_indices=True)
    level = np.where(far <= NEAR_BUILDING, seed[ny, nx].astype(int) - 1, 0)

    to_industry = away(cls == INDUSTRY)
    flags = {a: limits(cls, extra["shore"], extra["monuments"], to_industry, extra["cemetery"], a) for a in (AWAY_INDUSTRY, *AWAY_RANGE)}
    reserve = np.isin(cls, RESERVE)
    ha = lambda mask: by_district(mask, dist, n)  # noqa: E731
    f = flags[AWAY_INDUSTRY]
    free = reserve & (f == 0)
    ready = free & (level >= GOOD_LEVEL)
    near = to_industry[homes["iy"], homes["ix"]]
    people = {str(r): [int(homes["res"][near <= r].sum()), *(int(homes["res"][(near <= r) & (homes["dist"] == i)].sum()) for i in range(1, n + 1))] for r in NEAR_INDUSTRY}
    kinds = {"industry": INDUSTRY, "garages": GARAGES, "vacant": VACANT}
    out = {
        "generated_at": datetime.now(ZoneInfo("Europe/Kyiv")).isoformat(timespec="seconds"), "districts": names, "overture": src["release"],
        "city_ha": ha(cls > 0), "classes": {k: ha(cls == c) for k, c in (("water", WATER), ("nature", NATURE), ("green", GREEN), ("used", USED), ("building", BUILDING))},
        "reserve": {k: {"all": ha(cls == c), "free": ha((cls == c) & free), "ready": ha((cls == c) & ready)} for k, c in kinds.items()},
        "total": {"all": ha(reserve), "free": ha(free), "ready": ha(ready)},
        "limits": {k: ha((f & b) > 0) for k, b in (("shore", SHORE), ("heritage", HERITAGE), ("sanitary", SANITARY), ("cemetery", CEMETERY))},
        "range": {"free": [ha(reserve & (flags[a] == 0))[0] for a in sorted(AWAY_RANGE, reverse=True)],
                  "ready": [ha(reserve & (flags[AWAY_RANGE[1]] == 0) & (level >= LEVEL_RANGE[1]))[0], ha(reserve & (flags[AWAY_RANGE[0]] == 0) & (level >= LEVEL_RANGE[0]))[0]]},
        "near_industry": people, "population": int(homes["res"].sum()),
        "rules": {"away_industry": AWAY_INDUSTRY, "away_range": AWAY_RANGE, "away_cemetery": AWAY_CEMETERY, "around_monument": AROUND_MONUMENT, "shores": SHORES, "good_level": GOOD_LEVEL, "min_ha": MIN_HA},
        "grid": {"cell_m": CELL, "nx": cls.shape[1] // K, "ny": cls.shape[0] // K, "origin": [W, S], "step": [round(CELL / KX, 9), round(CELL / KY, 9)]},
    }
    h, w = out["grid"]["ny"], out["grid"]["nx"]
    weight = lambda x, mask: (x * mask).reshape(h, K, w, K).sum((1, 3)) / np.maximum(mask.reshape(h, K, w, K).sum((1, 3)), 1)  # noqa: E731
    top = np.zeros((h, w), np.uint8)
    blocks = dist.reshape(h, K, w, K).transpose(0, 2, 1, 3).reshape(h, w, K * K)
    for i in range(1, n + 1):
        better = (blocks == i).sum(2) > np.where(top > 0, np.take_along_axis((blocks[..., None] == np.arange(n + 1)).sum(2), top[..., None].astype(int), 2)[..., 0], 0)
        top[better] = i
    columns = [top, share(np.isin(cls, NO_GO)), share(cls == INDUSTRY), share(cls == GARAGES), share(cls == VACANT), share(free),
               np.round(weight(level, reserve)).astype(np.uint8), np.bitwise_or.reduce(f.reshape(h, K, w, K).transpose(0, 2, 1, 3).reshape(h, w, K * K), axis=2)]
    CELLS.write_bytes(gzip.compress(b"".join(c.astype(np.uint8).tobytes() for c in columns), 9, mtime=0))
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    row = lambda t, v: print(f"{t:26} {v[0]:>9} | " + " ".join(f"{x:>7}" for x in v[1:]))  # noqa: E731
    print(" " * 38 + " ".join(f"{x[:7]:>7}" for x in names))
    for k, v in out["classes"].items():
        row(k, v)
    for k, v in {**out["reserve"], "УСЬОГО": out["total"]}.items():
        for q in ("all", "free", "ready"):
            row(f"{k} {q}", v[q])
    for k, v in out["limits"].items():
        row(f"обмеження: {k}", v)
    for k, v in people.items():
        row(f"мешканці ≤{k} м", v)
    print("межі", out["range"], f"{CELLS.stat().st_size / 1024:.0f} КБ, {time.time() - t0:.0f} с")


if __name__ == "__main__":
    main()
