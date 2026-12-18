"""Портал даних Києва (data.kyivcity.gov.ua): CKAN-сумісний API /api/action/*."""
from __future__ import annotations

import httpx

from ..cache import cache
from ..config import settings
from .base import Connector, FetchContext


class CkanConnector(Connector):
    async def fetch_live(self, ctx: FetchContext):
        key = "ckan:catalog"
        if (hit := cache.get(key)) is not None:
            return hit
        async with httpx.AsyncClient(timeout=settings.http_timeout_s) as client:
            r = await client.get(f"{settings.ckan_base}/package_search", params={"rows": self.params.get("rows", 200)})
            r.raise_for_status()
            res = r.json()["result"]
        items = [
            {
                "name": p.get("name"),
                "title": p.get("title"),
                "category": p.get("category"),
                "modified": p.get("metadata_modified"),
                "url": f"https://data.kyivcity.gov.ua/dataset/{p.get('name')}",
                "resources": len(p.get("resources") or []),
            }
            for p in res.get("results", [])
        ]
        data = {"count": res.get("count"), "items": items}
        cache.set(key, data, settings.cache_ttl_s)
        return data
