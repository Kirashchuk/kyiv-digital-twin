"""Стан повітряної тривоги в Києві: alerts.in.ua, IoT-ендпойнт (один символ на регіон).

Потрібен токен (форма https://alerts.in.ua/api-request), змінна середовища KDT_ALERTS_IN_UA_TOKEN.
Без токена шар лишається заглушкою. Відповідь джерела: "A" — тривога, "P" — у частині області, "N" — немає.
Ліміт джерела ~10 запитів на хвилину з IP, тому кеш 30 с. Документація: https://devs.alerts.in.ua/
"""
from __future__ import annotations

from datetime import datetime, timezone

import httpx

from ..cache import cache
from ..config import settings
from .base import Connector, FetchContext

URL = "https://api.alerts.in.ua/v1/iot/active_air_raid_alerts/{uid}.json"
TTL_S = 30


class AlertsInUaConnector(Connector):
    @property
    def has_live(self) -> bool:  # type: ignore[override]
        return bool(settings.alerts_in_ua_token)

    async def fetch_live(self, ctx: FetchContext):
        uid = str(self.params.get("uid", 31))  # 31 — м. Київ у довіднику alerts.in.ua
        key = f"alerts_in_ua:{uid}"
        hit = cache.get(key)
        if hit is not None:
            return hit
        async with httpx.AsyncClient(timeout=min(settings.http_timeout_s, 10)) as client:
            r = await client.get(URL.format(uid=uid), headers={"Authorization": f"Bearer {settings.alerts_in_ua_token}"})
            r.raise_for_status()
            status = str(r.json())
        data = {"region": "м. Київ", "uid": uid, "status": status, "active": status == "A", "partial": status == "P",
                "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        cache.set(key, data, TTL_S)
        return data
