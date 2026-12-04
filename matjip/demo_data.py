"""예시 데이터 만들기. 가게 이름은 모두 지어낸 것이고 좌표도 동네 근처에 흩뿌린 값이다.
실제 공개 파일과 비슷한 모양(제목 줄, 합계 줄, 표기 흔들림, 식당 아닌 집행)을 일부러 섞었다."""
from __future__ import annotations

import csv
import json
import random
from datetime import date, timedelta
from pathlib import Path

# (이름, 동네 중심 좌표, 분류 문자열)
HOODS = {
    "상남동": (35.2219, 128.6823), "용호동": (35.2363, 128.6829), "중앙동": (35.2263, 128.6780),
    "사림동": (35.2390, 128.6890), "오동동": (35.2052, 128.5760), "중원로": (35.1505, 128.6600),
    "명서동": (35.2490, 128.6440), "가음정": (35.2140, 128.7020),
}
PLACES = [
    ("예시아구찜 본가", "오동동", "음식점 > 한식 > 해물,생선 > 아구"),
    ("예시 한정식 용지", "용호동", "음식점 > 한식 > 한정식"),
    ("예시돼지국밥", "중앙동", "음식점 > 한식 > 국밥"),
    ("예시숯불갈비", "상남동", "음식점 > 한식 > 육류,고기 > 갈비"),
    ("예시횟집", "중원로", "음식점 > 일식 > 회"),
    ("예시복집", "오동동", "음식점 > 한식 > 해물,생선 > 복어"),
    ("예시곰탕", "사림동", "음식점 > 한식 > 설렁탕,곰탕"),
    ("예시 쌈밥정식", "명서동", "음식점 > 한식 > 쌈밥"),
    ("예시반점", "상남동", "음식점 > 중식 > 중국요리"),
    ("예시 장어마을", "가음정", "음식점 > 한식 > 해물,생선 > 장어"),
    ("예시추어탕", "사림동", "음식점 > 한식 > 추어탕"),
    ("예시 한우명가", "용호동", "음식점 > 한식 > 육류,고기 > 한우"),
    ("예시칼국수", "중앙동", "음식점 > 한식 > 국수 > 칼국수"),
    ("예시초밥", "상남동", "음식점 > 일식 > 초밥,롤"),
    ("예시 해물탕", "중원로", "음식점 > 한식 > 해물,생선"),
    ("예시 오리집", "명서동", "음식점 > 한식 > 육류,고기 > 오리"),
    ("예시 커피", "용호동", "음식점 > 카페 > 커피전문점"),
    ("예시 순두부", "가음정", "음식점 > 한식 > 두부전문점"),
    ("예시 밀면", "오동동", "음식점 > 한식 > 냉면 > 밀면"),
    ("예시 대게집", "중원로", "음식점 > 한식 > 해물,생선 > 게,대게"),
    ("예시 막창", "상남동", "음식점 > 한식 > 육류,고기 > 곱창,막창"),
    ("예시 보리밥", "사림동", "음식점 > 한식 > 보리밥"),
    ("예시 파스타", "용호동", "음식점 > 양식 > 이탈리안"),
    ("예시 낙지", "중앙동", "음식점 > 한식 > 해물,생선 > 낙지"),
    ("예시 백반", "사림동", "음식점 > 한식"),
    ("예시 냉면", "명서동", "음식점 > 한식 > 냉면"),
    ("예시 삼계탕", "가음정", "음식점 > 한식 > 삼계탕"),
    ("예시 라멘", "상남동", "음식점 > 일식 > 일본식라면"),
    ("예시 베이커리", "중앙동", "음식점 > 간식 > 제과,베이커리"),
    ("예시 생선구이", "오동동", "음식점 > 한식 > 해물,생선 > 생선구이"),
    ("예시 소고기국밥", "명서동", "음식점 > 한식 > 국밥"),
    ("예시 두루치기", "가음정", "음식점 > 한식 > 육류,고기"),
    ("예시 도다리쑥국", "중원로", "음식점 > 한식 > 해물,생선"),
    ("예시 감자탕", "사림동", "음식점 > 한식 > 감자탕"),
    ("예시 비빔밥", "용호동", "음식점 > 한식 > 비빔밥"),
]
DEPTS = [("창원시청", "시장"), ("창원시청", "부시장"), ("창원시청", "기획조정실장"),
         ("창원시청", "행정국장"), ("창원시청", "경제일자리국장"),
         ("경상남도청", "도지사"), ("경상남도청", "행정부지사")]
PURPOSES = ["지역 현안 업무 협의 간담회", "유관기관 협력 간담회", "직원 격려 오찬", "시책 추진 관계자 만찬",
            "언론 관계자 간담회", "부서 업무 추진 협의", "민원 해결 관계자 간담회"]
