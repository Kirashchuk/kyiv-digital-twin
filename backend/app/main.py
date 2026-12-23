"""API-шлюз цифрового двійника Києва.

Інтерфейс звертається лише до цього шлюзу; шлюз ходить до реальних API
(ГІС Києва, Портал даних Києва, Open-Meteo, транспорт у реальному часі) або
до заглушок. Так розв'язуються CORS, кешування, і в майбутньому — авторизація
до внутрішніх API КМДА (ІАС «Майно», ситуаційний центр тощо).
"""
from __future__ import annotations

import asyncio
import logging

from urllib.parse import urlsplit

import httpx
from fastapi import Cookie, Depends, FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from . import oidc, sandbox_idp
from .auth import DEV, SECRET, User, city_user, current_user, dev_enabled, issue_token, require_official, verify_token
from .config import settings
from .connectors.base import FetchContext
from .connectors.registry import connector_for, get_layer, load_catalog
from .participation import store
from .simulations.coverage import shelter_coverage
from .simulations.solar import SolarParams, solar_potential
from .twin.enrich import enrich

logging.basicConfig(level=logging.INFO)
log = logging.getLogger(__name__)
app = FastAPI(title="Цифровий двійник Києва — API", version="0.1.0")
app.add_middleware(CORSMiddleware, allow_origins=list(settings.cors_origins), allow_methods=["*"], allow_headers=["*"])


def _parse_bbox(bbox: str | None):
    if not bbox:
        return None
    try:
        vals = tuple(float(v) for v in bbox.split(","))
    except ValueError as exc:
        raise HTTPException(400, "bbox = minLon,minLat,maxLon,maxLat") from exc
    if len(vals) != 4:
        raise HTTPException(400, "bbox = minLon,minLat,maxLon,maxLat")
    return vals


@app.get("/api/health")
async def health():
    return {"ok": True, "force_stub": settings.force_stub}


@app.get("/api/catalog")
async def catalog():
    """Каталог доменів і шарів (без даних) — для побудови панелі шарів."""
    cat = load_catalog()
    return {"domains": cat["domains"], "layers": [
        {k: v for k, v in layer.items() if k != "params"} for layer in cat["layers"]]}


@app.get("/api/layers/{layer_id}")
async def layer_data(layer_id: str, bbox: str | None = None):
    try:
        conn = connector_for(layer_id)
    except KeyError as exc:
        raise HTTPException(404, f"layer {layer_id} not found") from exc
    res = await conn.fetch(FetchContext(bbox=_parse_bbox(bbox)))
    return res.to_dict()


@app.get("/api/tiles/{layer_id}/{z}/{x}/{y}")
async def layer_tile(layer_id: str, z: int, x: int, y: int):
    """GeoJSON-тайл для щільних шарів (будівлі). Фаза 2 — векторні тайли MVT з PostGIS/Martin."""
    try:
        layer = get_layer(layer_id)
    except KeyError as exc:
        raise HTTPException(404, f"layer {layer_id} not found") from exc
    if z < int(layer.get("min_zoom", 0)):
        return {"layer_id": layer_id, "mode_used": "skipped", "data": {"type": "FeatureCollection", "features": []}}
    res = await connector_for(layer_id).fetch(FetchContext(tile=(z, x, y)))
    return res.to_dict()


@app.get("/api/objects/{layer_id}/{objectid}")
async def object_by_id(layer_id: str, objectid: int):
    """Повний запис об'єкта ГІС за objectid: векторні тайли несуть лише геометрію й поверховість."""
    try:
        layer = get_layer(layer_id)
    except KeyError as exc:
        raise HTTPException(404, f"layer {layer_id} not found") from exc
    conn = connector_for(layer_id)
    if layer.get("connector") != "arcgis" or not hasattr(conn, "fetch_by_id"):
        raise HTTPException(400, "object lookup is supported for ArcGIS layers only")
    if settings.force_stub:
        return {"layer_id": layer_id, "mode_used": "stub", "feature": None, "error": None}
    try:
        feature = await conn.fetch_by_id(objectid)
    except Exception as exc:  # noqa: BLE001 — будь-який збій джерела
        return {"layer_id": layer_id, "mode_used": "fallback", "feature": None, "error": str(exc)}
    return {"layer_id": layer_id, "mode_used": "live", "feature": feature, "error": None}


