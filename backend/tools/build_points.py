"""Компактні знімки точкових шарів (укриття, пункти незламності, бювети, метро, зупинки, оренда, майданчики).

Раніше кожне відкриття сайту вантажило ці шари з ГІС Києва як GeoJSON сторінками по 2000 об'єктів:
лише укриття — 3 запити і ≈250 КБ стиснутого JSON (2,9 МБ на розбір у браузері). Тепер інструмент
один раз вивантажує кожен шар тим самим конектором, що й API-шлюз, і пише один файл
`frontend/public/snapshots/points/<id>.json` з датою знімка у форматі `kdt-points/1`:

* координати — цілі числа з кроком 1e-6° (≈0,1 м), дельти між сусідніми точками; точки впорядковано
  за кривою Мортона, тож сусіди в масиві близькі й на карті, а дельти короткі;
* атрибути — по стовпцях; рядки, що часто повторюються (район, тип, власник), — словник і індекси;
  `objectid` — дельти;
* `_sublayer` (номер шару ГІС для шарів з кількох підшарів, як оренда) — теж стовпець.

Обидві версії сайту (локальна з API-шлюзом і статична на GitHub Pages) беруть ці файли напряму,
як знімок маршрутів і тайли будівель. Шари з цим знімком позначені в catalog.yaml як
`snapshot: {url: snapshots/points/<id>.json, format: points}`.

Запуск: .venv/bin/python -m tools.build_points [id …]   (без аргументів — усі шари зі `snapshot.format: points`)
"""
from __future__ import annotations

import asyncio
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.config import BASE_DIR
from app.connectors.base import FetchContext
from app.connectors.registry import connector_for, load_catalog

PUBLIC = BASE_DIR.parent.parent / "frontend" / "public"
FORMAT = "kdt-points/1"
SCALE = 1_000_000            # координати — цілі числа з кроком 1e-6°
# Межі для кривої Мортона (трохи ширші за Київ): 16 біт на вісь ≈ 1,1 м кроку — досить для порядку.
X0, Y0, SPAN = 30.0, 50.0, 1.0


def _morton(lon: float, lat: float) -> int:
    x = max(0, min(65535, int((lon - X0) / SPAN * 65535)))
    y = max(0, min(65535, int((lat - Y0) / SPAN * 65535)))
    z = 0
    for i in range(16):
        z |= ((x >> i) & 1) << (2 * i) | ((y >> i) & 1) << (2 * i + 1)
    return z


def _deltas(values: list[int]) -> list[int]:
    return [v - values[i - 1] if i else v for i, v in enumerate(values)]


def encode(layer: dict[str, Any], features: list[dict], snapshot_at: str) -> dict[str, Any]:
    """GeoJSON-точки → компактний стовпцевий знімок (див. опис модуля)."""
    pts = []
    for f in features:
        g = f.get("geometry") or {}
        if g.get("type") != "Point" or not g.get("coordinates"):
            continue
        lon, lat = g["coordinates"][:2]
        if lon is None or lat is None:
            continue
        pts.append((round(lon * SCALE), round(lat * SCALE), f.get("properties") or {}))
    pts.sort(key=lambda p: _morton(p[0] / SCALE, p[1] / SCALE))

    keys: list[str] = []
    for _, _, p in pts:
        for k in p:
            if k != "_layer" and k not in keys:
                keys.append(k)
    props: dict[str, Any] = {}
    for k in keys:
        vals = [p.get(k) for _, _, p in pts]
        if k == "objectid" and all(isinstance(v, int) for v in vals):
            props[k] = {"delta": _deltas(vals)}
            continue
        uniq = list(dict.fromkeys(vals))
        if len(uniq) <= len(vals) / 2:
            idx = {v: i for i, v in enumerate(uniq)}
            props[k] = {"dict": uniq, "idx": [idx[v] for v in vals]}
        else:
            props[k] = vals
    return {
        "format": FORMAT,
        "layer": layer["id"],
        "title": layer["title"],
        "snapshot_at": snapshot_at,
        "source_name": layer.get("source_name"),
        "source_url": layer.get("source_url"),
        "count": len(pts),
        "scale": SCALE,
        "x": _deltas([p[0] for p in pts]),
        "y": _deltas([p[1] for p in pts]),
        "props": props,
    }


def _changed(path: Path, snap: dict[str, Any]) -> bool:
    """Чи змінилися самі дані (без snapshot_at): нічне оновлення не робить порожніх комітів."""
    if not path.exists():
        return True
    try:
        old = json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        return True
    strip = lambda d: {k: v for k, v in d.items() if k != "snapshot_at"}  # noqa: E731
    return strip(old) != strip(json.loads(json.dumps(snap, ensure_ascii=False)))


async def build(ids: list[str]) -> None:
    cat = load_catalog()
    layers = [l for l in cat["layers"] if (l.get("snapshot") or {}).get("format") == "points"]
    if ids:
        layers = [l for l in layers if l["id"] in ids]
    if not layers:
        raise SystemExit("Немає шарів зі snapshot.format: points (див. catalog.yaml)")
    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    for layer in layers:
        res = await connector_for(layer["id"]).fetch(FetchContext())
        if res.mode_used != "live":
            print(f"{layer['id']}: джерело недоступне ({res.error}) — старий знімок лишається", file=sys.stderr)
            continue
        snap = encode(layer, res.data.get("features", []), stamp)
        out = PUBLIC / layer["snapshot"]["url"]
        out.parent.mkdir(parents=True, exist_ok=True)
        text = json.dumps(snap, ensure_ascii=False, separators=(",", ":"))
        changed = _changed(out, snap)
        if changed:
            out.write_text(text, encoding="utf-8")
        print(f"{layer['id']}: {snap['count']} точок, {len(text.encode()) // 1024} КБ → {out.relative_to(PUBLIC)}"
              + ("" if changed else " (без змін)"))


if __name__ == "__main__":
    asyncio.run(build(sys.argv[1:]))