NOISE = [("예시꽃집", "퇴임 공무원 축하 화분"), ("예시마트", "간담회 다과 구입"), ("예시 화원", "근조화환")]


def _variants(name: str, rnd: random.Random) -> str:
    """같은 가게를 다르게 적는 흔들림."""
    r = rnd.random()
    if r < 0.12:
        return name.replace(" ", "")
    if r < 0.18:
        return f"(주){name}"
    if r < 0.22:
        return f"{name} 외 1곳"
    return name


def make_demo(raw_dir: Path, cache_path: Path, seed: int = 7) -> Path:
    rnd = random.Random(seed)
    raw_dir.mkdir(parents=True, exist_ok=True)
    for old in raw_dir.rglob("*"):
        if old.is_file():
            old.unlink()

    # 가게마다 인기도: 지프 분포 비슷하게, 부서마다 단골 몇 곳을 더 자주 간다
    weights = [1 / (i + 1) ** 0.9 for i in range(len(PLACES))]
    rnd.shuffle(weights)
    start, end = date(2024, 12, 1), date(2026, 11, 30)
    by_file: dict[tuple, list] = {}
    for src, dept in DEPTS:
        fav = rnd.sample(range(len(PLACES)), 4)
        w = [weights[i] * (3 if i in fav else 1) for i in range(len(PLACES))]
        for _ in range(rnd.randint(55, 90)):
            d = start + timedelta(days=rnd.randrange((end - start).days))
            if d.weekday() >= 5:
                continue
            i = rnd.choices(range(len(PLACES)), weights=w)[0]
            people = rnd.randint(3, 14)
            amount = people * rnd.choice([18000, 22000, 25000, 28000, 30000])
            by_file.setdefault((src, dept, d.year, d.month), []).append(
                (d, _variants(PLACES[i][0], rnd), rnd.choice(PURPOSES), people, amount))
        for _ in range(3):
            d = start + timedelta(days=rnd.randrange((end - start).days))
            nm, pur = rnd.choice(NOISE)
            by_file.setdefault((src, dept, d.year, d.month), []).append((d, nm, pur, 0, 50000))

    import openpyxl

    for (src, dept, y, m), rows in by_file.items():
        rows.sort()
        folder = raw_dir / src
        folder.mkdir(exist_ok=True)
        title = f"{y}년 {m}월 {dept} 업무추진비 집행내역"
        if src == "창원시청":  # 엑셀: 위에 제목 줄, 아래에 합계 줄
            wb = openpyxl.Workbook()
            ws = wb.active
            ws.append([title])
            ws.append([])
            ws.append(["연번", "집행일시", "집행장소", "집행목적", "대상인원", "집행금액(원)", "결제방법"])
            for n, (d, nm, pur, ppl, amt) in enumerate(rows, 1):
                ws.append([n, f"{d:%Y-%m-%d} 12:{rnd.randint(0, 5)}0", nm, pur, f"{ppl}명" if ppl else "-", amt, "카드"])
            ws.append(["합계", "", "", "", "", sum(r[4] for r in rows), ""])
            wb.save(folder / f"{title}__{dept} 업무추진비({m}월).xlsx")
        else:  # CSV(cp949): 날짜를 '월.일'로만 적는 기관
            with (folder / f"{title}__{dept}_{y}년{m:02d}월.csv").open("w", encoding="cp949", newline="") as f:
                w = csv.writer(f)
                w.writerow(["일자", "사용처", "사용목적", "인원", "금액", "결제"])
                for d, nm, pur, ppl, amt in rows:
                    w.writerow([f"{d.month}.{d.day}", nm, pur, ppl or "", f"{amt:,}", "법인카드"])

    # 위치 캐시: 실제 검색 대신 동네 근처에 흩뿌린 좌표
    from mjlib.clean import clean_place

    cache = {}
    for nm, hood, cat in PLACES:
        lat, lng = HOODS[hood]
        name, branch = clean_place(nm)
        g = {"lat": round(lat + rnd.uniform(-0.004, 0.004), 6), "lng": round(lng + rnd.uniform(-0.005, 0.005), 6),
             "addr": f"경남 창원시 (예시) {hood}", "kakao_name": nm, "kakao_category": cat,
             "group": "CE7" if "카페" in cat else "FD6", "url": "", "phone": ""}
        for v in {nm, nm.replace(" ", "")}:
            cache[f"{clean_place(v)[0]}|{branch}"] = g
    for nm, _ in NOISE:
        cache[f"{nm}|"] = None
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")
    return cache_path
