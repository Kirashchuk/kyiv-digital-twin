"""Пішохідна мережа Києва: скільки насправді йти до укриття, садка чи зупинки.

Пряма лінія не бачить колії, шосе, Дніпра й закритих територій. Тому відстань рахується найкоротшим шляхом
дорогами, тротуарами, стежками й переходами OpenStreetMap (через Overture Maps, тема transportation, анонімно з S3:
Overpass з хмарних сесій недоступний).

* **Вузли** — перехрестя мережі й злами доріг після спрощення (SIMPLIFY_M), **ребра** — відрізки між ними.
* Не беруться автомагістралі, недобудоване, покинуте й усе, куди пішоходам заборонено (`foot=no`, `access=no`);
  приватні проїзди лишаються: здебільшого це двори житлових комплексів.
* Великі вулиці (`trunk`, `primary`, `secondary`) позначено: будинок прив'язується до них, лише коли іншої дороги
  поруч немає, — інакше «перейти» шестисмугове шосе можна було б будь-де.
* **Двори.** Навпростець газоном на карті не намальовано, тож до мережі додано зрізи до CUT_M між сусідніми вузлами
  (тріангуляція Делоне), якщо вони не перетинають будинку, паркану, стіни, колії, великої вулиці чи води й справді
  скорочують шлях (понад CUT_GAIN разу).
* **Прив'язка** (будинок чи об'єкт → мережа): найближча точка найближчого відрізка. Відстань =
  підхід + шлях мережею + підхід, але не менша за пряму. До DIRECT_M іде пряма: у дворі навпростець.

Ту саму мережу (`frontend/public/access/walk.kdt`) бере браузер, тож планувальник рахує так само: формули прив'язки
й шляху в `frontend/src/walk-core.ts` — дзеркало цього файла, їх звіряє тест.
"""
from __future__ import annotations

import gzip
import json
import math
from pathlib import Path

import numpy as np
import shapely
import shapely.geometry
import shapely.ops
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components, dijkstra

from app.config import BASE_DIR, settings

KX, KY = math.cos(math.radians(50.45)) * 111_320.0, 110_540.0
CACHE = BASE_DIR.parent / "data" / "walk_segments.parquet"
SIMPLIFY_M = 4.0          # точність лінії дороги
QUANT_M = 0.5             # крок координат у файлі
MIN_COMPONENT = 60        # менші «острівці» — недомальовані доріжки, до них не прив'язуємо
DIRECT_M = 40.0           # ближче за це — навпростець
CUT_M = 80.0              # найдовший зріз двором
CUT_GAIN = 1.3            # зріз потрібен, якщо шлях мережею довший у стільки разів
MAJOR_PENALTY = 4.0       # у скільки разів ближчою має бути велика вулиця, щоб прив'язатися до неї
MAX_M = 2550.0            # далі не рахуємо (межа байта у файлах відстаней)
SKIP = {"motorway"}
MAJOR = {"trunk", "primary", "secondary"}
BAD_FLAGS = {"is_under_construction", "is_abandoned"}


# ------------------------------------------------------------------ дані
def segments(refresh: bool = False):
    import pyarrow.parquet as pq

    if refresh or not CACHE.exists():
        from tools.osm import read_overture
        cols = ["subtype", "class", "connectors", "access_restrictions", "road_flags", "geometry"]
        tab, release = read_overture("segment", cols, theme="transportation")
        CACHE.parent.mkdir(parents=True, exist_ok=True)
        pq.write_table(tab.replace_schema_metadata({"release": release}), CACHE)
    tab = pq.read_table(CACHE)
    return tab.to_pydict(), (tab.schema.metadata or {}).get(b"release", b"").decode()


