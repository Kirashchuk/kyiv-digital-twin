"""Помісячний запис по будинках: що було в межах норми й який був рівень транспорту в кожному з минулих місяців.

Навіщо: history.json каже, що частка по району змінилася, але не каже де. Цей файл дозволяє порівняти два місяці будинок
за будинком і показати на карті саме ті, де стало краще чи гірше (вкладка «Стратегія», «Зміни»).

access/months/<РРРР-ММ>.kdt — gzip, на objectid: uint16 — біти послуг у межах норми (порядок BITS), потім uint8 — рівень
транспортної доступності + 1 (0 — будівлі немає). Для нежитлових будівель біти нульові. Один місяць ≈ 0,1–0,2 МБ.
"""
from __future__ import annotations

import gzip

import numpy as np

from tools.build_transit import ACCESS
from tools.services import IDS

MONTHS = ACCESS / "months"
BITS = [*IDS, "step_free"]          # номер біта — позиція в цьому списку; нові лише дописувати в кінець


def pack(ok: dict[str, np.ndarray], res: np.ndarray, oids: np.ndarray, n: int) -> np.ndarray:
    """Біти послуг у межах норми для кожного objectid; лише житлові будинки."""
    m = np.zeros(len(oids), np.uint16)
    for bit, sid in enumerate(BITS):
        m |= ok[sid].astype(np.uint16) << bit
    out = np.zeros(n, "<u2")
    out[oids] = np.where(res > 0, m, 0)
    return out


def write(month: str, bits: np.ndarray) -> int:
    """Пише файл місяця (повторний запуск замінює лише його) і повертає розмір, байтів."""
    level = np.frombuffer(gzip.decompress((ACCESS / "transit.kdt").read_bytes()), np.uint8)[:len(bits)]
    MONTHS.mkdir(parents=True, exist_ok=True)
    path = MONTHS / f"{month}.kdt"
    path.write_bytes(gzip.compress(bits.tobytes() + level.tobytes(), compresslevel=9, mtime=0))
    return path.stat().st_size


def read(month: str) -> tuple[np.ndarray, np.ndarray]:
    raw = np.frombuffer(gzip.decompress((MONTHS / f"{month}.kdt").read_bytes()), np.uint8)
    n = len(raw) // 3
    return raw[:2 * n].view("<u2"), raw[2 * n:]
