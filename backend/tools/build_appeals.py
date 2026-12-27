"""Звернення киян до 1551: скільки їх на місяць за темами й районами. Відповідає на питання «чи збігаються цілі міста зі скаргами».

Джерело — відкритий набір контактного центру (портал даних Києва, API data.1551.gov.ua, один файл на місяць, 50–270 МБ).
У наборі є адреса кожного звернення. Платформа її не зберігає: адреса потрібна лише щоб визначити район, а у файл
потрапляють тільки суми за місяць. Номерів, адрес, виконавців і текстів відповідей у результаті немає, це перевіряє тест.
Теми воєнних наслідків (SKIP) не рахуються взагалі.

Одне питання в наборі повторюється, коли його передають від виконавця до виконавця; рахується один раз, за останнім записом.
Минулі місяці не перераховуються: щомісяця завантажується лише той, якого ще немає.

Пише frontend/public/access/appeals.json:
  themes   — [{id, title, goals: [назви показників із goals.json], note?}], порядок сталий;
  contents — [[номер теми, предмет звернення]];
  months   — [{month, all, themes: {тема: [без району, район 1…10]}, contents: [[номер предмета, кількість]…]}].

Запуск: .venv/bin/python -m tools.build_appeals [2026-11 …]    (без місяців — ті з останніх 12 повних, яких бракує; ≈15 с на місяць)
"""
from __future__ import annotations

import json
import re
import sys
import time
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable
from datetime import datetime
from zoneinfo import ZoneInfo

import httpx
import shapely

from tools.build_tables import Places, places, street_key
from tools.build_transit import ACCESS

OUT = ACCESS / "appeals.json"
API = "https://data.1551.gov.ua/api/data"
SOURCE = {"title": "Звернення до Контактного центру міста Києва 1551", "url": "https://data.kyivcity.gov.ua/dataset/dani-pro-nadkhodzhennia-zvernen-na-telefonni-hariachi-linii-v-avariino-dyspetcherski-sluzhby--aparat"}
WINDOW = 12
MIN_CONTENT = 20            # рідші предмети не зберігаємо: вони нічого не пояснюють
SKIP = {"Пошкодження будинків внаслідок обстрілів", "Допомога під час військових дій", "Територіальна оборона", "Мапа укриттів"}
OTHER = "other"

