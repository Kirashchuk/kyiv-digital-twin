"""Населення й місткість до 2034 року: скільком людям і чого бракуватиме (етап 4 стратегічного плану).

Три варіанти, а не одне число: перепису не було з 2001 року, а Держстат не оприлюднює демографію міста з 2022-го.
Усі вихідні числа стоять нижче разом із джерелом; решта — арифметика, яку можна повторити.

  Мешканці. Населення на 1 січня + народження − померлі + міграція, рік за роком.
  Садки. Вихованці комунальних садків ≈ частка дітей, народжених 2–5 років тому. Частку знято з 2023–2026 років.
  Школи. Покоління переходять із класу в клас; у перший клас приходить частка народжених 6 років тому.
  Укриття. Потреба — місце для кожного мешканця (ціль міста 100 %), наявне — місткість фонду на 30.07.2026.

Райони: прогнозу за районами немає в жодному джерелі, тож частка району в місті вважається сталою.

Запуск: .venv/bin/python -m tools.build_population   (миттєво, без мережі) → frontend/public/access/population.json
"""
from __future__ import annotations

import json

from app.config import BASE_DIR

OUT = BASE_DIR.parent.parent / "frontend" / "public" / "access" / "population.json"
START, END = 2026, 2034
VARIANTS = ("low", "mid", "high")

SOURCES = {
    "stat22": ("Держстат, чисельність наявного населення на 01.01.2022; райони — у збірнику міського центру медстатистики за 2022 рік",
               "https://medstat.kiev.ua/wp-content/uploads/2023/04/%D0%94%D0%BE%D0%B2%D1%96%D0%B4%D0%BD%D0%B8%D0%BA-%D1%80%D1%96%D1%87%D0%BD%D0%B8%D0%B9-2022-1.pdf"),
    "births": ("Народження 2009–2018 років: збірник міського центру медстатистики за 2018 рік",
               "https://medstat.kiev.ua/wp-content/uploads/2019/05/%D0%9E%D1%81%D0%BD%D0%BE%D0%B2%D0%BD%D1%96-%D0%BF%D0%BE%D0%BA%D0%B0%D0%B7%D0%BD%D0%B8%D0%BA%D0%B8-%D0%B7%D0%B4%D0%BE%D1%80%D0%BE%D0%B2%D1%8F-%D1%82%D0%B0-%D0%BC%D0%B5%D0%B4%D0%B8%D1%87%D0%BD%D0%BE%D1%97-%D0%B4%D0%BE%D0%BF%D0%BE%D0%BC%D0%BE%D0%B3%D0%B8-%D0%B4%D1%96%D1%82%D1%8F%D0%BC-2018.pdf"),
    "regions": ("Держстат, «Регіони України»: народжені 2019–2021, померлі, населення",
                "https://stat.gov.ua/sites/default/files/2023-07/%D0%A1%D1%82%D0%B0%D1%82%D0%B8%D1%81%D1%82%D0%B8%D1%87%D0%BD%D0%B8%D0%B9%20%D0%B7%D0%B1%D1%96%D1%80%D0%BD%D0%B8%D0%BA%20%D0%A0%D0%B5%D0%B3%D1%96%D0%BE%D0%BD%D0%B8%20%D0%A3%D0%BA%D1%80%D0%B0%D1%97%D0%BD%D0%B8%20%D0%BA%D0%BD%D0%B8%D0%B3%D0%B0%201.pdf"),
    "justice": ("Міністерство юстиції: народження й смерті 2022–2026 років, у переказі «Хмарочоса» й «Главкома»",
                "https://my.ua/uk/articles/article/2026-11-05-demografichna-situatsiia-v-kiievi-proval-chi-strimanii-optimizm"),
    "deaths25": ("Міністерство юстиції: народження й смерті за 2025 рік",
                 "https://glavcom.ua/country/society/minjust-opriljudnilo-statistiku-narodzhuvanosti-ta-smertnosti-za-2025-rik-1099375.html"),
    "kse": ("KSE Institute, прогноз населення України до 2041 року, жовтень 2026",
            "https://institute.kse.ua/wp-content/uploads/2026/10/demography_and_labor_report_ukr_october_2026.pdf"),
    "ptukha": ("Позняк О., «Демографія та соціальна економіка», 2020, № 2: фактичне населення Києва, міграція 2009–2018 років",
               "https://dse.org.ua/arhcive/40/2.pdf"),
    "edu26": ("Департамент освіти і науки, план роботи на 2026 рік, с. 5–7: садки, укриття, учні",
              "https://minio.kyivcity.gov.ua/kyivcity/sites/25/uploaded-files/%20%D1%80%D0%BE%D0%B1%D0%BE%D1%82%D0%B8%202026.pdf"),
    "edu24": ("Департамент освіти і науки, звіт за 2024 рік, с. 5–6: проєктна потужність садків",
              "https://minio.kyivcity.gov.ua/kyivcity/sites/25/uploaded-files/ilovepdfmerged-5-1.pdf"),
    "strategy": ("Проєкт змін до Стратегії міста, 2024, с. 18: вихованці садків 2021–2023 років",
                 "https://dei-2023.kyivcity.gov.ua/files/2024/9/25/proekt_zmin_Strategi.pdf"),
    "autumn26": ("Відповідь Департаменту освіти «Хмарочосу», вересень 2026: учні, першокласники, вихованці садків",
                 "https://my.ua/uk/articles/article/2026-11-10-pershoklasnikiv-u-kiievi-maizhe-vdvichi-menshe-nizh-do-viini-skilki-ditei-sili-za-parti"),
    "shelter": ("КМДА, фонд захисних споруд на 30.07.2026, у переказі УНІАН",
                "https://www.unian.ua/war/naymenshe-ukrittiv-v-desnyanskomu-rayoni-kiyeva-kmda-novini-kiyeva-13467300.html"),
    "shelter_pct": ("ZN.UA, 02.09.2026: забезпеченість укриттями трьох районів, місто рахує від 3,7 млн мешканців",
                    "https://zn.ua/ukr/local-government/khto-zbuduje-ukrittja-i-khto-vidpovidaje-za-bezpeku-kijan.html"),
    "districts": ("«Телеграф», 28.06.2025, за даними управлінь освіти районів: садки, школи, наповненість класів",
                  "https://news.telegraf.com.ua/ukr/kiev/2025-06-27/5913226-v-yakikh-rayonakh-kieva-sadki-ta-shkoli-perepovneni-a-de-nedobir-tsifri-vid-kmda-i-poradi-batkam"),
}

