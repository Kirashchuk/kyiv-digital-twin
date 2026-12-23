"""Справжні кольори стін: фотографії київських будинків з Вікісховища.

1. Вікідані (SPARQL) → споруди Києва з координатами й фотографією; пам'ятні дошки, могили, площі й знищені
   будівлі відкидаються (`KINDS`, `NAMED`, `NOT_A_HOUSE`);
2. споруда належить будівлі ГІС, у контурі якої стоїть її точка, або найближчій до NEAR_M;
3. зменшені копії фото (330 px) завантажуються в `backend/data/walls/` повільно, за правилами Вікімедіа: два з'єднання,
   паузи, пошана до Retry-After, у підписі програми — адреса сайту;
4. колір стіни вимірює `wall_colour.py`; усі фото переглянуто на око, помилки записано у `wall_fixes.json`:
   ім'я файлу → правильна фарба або null, якщо стіни на фото не видно (інтер'єр, дерева, інша будівля);
5. з кількох фото одного будинку береться переглянуте й найпевніше.

Результат: `frontend/public/tiles/buildings/walls.json` — objectid → фарба; `wall-photos.json` — objectid → назва файлу на
Вікісховищі, щоб у картці будинку можна було відкрити фото, його автора й ліцензію. Самі фото в репозиторій не входять.

    python -m tools.build_walls [--refresh] [--offline]
"""
from __future__ import annotations

import collections
import hashlib
import json
import queue
import re
import sys
import threading
import time
import urllib.parse
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import httpx
import numpy as np
import shapely
from PIL import Image

from tools.build_streets import DATA, OUT, project
from tools.wall_colour import MIN_SURE, measure, paint, to_lab

CACHE = DATA / "walls"
FIXES = Path(__file__).with_name("wall_fixes.json")
#: Вікімедіа просить, щоб програма називала себе й давала контакт; тут це адреса відкритого сайту двійника.
AGENT = {"User-Agent": "KyivDigitalTwinFacadesBot/0.8 (https://kirashchuk.github.io/kyiv-digital-twin/) httpx"}
SPARQL = "https://query.wikidata.org/sparql"
THUMB = "https://thumb.wikimedia.org/wikipedia/commons/thumb/{a}/{b}/{name}/330px-{name}"
BOX = ('SERVICE wikibase:box { ?i wdt:P625 ?c. bd:serviceParam wikibase:cornerWest "Point(30.24 50.213)"^^geo:wktLiteral. '
       'bd:serviceParam wikibase:cornerEast "Point(30.826 50.591)"^^geo:wktLiteral. }')
ASK = {"kind": "?i wdt:P31 ?v.", "img": "?i wdt:P18 ?v.", "label": '?i rdfs:label ?v. FILTER(LANG(?v)="uk")'}

#: Класи Вікіданих, що означають будівлю: будівля, пам'ятка культури чи архітектури, прибутковий і житловий будинок,
#: особняк, маєток, дача, палац; церква, храм, собор, синагога; школа, гімназія, ліцей, університет, інститут; лікарня,
#: музей, галерея, бібліотека, театр, кінотеатр, концертна зала, будинок культури; готель, хмарочос, торговий центр, суд.
KINDS = set("""Q41176 Q2065736 Q16970 Q2319498 Q811165 Q67786463 Q2031836 Q1577547 Q11755880 Q27686 Q1802963 Q7075 Q34627 Q41253
Q55043 Q24354 Q3914 Q33506 Q16917 Q16560 Q11303 Q12104567 Q44539 Q1244442 Q153562 Q56242225 Q879050 Q84727571 Q18142 Q2977
Q11315 Q5061188 Q1060829 Q160169 Q207694 Q3918 Q31855 Q38723 Q41487 Q16463""".split())
NAMED = re.compile(r"будин|садиб|особняк|церкв|корпус|театр|музей|школ|флігел|готел|палац|собор|костел|храм|бізнес|гімназ|клуб|"
                   r"дзвіниц|келі|лікарн|аптек|інститут|університет", re.I)
