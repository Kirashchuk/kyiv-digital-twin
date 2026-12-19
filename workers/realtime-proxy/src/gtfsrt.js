// Мінімальний розбір GTFS-Realtime (protobuf) без залежностей: лише те, що потрібно для положень транспорту.
// Схема: https://gtfs.org/realtime/proto/ — FeedMessage { header = 1, entity = 2 }, FeedEntity { id = 1, vehicle = 4 },
// VehiclePosition { trip = 1, position = 2, timestamp = 5, vehicle = 8 }, TripDescriptor { route_id = 5 },
// Position { latitude = 1, longitude = 2, bearing = 3, speed = 5 } (float), VehicleDescriptor { id = 1, label = 2 }.

const utf8 = new TextDecoder();

/** Читач protobuf: варінти, фіксовані 32/64 біти, поля з довжиною. Невідомі поля пропускаються. */
class Reader {
  constructor(buf, start = 0, end = buf.length) {
    this.buf = buf; this.pos = start; this.end = end;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  varint() {
    // числа GTFS-RT (час у секундах, перелічення) вміщаються в 2^53 — рахуємо в Number
    let result = 0, mul = 1, b;
    do {
      if (this.pos >= this.end) throw new Error('protobuf: обірваний varint');
      b = this.buf[this.pos++];
      result += (b & 0x7f) * mul;
      mul *= 128;
    } while (b & 0x80);
    return result;
  }
  float() { const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }
  bytes() {
    const len = this.varint();
    const start = this.pos;
    this.pos += len;
    if (this.pos > this.end) throw new Error('protobuf: поле виходить за межі');
    return [start, this.pos];
  }
  string() { const [s, e] = this.bytes(); return utf8.decode(this.buf.subarray(s, e)); }
  sub() { const [s, e] = this.bytes(); return new Reader(this.buf, s, e); }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.bytes();
    else if (wire === 5) this.pos += 4;
    else throw new Error(`protobuf: невідомий тип поля ${wire}`);
  }
  /** Перебір полів: fn(номер, тип) повертає true, якщо поле прочитано. */
  fields(fn) {
    while (this.pos < this.end) {
      const key = this.varint();
      const no = Math.floor(key / 8), wire = key & 7;
      if (!fn(no, wire)) this.skip(wire);
    }
  }
}

function position(r) {
  const p = {};
  r.fields((no, wire) => {
    if (wire !== 5) return false;
    if (no === 1) p.lat = r.float();
    else if (no === 2) p.lon = r.float();
    else if (no === 3) p.bearing = r.float();
    else if (no === 5) p.speed = r.float();
    else return false;
    return true;
  });
  return p;
}

function vehiclePosition(r) {
  const v = {};
  r.fields((no, wire) => {
    if (no === 1 && wire === 2) {
      const t = r.sub();
      t.fields((n, w) => (n === 5 && w === 2 ? ((v.route = t.string()), true) : false));
    } else if (no === 2 && wire === 2) Object.assign(v, position(r.sub()));
    else if (no === 5 && wire === 0) v.ts = r.varint();
    else if (no === 8 && wire === 2) {
      const d = r.sub();
      d.fields((n, w) => {
        if (w !== 2) return false;
        if (n === 1) v.id = d.string();
        else if (n === 2) v.label = d.string();
        else return false;
        return true;
      });
    } else return false;
    return true;
  });
  return v;
}

/** FeedMessage → { timestamp, vehicles: [{ id, route, label, lat, lon, bearing, speed, ts }] } (лише з координатами). */
export function decodeFeed(buf) {
  const r = new Reader(buf instanceof Uint8Array ? buf : new Uint8Array(buf));
  const out = { timestamp: null, vehicles: [] };
  r.fields((no, wire) => {
    if (wire !== 2) return false;
    if (no === 1) {
      const h = r.sub();
      h.fields((n, w) => (n === 3 && w === 0 ? ((out.timestamp = h.varint()), true) : false));
    } else if (no === 2) {
      const e = r.sub();
      let entityId = null, v = null;
      e.fields((n, w) => {
        if (w !== 2) return false;
        if (n === 1) entityId = e.string();
        else if (n === 4) v = vehiclePosition(e.sub());
        else return false;
        return true;
      });
      if (v && Number.isFinite(v.lat) && Number.isFinite(v.lon) && (v.lat !== 0 || v.lon !== 0)) {
        v.id ??= entityId;
        out.vehicles.push(v);
      }
    } else return false;
    return true;
  });
  return out;
}

/** Вид транспорту за префіксом маршруту (паспорт набору на Порталі даних Києва): 1 трамвай, 2 тролейбус, 3 автобус. */
export const KIND = { 1: 'tram', 2: 'trolleybus', 3: 'bus' };
export const kindOf = (route, id) => KIND[String(route || id || '')[0]] ?? 'other';
