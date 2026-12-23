"""Модуль участі: пропозиції мешканців з простежуваним статусом розгляду.

Мешканець бачить вхідні дані, пропонує альтернативу і може простежити,
як місто її розглянуло (журнал статусів з обґрунтуванням).
Персональні дані не зберігаються: лише псевдонім і знеособлений номер. Голоси людей, чию особу підтвердило місто,
рахуються ще й окремо (votes_verified).
"""
from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from ..config import settings

STATUSES = ["подано", "на розгляді", "враховано", "частково враховано", "відхилено"]

SCHEMA = """
CREATE TABLE IF NOT EXISTS proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  category TEXT NOT NULL,
  lon REAL NOT NULL,
  lat REAL NOT NULL,
  scenario TEXT,
  layers TEXT,
  author_alias TEXT,
  author_uid TEXT,
  author_provider TEXT,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL,
  votes INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS proposal_votes (
  proposal_id INTEGER NOT NULL REFERENCES proposals(id),
  uid TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (proposal_id, uid)
);
CREATE TABLE IF NOT EXISTS proposal_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proposal_id INTEGER NOT NULL REFERENCES proposals(id),
  at TEXT NOT NULL,
  status TEXT NOT NULL,
  actor TEXT NOT NULL,
  justification TEXT
);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def connect(path: Path | None = None) -> sqlite3.Connection:
    path = path or settings.db_path
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    for table, column, kind in (("proposals", "author_provider", "TEXT"), ("proposal_votes", "verified", "INTEGER NOT NULL DEFAULT 0")):
        if column not in {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}:      # база з попередньої версії
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
    return conn


def create(conn, *, title, body, category, lon, lat, scenario=None, layers=None, author_alias=None,
           author_uid=None, author_provider=None) -> dict:
    cur = conn.execute(
        "INSERT INTO proposals(title, body, category, lon, lat, scenario, layers, author_alias, author_uid,"
        " author_provider, created_at, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        (title, body, category, lon, lat, json.dumps(scenario, ensure_ascii=False) if scenario else None,
         json.dumps(layers or [], ensure_ascii=False), author_alias, author_uid, author_provider, _now(), STATUSES[0]),
    )
    pid = cur.lastrowid
    conn.execute("INSERT INTO proposal_events(proposal_id, at, status, actor, justification) VALUES (?,?,?,?,?)",
                 (pid, _now(), STATUSES[0], "мешканець", None))
    conn.commit()
    return get(conn, pid)


def set_status(conn, pid: int, status: str, actor: str, justification: str) -> dict:
    if status not in STATUSES:
        raise ValueError(f"unknown status {status}")
    if not justification.strip():
        raise ValueError("justification is required: місто має пояснити рішення")
    conn.execute("UPDATE proposals SET status=? WHERE id=?", (status, pid))
    conn.execute("INSERT INTO proposal_events(proposal_id, at, status, actor, justification) VALUES (?,?,?,?,?)",
                 (pid, _now(), status, actor, justification))
    conn.commit()
    return get(conn, pid)


def vote(conn, pid: int, uid: str, verified: bool = False) -> dict:
    """Один голос від одного користувача (псевдонім-ідентифікатор)."""
    get(conn, pid)
    cur = conn.execute("INSERT OR IGNORE INTO proposal_votes(proposal_id, uid, verified) VALUES (?, ?, ?)", (pid, uid, int(verified)))
    if cur.rowcount:
        conn.execute("UPDATE proposals SET votes = votes + 1 WHERE id=?", (pid,))
    conn.commit()
    return get(conn, pid)


def get(conn, pid: int) -> dict:
    row = conn.execute("SELECT * FROM proposals WHERE id=?", (pid,)).fetchone()
    if row is None:
        raise KeyError(pid)
    d = dict(row)
    d.pop("author_uid", None)  # не віддаємо назовні
    d["votes_verified"] = conn.execute("SELECT COALESCE(SUM(verified), 0) FROM proposal_votes WHERE proposal_id=?", (pid,)).fetchone()[0]
    d["scenario"] = json.loads(d["scenario"]) if d["scenario"] else None
    d["layers"] = json.loads(d["layers"]) if d["layers"] else []
    d["history"] = [dict(e) for e in conn.execute(
        "SELECT at, status, actor, justification FROM proposal_events WHERE proposal_id=? ORDER BY id", (pid,))]
    return d


def as_geojson(conn) -> dict:
    feats = []
    for row in conn.execute("SELECT id FROM proposals ORDER BY id DESC"):
        p = get(conn, row["id"])
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [p["lon"], p["lat"]]},
                      "properties": {k: v for k, v in p.items() if k not in ("lon", "lat")} | {"_layer": "proposals"}})
    return {"type": "FeatureCollection", "features": feats}
