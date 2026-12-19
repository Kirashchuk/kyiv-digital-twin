"""Експорт даних для статичної демо-версії (GitHub Pages, без API-шлюзу).

* catalog.json — каталог шарів разом з параметрами конекторів (браузер сам
  звертається до ГІС Києва та Open-Meteo, бо вони дозволяють CORS);
* знімки джерел без CORS (Портал даних Києва) — layer_<id>.json з датою; точкові шари зі `snapshot`
  у каталозі (напр. майданчики) натомість пише tools/build_points.py у snapshots/points/.

Запуск: .venv/bin/python -m tools.export_static ../frontend/public/static-data [--catalog-only]
(--catalog-only — оновити лише catalog.json, не чіпаючи знімків Порталу даних)
"""
from __future__ import annotations

import asyncio
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from app.connectors.base import FetchContext
from app.connectors.registry import connector_for, load_catalog

SNAPSHOT_CONNECTORS = {"ckan", "portal_file"}
STAMPS = {"exported_at", "snapshot_at", "fetched_at"}


def write_if_changed(path: Path, obj: dict) -> bool:
    """Пише файл, лише якщо змінилися дані (без урахування міток часу): нічне оновлення без порожніх комітів."""
    if path.exists():
        old = json.loads(path.read_text(encoding="utf-8"))
        strip = lambda d: {k: v for k, v in d.items() if k not in STAMPS}  # noqa: E731
        if strip(old) == strip(json.loads(json.dumps(obj, ensure_ascii=False))):
            return False
    path.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")
    return True


async def main(out: Path, catalog_only: bool = False) -> None:
    out.mkdir(parents=True, exist_ok=True)
    cat = load_catalog()
    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    write_if_changed(out / "catalog.json", {**cat, "exported_at": stamp})
    if catalog_only:
        return
    for layer in cat["layers"]:
        if layer["connector"] not in SNAPSHOT_CONNECTORS or layer.get("snapshot"):
            continue  # шари з власним знімком (snapshot у каталозі) будує tools/build_points.py
        res = await connector_for(layer["id"]).fetch(FetchContext())
        if res.mode_used != "live":
            raise SystemExit(f"{layer['id']}: джерело недоступне ({res.error}) — знімок не створено")
        d = res.to_dict()
        d["snapshot_at"] = stamp
        changed = write_if_changed(out / f"layer_{layer['id']}.json", d)
        print(layer["id"], d["feature_count"] if d["feature_count"] is not None else d["data"].get("count"), "" if changed else "(без змін)")


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    asyncio.run(main(Path(args[0] if args else "../frontend/public/static-data"), "--catalog-only" in sys.argv))
