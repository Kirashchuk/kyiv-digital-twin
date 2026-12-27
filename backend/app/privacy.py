"""Контакти людей у відкритих реєстрах: у вільний текст («доступ для візка», «власник») потрапляють телефони й пошта.

Конектори прибирають їх одразу після отримання, тож контактів немає ні у відповідях шлюзу, ні в знімках для сайту.
Такі самі правила для запитів напряму з браузера — `frontend/src/privacy.ts`.
"""
from __future__ import annotations

import re
from typing import Any

PHONE = re.compile(r"(?<!\d)(?:\+?38)?[\s(-]*0[\s(-]*\d{2}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)"   # 044 123-45-67, +380…
                   r"|(?<![\d-])\d{3}-\d{2}-\d{2}(?![\d-])")                                     # міський без коду: 123-45-67
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
_TAG = re.compile(r"<[^<>]*>")


def has_contacts(v: Any) -> bool:
    return isinstance(v, str) and bool(PHONE.search(v) or EMAIL.search(v))


def strip_contacts(v: Any) -> Any:
    """Значення без телефонів і пошти; якщо, крім них, нічого не було — None. Решту значень не змінює."""
    if not has_contacts(v):
        return v
    s = EMAIL.sub(" ", PHONE.sub(" ", _TAG.sub(" ", v)))
    s = re.sub(r"\s+", " ", s).strip(" ;,.:")
    return s if re.search(r"\w", s) else None


def clean_features(features: list[dict]) -> list[dict]:
    for f in features:
        if p := f.get("properties"):
            f["properties"] = {k: strip_contacts(v) for k, v in p.items()}
    return features
