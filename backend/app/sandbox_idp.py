"""Навчальний сервер входу: маленький постачальник OpenID Connect із трьома вигаданими мешканцями.

Потрібен, щоб пройти й перевірити весь шлях входу до того, як місто видасть доступ. Це не «Київ Цифровий»: сторінка
прямо про це каже, не має полів для телефону чи пароля й працює лише з KDT_KD_SANDBOX=1. Ключ підпису створюється
під час першого входу й живе в пам'яті.
"""
from __future__ import annotations

import hashlib
import hmac
import html
import json
import secrets
import time
from functools import lru_cache
from urllib.parse import parse_qs, urlencode

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse

from .oidc import SANDBOX_PATH, SHA256_PREFIX, Config, b64, challenge, config

router = APIRouter(prefix=SANDBOX_PATH, include_in_schema=False)
PEOPLE = {"test-1": "Тестовий профіль 1", "test-2": "Тестовий профіль 2", "test-3": "Тестовий профіль 3"}
CODES: dict[str, dict] = {}
E = 65537


def _prime(bits: int) -> int:
    small = [p for p in range(3, 2000, 2) if all(p % q for q in range(3, int(p**0.5) + 1, 2))]
    while True:
        n = secrets.randbits(bits) | (3 << (bits - 2)) | 1
        if any(n % p == 0 for p in small) or n % E == 1:
            continue
        d, r = n - 1, 0
        while d % 2 == 0:
            d, r = d // 2, r + 1
        for _ in range(24):                       # Міллер — Рабін
            x = pow(secrets.randbelow(n - 3) + 2, d, n)
            if x in (1, n - 1):
                continue
            for _ in range(r - 1):
                x = x * x % n
                if x == n - 1:
                    break
            else:
                break
        else:
            return n


@lru_cache(1)
def key() -> tuple[int, int, str]:
    p, q = _prime(1024), _prime(1024)
    n = p * q
    return n, pow(E, -1, (p - 1) * (q - 1)), secrets.token_hex(4)


def sign(claims: dict, header: dict | None = None) -> str:
    n, d, kid = key()
    body = ".".join(b64(json.dumps(x).encode()) for x in ({"alg": "RS256", "typ": "JWT", "kid": kid, **(header or {})}, claims))
    size = (n.bit_length() + 7) // 8
    tail = SHA256_PREFIX + hashlib.sha256(body.encode()).digest()
    em = b"\x00\x01" + b"\xff" * (size - len(tail) - 3) + b"\x00" + tail
    return f"{body}.{b64(pow(int.from_bytes(em, 'big'), d, n).to_bytes(size, 'big'))}"


def _cfg() -> Config:
    cfg = config()
    if cfg is None or not cfg.sandbox:
        raise HTTPException(404)
    return cfg


@router.get("/.well-known/openid-configuration")
def discovery():
    at = _cfg().issuer
    return {"issuer": at, "authorization_endpoint": f"{at}/authorize", "token_endpoint": f"{at}/token", "jwks_uri": f"{at}/jwks",
            "response_types_supported": ["code"], "subject_types_supported": ["pairwise"], "id_token_signing_alg_values_supported": ["RS256"],
            "scopes_supported": ["openid"], "code_challenge_methods_supported": ["S256"], "token_endpoint_auth_methods_supported": ["none"]}


