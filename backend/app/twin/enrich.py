"""Збагачення об'єкта зв'язками, станом і обмеженнями з різних джерел."""
from __future__ import annotations

from typing import Any

from ..connectors.base import FetchContext
from ..connectors.registry import connector_for
from ..connectors.stubs import heating_record, mayno_record
from ..geo import PointIndex
from .model import Provenance, Relation, StateItem, TwinObject

CLASS = {
    "buildings": "Будівля", "shelters": "Захисна споруда", "heating_points": "Пункт незламності",
    "pump_rooms": "Бювет", "metro_stations": "Станція метро", "stops": "Зупинка",
    "property_lease": "Об'єкт комунального майна", "playgrounds": "Майданчик", "districts": "Район", "proposals": "Пропозиція мешканця",
}
NEAR = [("shelters", "nearest_shelter", "address"), ("heating_points", "nearest_heating_point", "name_po"),
        ("metro_stations", "nearest_metro", "name"), ("stops", "nearest_stop", "name"),
        ("pump_rooms", "nearest_pump_room", "address")]

_indexes: dict[str, tuple[PointIndex, Provenance]] = {}


async def _index(layer_id: str) -> tuple[PointIndex, Provenance]:
    if layer_id not in _indexes:
        res = await connector_for(layer_id).fetch(FetchContext())
        feats = (res.data or {}).get("features", []) if isinstance(res.data, dict) else []
        _indexes[layer_id] = (PointIndex(feats), Provenance(source=res.source_name, mode=res.mode_used,
                                                            synthetic=res.synthetic))
    return _indexes[layer_id]


def _label(layer: str, p: dict[str, Any]) -> str:
    if layer == "buildings":
        street = " ".join(x for x in (p.get("street_type_text"), p.get("street_name"), p.get("num_addr")) if x)
        return street or p.get("addr") or f"Будівля #{p.get('objectid')}"
    for k in ("name", "name_po", "address", "title", "id_object"):
        if p.get(k):
            return str(p[k])
    return f"{CLASS.get(layer, layer)} #{p.get('objectid', '?')}"


async def enrich(layer: str, properties: dict[str, Any], lon: float, lat: float) -> TwinObject:
    key = f"{layer}:{properties.get('objectid') or properties.get('id') or f'{lon:.6f},{lat:.6f}'}"
    synthetic = bool(properties.get("_synthetic"))
    # _mode: "snapshot" — об'єкт зі знімка точкового шару (tools/build_points.py), а не з живого запиту
    base_prov = Provenance(source=layer, mode="stub" if synthetic else str(properties.get("_mode") or "live"), synthetic=synthetic)
    obj = TwinObject(key=key, layer=layer, object_class=CLASS.get(layer, layer), label=_label(layer, properties),
                     lon=lon, lat=lat, provenance=base_prov,
                     attributes={k: v for k, v in properties.items() if not k.startswith("_")})

    # Зв'язки: найближчі об'єкти інфраструктури (реальні шари ГІС Києва)
    for target, kind, label_field in NEAR:
        if target == layer:
            continue
        idx, prov = await _index(target)
        hit = idx.nearest(lon, lat)
        if hit:
            d, f = hit
            obj.relations.append(Relation(kind=kind, target_layer=target, distance_m=round(d, 1),
                                          target_label=str(f["properties"].get(label_field) or f["properties"].get("address") or "—"),
                                          provenance=prov))

    # Стан і обмеження з внутрішніх систем (поки заглушки)
    if layer in ("buildings", "property_lease"):
        m = mayno_record(key)
        sp = Provenance(source="ІАС «Майно» (заглушка)", mode="stub", synthetic=True)
        for name in ("ownership", "technical_state", "usage", "inventory_no"):
            obj.state.append(StateItem(name=name, value=m[name], provenance=sp))
        if m["balance_holder"]:
            obj.relations.append(Relation(kind="balance_holder", target_label=m["balance_holder"], provenance=sp))
        for r in m["restrictions"]:
            obj.restrictions.append(StateItem(name="обмеження", value=r, provenance=sp))
        h = heating_record(key)
        hp = Provenance(source="Київтеплоенерго (заглушка)", mode="stub", synthetic=True)
        obj.state.append(StateItem(name="heating", value=h["status"], provenance=hp))
    if layer == "playgrounds" and properties.get("balanceHolderName"):
        pp = Provenance(source="Портал даних Києва (playgrounds.csv)", mode=base_prov.mode, synthetic=synthetic)
        obj.relations.append(Relation(kind="balance_holder", target_label=properties["balanceHolderName"], provenance=pp))
        if properties.get("inventoryDate"):
            obj.state.append(StateItem(name="дата інвентаризації", value=properties["inventoryDate"], provenance=pp))
    if layer == "shelters":
        lp = Provenance(source="ГІС Києва (stiykist)", mode=base_prov.mode, synthetic=synthetic)
        if properties.get("invalid") is not None:
            obj.state.append(StateItem(name="доступність для МГН", value=properties.get("invalid"), provenance=lp))
        if properties.get("working_time"):
            obj.state.append(StateItem(name="режим роботи", value=properties["working_time"], provenance=lp))
    return obj
