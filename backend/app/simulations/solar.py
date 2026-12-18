"""Сценарій «сонячний потенціал дахів» (аналог кейсу Virtual Singapore).

Модель першого наближення: E = A_даху × k_корисна × H × η × PR, де
H — річна сумарна радіація на площину модулів (кВт·год/м²), η — ККД модулів,
PR — коефіцієнт продуктивності системи. Затінення сусідніми будівлями тут не
враховано — його показує 3D-симуляція тіней в інтерфейсі.

Значення H за замовчуванням — ПРИПУЩЕННЯ для демонстрації, яке слід замінити
даними PVGIS (JRC) або вимірами для конкретної точки.
"""
from __future__ import annotations

from pydantic import BaseModel, Field

from ..geo import polygon_area_m2


class SolarParams(BaseModel):
    geometry: dict
    usable_share: float = Field(0.6, ge=0, le=1, description="частка даху, придатна для модулів")
    annual_irradiation_kwh_m2: float = Field(1100.0, gt=0, description="ПРИПУЩЕННЯ; уточнити за PVGIS")
    module_efficiency: float = Field(0.20, gt=0, le=0.3)
    performance_ratio: float = Field(0.80, gt=0, le=1)
    today_radiation_mj_m2: float | None = Field(None, description="добова сума радіації з Open-Meteo, якщо є")


def solar_potential(p: SolarParams) -> dict:
    roof = polygon_area_m2(p.geometry)
    usable = roof * p.usable_share
    k = p.module_efficiency * p.performance_ratio
    annual = usable * p.annual_irradiation_kwh_m2 * k
    out = {
        "roof_area_m2": round(roof, 1),
        "usable_area_m2": round(usable, 1),
        "installed_kwp_estimate": round(usable * p.module_efficiency, 1),  # 1 кВт піку ≈ 1 м² × η × 1000 Вт/м²
        "annual_kwh_estimate": round(annual),
        "assumptions": p.model_dump(exclude={"geometry"}),
        "note": "Перше наближення без затінення; H — припущення, уточнити за PVGIS.",
    }
    if p.today_radiation_mj_m2 is not None:
        out["today_kwh_estimate"] = round(usable * p.today_radiation_mj_m2 / 3.6 * k, 1)
    return out
