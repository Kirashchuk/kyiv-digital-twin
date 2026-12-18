"""Експорт даних для статичної демо-версії (GitHub Pages, без API-шлюзу).

* catalog.json — каталог шарів разом з параметрами конекторів (браузер сам
  звертається до ГІС Києва та Open-Meteo, бо вони дозволяють CORS);
* знімки джерел без CORS (Портал даних Києва) — layer_<id>.json з датою.

Запуск: .venv/bin/python -m tools.export_static ../frontend/public/static-data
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


async def main(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    cat = load_catalog()
    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    (out / "catalog.json").write_text(json.dumps({**cat, "exported_at": stamp}, ensure_ascii=False), encoding="utf-8")
    for layer in cat["layers"]:
        if layer["connector"] not in SNAPSHOT_CONNECTORS:
            continue
        res = await connector_for(layer["id"]).fetch(FetchContext())
        if res.mode_used != "live":
            raise SystemExit(f"{layer['id']}: джерело недоступне ({res.error}) — знімок не створено")
        d = res.to_dict()
        d["snapshot_at"] = stamp
        (out / f"layer_{layer['id']}.json").write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
        print(layer["id"], d["feature_count"] if d["feature_count"] is not None else d["data"].get("count"))


if __name__ == "__main__":
    asyncio.run(main(Path(sys.argv[1] if len(sys.argv) > 1 else "../frontend/public/static-data")))
