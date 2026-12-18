"""Простий TTL-кеш у пам'яті. У продуктиві замінюється на Redis (див. docs/ARCHITECTURE.md)."""
from __future__ import annotations

import time
from typing import Any


class TTLCache:
    def __init__(self) -> None:
        self._data: dict[str, tuple[float, Any]] = {}

    def get(self, key: str) -> Any | None:
        item = self._data.get(key)
        if item is None:
            return None
        expires, value = item
        if expires < time.time():
            self._data.pop(key, None)
            return None
        return value

    def set(self, key: str, value: Any, ttl_s: int) -> None:
        self._data[key] = (time.time() + ttl_s, value)

    def clear(self) -> None:
        self._data.clear()


cache = TTLCache()
