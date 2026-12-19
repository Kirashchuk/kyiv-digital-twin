"""Налаштування платформи (змінні середовища з префіксом KDT_)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent


@dataclass
class Settings:
    catalog_path: Path = field(default_factory=lambda: Path(os.getenv("KDT_CATALOG", BASE_DIR / "catalog.yaml")))
    db_path: Path = field(default_factory=lambda: Path(os.getenv("KDT_DB", BASE_DIR.parent / "data" / "twin.sqlite")))
    arcgis_base: str = os.getenv("KDT_ARCGIS_BASE", "https://gis.kyivcity.gov.ua/server/rest/services/KYIV_API")
    ckan_base: str = os.getenv("KDT_CKAN_BASE", "https://data.kyivcity.gov.ua/api/action")
    http_timeout_s: float = float(os.getenv("KDT_HTTP_TIMEOUT", "25"))
    cache_ttl_s: int = int(os.getenv("KDT_CACHE_TTL", "3600"))
    # Примусово вимкнути всі реальні джерела (офлайн-демо, тести)
    force_stub: bool = os.getenv("KDT_FORCE_STUB", "0") == "1"
    # Токени для джерел, що вимагають реєстрації (не зберігати в git!)
    kyiv_air_alert_token: str | None = os.getenv("KDT_KYIV_AIR_ALERT_TOKEN")
    # alerts.in.ua (стан тривоги в Києві): токен за формою https://alerts.in.ua/api-request
    alerts_in_ua_token: str | None = os.getenv("KDT_ALERTS_IN_UA_TOKEN")
    cors_origins: tuple[str, ...] = tuple(os.getenv("KDT_CORS", "http://localhost:5173,http://127.0.0.1:5173").split(","))
    # Центр і межі Києва (WGS84)
    kyiv_bbox: tuple[float, float, float, float] = (30.2394, 50.2130, 30.8257, 50.5908)


settings = Settings()