# id, назва, види звернень (поле kind), показники стратегії про те саме, чого ці показники не бачать
THEMES: list[tuple[str, str, list[str], list[str], str]] = [
    ("power", "Немає світла", ["Електропостачання"], [], ""),
    ("heat", "Опалення", ["Опалення"], ["Протяжність нових теплових мереж, прокладених за сучасними технологіями"],
     "Показник рахує прокладені мережі, а не будинки без тепла."),
    ("hot", "Гаряча вода", ["Гаряче водопостачання"], ["Протяжність нових теплових мереж, прокладених за сучасними технологіями"],
     "Показник рахує прокладені мережі, а не дні без гарячої води."),
    ("lift", "Ліфти", ["Ліфт"], [], ""),
    ("cold", "Холодна вода", ["Холодне водопостачання"], ["Ступінь зношеності водопровідних мереж"], "Показник рахує зношеність, а не перебої з водою."),
    ("pipes", "Труби й каналізація", ["Обслуговування зовнішніх та внутрішньобудинкових систем", "Залиття квартири"], ["Ступінь зношеності каналізаційних мереж"],
     "Показник стосується міських мереж, а більшість звернень про труби в самих будинках."),
    ("house", "Утримання будинків", ["Утримання будинку", "Освітлення приміщень", "Житлове господарство", "Антисанітарний стан"],
     ["Частка багатоквартирних будинків, де створено ОСББ", "Частка багатоквартирних будинків, де обрано управителів"],
     "Показники рахують, хто керує будинком, а не в якому він стані."),
    ("clean", "Прибирання й сміття", ["Санітарний стан приміщень; територій та об'єктів благоустрою", "Прибирання; санітарне утримання території; приміщень та об'єктів благоустрою", "Сміття"],
     ["Частка населення міста, що задоволене станом благоустрою в місті, за результатами соціологічних досліджень", "Частка роздільно зібраних побутових відходів від загального обсягу утворених"], ""),
    ("roads", "Дороги й тротуари", ["Дорожнє господарство", "Ремонт та укладання асфальтного покриття", "Порушення правил виконання робіт на об'єктах благоустрою"], [], ""),
    ("snow", "Сніг і лід", ["Прибирання снігу та льодяного покрову"], [], ""),
    ("transit", "Громадський транспорт", ["Транспорт"],
     ["Протяжність маршрутів громадського електротранспорту (трамвай, тролейбус)", "Середній рівень зносу рухомого складу наземного громадського транспорту"], ""),
    ("parking", "Паркування", [], ["Охоплення паркомісцями зареєстрованих автомобілів у місті Києві"], ""),
    ("green", "Дерева й газони", ["Утримання зелених насаджень", "Паркова і лісопаркова зони"], ["Забезпеченість зеленими зонами загального користування"],
     "Показник рахує площу зелених зон, а не догляд за ними."),
    ("shelter", "Укриття", ["Укриття", "Надзвичайні ситуації"],
     ["Частка населення, яку забезпечують укриттям об’єкти фонду захисних споруд цивільного захисту", "Кількість захисних споруд, облаштованих з урахуванням принципів інклюзивності та безбар’єрності"], ""),
    ("bills", "Рахунки за послуги", ["Перерахунки; нарахування плати та боргу; укладання договорів", "Питання квитанцій"], [], ""),
    ("social", "Соціальна допомога", ["Соціальне забезпечення"], ["Рівень задоволення потреб населення в соціальних послугах"], ""),
    ("trade", "Торгівля й реклама", ["Торгівля", "Зовнішня реклама", "Функціонування МАФ", "Утримання МАФ та прилеглої до нього території",
                                     "Перевірка наявності дозвільної документації; в разі її відсутності - демонтаж"],
     ["Частка незаконних тимчасових споруд для ведення підприємницької діяльності у загальній кількості таких об’єктів", "Частка самовільно встановлених рекламних засобів у загальній кількості таких об’єктів у місті Києві"], ""),
    ("lamps", "Вуличне освітлення", ["Освітлення територій"], ["Відсоток LED світильників у загальній кількості світлоточок зовнішнього освітлення міста Києва"],
     "Показник рахує LED, а не вулиці без світла."),
    ("gas", "Газ", ["Газифікація"], [], ""),
    ("play", "Майданчики", ["Облаштування майданчиків"], [], ""),
    ("noise", "Шум і порядок", ["Порушення громадського порядку і безпеки"], [], ""),
]
# предмети, які належать не до теми свого виду
MOVED = {"parking": ("паркування", "залишених транспортних засобів"), "transit": ("громадського транспорту", "роботи транспорту"), "house": ("санітарний стан приміщень", "вологе прибирання приміщень", "миття вікон")}
MOVED_FROM = {"parking": {"Транспорт", "Зауваження та претензії по роботі"}, "transit": {"Зауваження та претензії по роботі", "Пропозиції та побажання по роботі"},
              "house": {"Санітарний стан приміщень; територій та об'єктів благоустрою"}}
THEME_OF = {kind: t[0] for t in THEMES for kind in t[2]}


def tidy(s: str | None) -> str:
    """Предмет звернення без подвійних пробілів і різних апострофів; крапка з комою в наборі стоїть замість коми."""
    s = re.sub(r"[ʼ’'`]", "’", s or "").replace(";", ",")
    return re.sub(r"\s+", " ", s).strip(" ,")


def theme_of(kind: str, content: str) -> str:
    low = content.lower()
    for theme, words in MOVED.items():
        if kind in MOVED_FROM[theme] and any(w in low for w in words):
            return theme
    return THEME_OF.get(kind, OTHER)


def latest(rows: Iterable[dict]) -> list[dict]:
    """Одне питання — один запис: останній за номером. Попередні лишаються від передавання між виконавцями."""
    out: dict[str, dict] = {}
    for r in rows:
        if r["uid"] not in out or r["Id"] > out[r["uid"]]["Id"]:
            out[r["uid"]] = r
    return list(out.values())