def walkable(cls: str | None, rules, flags) -> bool:
    """Чи можна йти: заборона для всіх або для пішоходів, якої не знімає окремий дозвіл пішоходам."""
    if cls in SKIP:
        return False
    if any(set(f["values"] or ()) & BAD_FLAGS for f in flags or [] if not f.get("between")):
        return False
    denied = allowed = False
    for r in rules or []:
        w = r.get("when") or {}
        if r.get("between") or w.get("heading") or w.get("during"):
            continue                                   # заборона на частині відрізка, в один бік чи в певні години
        modes = w.get("mode") or []
        foot = "foot" in modes
        if r["access_type"] == "denied" and (foot or (not modes and not w.get("using") and not w.get("recognized"))):
            denied = True
        elif r["access_type"] in ("allowed", "designated") and foot:
            allowed = True
    return allowed or not denied


# ------------------------------------------------------------------ мережа
class Net:
    """Мережа в метрах від південно-західного кута меж Києва."""

    def __init__(self, x, y, a, b, major):
        self.x, self.y = np.asarray(x, float), np.asarray(y, float)
        self.a, self.b, self.major = np.asarray(a), np.asarray(b), np.asarray(major, bool)
        self.len = np.hypot(self.x[self.a] - self.x[self.b], self.y[self.a] - self.y[self.b])
        self.n = len(self.x)
        g = coo_matrix((np.maximum(self.len, 1e-3), (self.a, self.b)), shape=(self.n, self.n)).tocsr()
        self.graph = g.maximum(g.T)
        lines = shapely.linestrings(np.stack([np.c_[self.x[self.a], self.y[self.a]], np.c_[self.x[self.b], self.y[self.b]]], 1))
        self.minor = np.nonzero(~self.major)[0]
        self.majors = np.nonzero(self.major)[0]
        self.t_minor, self.t_major = shapely.STRtree(lines[self.minor]), shapely.STRtree(lines[self.majors])

    def snap(self, px, py):
        """Точки → (ребро, частка вздовж ребра, підхід у метрах)."""
        p = shapely.points(px, py)
        n = len(p)

        def near(tree, ids):
            i, d = tree.query_nearest(p, return_distance=True, all_matches=False)
            e, dd = np.zeros(n, int), np.full(n, np.inf)
            e[i[0]], dd[i[0]] = ids[i[1]], d
            return e, dd
        e1, d1 = near(self.t_minor, self.minor)
        e2, d2 = near(self.t_major, self.majors) if len(self.majors) else (e1, np.full(n, np.inf))
        use = d2 * MAJOR_PENALTY < d1
        e, d = np.where(use, e2, e1), np.where(use, d2, d1)
        ax, ay, bx, by = self.x[self.a[e]], self.y[self.a[e]], self.x[self.b[e]], self.y[self.b[e]]
        L2 = np.maximum((bx - ax) ** 2 + (by - ay) ** 2, 1e-9)
        t = np.clip(((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / L2, 0, 1)
        return e, t, d

    def nearest(self, sx, sy, px, py, extra=None):
        """Відстань пішки від кожної точки p до найближчого з об'єктів s і номер цього об'єкта.
        extra — (вузол, номер об'єкта, метрів): додаткові входи, напр. усі вузли всередині парку."""
        e, t, d = self.snap(sx, sy)
        L = self.len[e]
        src = np.r_[self.a[e], self.b[e]]
        w = np.r_[d + t * L, d + (1 - t) * L]
        own = np.r_[np.arange(len(sx)), np.arange(len(sx))]
        if extra is not None:
            src, own, w = np.r_[src, extra[0]], np.r_[own, extra[1]], np.r_[w, extra[2]]
        # для кожного вузла — найближчий вхід; далі шлях від спільного «надвузла»
        o = np.lexsort((w, src))
        first = np.r_[True, src[o][1:] != src[o][:-1]]
        src, own, w = src[o][first], own[o][first], np.maximum(w[o][first], 1e-3)
        c = self.graph.tocoo()
        big = coo_matrix((np.r_[c.data, w], (np.r_[c.row, np.full(len(src), self.n)], np.r_[c.col, src])),
                         shape=(self.n + 1, self.n + 1)).tocsr()
        dist, pred = dijkstra(big, indices=self.n, limit=MAX_M + 500, return_predecessors=True)
        root = self._roots(dist, pred, src, own)
        pe, pt, pd = self.snap(px, py)
        PL = self.len[pe]
        da, db = pd + pt * PL + dist[self.a[pe]], pd + (1 - pt) * PL + dist[self.b[pe]]
        out = np.minimum(da, db)
        who = np.where(da <= db, root[self.a[pe]], root[self.b[pe]])
        # об'єкт на тому самому відрізку: просто вздовж нього
        by_edge: dict[int, list[int]] = {}
        for k, ed in enumerate(e):
            by_edge.setdefault(int(ed), []).append(k)
        for i in np.nonzero(np.isin(pe, e))[0]:
            for k in by_edge[int(pe[i])]:
                v = pd[i] + d[k] + abs(pt[i] - t[k]) * PL[i]
                if v < out[i]:
                    out[i], who[i] = v, k
        return out, who

    def pairs(self, sx, sy, px, py, limit: float, step: int = 64):
        """Усі пари «точка p — об'єкт s», між якими не більш як limit метрів пішки: (номери p, номери s, метри).
        Правила ті самі, що й для послуг (build_access): до DIRECT_M навпростець, далі мережею, але не менше за пряму."""
        sx, sy, px, py = (np.asarray(v, float) for v in (sx, sy, px, py))
        (e, t, d), (pe, pt, pd) = self.snap(sx, sy), self.snap(px, py)
        L, PL = self.len[e], self.len[pe]
        k = len(sx)
        c = self.graph.tocoo()
        near = shapely.STRtree(shapely.points(px, py)).query(shapely.points(sx, sy), predicate="dwithin", distance=limit)
        lo, hi = np.searchsorted(near[0], [np.arange(k), np.arange(k) + 1])
        out = []
        for i in range(0, k, step):
            j = np.arange(i, min(i + step, k))
            row = np.r_[j, j] - i + self.n                          # об'єкт — окремий вузол з двома входами в мережу
            w = np.maximum(np.r_[d[j] + t[j] * L[j], d[j] + (1 - t[j]) * L[j]], 1e-3)
            big = coo_matrix((np.r_[c.data, w], (np.r_[c.row, row], np.r_[c.col, self.a[e[j]], self.b[e[j]]])),
                             shape=(self.n + len(j),) * 2).tocsr()
            dist = dijkstra(big, indices=np.arange(self.n, self.n + len(j)), limit=limit)
            for q in j.tolist():
                p = near[1][lo[q]:hi[q]]
                row_ = dist[q - i]
                v = np.minimum(pd[p] + pt[p] * PL[p] + row_[self.a[pe[p]]], pd[p] + (1 - pt[p]) * PL[p] + row_[self.b[pe[p]]])
                v = np.where(pe[p] == e[q], np.minimum(v, pd[p] + d[q] + np.abs(pt[p] - t[q]) * PL[p]), v)
                straight = np.hypot(px[p] - sx[q], py[p] - sy[q])
                v = np.where(straight <= DIRECT_M, straight, np.maximum(v, straight))
                ok = v <= limit
                out.append((p[ok], np.full(int(ok.sum()), q), v[ok]))
        if not out:
            return np.zeros(0, int), np.zeros(0, int), np.zeros(0)
        return tuple(np.concatenate(v) for v in zip(*out))

    def _roots(self, dist, pred, src, own):
        root = np.full(self.n + 1, -1)
        root_src = np.full(self.n + 1, -1)
        root_src[src] = own
        for v in np.argsort(dist):
            if not np.isfinite(dist[v]):
                break
            if v == self.n:
                continue
            root[v] = root_src[v] if pred[v] == self.n else root[pred[v]]
        return root


def park_entries(net: Net, polys):
    """Входи в парки: усі вузли мережі всередині полігона; парк без стежок — точка на його межі. → (x, y, номер парку)."""
    own, inside = shapely.STRtree(shapely.points(net.x, net.y)).query(shapely.buffer(polys, 8), predicate="contains")
    rest = np.setdiff1d(np.arange(len(polys)), own)
    edge = shapely.get_coordinates(shapely.get_point(shapely.get_exterior_ring(shapely.get_geometry(polys[rest], 0)), 0))
    return np.r_[net.x[inside], edge[:, 0]], np.r_[net.y[inside], edge[:, 1]], np.r_[own, rest]


def on_foot(net: Net, sx, sy, shapes, px, py):
    """Відстань пішки від точок p до найближчого об'єкта: до DIRECT_M навпростець, далі мережею, але не менше за пряму.
    shapes — самі об'єкти (точки або полігони), sx, sy — входи до них. → (пішки, по прямій, номер входу, номер об'єкта по прямій)."""
    d, who = net.nearest(sx, sy, px, py)
    ix, dd = shapely.STRtree(shapes).query_nearest(shapely.points(px, py), return_distance=True, all_matches=False)
    straight, near = np.full(len(px), 9e9), np.zeros(len(px), int)
    straight[ix[0]], near[ix[0]] = dd, ix[1]
    return np.where(straight <= DIRECT_M, straight, np.maximum(d, straight)), straight, who, near


def obstacles(rail, roads, refresh: bool = False):
    """Те, крізь що не пройти: будинки, паркани й стіни, колії, великі вулиці, вода (метри)."""
    import pyarrow.parquet as pq

    from tools.build_buildings import RAW
    w, s = settings.kyiv_bbox[:2]
    parts = [rail, roads]
    for kind, ok in (("infrastructure", lambda sub, cls: sub == "barrier" and cls in ("fence", "wall", "retaining_wall")),
                     ("water", lambda sub, cls: sub not in ("spring", "physical"))):
        path = CACHE.with_name(f"walk_{kind}.parquet")
        if refresh or not path.exists():
            from tools.osm import read_overture
            pq.write_table(read_overture(kind, ["subtype", "class", "geometry"], theme="base")[0], path)
        t = pq.read_table(path).to_pydict()
        g = shapely.from_wkb([g for g, a, b in zip(t["geometry"], t["subtype"], t["class"]) if ok(a, b)])
        parts.append(shapely.transform(g, lambda c: (c - [w, s]) * [KX, KY]))
    houses = []
    with RAW.open(encoding="utf-8") as fh:
        for line in fh:
            houses.append(shapely.geometry.shape(json.loads(line)["geometry"]))
    parts.append(shapely.transform(np.array(houses, dtype=object), lambda c: (c - [w, s]) * [KX, KY]))
    g = np.concatenate(parts)
    return g[~shapely.is_empty(g) & (shapely.get_type_id(g) != 0)]


def yard_cuts(x, y, ed, blocks) -> np.ndarray:
    """Зрізи навпростець: від найкоротших, кожен — лише якщо мережа з уже доданими зрізами веде помітно довше."""
    import heapq

    from scipy.spatial import Delaunay
    tri = Delaunay(np.c_[x, y]).simplices
    c = np.unique(np.sort(np.r_[tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [0, 2]]], axis=1), axis=0)
    L = np.hypot(x[c[:, 0]] - x[c[:, 1]], y[c[:, 0]] - y[c[:, 1]])
    c, L = c[(L <= CUT_M) & (L > 2)], L[(L <= CUT_M) & (L > 2)]
    lines = shapely.linestrings(np.stack([np.c_[x[c[:, 0]], y[c[:, 0]]], np.c_[x[c[:, 1]], y[c[:, 1]]]], 1))
    hit = np.unique(shapely.STRtree(blocks).query(lines, predicate="crosses")[0])
    free = np.setdiff1d(np.arange(len(c)), hit)
    free = free[np.argsort(L[free], kind="stable")]
    adj: list[dict[int, float]] = [{} for _ in range(len(x))]
    for (a, b), d in zip(ed.tolist(), np.hypot(x[ed[:, 0]] - x[ed[:, 1]], y[ed[:, 0]] - y[ed[:, 1]]).tolist()):
        adj[a][b] = adj[b][a] = d

    def reachable(a, b, limit):
        best, heap = {a: 0.0}, [(0.0, a)]
        while heap:
            d, v = heapq.heappop(heap)
            if v == b:
                return True
            if d > best[v]:
                continue
            for u, w_ in adj[v].items():
                nd = d + w_
                if nd <= limit and nd < best.get(u, math.inf):
                    best[u] = nd
                    heapq.heappush(heap, (nd, u))
        return False
    out = []
    for i in free.tolist():
        a, b = int(c[i, 0]), int(c[i, 1])
        d = float(L[i])
        if b not in adj[a] and not reachable(a, b, d * CUT_GAIN):
            adj[a][b] = adj[b][a] = d
            out.append((a, b))
    print(f"Зрізи дворами: {len(out)} з {len(c)} кандидатів ({len(hit)} перекрито)")
    return np.array(out, int).reshape(-1, 2)


def build(area=None, refresh: bool = False) -> tuple[Net, dict]:
    """area — полігон (градуси), поза яким мережа не потрібна: райони Києва з запасом."""
    t, release = segments(refresh)
    w, s, e, n = settings.kyiv_bbox
    geoms = shapely.transform(shapely.from_wkb(t["geometry"]), lambda c: (c - [w, s]) * [KX, KY])
    lengths = shapely.length(geoms)
    ids: dict[tuple[int, int], int] = {}
    xs, ys = [], []

    def node(x, y):
        k = (round(x / QUANT_M), round(y / QUANT_M))
        i = ids.get(k)
        if i is None:
            i = ids[k] = len(xs)
            xs.append(k[0] * QUANT_M)
            ys.append(k[1] * QUANT_M)
        return i
    edges: dict[tuple[int, int], bool] = {}
    used = 0
    for i, sub in enumerate(t["subtype"]):
        cls = t["class"][i]
        if sub != "road" or not walkable(cls, t["access_restrictions"][i], t["road_flags"][i]):
            continue
        used += 1
        g, L = geoms[i], lengths[i]
        cuts = sorted({0.0, 1.0, *(float(c["at"]) for c in t["connectors"][i] or [])})
        for u, v in zip(cuts, cuts[1:]):
            part = shapely.ops.substring(g, u * L, v * L) if len(cuts) > 2 else g
            co = shapely.get_coordinates(shapely.simplify(part, SIMPLIFY_M))
            q = [node(*c) for c in co]
            for a, b in zip(q, q[1:]):
                if a != b:
                    k = (min(a, b), max(a, b))
                    edges[k] = edges.get(k, True) and cls in MAJOR
    ed = np.array(list(edges), int)
    major = np.array(list(edges.values()), bool)
    # лише великі зв'язні частини й лише вузли в межах міста
    _, comp = connected_components(coo_matrix((np.ones(len(ed)), (ed[:, 0], ed[:, 1])), shape=(len(xs),) * 2), directed=False)
    size = np.bincount(comp)
    X, Y = np.array(xs), np.array(ys)
    ok = (size[comp] >= MIN_COMPONENT) & (X >= 0) & (Y >= 0) & (X <= (e - w) * KX) & (Y <= (n - s) * KY)
    if area is not None:
        shapely.prepare(area)
        ok &= shapely.contains_xy(area, X / KX + w, Y / KY + s)
    keep = ok[ed[:, 0]] & ok[ed[:, 1]]
    ed, major = ed[keep], major[keep]
    nodes = np.unique(ed)
    order = nodes[np.argsort(_morton(X[nodes], Y[nodes]))]        # сусіди поруч у файлі — менший gzip
    back = np.full(len(X), -1)
    back[order] = np.arange(len(order))
    ed = np.sort(back[ed], axis=1)
    X, Y = X[order], Y[order]
    kind = np.array([c or "" for c in t["class"]])
    sub = np.array(t["subtype"])
    tunnel = np.array([any("is_tunnel" in (f["values"] or ()) for f in fl or []) for fl in t["road_flags"]])
    rail = geoms[(sub == "rail") & np.isin(kind, ["standard_gauge", "light_rail", "narrow_gauge", "unknown"])]
    roads = geoms[(sub == "road") & np.isin(kind, [*MAJOR, *SKIP]) & ~tunnel]
    cuts = yard_cuts(X, Y, ed, obstacles(rail, roads, refresh))
    ed, major = np.r_[ed, np.sort(cuts, axis=1)], np.r_[major, np.zeros(len(cuts), bool)]
    o = np.lexsort((ed[:, 1], ed[:, 0]))
    net = Net(X, Y, ed[o, 0], ed[o, 1], major[o])
    return net, {"release": release, "segments": used, "nodes": net.n, "edges": len(net.a), "yard_cuts": len(cuts), "km": round(net.len.sum() / 1000)}


def _morton(x, y):
    a, b = (np.asarray(x) / 2).astype(np.uint64), (np.asarray(y) / 2).astype(np.uint64)
    out = np.zeros(len(a), np.uint64)
    for i in range(16):
        out |= ((a >> np.uint64(i)) & np.uint64(1)) << np.uint64(2 * i)
        out |= ((b >> np.uint64(i)) & np.uint64(1)) << np.uint64(2 * i + 1)
    return out


# ------------------------------------------------------------------ файл для браузера
def _varint(v: np.ndarray) -> bytes:
    """Цілі ≥ 0 по 7 біт на байт."""
    out = bytearray()
    for n in v.tolist():
        while n > 127:
            out.append(n & 127 | 128)
            n >>= 7
        out.append(n)
    return bytes(out)


def _zigzag(v: np.ndarray) -> np.ndarray:
    return np.where(v >= 0, v * 2, -v * 2 - 1)


def write(net: Net, path: Path) -> int:
    """gzip: uint32 вузлів, uint32 ребер, далі varint — Δx, Δy (крок QUANT_M), Δa, (b − a)·2 + велика вулиця."""
    qx, qy = np.round(net.x / QUANT_M).astype(int), np.round(net.y / QUANT_M).astype(int)
    body = b"".join([np.array([net.n, len(net.a)], "<u4").tobytes(),
                     _varint(_zigzag(np.diff(qx, prepend=0))), _varint(_zigzag(np.diff(qy, prepend=0))),
                     _varint(np.diff(net.a, prepend=0)), _varint((net.b - net.a) * 2 + net.major)])
    data = gzip.compress(body, compresslevel=9, mtime=0)
    path.write_bytes(data)
    return len(data)


def read(path: Path) -> Net:
    """Готова мережа з файла: щоб рахувати від неї, не збираючи наново (зрізи дворами — кілька хвилин)."""
    raw = gzip.decompress(path.read_bytes())
    n, m = np.frombuffer(raw, "<u4", 2).tolist()
    b = np.frombuffer(raw, np.uint8, offset=8)
    end = np.nonzero(b < 128)[0]                                    # останній байт кожного числа
    start = np.r_[0, end[:-1] + 1]
    if len(end) != 2 * n + 2 * m or end[-1] != len(b) - 1:
        raise ValueError(f"{path.name} пошкоджено")
    v = np.zeros(len(end), np.int64)
    for k in range(int((end - start).max()) + 1):
        has = start + k <= end
        v[has] |= (b[start[has] + k].astype(np.int64) & 127) << (7 * k)
    x, y, a, ab = np.split(v, [n, 2 * n, 2 * n + m])
    x, y = (np.cumsum(np.where(q & 1, -((q + 1) >> 1), q >> 1)) * QUANT_M for q in (x, y))
    a = np.cumsum(a)
    return Net(x, y, a, a + (ab >> 1), ab & 1)


if __name__ == "__main__":
    import time
    t0 = time.time()
    net_, info = build()
    print(json.dumps(info), f"{time.time() - t0:.0f} с")
    print("КБ:", write(net_, Path("/tmp/walk.kdt")) // 1024)
