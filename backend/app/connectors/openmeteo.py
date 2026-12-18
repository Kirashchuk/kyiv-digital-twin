"""Open-Meteo: поточна погода і модельна якість повітря (CAMS Europe) без ключа."""
from __future__ import annotations

import httpx

from ..cache import cache
from ..config import settings
from .base import Connector, FetchContext

FORECAST = "https://api.open-meteo.com/v1/forecast"
AIR = "https://air-quality-api.open-meteo.com/v1/air-quality"
KYIV = (50.4501, 30.5234)


def _grid(n: int = 5) -> list[tuple[float, float]]:
    minx, miny, maxx, maxy = settings.kyiv_bbox
    pts = []
    for i in range(n):
        for j in range(n):
            pts.append((miny + (maxy - miny) * (i + 0.5) / n, minx + (maxx - minx) * (j + 0.5) / n))
    return pts


class OpenMeteoConnector(Connector):
    async def fetch_live(self, ctx: FetchContext):
        kind = self.params.get("kind", "weather")
        key = f"openmeteo:{kind}"
        if (hit := cache.get(key)) is not None:
            return hit
        async with httpx.AsyncClient(timeout=settings.http_timeout_s) as client:
            if kind == "weather":
                r = await client.get(FORECAST, params={
                    "latitude": KYIV[0], "longitude": KYIV[1], "timezone": "Europe/Kyiv",
                    "current": "temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,"
                               "wind_speed_10m,wind_direction_10m,cloud_cover,shortwave_radiation",
                    "daily": "sunrise,sunset,shortwave_radiation_sum", "forecast_days": 1,
                })
                r.raise_for_status()
                data = r.json()
            else:
                pts = _grid()
                r = await client.get(AIR, params={
                    "latitude": ",".join(f"{p[0]:.4f}" for p in pts),
                    "longitude": ",".join(f"{p[1]:.4f}" for p in pts),
                    "current": "european_aqi,pm2_5,pm10,nitrogen_dioxide,ozone", "timezone": "Europe/Kyiv",
                })
                r.raise_for_status()
                rows = r.json()
                rows = rows if isinstance(rows, list) else [rows]
                feats = []
                for (lat, lon), row in zip(pts, rows):
                    feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]},
                                  "properties": dict(row.get("current", {}), _layer=self.layer["id"])})
                data = {"type": "FeatureCollection", "features": feats}
        cache.set(key, data, int(self.layer.get("refresh_s", 900)))
        return data