NOT_A_HOUSE = re.compile(r"могил|надгроб|пам.ятн(ик|ий знак)|вулиц|провул|площа|узвіз|бульвар|проспект|(із|з) села|дошк|кладовищ|"
                         r"некропол|мур|брам|ворота|фонтан|парк|сквер|міст\b|станція|руїн|фундамент|не збер|знищен|втрачен", re.I)
NEAR_M, MIN_AREA, PER_ITEM = 15.0, 60.0, 2


def wikidata(refresh: bool) -> dict[str, list[dict]]:
    out = {}
    for k, what in ASK.items():
        path = CACHE / f"wd-{k}.json"
        if refresh or not path.exists():
            r = httpx.post(SPARQL, data={"query": f"SELECT DISTINCT ?i ?c ?v WHERE {{ {BOX} {what} }}"}, timeout=120,
                           headers={**AGENT, "Accept": "application/sparql-results+json"})
            r.raise_for_status()
            path.write_text(r.text, encoding="utf-8")
            time.sleep(2)
        out[k] = json.loads(path.read_text(encoding="utf-8"))["results"]["bindings"]
    return out


def file_name(url: str) -> str:
    """Адреса Special:FilePath → назва файлу так, як її зберігає Вікісховище."""
    name = urllib.parse.unquote(url.split("FilePath/")[1]).replace(" ", "_")
    return name[0].upper() + name[1:]


def houses(rows: dict[str, list[dict]]) -> dict[str, tuple[tuple[float, float], list[str]]]:
    """Споруди з фото: предмет → ((довгота, широта), назви файлів)."""
    qid = lambda b: b["i"]["value"].rsplit("/", 1)[1]
    kinds = collections.defaultdict(set)
    for b in rows["kind"]:
        kinds[qid(b)].add(b["v"]["value"].rsplit("/", 1)[1])
    label = {qid(b): b["v"]["value"] for b in rows["label"]}
    out: dict[str, tuple[tuple[float, float], list[str]]] = {}
    for b in rows["img"]:
        q, at = qid(b), re.match(r"Point\(([-\d.]+) ([-\d.]+)\)", b["c"]["value"])
        if not at or NOT_A_HOUSE.search(label.get(q, "")) or not (kinds[q] & KINDS or NAMED.search(label.get(q, ""))):
            continue
        name = file_name(b["v"]["value"])
        files = out.setdefault(q, ((float(at[1]), float(at[2])), []))[1]
        if name.lower().endswith((".jpg", ".jpeg", ".png")) and name not in files:
            files.append(name)
    return {q: (at, sorted(files)[:PER_ITEM]) for q, (at, files) in out.items() if files}


def match(items: dict, buildings: np.ndarray, oids: np.ndarray) -> list[tuple[str, int, float]]:
    """[(назва файлу, objectid, відстань до контуру, м)]; `buildings` — у метрах проєкції міста."""
    keys = list(items)
    big = np.flatnonzero(shapely.area(buildings) > MIN_AREA)
    pts = project(shapely.points([items[q][0] for q in keys]))
    pi, bi = shapely.STRtree(buildings[big]).query_nearest(pts, max_distance=NEAR_M, all_matches=False)
    far = shapely.distance(pts[pi], buildings[big][bi])
    return [(f, int(oids[big[b]]), round(float(d), 1)) for p, b, d in zip(pi, bi, far) for f in items[keys[p]][1]]


def local(name: str) -> Path:
    return CACHE / "photos" / f"{hashlib.md5(name.encode()).hexdigest()}.jpg"


