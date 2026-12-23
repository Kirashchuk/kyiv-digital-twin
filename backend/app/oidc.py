"""Вхід через «Київ Цифровий»: клієнт OpenID Connect (authorization code + PKCE).

Послідовність:
  1. /api/auth/kyiv-digital/login     — сервер створює state, nonce і code_verifier, кладе їх у підписаний cookie
                                        на 10 хв і відсилає браузер на сторінку входу міста;
  2. мешканець підтверджує вхід на боці міста; двійник не бачить ані телефону, ані пароля;
  3. /api/auth/kyiv-digital/callback  — сервер звіряє state, обмінює код на id_token, перевіряє підпис (JWKS),
                                        видавця, отримувача, строк і nonce та видає власну сесію.

Запитується лише `openid`: стабільний номер облікового запису. Ім'я, телефон, адресу двійник не просить; номер
зберігається тільки як HMAC (auth.pseudonymize).

Поки місто не видало доступу, той самий шлях проходить через навчальний сервер (app/sandbox_idp.py,
KDT_KD_SANDBOX=1). Перехід на справжній — лише змінні середовища, див. docs/KYIV_DIGITAL_LOGIN.md.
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
from typing import Any
from urllib.parse import urlencode, urlsplit

import httpx

FLOW_TTL_S = 600
LEEWAY_S = 60
SANDBOX_PATH = "/api/sandbox-idp"
# DigestInfo для SHA-256 (RFC 8017, 9.2)
SHA256_PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")


class OidcError(Exception):
    """Вхід не відбувся; code іде в адресу сторінки, text — у журнал сервера."""

    def __init__(self, code: str, text: str) -> None:
        super().__init__(text)
        self.code = code


@dataclass(frozen=True)
class Config:
    issuer: str
    client_id: str
    client_secret: str | None
    redirect_uri: str
    scopes: str
    sandbox: bool


def config() -> Config | None:
    """Налаштування зі змінних середовища; None — інтеграцію не ввімкнено."""
    redirect = os.getenv("KDT_KD_REDIRECT_URI", "http://localhost:5173/api/auth/kyiv-digital/callback")
    issuer, client = os.getenv("KDT_KD_ISSUER"), os.getenv("KDT_KD_CLIENT_ID")
    if issuer and client:
        return Config(issuer.rstrip("/"), client, os.getenv("KDT_KD_CLIENT_SECRET"), redirect, os.getenv("KDT_KD_SCOPES", "openid"), False)
    if os.getenv("KDT_KD_SANDBOX") == "1":
        u = urlsplit(redirect)
        return Config(f"{u.scheme}://{u.netloc}{SANDBOX_PATH}", "kdt-sandbox", None, redirect, "openid", True)
    return None


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def challenge(verifier: str) -> str:
    return b64(hashlib.sha256(verifier.encode()).digest())


# ------------------------------------------------------------------ підписаний стан входу (cookie)
def seal(data: dict[str, Any], key: str, ttl: int = FLOW_TTL_S) -> str:
    body = b64(json.dumps({**data, "exp": int(time.time()) + ttl}, ensure_ascii=False).encode())
    return f"{body}.{b64(hmac.new(key.encode(), b'oidc:' + body.encode(), hashlib.sha256).digest())}"


def unseal(value: str | None, key: str) -> dict[str, Any]:
    body, _, sig = (value or "").partition(".")
    if not body or not hmac.compare_digest(sig, b64(hmac.new(key.encode(), b"oidc:" + body.encode(), hashlib.sha256).digest())):
        raise OidcError("expired", "немає або підроблено cookie входу")
    data = json.loads(unb64(body))
    if data["exp"] < time.time():
        raise OidcError("expired", "вхід тривав довше 10 хвилин")
    return data


# ------------------------------------------------------------------ перевірка id_token
def rsa_verify(message: bytes, signature: bytes, n: int, e: int) -> bool:
    """RSASSA-PKCS1-v1_5 із SHA-256: очікуваний блок будується цілком і порівнюється байт у байт."""
    size = (n.bit_length() + 7) // 8
    if n.bit_length() < 2048 or len(signature) != size:
        return False
    s = int.from_bytes(signature, "big")
    if s >= n:
        return False
    tail = SHA256_PREFIX + hashlib.sha256(message).digest()
    expected = b"\x00\x01" + b"\xff" * (size - len(tail) - 3) + b"\x00" + tail
    return hmac.compare_digest(pow(s, e, n).to_bytes(size, "big"), expected)


def check_id_token(token: str, keys: list[dict[str, Any]], cfg: Config, nonce: str, now: float | None = None) -> dict[str, Any]:
    """Твердження id_token після всіх перевірок OpenID Connect Core 3.1.3.7; інакше OidcError."""
    try:
        head_b, body_b, sig_b = token.split(".")
        head, claims, sig = json.loads(unb64(head_b)), json.loads(unb64(body_b)), unb64(sig_b)
    except ValueError as exc:
        raise OidcError("failed", "id_token не розібрано") from exc
    if head.get("alg") != "RS256":      # зокрема відкидає none і HS256
        raise OidcError("failed", f"непідтримуваний алгоритм підпису {head.get('alg')}")
    usable = [k for k in keys if k.get("kty") == "RSA" and k.get("use", "sig") == "sig" and ("kid" not in head or k.get("kid") == head["kid"])]
    if not usable:
        raise OidcError("unknown_key", "немає ключа для перевірки підпису")
    signed = f"{head_b}.{body_b}".encode()
    if not any(rsa_verify(signed, sig, int.from_bytes(unb64(k["n"]), "big"), int.from_bytes(unb64(k["e"]), "big")) for k in usable):
        raise OidcError("failed", "підпис id_token не збігається")
    now = time.time() if now is None else now
    aud = claims.get("aud")
    aud = aud if isinstance(aud, list) else [aud]
    if claims.get("iss") != cfg.issuer:
        raise OidcError("failed", f"чужий видавець {claims.get('iss')}")
    if cfg.client_id not in aud or (len(aud) > 1 and claims.get("azp") != cfg.client_id):
        raise OidcError("failed", "id_token видано іншому застосунку")
    if not isinstance(claims.get("exp"), (int, float)) or claims["exp"] < now - LEEWAY_S:
        raise OidcError("expired", "строк id_token минув")
    if not isinstance(claims.get("iat"), (int, float)) or claims["iat"] > now + LEEWAY_S:
        raise OidcError("failed", "id_token з майбутнього")
    if not hmac.compare_digest(str(claims.get("nonce", "")), nonce):
        raise OidcError("failed", "nonce не збігається")
    if not claims.get("sub"):
        raise OidcError("failed", "немає sub")
    return claims


# ------------------------------------------------------------------ клієнт
class Client:
    """Один постачальник входу. transport — для навчального сервера й тестів: запити без мережі."""

    def __init__(self, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.transport = transport
        self._docs: dict[str, tuple[float, Any]] = {}

    def _http(self, cfg: Config) -> httpx.AsyncClient:
        return httpx.AsyncClient(timeout=15, transport=self.transport if cfg.sandbox else None)

    async def _get(self, cfg: Config, url: str, fresh: bool = False) -> Any:
        at, doc = self._docs.get(url, (0.0, None))
        if doc is None or fresh or time.time() - at > 3600:
            try:
                async with self._http(cfg) as http:
                    doc = (await http.get(url)).raise_for_status().json()
            except (httpx.HTTPError, ValueError) as exc:
                raise OidcError("unavailable", f"{url}: {exc}") from exc
            self._docs[url] = (time.time(), doc)
        return doc

    async def discover(self, cfg: Config) -> dict[str, Any]:
        doc = await self._get(cfg, f"{cfg.issuer}/.well-known/openid-configuration")
        if str(doc.get("issuer", "")).rstrip("/") != cfg.issuer:
            raise OidcError("failed", f"у налаштуваннях постачальника інший issuer: {doc.get('issuer')}")
        for k in ("authorization_endpoint", "token_endpoint", "jwks_uri"):
            if not cfg.sandbox and not str(doc.get(k, "")).startswith("https://"):
                raise OidcError("failed", f"{k} має бути https")
        return doc

    async def start(self, cfg: Config, back: str) -> tuple[str, dict[str, str]]:
        """Адреса сторінки входу й те, що треба пам'ятати до повернення."""
        doc = await self.discover(cfg)
        flow = {"state": secrets.token_urlsafe(24), "nonce": secrets.token_urlsafe(24), "verifier": secrets.token_urlsafe(48), "back": back}
        q = urlencode({"response_type": "code", "client_id": cfg.client_id, "redirect_uri": cfg.redirect_uri, "scope": cfg.scopes,
                       "state": flow["state"], "nonce": flow["nonce"], "code_challenge": challenge(flow["verifier"]), "code_challenge_method": "S256"})
        at = doc["authorization_endpoint"]
        return f"{at}{'&' if '?' in at else '?'}{q}", flow

    async def finish(self, cfg: Config, flow: dict[str, Any], *, code: str | None, state: str | None, error: str | None) -> str:
        """Перевіряє відповідь і повертає sub — номер облікового запису в постачальника."""
        if not state or not hmac.compare_digest(state, flow["state"]):
            raise OidcError("failed", "state не збігається")
        if error or not code:
            raise OidcError("denied" if error == "access_denied" else "failed", f"постачальник відповів: {error}")
        doc = await self.discover(cfg)
        form, auth = {"grant_type": "authorization_code", "code": code, "redirect_uri": cfg.redirect_uri, "code_verifier": flow["verifier"], "client_id": cfg.client_id}, None
        if cfg.client_secret:
            if "client_secret_basic" in doc.get("token_endpoint_auth_methods_supported", ["client_secret_basic"]):
                auth = httpx.BasicAuth(cfg.client_id, cfg.client_secret)
            else:
                form["client_secret"] = cfg.client_secret
        try:
            async with self._http(cfg) as http:
                r = await http.post(doc["token_endpoint"], data=form, **({"auth": auth} if auth else {}))
                token = r.raise_for_status().json()["id_token"]
        except (httpx.HTTPError, ValueError, KeyError) as exc:
            raise OidcError("failed", f"обмін коду не вдався: {exc}") from exc
        try:
            claims = check_id_token(token, (await self._get(cfg, doc["jwks_uri"]))["keys"], cfg, flow["nonce"])
        except OidcError as exc:
            if exc.code != "unknown_key":
                raise
            claims = check_id_token(token, (await self._get(cfg, doc["jwks_uri"], fresh=True))["keys"], cfg, flow["nonce"])   # місто змінило ключі
        return str(claims["sub"])


def safe_back(value: str | None) -> str:
    """Лише шлях у межах сайту: чужа адреса в параметрі не має вести людину геть після входу."""
    v = value or "/"
    if not v.startswith("/") or v.startswith("//") or "\\" in v or any(ord(c) < 32 for c in v) or len(v) > 1500:
        return "/"
    return v


def with_result(back: str, result: str) -> str:
    """Додає до адреси повернення ?login=<підсумок>, не чіпаючи решти параметрів і положення карти після #."""
    path, _, frag = back.partition("#")
    return f"{path}{'&' if '?' in path else '?'}{urlencode({'login': result})}{'#' + frag if frag else ''}"
