"""Автентифікація мешканців і посадовців.

Цільова схема: вхід через «Київ Цифровий» (OAuth 2.0 / OpenID Connect,
authorization code + PKCE). Поки договору й облікових даних клієнта немає,
працює провайдер-заглушка `dev`, який видає підписаний токен сесії за
введеним псевдонімом. Інтерфейс провайдера однаковий, тож заміна заглушки
на реальну інтеграцію торкається лише цього файлу і змінних середовища.

Платформа не зберігає ПІБ, телефон чи РНОКПП: лише псевдонімізований
ідентифікатор (HMAC від `sub` провайдера) та роль.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from dataclasses import dataclass
from typing import Literal

from fastapi import Depends, Header, HTTPException

Role = Literal["resident", "official"]
SECRET = os.getenv("KDT_SESSION_SECRET") or secrets.token_hex(32)  # у продуктиві — обов'язково зі змінної
SESSION_TTL_S = 12 * 3600

# Налаштування майбутньої інтеграції з «Київ Цифровий» (OIDC). Значення видає КМДА / КП «ГІОЦ».
KYIV_DIGITAL = {
    "issuer": os.getenv("KDT_KD_ISSUER"),            # напр. https://<id-провайдер Києва>
    "client_id": os.getenv("KDT_KD_CLIENT_ID"),
    "redirect_uri": os.getenv("KDT_KD_REDIRECT_URI", "http://localhost:5173/auth/callback"),
    "scopes": "openid",                               # мінімум: лише стабільний ідентифікатор
}


@dataclass
class User:
    uid: str          # псевдонім-ідентифікатор (HMAC), не персональні дані
    alias: str
    role: Role
    provider: str


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def pseudonymize(provider: str, sub: str) -> str:
    return hmac.new(SECRET.encode(), f"{provider}:{sub}".encode(), hashlib.sha256).hexdigest()[:16]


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
    """Заглушка: вхід за псевдонімом. Роль official — лише якщо ввімкнено KDT_DEV_ALLOW_OFFICIAL=1."""

    name = "dev"

    def login(self, alias: str, role: Role = "resident") -> User:
        if role == "official" and os.getenv("KDT_DEV_ALLOW_OFFICIAL", "1") != "1":
            raise HTTPException(403, "official role is disabled")
        return User(uid=pseudonymize(self.name, alias.strip().lower()), alias=alias.strip(), role=role,
                    provider=self.name)


class KyivDigitalProvider:
    """Каркас OIDC-інтеграції з «Київ Цифровий». Потрібні issuer і client_id від міста."""

    name = "kyiv_digital"

    @property
    def configured(self) -> bool:
        return bool(KYIV_DIGITAL["issuer"] and KYIV_DIGITAL["client_id"])

    def authorize_url(self, state: str, code_challenge: str) -> str:
        if not self.configured:
            raise HTTPException(501, "Інтеграцію з «Київ Цифровий» ще не налаштовано (потрібні KDT_KD_ISSUER, KDT_KD_CLIENT_ID)")
        from urllib.parse import urlencode

        q = urlencode({"response_type": "code", "client_id": KYIV_DIGITAL["client_id"],
                       "redirect_uri": KYIV_DIGITAL["redirect_uri"], "scope": KYIV_DIGITAL["scopes"],
                       "state": state, "code_challenge": code_challenge, "code_challenge_method": "S256"})
        return f"{KYIV_DIGITAL['issuer'].rstrip('/')}/authorize?{q}"

    async def exchange(self, code: str, code_verifier: str) -> User:  # pragma: no cover — потребує реального IdP
        # 1) POST {issuer}/token (code, code_verifier, client_id, redirect_uri)
        # 2) перевірити id_token (JWKS з {issuer}/.well-known/openid-configuration)
        # 3) User(uid=pseudonymize(self.name, claims["sub"]), alias=<обраний мешканцем>, role="resident")
        raise HTTPException(501, "Обмін коду на токен буде реалізовано після отримання доступу до IdP «Київ Цифровий»")


PROVIDERS = {"dev": DevStubProvider(), "kyiv_digital": KyivDigitalProvider()}


# ------------------------------------------------------------------ залежності FastAPI
def current_user(authorization: str | None = Header(None)) -> User:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Увійдіть, щоб виконати дію")
    return verify_token(authorization.split(" ", 1)[1])


def require_official(user: User = Depends(current_user)) -> User:
    if user.role != "official":
        raise HTTPException(403, "Лише для посадових осіб міста")
    return user
