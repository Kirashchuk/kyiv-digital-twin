"""Висота кожної будівлі для 3D-моделі: ГІС Києва → OpenStreetMap → оцінка; калібрування метрів на поверх.

У ГІС Києва (KYIV_API/Адреси_полі/0) поле `floors` порожнє в ~56 % будівель, а частина
великих будинків має там «1 поверх». Тому поверховість береться з кількох джерел за пріоритетом:

1. **ГІС Києва** — якщо поверхів ≥ 2, або 1 для сліду до 300 м².
2. **OpenStreetMap** — `building:levels` або `height` (точка OSM-будівлі всередині контуру ГІС, tools/osm.py),
   якщо в ГІС поле порожнє або стоїть 1, а OSM каже ≥ 2.
3. **Оцінка** — для порожніх і для «1 поверху» на сліді від 300 м² (звірка з OSM показала, що там
   це помилка в 41–68 % випадків): медіана поверховості сусідніх будівель зі схожою площею сліду (до 200 м, площа ×0,5–2)
   з відомою висотою; якщо сусідів мало — типова поверховість для такої площі в Києві. Для слідів від 300 м²
   оцінку за сусідами усереднено з каліброваною висотою GlobalBuildingAtlas (tools/gba.py), якщо вона є.
   Сліди до 50 м² (гаражі, сараї, кіоски) — 1 поверх.

**Висота в метрах.** Замість «поверхи × 3 м» — модель, відкалібрована за виміряними висотами OSM (`height`, що
не є просто `building:levels` × 3): для будівель від 3 поверхів з пласким або невідомим дахом
висота = a + b × поверхи (метод найменших модулів, стійкий до викидів); a і b пишуться в meta.json
(`heights.model`), і браузер рахує висоту за ними. Будівлі до 2 поверхів — 3 м на поверх до карниза (дах
малюється окремо). Якщо в OSM є виміряна висота, узгоджена з поверховістю, вона йде в тайл як є (`h`).

Точність оцінки поверховості й моделі висоти перевіряється на відомих будівлях (крос-валідація) і пишеться в meta.json.
Дані OSM: © учасники OpenStreetMap, ліцензія ODbL. GBA: Zhu et al. 2025, CC BY-NC 4.0 — лише некомерційне
використання; без нього (`build_buildings --no-gba`) лишається оцінка за сусідами.
"""
from __future__ import annotations

import math
import sys
import time

import numpy as np
import shapely

from tools.osm import load_osm_buildings, match_to_buildings

M_PER_FLOOR = 3.0
NEIGHBOR_RADIUS_M = 200.0
SMALL_M2 = 50.0
SUSPICIOUS_1F_M2 = 300.0
GBA_MIN_M2 = 300.0          # від цієї площі оцінку за сусідами усереднюємо з GBA (менші — сусіди точніші)
MODEL_MIN_FLOORS = 3
PITCHED = {"gabled", "hipped", "half_hipped", "gambrel", "mansard", "pyramidal", "dome", "onion", "saltbox", "round", "skillion"}
SRC = {"gis": "ГІС Києва", "osm": "OpenStreetMap", "est": "оцінка за сусідніми будинками"}


# ------------------------------------------------------------------ оцінка за сусідами
def _local_xy(lon: np.ndarray, lat: np.ndarray):
    lat0 = math.radians(50.45)
    return lon * 111_320.0 * math.cos(lat0), lat * 110_540.0


def _neighbor_median(q_idx: np.ndarray, k_idx: np.ndarray, xy, area, floors, exclude_self: bool):
    """Медіана поверховості відомих сусідів зі схожою площею для кожного q_idx (NaN, якщо їх < 3)."""
    pts = shapely.points(xy[0], xy[1])
    tree = shapely.STRtree(pts[k_idx])
    pairs = tree.query(pts[q_idx], predicate="dwithin", distance=NEIGHBOR_RADIUS_M)
    qi, kj = q_idx[pairs[0]], k_idx[pairs[1]]
    ratio = area[kj] / np.maximum(area[qi], 1.0)
    keep = (ratio >= 0.5) & (ratio <= 2.0)
    if exclude_self:
        keep &= qi != kj
    qi, kj = qi[keep], kj[keep]
    out = np.full(len(area), np.nan)
    if not len(qi):
        return out[q_idx]
    order = np.argsort(qi, kind="stable")
    qi, vals = qi[order], floors[kj[order]]
    starts = np.flatnonzero(np.r_[True, qi[1:] != qi[:-1]])
    ends = np.r_[starts[1:], len(qi)]
    for s, e in zip(starts, ends):
        if e - s >= 3:
            out[qi[s]] = np.median(vals[s:e])
    return out[q_idx]


