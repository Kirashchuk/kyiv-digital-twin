"""Базовий контракт конектора.

Кожне джерело даних (реальне API або заглушка) реалізує `Connector.fetch_live()`
і, за потреби, `fetch_stub()`. Режим шару (`live` / `auto` / `stub`) вирішує,
що викликати. Відповідь завжди загорнута в `LayerResult`, щоб інтерфейс
показував користувачу походження даних: реальні, синтетичні чи резервні.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from ..config import settings

log = logging.getLogger("kdt.connectors")

Bbox = tuple[float, float, float, float]  # (minLon, minLat, maxLon, maxLat), WGS84


@dataclass
class FetchContext:
    bbox: Bbox | None = None
    tile: tuple[int, int, int] | None = None  # (z, x, y)
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass
class LayerResult:
    layer_id: str
    mode_used: str            # live | stub | fallback
    data: Any                 # GeoJSON FeatureCollection або довільний JSON
    source_name: str
    source_url: str | None
    synthetic: bool
    fetched_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat(timespec="seconds"))
    error: str | None = None
    feature_count: int | None = None

    def to_dict(self) -> dict[str, Any]:
        if self.feature_count is None and isinstance(self.data, dict) and self.data.get("type") == "FeatureCollection":
            self.feature_count = len(self.data.get("features", []))
        return {
            "layer_id": self.layer_id,
            "mode_used": self.mode_used,
            "synthetic": self.synthetic,
            "source_name": self.source_name,
            "source_url": self.source_url,
            "fetched_at": self.fetched_at,
            "feature_count": self.feature_count,
            "error": self.error,
            "data": self.data,
        }


class ConnectorError(RuntimeError):
    pass


class Connector:
    """Базовий клас. `layer` — словник з catalog.yaml."""

    #: чи має конектор реальне джерело (False для чистих заглушок)
    has_live: bool = True

    def __init__(self, layer: dict[str, Any]):
        self.layer = layer
        self.params: dict[str, Any] = layer.get("params") or {}

    async def fetch_live(self, ctx: FetchContext) -> Any:  # pragma: no cover - абстрактний
        raise NotImplementedError

    async def fetch_stub(self, ctx: FetchContext) -> Any:
        from .stubs import generate_stub

        generator = self.params.get("generator") or self.layer["id"]
        return generate_stub(generator, ctx, self.layer)

    async def fetch(self, ctx: FetchContext) -> LayerResult:
        mode = self.layer.get("mode", "auto")
        if settings.force_stub and mode != "live":
            mode = "stub"
        if not self.has_live:
            mode = "stub"
        meta = dict(
            layer_id=self.layer["id"],
            source_name=self.layer.get("source_name", ""),
            source_url=self.layer.get("source_url"),
        )
        if mode == "stub":
            return LayerResult(mode_used="stub", data=await self.fetch_stub(ctx), synthetic=True, **meta)
        try:
            data = await self.fetch_live(ctx)
            return LayerResult(mode_used="live", data=data, synthetic=False, **meta)
        except Exception as exc:  # noqa: BLE001 — будь-який збій джерела
            log.warning("live fetch failed for %s: %s", self.layer["id"], exc)
            if mode == "live":
                return LayerResult(mode_used="live", data=None, synthetic=False, error=str(exc), **meta)
            return LayerResult(
                mode_used="fallback", data=await self.fetch_stub(ctx), synthetic=True, error=str(exc), **meta
            )