# ------------------------------------------------------------------ вихідні числа
# 2023, 2024 — округлені в джерелі; 2026 — подвоєне перше півріччя (8 352)
BIRTHS = {2009: 32488, 2010: 32082, 2011: 32068, 2012: 33887, 2013: 33305, 2014: 34821, 2015: 35558, 2016: 36570, 2017: 35359, 2018: 34586,
          2019: 32503, 2020: 30670, 2021: 29611, 2022: 17148, 2023: 19950, 2024: 19700, 2025: 19410, 2026: 2 * 8352}
STAT_2022, RESIDENT_2022, AGED_0_17 = 2_952_301, 2_910_994, 568_547
DEATHS_2019, RESIDENT_2019 = 33_137, 2_909_512
DEATHS_2025, DEATHS_2025_UA = 36_296, 485_296
PUPILS_ALL_2025 = 326_400                 # усі школи, 05.09.2025
IN_SCHOOL = 301.2 / 379.8                 # учні на одну дитину 6–17 років за оцінкою фактичного населення 2018 року (Позняк)
CITY_CLAIM = 3_700_000                    # від цього числа місто рахує забезпеченість укриттями

# KSE, вся Україна: песимістичний, помірний, оптимістичний
UA_2026 = 29_400_000
UA_BIRTHS_2026, UA_BIRTHS_2040 = 167, dict(low=146, mid=190, high=227)
UA_DEATHS = dict(low=(543, 480), mid=(513, 479), high=(506, 468))                                   # тис. на рік: 2026–2030, 2031–2035
UA_MIGRATION = dict(low=[-380, -360, -340, -330, -320, -460], mid=[-250, -230, -230, 230, 210, 170], high=[-200, -180, 40, 410, 350, 280])  # 2026–2031
UA_MIGRATION_SUM = dict(low=-1790, mid=370, high=1640)                                              # 2026–2040
INTERNAL = [12688, 8366, 8163, 14703, 14222, 11956, 11937, 10682, 31, 9483]                         # міжрегіональне сальдо Києва, 2009–2018

