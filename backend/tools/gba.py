"""Висоти будівель з GlobalBuildingAtlas (GBA, TUM, 2025) — додаткова ознака для оцінки поверховості.

GBA.LoD1 — відкритий світовий набір контурів будівель з висотами, оціненими нейромережею за супутниковими знімками
PlanetScope (Zhu et al., ESSD 17, 6647, 2025; doi:10.14459/2025mp1782307). Копія в Parquet — на Source Cooperative
(`s3://us-west-2.opendata.source.coop/tge-labs/globalbuildingatlas-lod1/`, тайли 5°×5°), читається анонімно:
для Києва потрібні лише групи рядків тайла e030_n55_e035_n50, що перетинають межі міста (≈430 тис. контурів, ≈10 с).

Звірка з ГІС Києва (20.12.2026): висоти GBA систематично занижені для багатоповерхівок (≈2,2 м на поверх для 6+
поверхів), тож самі по собі вони гірші за оцінку за сусідами. Але після калібрування (висота GBA → медіанна
поверховість відомих будівель) і усереднення з оцінкою за сусідами похибка для слідів від 300 м² падає на ~17 %
(див. tools/heights.py і meta.json → heights.estimate_check).

Ліцензія GBA.LoD1 — CC BY-NC 4.0 (некомерційне використання з посиланням на авторів). Двійник — некомерційний
відкритий проєкт; для комерційного розгортання тайли треба перебудувати без GBA: `build_buildings --no-gba`.
"""
from __future__ import annotations

import math
import time

import numpy as np

from app.config import BASE_DIR, settings

CACHE = BASE_DIR.parent / "data" / "gba_kyiv.parquet"
GBA_TILE = "us-west-2.opendata.source.coop/tge-labs/globalbuildingatlas-lod1/e030_n55_e035_n50.parquet"
SOURCE = "GlobalBuildingAtlas LoD1 (Zhu et al., TUM, 2025; CC BY-NC 4.0), Source Cooperative"


def _download():
    import pyarrow as pa
    import pyarrow.compute as pc
    import pyarrow.fs as pafs
    import pyarrow.parquet as pq

    fs = pafs.S3FileSystem(anonymous=True, region="us-west-2")
    w, s, e, n = settings.kyiv_bbox
    f = pq.ParquetFile(GBA_TILE, filesystem=fs)
    md = f.metadata
    groups = []
    for i in range(md.num_row_groups):
        rg = md.row_group(i)
        st = {rg.column(j).path_in_schema: rg.column(j).statistics for j in range(rg.num_columns)}
        if st["bbox.xmin"].min < e and st["bbox.xmax"].max > w and st["bbox.ymin"].min < n and st["bbox.ymax"].max > s:
            groups.append(i)
    t = time.time()
    tabs = []
    for k in range(0, len(groups), 8):
        tab = f.read_row_groups(groups[k:k + 8], columns=["height", "bbox", "geometry"])
        b = tab["bbox"]
        m = pc.and_(pc.and_(pc.less(pc.struct_field(b, "xmin"), e), pc.greater(pc.struct_field(b, "xmax"), w)),
                    pc.and_(pc.less(pc.struct_field(b, "ymin"), n), pc.greater(pc.struct_field(b, "ymax"), s)))
        tabs.append(tab.filter(m).select(["height", "geometry"]))
    out = pa.concat_tables(tabs)
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(out, CACHE)
    print(f"GBA: {out.num_rows} контурів з висотами в межах Києва за {time.time() - t:.0f} с")


def gba_heights(geoms: np.ndarray, refresh: bool = False) -> np.ndarray:
    """Висота GBA для кожної будівлі ГІС (м): середня за площею серед контурів GBA, центр яких у контурі ГІС; NaN — немає."""
    import pyarrow.parquet as pq
    import shapely

    if refresh or not CACHE.exists():
        _download()
    tab = pq.read_table(CACHE)
    g = shapely.from_wkb(tab["geometry"].to_numpy(zero_copy_only=False))
    h = tab["height"].to_numpy()
    tree = shapely.STRtree(geoms)
    gi, bi = tree.query(shapely.centroid(g), predicate="within")
    k = math.cos(math.radians(50.45))
    a = shapely.area(g[gi]) * k
    num = np.bincount(bi, weights=h[gi] * a, minlength=len(geoms))
    den = np.bincount(bi, weights=a, minlength=len(geoms))
    return np.where(den > 0, num / np.maximum(den, 1e-18), np.nan)
