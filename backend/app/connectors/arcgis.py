"""Конектор до ГІС Києва (ArcGIS Enterprise 12.x, папка KYIV_API).

Перевірено 18.12.2026: сервіси stiykist, transport_public, Prozorro_public,
Адреси_полі, Адреси, Транспорт, Trade_api, Виборчі_округи відкриті без токена,
підтримують `f=geojson` і перепроєкцію `outSR=4326`; maxRecordCount = 2000.
"""
from __future__ import annotations

import math
from typing import Any

import httpx

from ..cache import cache
from ..config import settings
from ..privacy import clean_features
from .base import Bbox, Connector, ConnectorError, FetchContext

PAGE = 2000


def tile_to_bbox(z: int, x: int, y: int) -> Bbox:
    n = 2.0**z

    def lat(yy: float) -> float:
        return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * yy / n))))

    return (x / n * 360.0 - 180.0, lat(y + 1), (x + 1) / n * 360.0 - 180.0, lat(y))


class ArcGISConnector(Connector):
    def _layer_ids(self) -> list[int]:
        if "layers" in self.params:
            return [int(i) for i in self.params["layers"]]
        return [int(self.params["layer"])]

    def _url(self, layer_id: int) -> str:
        base = self.params.get("base_url") or settings.arcgis_base
        return f"{base}/{self.params['service']}/FeatureServer/{layer_id}/query"

    async def _query_layer(self, client: httpx.AsyncClient, layer_id: int, bbox: Bbox | None) -> list[dict]:
        out_fields = self.params.get("out_fields")
        base_q: dict[str, Any] = {
            "where": self.params.get("where", "1=1"),
            "outFields": ",".join(out_fields) if out_fields else "*",
            "outSR": 4326,
            "geometryPrecision": 6,
            "f": "geojson",
            "resultRecordCount": PAGE,
        }
        if bbox:
            base_q.update(
                geometry=",".join(f"{v:.6f}" for v in bbox),
                geometryType="esriGeometryEnvelope",
                inSR=4326,
                spatialRel="esriSpatialRelIntersects",
            )
        max_features = int(self.params.get("max_features", 20000))
        features: list[dict] = []
        offset = 0
        while len(features) < max_features:
            q = dict(base_q, resultOffset=offset)
            r = await client.get(self._url(layer_id), params=q)
            r.raise_for_status()
            payload = r.json()
            if "error" in payload:
                raise ConnectorError(f"ArcGIS error: {payload['error']}")
            batch = payload.get("features", [])
            features.extend(clean_features(batch))
            exceeded = payload.get("exceededTransferLimit") or (payload.get("properties") or {}).get("exceededTransferLimit")
            if not exceeded or not batch:
                break
            offset += len(batch)
        return features[:max_features]

    async def fetch_by_id(self, objectid: int) -> dict | None:
        """Повний запис одного об'єкта (атрибути на вимогу для легких векторних тайлів)."""
        key = f"arcgis:{self.layer['id']}:oid:{objectid}"
        cached = cache.get(key)
        if cached is not None:
            return cached
        out_fields = self.params.get("out_fields")
        q = {"where": f"objectid={int(objectid)}", "outFields": ",".join(out_fields) if out_fields else "*",
             "outSR": 4326, "geometryPrecision": 7, "f": "geojson"}
        async with httpx.AsyncClient(timeout=settings.http_timeout_s) as client:
            r = await client.get(self._url(self._layer_ids()[0]), params=q)
            r.raise_for_status()
            payload = r.json()
        if "error" in payload:
            raise ConnectorError(f"ArcGIS error: {payload['error']}")
        feats = payload.get("features") or []
        if not feats:
            return None
        f = clean_features(feats[:1])[0]
        f.setdefault("properties", {})["_layer"] = self.layer["id"]
        cache.set(key, f, settings.cache_ttl_s)
        return f

    async def fetch_live(self, ctx: FetchContext) -> dict:
        bbox = tile_to_bbox(*ctx.tile) if ctx.tile else ctx.bbox
        key = f"arcgis:{self.layer['id']}:{ctx.tile or bbox}"
        cached = cache.get(key)
        if cached is not None:
            return cached
        features: list[dict] = []
        async with httpx.AsyncClient(timeout=settings.http_timeout_s) as client:
            for lid in self._layer_ids():
                for f in await self._query_layer(client, lid, bbox):
                    f.setdefault("properties", {})["_sublayer"] = lid
                    f["properties"]["_layer"] = self.layer["id"]
                    features.append(f)
        fc = {"type": "FeatureCollection", "features": features}
        cache.set(key, fc, settings.cache_ttl_s)
        return fc