@router.get("/jwks")
def jwks():
    _cfg()
    n, _, kid = key()
    return {"keys": [{"kty": "RSA", "use": "sig", "alg": "RS256", "kid": kid, "n": b64(n.to_bytes((n.bit_length() + 7) // 8, "big")), "e": b64(E.to_bytes(3, "big"))}]}


def _request(cfg: Config, q) -> dict[str, str]:
    """Перевіряє запит на вхід. Помилку показуємо тут, а не перенаправляємо: адреса повернення ще не підтверджена."""
    if q.get("client_id") != cfg.client_id or q.get("redirect_uri") != cfg.redirect_uri:
        raise HTTPException(400, "невідомий застосунок або адреса повернення")
    if q.get("response_type") != "code" or "openid" not in q.get("scope", "").split() or q.get("code_challenge_method") != "S256" or not q.get("code_challenge"):
        raise HTTPException(400, "потрібні response_type=code, scope=openid і PKCE S256")
    return {k: q.get(k, "") for k in ("client_id", "redirect_uri", "response_type", "scope", "state", "nonce", "code_challenge", "code_challenge_method")}


PAGE = """<!doctype html><html lang="uk"><meta charset="utf-8"/><meta name="viewport" content="width=device-width"/><title>Навчальний сервер входу</title>
<style>body{{font:16px/1.5 system-ui,sans-serif;background:#f3f1ea;color:#1c2321;margin:0;display:grid;place-items:center;min-height:100vh}}
main{{background:#fff;border-radius:14px;padding:26px 28px;max-width:420px;margin:16px}}h1{{font-size:22px;margin:0 0 8px}}
.warn{{background:#faece3;border-radius:10px;padding:10px 14px}}a.b{{display:block;border:1px solid #cfcbc0;border-radius:10px;padding:11px 14px;margin:8px 0;color:inherit;text-decoration:none}}
a.b:hover,a.b:focus{{border-color:#1d5c4b}}li{{margin:2px 0}}</style>
<main><h1>Навчальний сервер входу</h1><p class="warn">Це не «Київ Цифровий». Тут немає справжніх облікових записів: оберіть вигаданий профіль, щоб перевірити вхід у «Двійник Києва».</p>
<p>Двійник отримає лише знеособлений номер профілю. Ім'я, телефон і адресу він не запитує.</p>{people}<p><a href="{deny}">Скасувати вхід</a></p></main></html>"""


@router.get("/authorize", response_class=HTMLResponse)
def authorize(request: Request):
    q = _request(_cfg(), request.query_params)
    link = lambda **extra: html.escape(f"{SANDBOX_PATH}/decide?{urlencode({**q, **extra})}", quote=True)
    return HTMLResponse(PAGE.format(people="".join(f'<a class="b" href="{link(person=k)}">{html.escape(v)}</a>' for k, v in PEOPLE.items()), deny=link(person="")),
                        headers={"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", "Referrer-Policy": "no-referrer"})


@router.get("/decide")
def decide(request: Request):
    cfg = _cfg()
    q, person = _request(cfg, request.query_params), request.query_params.get("person")
    if person not in PEOPLE:
        return RedirectResponse(f"{cfg.redirect_uri}?{urlencode({'error': 'access_denied', 'state': q['state']})}", 302)
    code, now = secrets.token_urlsafe(24), time.time()
    for old in [c for c, v in CODES.items() if v["exp"] < now]:
        CODES.pop(old, None)
    CODES[code] = {"sub": person, "nonce": q["nonce"], "challenge": q["code_challenge"], "exp": now + 60}
    return RedirectResponse(f"{cfg.redirect_uri}?{urlencode({'code': code, 'state': q['state']})}", 302)


@router.post("/token")
async def token(request: Request):
    cfg = _cfg()
    form = {k: v[0] for k, v in parse_qs((await request.body()).decode()).items()}
    grant = CODES.pop(form.get("code", ""), None)        # код діє один раз
    if (not grant or grant["exp"] < time.time() or form.get("grant_type") != "authorization_code" or form.get("client_id") != cfg.client_id
            or form.get("redirect_uri") != cfg.redirect_uri or not hmac.compare_digest(challenge(form.get("code_verifier", "")), grant["challenge"])):
        raise HTTPException(400, "invalid_grant")
    now = int(time.time())
    return {"access_token": secrets.token_urlsafe(16), "token_type": "Bearer", "expires_in": 300,
            "id_token": sign({"iss": cfg.issuer, "aud": cfg.client_id, "sub": grant["sub"], "nonce": grant["nonce"], "iat": now, "exp": now + 300})}
