"""Положення транспорту в реальному часі (GTFS-RT у JSON від КП «Київпастранс»/ДТІ).

Префікс routeId / vehicle.id: 1 — трамвай, 2 — тролейбус, 3 — автобус
(за паспортом набору на Порталі даних Києва).
"""
from __future__ import annotations

import httpx

from ..config import settings
from .base import Connector, FetchContext

KIND = {"1": "tram", "2": "trolleybus", "3": "bus"}


def _decode(r: httpx.Response):
    """Фід віддає бінарний GTFS-RT (application/x-protobuf); JSON — запасний варіант."""
    ctype = r.headers.get("content-type", "")
    body = r.content
    if "json" in ctype or body[:1] in (b"{", b"["):
        return r.json()
    from google.protobuf.json_format import MessageToDict
    from google.transit import gtfs_realtime_pb2

    msg = gtfs_realtime_pb2.FeedMessage()
    msg.ParseFromString(body)
    return MessageToDict(msg)


def _entities(payload):
    if isinstance(payload, dict):
        for key in ("entity", "entities", "data", "result"):
            if isinstance(payload.get(key), list):
                return payload[key]
        return [payload]
    return payload if isinstance(payload, list) else []


class RealtimeVehiclesConnector(Connector):
    async def fetch_live(self, ctx: FetchContext):
        async with httpx.AsyncClient(timeout=min(settings.http_timeout_s, 10)) as client:
            r = await client.get(self.params["url"])
            r.raise_for_status()
            payload = _decode(r)
        feats = []
        for ent in _entities(payload):
            v = ent.get("vehicle") or {}
            pos = v.get("position") or {}
            lat, lon = pos.get("latitude"), pos.get("longitude")
            if lat is None or lon is None:
                continue
            route = str((v.get("trip") or {}).get("routeId") or v.get("routeId") or "")
            feats.append({
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [float(lon), float(lat)]},
                "properties": {
                    # стабільний id — для плавного руху між оновленнями (інтерполяція по кожній одиниці)
                    "id": (v.get("vehicle") or {}).get("id") or ent.get("id"),
                    "route": route or None,
                    "label": (v.get("vehicle") or {}).get("label") or v.get("label"),
                    "kind": KIND.get(route[:1], "other"),
                    "bearing": pos.get("bearing"),
                    "speed_ms": pos.get("speed"),
                    "timestamp": v.get("timestamp"),
                    "_layer": self.layer["id"],
                },
            })
        if not feats:
            raise ValueError("realtime feed returned no vehicle positions")
        return {"type": "FeatureCollection", "features": feats}
