"""Вхід через «Київ Цифровий»: увесь шлях через навчальний сервер, підроблені токени й збережені дані."""
import time
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from app import main, oidc, sandbox_idp
from app.participation import store

REDIRECT = "http://testserver/api/auth/kyiv-digital/callback"


@pytest.fixture
def client(monkeypatch):
    for k in ("KDT_KD_ISSUER", "KDT_KD_CLIENT_ID", "KDT_KD_SANDBOX"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("KDT_KD_REDIRECT_URI", REDIRECT)
    return TestClient(main.app, follow_redirects=False)


@pytest.fixture
def sandbox(client, monkeypatch):
    monkeypatch.setenv("KDT_KD_SANDBOX", "1")
    return client


def query(url):
    return {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}


def begin(client, back="/?b=58140#15/50.45/30.5"):
    r = client.get("/api/auth/kyiv-digital/login", params={"back": back})
    assert r.status_code == 303
    return r.headers["location"]


def choose(client, url, person="test-1"):
    """Сторінка навчального сервера → вибір профілю → адреса, куди він повертає браузер."""
    q = query(url)
    assert "Це не «Київ Цифровий»" in client.get(url).text
    r = client.get(f"{oidc.SANDBOX_PATH}/decide", params={**q, "person": person})
    assert r.status_code == 302 and r.headers["location"].startswith(REDIRECT)
    return r.headers["location"]


def login(client, person="test-1"):
    r = client.get(choose(client, begin(client), person))
    assert query(r.headers["location"])["login"] == "ok"
    return client.post("/api/auth/session").json()


def test_off_by_default(client):
    prov = {p["id"]: p for p in client.get("/api/auth/providers").json()}
    assert prov["kyiv_digital"]["available"] is False and prov["kyiv_digital"]["note"]
    assert client.get("/api/auth/kyiv-digital/login").status_code == 501
    assert client.get(f"{oidc.SANDBOX_PATH}/authorize").status_code == 404
    assert client.get(f"{oidc.SANDBOX_PATH}/jwks").status_code == 404


def test_real_issuer_switches_the_sandbox_off(sandbox, monkeypatch):
    monkeypatch.setenv("KDT_KD_ISSUER", "https://id.example.org/")
    monkeypatch.setenv("KDT_KD_CLIENT_ID", "twin")
    cfg = oidc.config()
    assert cfg.issuer == "https://id.example.org" and not cfg.sandbox
    assert sandbox.get(f"{oidc.SANDBOX_PATH}/jwks").status_code == 404


def test_full_flow(sandbox):
    url = begin(sandbox)
    q = query(url)
    assert q["scope"] == "openid" and q["code_challenge_method"] == "S256" and q["response_type"] == "code"
    r = sandbox.get(choose(sandbox, url))
    assert r.headers["location"] == "/?b=58140&login=ok#15/50.45/30.5"          # назад на те саме місце карти
    s = sandbox.post("/api/auth/session").json()
    assert s["user"]["provider"] == "kyiv_digital_sandbox" and s["user"]["verified"] is False and s["user"]["role"] == "resident"
    assert "test-1" not in str(s)                                              # номер профілю назовні не йде
    assert sandbox.post("/api/auth/session").status_code == 401                # сесію віддано один раз
    assert sandbox.get("/api/auth/me", headers={"Authorization": f"Bearer {s['token']}"}).json()["uid"] == s["user"]["uid"]


def test_same_person_gets_the_same_number(sandbox):
    a, b, c = login(sandbox), login(sandbox), login(sandbox, "test-2")
    assert a["user"]["uid"] == b["user"]["uid"] != c["user"]["uid"]


def test_cancel_and_broken_returns(sandbox):
    r = sandbox.get(choose(sandbox, begin(sandbox), person=""))
    assert query(r.headers["location"])["login"] == "denied"
    good = choose(sandbox, begin(sandbox))
    r = sandbox.get(good.replace("state=", "state=x"))                         # чужий state
    assert query(r.headers["location"])["login"] == "failed"
    r = sandbox.get(good)                                                      # стан уже стерто: повторити відповідь не можна
    assert query(r.headers["location"])["login"] == "expired"
    assert sandbox.post("/api/auth/session").status_code == 401


def test_code_works_once_and_needs_the_verifier(sandbox):
    code = query(choose(sandbox, begin(sandbox)))["code"]
    form = {"grant_type": "authorization_code", "code": code, "redirect_uri": REDIRECT, "client_id": "kdt-sandbox", "code_verifier": "інший"}
    assert sandbox.post(f"{oidc.SANDBOX_PATH}/token", data=form).status_code == 400
    assert not sandbox_idp.CODES.get(code)


def test_sandbox_returns_only_to_the_registered_address(sandbox):
    q = query(begin(sandbox)) | {"redirect_uri": "https://evil.example/"}
    assert sandbox.get(f"{oidc.SANDBOX_PATH}/authorize", params=q).status_code == 400
    assert sandbox.get(f"{oidc.SANDBOX_PATH}/decide", params=q | {"person": "test-1"}).status_code == 400


@pytest.mark.parametrize("back", ["https://evil.example/", "//evil.example", "/\\evil.example", "javascript:alert(1)", "/a\r\nX: 1", ""])
def test_back_never_leaves_the_site(back):
    assert oidc.safe_back(back) == "/"


def _claims(cfg, **over):
    now = int(time.time())
    return {"iss": cfg.issuer, "aud": cfg.client_id, "sub": "s", "nonce": "n", "iat": now, "exp": now + 60} | over


def test_id_token_checks(sandbox):
    cfg, keys = oidc.config(), sandbox_idp.jwks()["keys"]
    good = sandbox_idp.sign(_claims(cfg))
    assert oidc.check_id_token(good, keys, cfg, "n")["sub"] == "s"
    for over in ({"iss": "https://evil.example"}, {"aud": "other"}, {"aud": [cfg.client_id, "other"]}, {"nonce": "x"}, {"exp": 1}, {"iat": time.time() + 9999}, {"sub": ""}):
        with pytest.raises(oidc.OidcError):
            oidc.check_id_token(sandbox_idp.sign(_claims(cfg, **over)), keys, cfg, "n")
    head, body, sig = good.split(".")
    forged = oidc.b64(b'{"sub":"admin"}')
    for bad in (f"{head}.{forged}.{sig}", f"{oidc.b64(b'{}')}.{body}.{sig}", f"{oidc.b64(b'{\"alg\":\"none\"}')}.{body}.", f"{head}.{body}.{oidc.b64(b'0' * 256)}", "a.b", good[:-6] + "AAAAAA"):
        with pytest.raises(oidc.OidcError):
            oidc.check_id_token(bad, keys, cfg, "n")
    with pytest.raises(oidc.OidcError) as e:
        oidc.check_id_token(sandbox_idp.sign(_claims(cfg), {"kid": "new"}), keys, cfg, "n")
    assert e.value.code == "unknown_key"                                       # клієнт перечитає ключі й спробує ще раз


def test_signature_agrees_with_openssl(tmp_path):
    """Підпис, зроблений OpenSSL, а не нашим кодом, приймається; зіпсований — ні."""
    import shutil
    import subprocess
    if not shutil.which("openssl"):
        pytest.skip("немає openssl")
    run = lambda *a: subprocess.run(["openssl", *a], cwd=tmp_path, check=True, capture_output=True).stdout
    run("genrsa", "-out", "k.pem", "2048")
    (tmp_path / "m").write_bytes(b"head.body")
    run("dgst", "-sha256", "-sign", "k.pem", "-out", "s", "m")
    n = int(run("rsa", "-in", "k.pem", "-noout", "-modulus").decode().split("=")[1], 16)
    sig = (tmp_path / "s").read_bytes()
    assert oidc.rsa_verify(b"head.body", sig, n, 65537)
    assert not oidc.rsa_verify(b"head.bodY", sig, n, 65537) and not oidc.rsa_verify(b"head.body", sig[::-1], n, 65537)


def test_dev_login_can_be_switched_off(client, monkeypatch):
    monkeypatch.setenv("KDT_DEV_LOGIN", "0")
    assert [p["id"] for p in client.get("/api/auth/providers").json()] == ["kyiv_digital"]
    assert client.post("/api/auth/dev/login", json={"alias": "Мешканка"}).status_code == 404


def test_store_upgrades_an_old_database_and_counts_verified_votes(tmp_path):
    db = tmp_path / "old.sqlite"
    import sqlite3
    old = store.SCHEMA.replace("  author_provider TEXT,\n", "").replace("  verified INTEGER NOT NULL DEFAULT 0,\n", "")
    with sqlite3.connect(db) as c:
        c.executescript(old)
    conn = store.connect(db)
    p = store.create(conn, title="Перехід", body="Потрібен перехід", category="транспорт", lon=30.5, lat=50.4, author_uid="a", author_provider="kyiv_digital")
    store.vote(conn, p["id"], "a", True)
    out = store.vote(conn, p["id"], "b")
    assert (out["votes"], out["votes_verified"], out["author_provider"]) == (2, 1, "kyiv_digital") and "author_uid" not in out