def _area_default(area: np.ndarray, known: np.ndarray, floors: np.ndarray):
    """Типова поверховість за площею сліду (медіана серед відомих будівель Києва)."""
    bins = np.array([0, 50, 100, 200, 400, 700, 1000, 1500, 2500, 5000, 1e12])
    table = {}
    for a, b in zip(bins[:-1], bins[1:]):
        m = known & (area >= a) & (area < b)
        table[(a, b)] = float(np.median(floors[m])) if m.any() else 1.0
    out = np.ones(len(area))
    for (a, b), v in table.items():
        out[(area >= a) & (area < b)] = v
    return out, {f"{int(a)}–{int(b) if b < 1e11 else '∞'} м²": v for (a, b), v in table.items()}




# ------------------------------------------------------------------ калібрування за GBA і метрів на поверх
def _gba_table(gbah: np.ndarray, floors: np.ndarray, fit_idx: np.ndarray):
    """Калібрування GBA: межі квантильних класів висоти GBA → медіанна поверховість відомих будівель у класі."""
    edges = np.unique(np.quantile(gbah[fit_idx], np.linspace(0, 1, 41)))
    b = np.clip(np.searchsorted(edges, gbah[fit_idx], side="right") - 1, 0, len(edges) - 2)
    vals = np.array([np.median(floors[fit_idx][b == j]) if (b == j).any() else np.nan for j in range(len(edges) - 1)])
    return edges, vals


def _gba_floors(gbah: np.ndarray, idx: np.ndarray, edges: np.ndarray, vals: np.ndarray) -> np.ndarray:
    b = np.clip(np.searchsorted(edges, gbah[idx], side="right") - 1, 0, len(edges) - 2)
    return np.where(np.isfinite(gbah[idx]), vals[b], np.nan)


def _lad(x: np.ndarray, y: np.ndarray, iters: int = 60) -> tuple[float, float]:
    """y ≈ a + b·x методом найменших модулів (ітеративно зважені найменші квадрати)."""
    X = np.column_stack([np.ones_like(x), x])
    w = np.ones_like(y)
    beta = np.zeros(2)
    for _ in range(iters):
        sw = np.sqrt(w)
        beta, *_ = np.linalg.lstsq(X * sw[:, None], y * sw, rcond=None)
        w = 1.0 / np.maximum(np.abs(y - X @ beta), 0.5)
    return float(beta[0]), float(beta[1])


def model_height(floors: np.ndarray, a: float, b: float) -> np.ndarray:
    """Висота за поверховістю: до 2 поверхів — 3 м на поверх до карниза, від 3 — відкалібрована лінійна модель."""
    f = np.maximum(floors, 1).astype(float)
    return np.where(f >= MODEL_MIN_FLOORS, np.maximum(a + b * f, M_PER_FLOOR * f * 0.85), M_PER_FLOOR * f)


def calibrate_model(h: np.ndarray, f: np.ndarray) -> dict:
    """Модель висоти за виміряними висотами OSM (від 3 поверхів) і перевірка: 5-кратна крос-валідація проти «× 3 м»."""
    a, b = _lad(f, h)
    rng = np.random.default_rng(11)
    fold = rng.integers(0, 5, len(h))
    err_m, err_3 = [], []
    for k in range(5):
        tr, te = fold != k, fold == k
        if tr.sum() < 10 or not te.any():
            continue
        ak, bk = _lad(f[tr], h[tr])
        err_m.append(np.abs(model_height(f[te], ak, bk) - h[te]))
        err_3.append(np.abs(M_PER_FLOOR * f[te] - h[te]))
    em, e3 = np.concatenate(err_m), np.concatenate(err_3)
    rel_m = np.median(np.abs(model_height(f, a, b) - h) / h)
    return {
        "a": round(a, 2), "b": round(b, 3), "min_floors": MODEL_MIN_FLOORS, "below_m_per_floor": M_PER_FLOOR,
        "sample": int(len(h)),
        "cv_mae_m": round(float(em.mean()), 2), "cv_mae_m_if_3m_per_floor": round(float(e3.mean()), 2),
        "median_rel_error": round(float(rel_m), 3),
        "note": "OSM height (виміряна, не building:levels×3), будівлі від 3 поверхів з пласким або невідомим дахом",
    }