KIDS = {2021: 105_200, 2022: 88_700, 2023: 76_800, 2024: 67_200, 2025: 61_500, 2026: 54_300}        # вихованці комунальних садків
KIDS_FIT = (2023, 2024, 2025, 2026)       # 2021 — до великої війни, 2022 — садки масово стояли без укриттів
SHELTER_USED = 0.932                      # місця в укриттях діючих садків зайняті на 93,2 % (кінець 2025 року)
KINDERGARTEN_GOAL, KINDERGARTEN_NOW = 55, 47   # охоплення комунальними садками: ціль 2027 року й факт 2025-го, %
PUPILS_2026, FIRST_2026 = 252_200, 16_600      # комунальні школи, вересень 2026
SENIOR = 0.6                              # припущення: частка дев'ятикласників, що йдуть у 10-й клас
SHELTERS = 2_182_467

# район: населення 2022, вихованці садків, учні, учнів у класі (2024/25; None — джерело не називає)
DISTRICTS = {
    "Голосіївський": (253272, 5162, 22223, 29.0), "Дарницький": (347684, 10239, 43678, 30.4), "Деснянський": (365193, 8889, 33900, 26.5),
    "Дніпровський": (356368, 8784, None, 31.5), "Оболонський": (316242, 7420, 26480, 29.0), "Печерський": (165348, 1742, 12600, 25.4),
    "Подільський": (210347, 5472, 20063, 26.2), "Святошинський": (340580, 9000, 32000, 27.3), "Солом'янський": (386647, 8108, 31000, 28.0),
    "Шевченківський": (210620, 4824, 21055, 25.0),
}
SHELTER_PCT = {"Деснянський": 39, "Оболонський": 75, "Подільський": 82}
YEARS = range(START, END + 1)


# ------------------------------------------------------------------ населення
def estimates() -> dict[str, float]:
    """Скільки людей у місті на початок 2026 року за двома непрямими ознаками. Обидві грубі, але незалежні одна від одної."""
    aged_6_17 = AGED_0_17 - sum(BIRTHS[y] for y in range(2016, 2022))
    return {"pupils": PUPILS_ALL_2025 / IN_SCHOOL / (aged_6_17 / RESIDENT_2022), "deaths": DEATHS_2025 / (DEATHS_2019 / RESIDENT_2019)}


def base() -> dict[str, float]:
    e = estimates()
    return {"low": STAT_2022, "mid": round(sum(e.values()) / len(e), -5), "high": CITY_CLAIM}


def births(v: str) -> dict[int, float]:
    """Відомі роки, далі рівень 2026 року за темпом зміни народжень в Україні."""
    grow = UA_BIRTHS_2040[v] / UA_BIRTHS_2026 - 1
    return {**BIRTHS, **{y: BIRTHS[2026] * (1 + grow * (y - 2026) / 14) for y in range(2027, END + 1)}}


def abroad(v: str) -> dict[int, float]:
    """Сальдо із закордоном за рік: частка Києва дорівнює його частці в населенні країни."""
    known = UA_MIGRATION[v]
    later = (UA_MIGRATION_SUM[v] - sum(known)) / 9
    return {y: 1000 * (known[y - 2026] if y <= 2031 else later) * base()[v] / UA_2026 for y in YEARS}


def population(v: str) -> list[float]:
    b, m, inside = births(v), abroad(v), sum(INTERNAL) / len(INTERNAL)
    out = [base()[v]]
    for y in range(START, END):
        deaths = 1000 * UA_DEATHS[v][y > 2030] * DEATHS_2025 / DEATHS_2025_UA
        out.append(out[-1] + b[y] - deaths + m[y] + inside)
    return out


def moved_children(v: str, y: int, first: int, last: int) -> float:
    """Діти віком first…last серед тих, хто виїхав за кордон чи повернувся від початку 2026 року (частка віку — як у місті 2022 року)."""
    if (first, last) == (6, 16):
        born = range(2005, 2016)
        share = (AGED_0_17 - sum(BIRTHS[i] for i in range(2016, 2022))) / 12 * len(born) / RESIDENT_2022
    else:
        share = sum(BIRTHS[2021 - a] for a in range(first, last + 1)) / RESIDENT_2022
    return share * sum(n for i, n in abroad(v).items() if i <= y)


# ------------------------------------------------------------------ садки
def cohort(b: dict[int, float], y: int) -> float:
    return sum(b[y - a] for a in range(2, 6))


