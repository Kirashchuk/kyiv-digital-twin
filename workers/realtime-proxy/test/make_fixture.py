"""Тестовий фід GTFS-RT для перевірки розбору у Worker (запуск з backend/.venv: python make_fixture.py).

Структура як у фіду міста: префікс routeId/vehicle.id — вид транспорту (1 трамвай, 2 тролейбус, 3 автобус).
"""
from pathlib import Path

from google.transit import gtfs_realtime_pb2

msg = gtfs_realtime_pb2.FeedMessage()
msg.header.gtfs_realtime_version = "2.0"
msg.header.timestamp = 1797660000
for i, (route, lat, lon, bearing, speed, label) in enumerate([
    ("1003", 50.4501, 30.5234, 90.0, 8.5, "5506"),
    ("2016", 50.4410, 30.4310, 271.5, 0.0, "1012"),
    ("3024", 50.5122, 30.6015, None, None, None),
]):
    e = msg.entity.add()
    e.id = f"e{i}"
    v = e.vehicle
    v.trip.route_id = route
    v.trip.trip_id = f"t{i}"
    v.position.latitude = lat
    v.position.longitude = lon
    if bearing is not None:
        v.position.bearing = bearing
        v.position.speed = speed
    v.timestamp = 1797659990 + i
    v.vehicle.id = f"{route[0]}{1000 + i}"
    if label:
        v.vehicle.label = label
# сутність без координат — має бути пропущена
msg.entity.add(id="no-pos").vehicle.trip.route_id = "3001"
Path(__file__).with_name("fixture.pb").write_bytes(msg.SerializeToString())
print("fixture.pb", len(msg.SerializeToString()), "bytes")