# ------------------------------------------------------------------ головна функція
def resolve_heights(geoms: np.ndarray, gis_floors: np.ndarray, refresh_osm: bool = False, use_gba: bool = True):
    """Повертає (floors, explicit_h, src, звіт): explicit_h — виміряна висота OSM, м (NaN — висота за моделлю)."""
    t = time.time()
    k = math.cos(math.radians(50.45)) * (math.pi * 6371008.8 / 180) ** 2
    area = shapely.area(geoms) * k
    cent = shapely.centroid(geoms)
    clon, clat = shapely.get_x(cent), shapely.get_y(cent)
    n = len(geoms)

    # OSM → ГІС: точка OSM-будівлі всередині контуру ГІС (або до 10 м); кілька — медіана
    osm = load_osm_buildings(refresh_osm)
    oi, gi = match_to_buildings(geoms, osm)
    olv, oh = osm["levels"][oi], osm["height"][oi]
    measured = np.isfinite(oh) & ~(np.isfinite(olv) & (np.abs(oh - M_PER_FLOOR * olv) < 0.3))
    o_floor = np.where(np.isnan(olv), np.round(oh / M_PER_FLOOR), olv)
    osm_lv = np.full(n, np.nan)
    osm_h = np.full(n, np.nan)        # виміряна висота (не поверхи × 3)
    osm_pitched = np.zeros(n, dtype=bool)
    if len(gi):
        order = np.argsort(gi, kind="stable")
        g_s, f_s, h_s, m_s = gi[order], o_floor[order], oh[order], measured[order]
        shp = osm["roof_shape"][oi][order]
        starts = np.flatnonzero(np.r_[True, g_s[1:] != g_s[:-1]])
        ends = np.r_[starts[1:], len(g_s)]
        for s, e in zip(starts, ends):
            b = g_s[s]
            fv = f_s[s:e][np.isfinite(f_s[s:e])]
            if len(fv):
                osm_lv[b] = np.median(fv)
            hv = h_s[s:e][m_s[s:e]]
            if len(hv):
                osm_h[b] = np.median(hv)
            osm_pitched[b] = any(x in PITCHED for x in shp[s:e])

    floors = gis_floors.astype(float).copy()
    src = np.full(n, "gis", dtype=object)
    has_osm = ~np.isnan(osm_lv) & (osm_lv >= 1)
    use_osm = has_osm & ((floors <= 0) | ((floors == 1) & (osm_lv >= 2)))
    floors[use_osm] = osm_lv[use_osm]
    src[use_osm] = "osm"

    # «1 поверх» у ГІС для великих слідів ненадійний: там, де є OSM, він вищий у 41 % (300–700 м²)
    # і 68 % (понад 700 м²) випадків. Без OSM такі будівлі оцінюємо за сусідами, як і порожні.
    suspicious = (src == "gis") & (floors == 1) & (area >= SUSPICIOUS_1F_M2)
    floors[suspicious] = 0

    known = floors >= 1
    unknown = ~known
    small = unknown & (area < SMALL_M2)
    floors[small] = 1
    src[small] = "est"

    xy = _local_xy(clon, clat)
    k_idx = np.flatnonzero(known)
    q_idx = np.flatnonzero(unknown & ~small)
    default, table = _area_default(area, known, floors)

    # GBA: калібрування «висота GBA → поверховість» на відомих будівлях (без вибірки перевірки)
    rng = np.random.default_rng(7)
    pool = np.flatnonzero(known & (area >= 100))
    cv = rng.choice(pool, size=min(20_000, len(pool)), replace=False)
    gba_rep = None
    try:
        if not use_gba:
            raise RuntimeError("вимкнено (--no-gba)")
        from tools.gba import SOURCE as GBA_SOURCE, gba_heights
        gbah = gba_heights(geoms)
        fit = np.setdiff1d(np.flatnonzero(known & np.isfinite(gbah) & (area >= SMALL_M2)), cv)
        edges, vals = _gba_table(gbah, floors, fit)
    except Exception as exc:  # noqa: BLE001 — без GBA лишається оцінка за сусідами
        print(f"GBA недоступний: {str(exc)[:160]}", file=sys.stderr)
        gbah, edges, vals = None, None, None

    def estimate(idx: np.ndarray, exclude_self: bool) -> tuple[np.ndarray, np.ndarray]:
        nb = _neighbor_median(idx, k_idx, xy, area, floors, exclude_self=exclude_self)
        nb = np.where(np.isnan(nb), default[idx], nb)
        if gbah is None:
            return nb, nb
        gp = _gba_floors(gbah, idx, edges, vals)
        mix = np.where(np.isfinite(gp) & (area[idx] >= GBA_MIN_M2), 0.5 * nb + 0.5 * gp, nb)
        return mix, nb

    est, _ = estimate(q_idx, exclude_self=False)
    floors[q_idx] = np.maximum(1, np.round(est))
    src[q_idx] = "est"

    # Перевірка оцінки: ховаємо відому поверховість будівель ≥ 100 м² і передбачаємо її тим самим способом
    pred, pred_nb = estimate(cv, exclude_self=True)
    err = np.abs(np.round(pred) - floors[cv])
    err_nb = np.abs(np.round(pred_nb) - floors[cv])
    base_err = np.abs(1 - floors[cv])
    big = area[cv] >= GBA_MIN_M2
    if gbah is not None:
        gba_rep = {
            "source": GBA_SOURCE, "matched_buildings": int(np.isfinite(gbah).sum()),
            "used_for_estimates": int((np.isfinite(gbah[q_idx]) & (area[q_idx] >= GBA_MIN_M2)).sum()),
            "mae_floors_from_300m2_neighbours_only": round(float(err_nb[big].mean()), 2),
            "mae_floors_from_300m2_with_gba": round(float(err[big].mean()), 2),
        }

    # Модель висоти за виміряними висотами OSM
    fk = np.where(gis_floors >= 1, gis_floors, osm_lv)
    calib = np.isfinite(osm_h) & np.isfinite(fk) & (fk >= MODEL_MIN_FLOORS) & ~osm_pitched
    model = calibrate_model(osm_h[calib], fk[calib])
    mh = model_height(floors, model["a"], model["b"])
    # виміряна висота OSM — якщо узгоджена з поверховістю (інакше це, найімовірніше, інша частина комплексу)
    explicit = np.isfinite(osm_h) & ((src == "est") | (np.abs(osm_h / mh - 1) <= 0.5))
    explicit_h = np.where(explicit, np.round(osm_h, 1), np.nan)

    counts = {s: int((src == s).sum()) for s in SRC}
    report = {
        "sources": {SRC[s]: c for s, c in counts.items()},
        "osm_source": osm["source"],
        "gis_floors_missing": int((gis_floors <= 0).sum()),
        "osm_buildings_with_tags": int(len(osm["lon"])),
        "osm_matched": int(has_osm.sum()),
        "osm_measured_heights": int(np.isfinite(osm_h).sum()),
        "osm_measured_heights_used": int(explicit.sum()),
        "gis_1_floor_corrected_by_osm": int((use_osm & (gis_floors == 1)).sum()),
        "gis_1_floor_large_reestimated": int(suspicious.sum()),
        "estimate_check": {
            "sample": int(len(cv)),
            "mae_floors": round(float(err.mean()), 2),
            "within_1_floor": round(float((err <= 1).mean()), 3),
            "within_2_floors": round(float((err <= 2).mean()), 3),
            "mae_if_all_1_floor": round(float(base_err.mean()), 2),
            "mae_floors_neighbours_only": round(float(err_nb.mean()), 2),
        },
        "gba": gba_rep,
        "model": model,
        "area_defaults": table,
        "osm_license": "© OpenStreetMap contributors, ODbL",
    }
    print(f"Висоти: {report['sources']}; OSM виправив «1 поверх» у {report['gis_1_floor_corrected_by_osm']}; "
          f"оцінка: похибка {report['estimate_check']['mae_floors']} пов. (лише сусіди — "
          f"{report['estimate_check']['mae_floors_neighbours_only']}); модель висоти h = {model['a']} + {model['b']}·f "
          f"(n={model['sample']}, CV {model['cv_mae_m']} м проти {model['cv_mae_m_if_3m_per_floor']} м для «× 3 м») "
          f"— {time.time() - t:.0f} с")
    return floors.astype(int), explicit_h, src, report