def download(names: list[str]) -> None:
    """Лише нові фото; не більше двох з'єднань одночасно."""
    todo: queue.Queue[str] = queue.Queue()
    for n in names:
        if not local(n).exists():
            todo.put(n)
    hold = [0.0]                                                     # до якого часу сервер просив не звертатися

    def work() -> None:
        with httpx.Client(timeout=40, headers=AGENT) as http:
            while True:
                try:
                    n = todo.get_nowait()
                except queue.Empty:
                    return
                h = hashlib.md5(n.encode()).hexdigest()
                for _ in range(5):
                    time.sleep(max(0.0, hold[0] - time.time()))
                    try:
                        r = http.get(THUMB.format(a=h[0], b=h[:2], name=urllib.parse.quote(n)))
                    except httpx.HTTPError:
                        time.sleep(5)
                        continue
                    if r.status_code == 200:
                        local(n).write_bytes(r.content)
                    if r.status_code != 429:
                        break
                    hold[0] = time.time() + int(r.headers.get("retry-after") or 20) + 1
                time.sleep(0.5)

    workers = [threading.Thread(target=work) for _ in range(2)]
    for t in workers:
        t.start()
    for t in workers:
        t.join()


def look(name: str) -> tuple[str, tuple[int, int, int] | None, float]:
    """Фарба за одним фото; None — фото немає або стіни на ньому не видно."""
    try:
        with Image.open(local(name)) as im:
            got = measure(im)
    except OSError:
        return name, None, 0.0
    return (name, paint(got[0]), got[1]) if got else (name, None, 0.0)


def choose(photos: list[tuple[str, tuple[int, int, int] | None, float, float]], fixes: dict[str, str | None]):
    """Найкраще фото будинку: (фарба, назва файлу) або None. `photos` — (назва, фарба, певність, відстань)."""
    best, score = None, 0.0
    for name, rgb, sure, far in photos:
        if name in fixes:
            if fixes[name] is None:
                continue
            rgb, sure = tuple(bytes.fromhex(fixes[name])), max(sure, 0.5)
        if rgb is None or sure < MIN_SURE:
            continue
        s = sure / (1 + far / 5)                                     # точка в контурі надійніша за точку поруч
        if s > score:
            best, score = (rgb, name), s
    return best


def main() -> None:
    from tools.build_buildings import load_raw

    t = time.time()
    (CACHE / "photos").mkdir(parents=True, exist_ok=True)
    fixes = json.loads(FIXES.read_text(encoding="utf-8"))["fixes"]
    geoms, props = load_raw()
    items = houses(wikidata("--refresh" in sys.argv))
    links = match(items, project(geoms), np.array([p["objectid"] for p in props]))
    names = sorted({f for f, _, _ in links})
    if "--offline" not in sys.argv:
        download(names)
    with ProcessPoolExecutor() as pool:
        seen = {n: (rgb, sure) for n, rgb, sure in pool.map(look, names, chunksize=16)}
    per = collections.defaultdict(list)
    for f, oid, far in links:
        per[oid].append((f, *seen[f], far))
    got = {oid: w for oid in sorted(per) if (w := choose(per[oid], fixes))}
    walls = {str(o): "%02x%02x%02x" % tuple(rgb) for o, (rgb, _) in got.items()}
    grey = sum(float(np.hypot(*to_lab(np.array(rgb, np.uint8).reshape(1, 1, 3))[0, 0, 1:])) < 6 for rgb, _ in got.values())
    meta = {"source": "Wikimedia Commons, Wikidata", "url": "https://commons.wikimedia.org/", "date": time.strftime("%Y-%m-%d"),
            "items": len(items), "photos": sum(local(n).exists() for n in names), "fixed": sum(v is not None for v in fixes.values()),
            "rejected": sum(v is None for v in fixes.values()), "buildings": len(walls)}
    dump = lambda name, d: (OUT / "buildings" / name).write_text(json.dumps(d, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    dump("walls.json", {**meta, "walls": walls})
    dump("wall-photos.json", {str(o): f for o, (_, f) in got.items()})
    print(json.dumps(meta, ensure_ascii=False), f"сірих і білих {grey}", f"{time.time() - t:.0f} с")


if __name__ == "__main__":
    main()
