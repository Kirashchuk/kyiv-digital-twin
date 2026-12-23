"""Автентифікація мешканців і посадовців.

* `kyiv_digital` — вхід через «Київ Цифровий» за OpenID Connect (app/oidc.py). Поки місто не видало доступу, той самий
  шлях проходить через навчальний сервер із вигаданими профілями: провайдер `kyiv_digital_sandbox`.
* `dev` — тестовий вхід за псевдонімом; вимикається змінною KDT_DEV_LOGIN=0.

Платформа не зберігає ПІБ, телефон чи РНОКПП: лише псевдонімізований ідентифікатор (HMAC від `sub` провайдера) та роль.
Роль посадовця через вхід мешканця не видається.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from dataclasses import asdict, dataclass
from typing import Literal

from fastapi import Depends, Header, HTTPException

Role = Literal["resident", "official"]
SECRET = os.getenv("KDT_SESSION_SECRET") or secrets.token_hex(32)  # у продуктиві — обов'язково зі змінної
SESSION_TTL_S = 12 * 3600

# Ключ знеособлення окремо від ключа сесій: сесійний можна міняти, а зміна цього перетворила б людей на «нових» і дала їм ще один голос
UID_SECRET = os.getenv("KDT_UID_SECRET") or SECRET


@dataclass
class User:
    uid: str          # псевдонім-ідентифікатор (HMAC), не персональні дані
    alias: str
    role: Role
    provider: str

    @property
    def verified(self) -> bool:
        """Особу підтвердило місто: за профілем стоїть одна людина."""
        return self.provider == "kyiv_digital"

    def public(self) -> dict:
        return {**asdict(self), "verified": self.verified}


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def pseudonymize(provider: str, sub: str) -> str:
    return hmac.new(UID_SECRET.encode(), f"{provider}:{sub}".encode(), hashlib.sha256).hexdigest()[:16]


def issue_token(user: User) -> str:
    body = _b64(json.dumps({"uid": user.uid, "alias": user.alias, "role": user.role, "provider": user.provider,
                            "exp": int(time.time()) + SESSION_TTL_S}, ensure_ascii=False).encode())
    sig = _b64(hmac.new(SECRET.encode(), body.encode(), hashlib.sha256).digest())
    return f"{body}.{sig}"


def verify_token(token: str) -> User:
    try:
        body, sig = token.split(".")
    except ValueError as exc:
        raise HTTPException(401, "invalid token") from exc
    expected = _b64(hmac.new(SECRET.encode(), body.encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(sig, expected):
        raise HTTPException(401, "invalid token")
    data = json.loads(_unb64(body))
    if data["exp"] < time.time():
        raise HTTPException(401, "session expired")
    return User(uid=data["uid"], alias=data["alias"], role=data["role"], provider=data["provider"])


# ------------------------------------------------------------------ провайдери
class DevStubProvider:
    """Тестовий вхід за псевдонімом. Роль official — лише якщо ввімкнено KDT_DEV_ALLOW_OFFICIAL=1."""

    name = "dev"

    def login(self, alias: str, role: Role = "resident") -> User:
        if role == "official" and os.getenv("KDT_DEV_ALLOW_OFFICIAL", "1") != "1":
            raise HTTPException(403, "official role is disabled")
        return User(uid=pseudonymize(self.name, alias.strip().lower()), alias=alias.strip(), role=role,
                    provider=self.name)


def city_user(sub: str, sandbox: bool) -> User:
    """Мешканець після входу через місто. Ім'я не запитуємо, тож підпис — короткий номер."""
    provider = "kyiv_digital_sandbox" if sandbox else "kyiv_digital"
    uid = pseudonymize(provider, sub)
    return User(uid=uid, alias=f"Мешканець {uid[:4].upper()}", role="resident", provider=provider)


def dev_enabled() -> bool:
    return os.getenv("KDT_DEV_LOGIN", "1") == "1"


DEV = DevStubProvider()


# ------------------------------------------------------------------ залежності FastAPI
def current_user(authorization: str | None = Header(None)) -> User:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Увійдіть, щоб виконати дію")
    return verify_token(authorization.split(" ", 1)[1])


def require_official(user: User = Depends(current_user)) -> User:
    if user.role != "official":
        raise HTTPException(403, "Лише для посадових осіб міста")
    return user
