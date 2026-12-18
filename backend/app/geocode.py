"""Пошук адреси через геокодер ГІС Києва (KYIV_API/Адреси/FeatureServer/0, поле full_addr).

Формат у ГІС: «Шевченківський район, вулиця Хрещатик, 22». Запит користувача «Хрещатик 22» перетворюється
на шаблон «%ХРЕЩАТИК, 22%» (номер — після коми); без номера шукається лише назва вулиці.
"""
from __future__ import annotations

import re

import httpx

from .cache import cache
from .config import settings

URL = f"{settings.arcgis_base}/Адреси/FeatureServer/0/query"
_ALLOWED = re.compile(r"[^0-9A-Za-zА-Яа-яІіЇїЄєҐґ'’ʼ\-\s,./]")


def build_where(q: str) -> str:
    q = _ALLOWED.sub(" ", q).replace("’", "'").replace("ʼ", "'")
    q = re.sub(r"\s+", " ", q).strip(" ,")
    m = re.match(r"^(.*?)[\s,]+(\d+[\w\-/]*)$", q)
    street, number = (m.group(1).strip(" ,"), m.group(2)) if m else (q, "")
    street = re.sub(r"^(вулиця|вул\.?|проспект|просп\.?|бульвар|бул\.?|провулок|пров\.?|площа|пл\.?)\s+", "", street, flags=re.I)
    pattern = f"%{street}, {number}%" if number else f"%{street}%"
    pattern = pattern.replace("'", "''")
    return f"UPPER(full_addr) LIKE UPPER('{pattern}')"


def short_label(full: str) -> str:
    """«м. Київ, Шевченківський район, вулиця Хрещатик, 22» → «вулиця Хрещатик, 22»."""
    parts = [p for p in full.split(", ") if p != "Україна" and not p.startswith("м. ") and not p.endswith(" район")]
    return ", ".join(parts) or full


async def search_address(q: str, limit: int = 8) -> list[dict]:
    where = build_where(q)
    key = f"geocode:{where}:{limit}"
    cached = cache.get(key)
    if cached is not None:
        return cached
    params = {"where": where, "outFields": "full_addr,full_addr_short,district1", "outSR": 4326,
              "f": "geojson", "resultRecordCount": max(limit * 3, 20)}
    async with httpx.AsyncClient(timeout=settings.http_timeout_s) as client:
        r = await client.get(URL, params=params)
        r.raise_for_status()
        payload = r.json()
    if "error" in payload:
        raise RuntimeError(f"ArcGIS: {payload['error']}")
    out = []
    for f in payload.get("features", []):
        p, g = f.get("properties") or {}, f.get("geometry") or {}
        if g.get("type") != "Point":
            continue
        full = p.get("full_addr") or ""
        out.append({"label": short_label(full), "district": p.get("district1"),
                    "full": full, "lon": g["coordinates"][0], "lat": g["coordinates"][1]})
    out.sort(key=lambda a: (len(a["label"]), a["label"]))  # точний номер раніше за «100», «10-А»
    out = out[:limit]
    cache.set(key, out, settings.cache_ttl_s)
    return out
