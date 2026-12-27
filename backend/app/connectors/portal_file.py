"""Ресурс-файл Порталу даних Києва (CSV або JSON-масив) з координатами → GeoJSON.

Підходить для наборів, що публікуються файлами з полями широти/довготи
(напр. «Дані про дитячі, спортивні та інші майданчики…»). Адреса ресурсу —
у паспорті набору на data.kyivcity.gov.ua (кнопка «Завантажити ресурс»).
"""
from __future__ import annotations

import csv
import io

import httpx

from ..cache import cache
from ..config import settings
from ..privacy import clean_features
from .base import Connector, FetchContext


def _num(v) -> float | None:
    try:
        return float(str(v).replace(",", "."))
    except (TypeError, ValueError):
        return None


class PortalFileConnector(Connector):
    async def fetch_live(self, ctx: FetchContext):
        key = f"portal_file:{self.layer['id']}"
        if (hit := cache.get(key)) is not None:
            return hit
        async with httpx.AsyncClient(timeout=max(settings.http_timeout_s, 60), follow_redirects=True) as client:
            r = await client.get(self.params["url"])
            r.raise_for_status()
        fmt = self.params.get("format", "csv")
        if fmt == "csv":
            rows = list(csv.DictReader(io.StringIO(r.content.decode("utf-8-sig"))))
        else:
            rows = r.json()
            rows = rows if isinstance(rows, list) else rows.get("data", [])
        lat_f, lon_f = self.params.get("lat_field", "lat"), self.params.get("lon_field", "lon")
        keep = self.params.get("fields")
        feats = []
        for row in rows:
            lat, lon = _num(row.get(lat_f)), _num(row.get(lon_f))
            if lat is None or lon is None or not (50.0 < lat < 51.0 and 30.0 < lon < 31.2):
                continue  # порожні або явно хибні координати
            props = {k: (None if v in ("null", "") else v) for k, v in row.items()
                     if (keep is None or k in keep)}
            props["_layer"] = self.layer["id"]
            feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": props})
        data = {"type": "FeatureCollection", "features": clean_features(feats)}
        cache.set(key, data, settings.cache_ttl_s)
        return data