def kindergarten_rates(fit=KIDS_FIT) -> dict[str, float]:
    r = [KIDS[y] / cohort(BIRTHS, y) for y in fit]
    return {"low": min(r), "mid": sum(r) / len(r), "high": max(r) * KINDERGARTEN_GOAL / KINDERGARTEN_NOW}


def kindergarten(v: str) -> list[float]:
    """Верхній варіант припускає ще й те, що місто досягне своєї цілі охоплення садками."""
    b, r = births(v), kindergarten_rates()[v]
    return [float(KIDS[START])] + [r * (cohort(b, y) + moved_children(v, y, 2, 5)) for y in YEARS if y > START]


def kindergarten_check() -> dict[str, float]:
    """Чесна перевірка: частка лише за 2023–2024 роками передбачає 2025 і 2026; похибка, %."""
    r = kindergarten_rates((2023, 2024))["mid"]
    return {str(y): 100 * (r * cohort(BIRTHS, y) / KIDS[y] - 1) for y in (2025, 2026)}


# ------------------------------------------------------------------ школи
def stay(senior: float = SENIOR) -> dict[str, float]:
    """Частка народжених, які вчаться в комунальних школах: перший клас 2026 року й класи 2–11 того самого року."""
    older = sum(BIRTHS[2026 - 5 - g] * (senior if g > 9 else 1) for g in range(2, 12))
    first, rest = FIRST_2026 / BIRTHS[2020], (PUPILS_2026 - FIRST_2026) / older
    return {"low": first, "mid": (first + rest) / 2, "high": rest, "older": rest}


def pupils(v: str, senior: float = SENIOR) -> list[float]:
    """Клас g восени року y — діти, народжені y−5−g. Хто вже вчиться, вчиться далі; нові першокласники приходять із часткою варіанта."""
    b, s = births(v), stay(senior)
    out = []
    for y in YEARS:
        n = 0.0
        for g in range(1, 12):
            born = y - 5 - g
            rate = s["older"] if born < 2020 else s["low"] if born == 2020 else s[v]
            n += b[born] * rate * (senior if g > 9 else 1)
        out.append(n + (moved_children(v, y, 6, 16) * s["older"] if y > START else 0))
    return out


# ------------------------------------------------------------------ файл
def main() -> None:
    from datetime import date

    pop, kids, school = ({v: f(v) for v in VARIANTS} for f in (population, kindergarten, pupils))
    r = lambda xs, k=-2: [int(round(x, k)) for x in xs]  # noqa: E731
    e = estimates()
    out = {
        "generated_at": date.today().isoformat(), "years": list(YEARS), "variants": list(VARIANTS),
        "population": {**{v: r(pop[v], -3) for v in VARIANTS}, "stat2022": STAT_2022,
                       "checks": {k: int(round(x, -4)) for k, x in e.items()}, "city_claim": CITY_CLAIM},
        "births": {str(y): BIRTHS[y] for y in range(2015, 2027)},
        "kindergarten": {**{v: r(kids[v]) for v in VARIANTS}, "past": {str(y): n for y, n in KIDS.items() if y < START},
                         "capacity": int(round(KIDS[2025] / SHELTER_USED, -2)), "shelter_places": 84_500, "design": 106_400,
                         "rate": round(kindergarten_rates()["mid"], 3), "check": {y: round(x, 1) for y, x in kindergarten_check().items()}},
        "school": {**{v: r(school[v]) for v in VARIANTS}, "first_grade": FIRST_2026, "stay": {v: round(stay()[v], 3) for v in VARIANTS},
                   "senior_range": r([pupils("mid", 0.5)[-1], pupils("mid", 0.8)[-1]])},
        "shelter": {"capacity": SHELTERS, "date": "2026-07-30"},
        "districts": {d: {"population": p, "kids": k, "pupils": s, "class": c, "shelter_pct": SHELTER_PCT.get(d)}
                      for d, (p, k, s, c) in DISTRICTS.items()},
        "sources": [{"title": t, "url": u} for t, u in SOURCES.values()],
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    for name, t in (("Мешканці", pop), ("Садки", kids), ("Школи", school)):
        for v in VARIANTS:
            print(f"{name:9} {v:5}", *(f"{x / 1000:8.1f}" for x in t[v]))
    print("Перевірки:", {k: round(x) for k, x in e.items()}, kindergarten_rates(), kindergarten_check(), stay(), out["school"]["senior_range"])


if __name__ == "__main__":
    main()