@app.get("/api/geocode")
async def geocode(q: str = Query(min_length=2, max_length=120), limit: int = Query(8, ge=1, le=20)):
    """Пошук адреси через геокодер ГІС Києва (KYIV_API/Адреси/0): «Хрещатик 22» → точки адрес."""
    from .geocode import search_address

    try:
        return {"mode_used": "live", "results": await search_address(q, limit)}
    except Exception as exc:  # noqa: BLE001
        return {"mode_used": "fallback", "results": [], "error": str(exc)}


@app.get("/api/sources/status")
async def sources_status():
    """Стан усіх джерел: live / fallback / stub. Для легких шарів робить реальний запит."""
    cat = load_catalog()

    async def probe(layer):
        if layer.get("tiled"):
            return {"layer_id": layer["id"], "mode": layer.get("mode"), "mode_used": "tiled",
                    "source_name": layer.get("source_name")}
        if layer.get("snapshot"):  # готовий знімок у frontend/public — живий запит тут зайвий (~12 тис. об'єктів)
            return {"layer_id": layer["id"], "title": layer["title"], "domain": layer["domain"], "mode": layer.get("mode"),
                    "mode_used": "snapshot", "synthetic": False, "error": None,
                    "source_name": layer.get("source_name"), "source_url": layer.get("source_url")}
        res = await connector_for(layer["id"]).fetch(FetchContext())
        return {"layer_id": layer["id"], "title": layer["title"], "domain": layer["domain"], "mode": layer.get("mode"),
                "mode_used": res.mode_used, "synthetic": res.synthetic, "error": res.error,
                "source_name": res.source_name, "source_url": res.source_url}

    return await asyncio.gather(*(probe(layer) for layer in cat["layers"]))


class EnrichRequest(BaseModel):
    layer: str
    properties: dict
    lon: float
    lat: float


@app.post("/api/twin/object")
async def twin_object(req: EnrichRequest):
    """Уніфікована картка об'єкта: атрибути, стан, зв'язки, обмеження, походження."""
    return (await enrich(req.layer, req.properties, req.lon, req.lat)).model_dump()


@app.post("/api/simulations/solar")
async def sim_solar(p: SolarParams):
    if p.geometry.get("type") not in ("Polygon", "MultiPolygon"):
        raise HTTPException(400, "geometry must be Polygon/MultiPolygon")
    return solar_potential(p)


@app.get("/api/simulations/shelter-coverage")
async def sim_shelters(bbox: str, threshold_m: float = Query(500, ge=50, le=3000)):
    try:
        return await shelter_coverage(_parse_bbox(bbox), threshold_m)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


# ----------------------------------------------------------------- автентифікація
class DevLoginIn(BaseModel):
    alias: str = Field(min_length=2, max_length=40)
    role: str = Field("resident", pattern="^(resident|official)$")


app.include_router(sandbox_idp.router)
city = oidc.Client(transport=httpx.ASGITransport(app=app))      # навчальний сервер — у цьому ж процесі, без мережі
FLOW, HANDOVER = "kdt_flow", "kdt_session"                      # cookie: стан входу до повернення; готова сесія на одну хвилину


@app.get("/api/auth/providers")
async def auth_providers():
    cfg = oidc.config()
    out = [{"id": "kyiv_digital", "title": "Київ Цифровий", "available": cfg is not None, "sandbox": bool(cfg and cfg.sandbox),
            "note": None if cfg else "Місто ще не надало доступу до свого сервера входу."}]
    return out + ([{"id": "dev", "title": "Тестовий вхід", "available": True}] if dev_enabled() else [])


@app.post("/api/auth/dev/login")
async def auth_dev_login(body: DevLoginIn):
    if not dev_enabled():
        raise HTTPException(404)
    user = DEV.login(body.alias, body.role)  # type: ignore[arg-type]
    return {"token": issue_token(user), "user": user.public()}


def _cookie(res: Response, name: str, value: str, ttl: int, path: str, secure: bool) -> None:
    res.set_cookie(name, value, max_age=ttl, path=path, httponly=True, samesite="lax", secure=secure)