def finder(p: Places) -> Callable[[str | None, str | None], int]:
    """Район за адресою: номер від 1, 0 — невідомо. Немає будинку в ГІС — досить вулиці, якщо вся вона в одному районі."""
    keys = list(p.buildings.items())
    pair = p.tree.query(shapely.points([v[1] for _, v in keys], [v[2] for _, v in keys]), predicate="within")
    street: dict[frozenset[str], set[int]] = defaultdict(set)
    home: dict[tuple[frozenset[str], str], int] = {}
    for i, d in pair.T.tolist():
        street[keys[i][0][0]].add(d + 1)
        home[keys[i][0]] = d + 1
    spot = {(v[0]): home.get(k, 0) for k, v in keys}
    cache: dict[tuple, int] = {}

    def find(name: str | None, number: str | None) -> int:
        k = (name, number)
        if k not in cache:
            cache[k] = 0
            names = [re.sub(r"\(.*?\)", " ", name or ""), *re.findall(r"\((.*?)\)", name or "")]   # «вул. Нова (Стара)»
            hit = next((h for s in names if (h := p.find(s, number))), None)
            if hit:
                cache[k] = spot[hit[0]]
            else:
                one = next((v for s in names if len(v := street.get(street_key(s), ())) == 1), ())
                cache[k] = next(iter(one), 0)
        return cache[k]
    return find


def count(rows: Iterable[dict], find: Callable[[str | None, str | None], int], n: int) -> tuple[dict[str, list[int]], Counter]:
    """Суми за темами: [без району, район 1…n], і кількість за парами (тема, предмет)."""
    themes: dict[str, list[int]] = {t[0]: [0] * (n + 1) for t in THEMES} | {OTHER: [0] * (n + 1)}
    contents: Counter = Counter()
    for r in latest(rows):
        what = tidy(r["content"])
        if what in SKIP:
            continue
        theme = theme_of(r["kind"], what)
        themes[theme][find(r["addressThoroughfare"], r["addressLocatorDesignator"])] += 1
        contents[theme, what] += 1
    return themes, contents


def previous(now: datetime, n: int = WINDOW) -> list[str]:
    """Останні n повних місяців."""
    i = now.year * 12 + now.month - 1
    return [f"{(i - k) // 12}-{(i - k) % 12 + 1:02}" for k in range(n, 0, -1)]


def fetch(month: str) -> list[dict]:
    r = httpx.get(f"{API}/{month.replace('-', '/')}", timeout=300, headers={"User-Agent": "kyiv-digital-twin (open data snapshot)"})
    r.raise_for_status()
    rows = r.json()
    if len(rows) < 10_000:
        raise RuntimeError(f"{month}: лише {len(rows)} записів")
    return rows


def main(argv: list[str]) -> None:
    old = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {"contents": [], "months": []}
    have = {m["month"]: m for m in old["months"]}
    todo = argv or [m for m in previous(datetime.now(ZoneInfo("Europe/Kyiv"))) if m not in have]
    if not todo:
        print("Усі повні місяці вже є")
        return
    p = places()
    names = json.loads((ACCESS / "profile.json").read_text(encoding="utf-8"))["districts"]
    order = {d.replace("’", "'"): i + 1 for i, d in enumerate(names)}
    to = [0, *(order[d.replace("’", "'")] for d in p.names)]           # номер району в ГІС → номер у профілі
    raw = finder(p)
    ids = [t[0] for t in THEMES] + [OTHER]
    contents: list[list] = [list(c) for c in old["contents"]]
    index = {(ids[t], c): i for i, (t, c) in enumerate(contents)}
    for month in todo:
        t0 = time.time()
        themes, what = count(fetch(month), lambda a, b: to[raw(a, b)], len(names))
        rows = []
        for (theme, c), n in sorted(what.items(), key=lambda x: (-x[1], x[0])):
            if n < MIN_CONTENT or theme == OTHER:
                continue
            if (theme, c) not in index:
                index[theme, c] = len(contents)
                contents.append([ids.index(theme), c])
            rows.append([index[theme, c], n])
        total, lost = sum(map(sum, themes.values())), sum(v[0] for v in themes.values())
        have[month] = {"month": month, "all": total, "themes": themes, "contents": rows}
        print(f"{month}: {total} звернень, район відомий для {100 - 100 * lost / total:.1f} %, інше {100 * sum(themes[OTHER]) / total:.1f} %; {time.time() - t0:.0f} с", flush=True)
        out = {"source": SOURCE, "districts": names,
               "themes": [{"id": i, "title": t, "goals": g, **({"note": note} if note else {})} for i, t, _, g, note in THEMES],
               "contents": contents, "months": [have[m] for m in sorted(have)]}
        OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1:])
