"""Реєстр конекторів і завантаження каталогу шарів."""
from __future__ import annotations

from functools import lru_cache
from typing import Any

import yaml

from ..config import settings
from .alerts import AlertsInUaConnector
from .arcgis import ArcGISConnector
from .base import Connector, FetchContext
from .ckan import CkanConnector
from .openmeteo import OpenMeteoConnector
from .portal_file import PortalFileConnector
from .realtime import RealtimeVehiclesConnector


class StubConnector(Connector):
    has_live = False


class ParticipationConnector(Connector):
    async def fetch_live(self, ctx: FetchContext):
        from ..participation import store

        with store.connect() as conn:
            return store.as_geojson(conn)


CONNECTORS: dict[str, type[Connector]] = {
    "alerts_in_ua": AlertsInUaConnector,
    "arcgis": ArcGISConnector,
    "ckan": CkanConnector,
    "openmeteo": OpenMeteoConnector,
    "realtime_vehicles": RealtimeVehiclesConnector,
    "participation": ParticipationConnector,
    "portal_file": PortalFileConnector,
    "stub": StubConnector,
}


@lru_cache
def load_catalog() -> dict[str, Any]:
    with open(settings.catalog_path, encoding="utf-8") as fh:
        return yaml.safe_load(fh)


def get_layer(layer_id: str) -> dict[str, Any]:
    for layer in load_catalog()["layers"]:
        if layer["id"] == layer_id:
            return layer
    raise KeyError(layer_id)


def connector_for(layer_id: str) -> Connector:
    layer = get_layer(layer_id)
    return CONNECTORS[layer["connector"]](layer)