@app.get("/api/auth/kyiv-digital/login")
async def auth_kd_login(back: str = "/"):
    """Починає вхід: перенаправляє на сторінку постачальника. back — куди повернути людину на сайті."""
    cfg = oidc.config()
    if cfg is None:
        raise HTTPException(501, "Вхід через «Київ Цифровий» не налаштовано (KDT_KD_ISSUER, KDT_KD_CLIENT_ID або KDT_KD_SANDBOX=1)")
    back = oidc.safe_back(back)
    try:
        url, flow = await city.start(cfg, back)
    except oidc.OidcError as exc:
        log.warning("вхід через «Київ Цифровий»: %s", exc)
        return RedirectResponse(oidc.with_result(back, exc.code), 303)
    res = RedirectResponse(url, 303)
    _cookie(res, FLOW, oidc.seal(flow, SECRET), oidc.FLOW_TTL_S, "/api/auth/kyiv-digital", urlsplit(cfg.redirect_uri).scheme == "https")
    return res


@app.get("/api/auth/kyiv-digital/callback")
async def auth_kd_callback(code: str | None = None, state: str | None = None, error: str | None = None, kdt_flow: str | None = Cookie(None)):
    """Сюди постачальник повертає людину. Токен сесії в адресу не потрапляє: він чекає в HttpOnly-cookie."""
    cfg, back = oidc.config(), "/"
    if cfg is None:
        raise HTTPException(501)
    secure = urlsplit(cfg.redirect_uri).scheme == "https"
    try:
        flow = oidc.unseal(kdt_flow, SECRET)
        back = flow["back"]
        user = city_user(await city.finish(cfg, flow, code=code, state=state, error=error), cfg.sandbox)
    except oidc.OidcError as exc:
        log.warning("вхід через «Київ Цифровий»: %s", exc)
        res = RedirectResponse(oidc.with_result(back, exc.code), 303)
    else:
        res = RedirectResponse(oidc.with_result(back, "ok"), 303)
        _cookie(res, HANDOVER, issue_token(user), 60, "/api/auth/session", secure)
    res.delete_cookie(FLOW, path="/api/auth/kyiv-digital")
    return res


@app.post("/api/auth/session")
async def auth_session(res: Response, kdt_session: str | None = Cookie(None)):
    """Віддає сторінці сесію після входу через місто; cookie діє один раз."""
    if not kdt_session:
        raise HTTPException(401, "Вхід не завершено")
    user = verify_token(kdt_session)
    res.delete_cookie(HANDOVER, path="/api/auth/session")
    return {"token": kdt_session, "user": user.public()}


@app.get("/api/auth/me")
async def auth_me(user: User = Depends(current_user)):
    return user.public()


# ----------------------------------------------------------------- участь мешканців
class ProposalIn(BaseModel):
    title: str = Field(min_length=3, max_length=160)
    body: str = Field(min_length=10, max_length=4000)
    category: str = Field(max_length=60)
    lon: float = Field(ge=30.0, le=31.2)
    lat: float = Field(ge=50.1, le=50.8)
    scenario: dict | None = None
    layers: list[str] = []


class DecisionIn(BaseModel):
    status: str
    actor: str = Field(min_length=2, max_length=120, description="підрозділ, що ухвалив рішення")
    justification: str = Field(min_length=10, max_length=4000)


@app.get("/api/proposals")
async def proposals_list():
    with store.connect() as conn:
        return store.as_geojson(conn)


@app.post("/api/proposals")
async def proposals_create(p: ProposalIn, user: User = Depends(current_user)):
    with store.connect() as conn:
        return store.create(conn, **p.model_dump(), author_alias=user.alias, author_uid=user.uid,
                            author_provider=user.provider)


@app.post("/api/proposals/{pid}/vote")
async def proposals_vote(pid: int, user: User = Depends(current_user)):
    with store.connect() as conn:
        try:
            return store.vote(conn, pid, user.uid, user.verified)
        except KeyError as exc:
            raise HTTPException(404) from exc


@app.post("/api/proposals/{pid}/decision")
async def proposals_decide(pid: int, d: DecisionIn, user: User = Depends(require_official)):
    """Рішення міста з обов'язковим обґрунтуванням (лише роль official)."""
    with store.connect() as conn:
        try:
            return store.set_status(conn, pid, d.status, d.actor, d.justification)
        except KeyError as exc:
            raise HTTPException(404) from exc
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc


@app.get("/api/proposals/statuses")
async def proposal_statuses():
    return store.STATUSES
