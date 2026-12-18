"""Об'єктна модель двійника.

Програма розвитку Києва (п. 1.9.4, завдання 4.3 Стратегії) вимагає відображати
«усі істотні об'єкти..., їх стан, зв'язки з іншими об'єктами, підприємствами,
службами та установами, а також накладені обмеження та правила користування».
`TwinObject` — уніфікована картка, що поєднує ці чотири виміри; для кожного
поля зберігається походження (джерело, режим live/stub).
"""
from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class Provenance(BaseModel):
    source: str
    mode: str          # live | stub | fallback | derived
    synthetic: bool


class Relation(BaseModel):
    kind: str                      # nearest_shelter, nearest_stop, balance_holder, ...
    target_layer: str | None = None
    target_label: str
    distance_m: float | None = None
    provenance: Provenance


class StateItem(BaseModel):
    name: str
    value: Any
    provenance: Provenance


class TwinObject(BaseModel):
    key: str
    layer: str
    object_class: str
    label: str
    lon: float
    lat: float
    attributes: dict[str, Any] = Field(default_factory=dict)
    state: list[StateItem] = Field(default_factory=list)
    relations: list[Relation] = Field(default_factory=list)
    restrictions: list[StateItem] = Field(default_factory=list)
    provenance: Provenance
