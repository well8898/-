"""창원 공무원 맛집지도 — 데이터 만들기

  python run.py collect          관공서 게시판에서 첨부파일 받기 (한국 인터넷에서)
  python run.py build            raw/ 파일 → 정제 → 위치 찾기 → 티어 → web/data/
  python run.py demo             예시 데이터로 지도 만들어 보기 (인터넷 필요 없음)

위치 찾기에는 카카오 REST API 키가 필요합니다:  set KAKAO_REST_API_KEY=키  (맥·리눅스는 export)
"""
from __future__ import annotations

import argparse
import re
import csv
import json
import sys
import tomllib
from datetime import date, datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from mjlib.clean import clean_place, guess_category, is_food, place_key  # noqa: E402
from mjlib.geocode import FOOD_GROUPS, Geocoder  # noqa: E402
from mjlib.records import table_records  # noqa: E402
from mjlib.tables import SUPPORTED, read_tables  # noqa: E402
from mjlib.tier import build_places, summary  # noqa: E402

RAW = HERE / "raw"
OUT = HERE / "output"
WEB_DATA = HERE / "web" / "data"

# 시별 설정: raw 폴더, 출처 이름, 카카오 검색 범위(서경도,남위도,동경도,북위도), 웹 데이터 파일
CITIES = {
    "changwon": {"raw": "창원시청", "source": "창원시청", "word": "창원",
                 "rect": "128.40,35.02,128.86,35.40", "cache": "geocode.json", "out": "places"},
    "jinju": {"raw": "jinju", "source": "진주시청", "word": "진주",
              "rect": "127.93,35.03,128.37,35.32", "cache": "geocode_jinju.json", "out": "jinju", "until": "2026-11-30"},
    "gimhae": {"raw": "gimhae", "source": "김해시청", "word": "김해",
               "rect": "128.65,35.14,129.02,35.40", "cache": "geocode_gimhae.json", "out": "gimhae", "until": "2026-11-30"},
}


def load_aliases(path: Path) -> dict[str, str]:
    """aliases.csv: 적힌이름,대표이름 — 같은 가게인데 다르게 적힌 것을 손으로 묶을 때."""
    if not path.exists():
        return {}
    out = {}
    with path.open(encoding="utf-8-sig") as f:
        for row in csv.reader(f):
            if len(row) >= 2 and row[0] and not row[0].startswith("#"):
                out[place_key(row[0])] = row[1].strip()
    return out


def load_excludes(path: Path) -> set[str]:
    if not path.exists():
        return set()
    return {place_key(l) for l in path.read_text(encoding="utf-8-sig").splitlines()
            if l.strip() and not l.startswith("#")}


def org_from_file(name: str) -> str:
    """수집기가 붙인 '게시글 제목__파일' 이름에서 부서: '(미래전략산업국 미래신산업과) 2026년…' → '미래전략산업국 미래신산업과'."""
    title = name.split("__")[0]
    m = re.match(r"\s*[(\[]([^)\]]+)[)\]]", title) or re.search(r"[(\[]([^)\]]*(과|국|실|동|면|읍|소|단|관|원|센터|담당관))[)\]]", title)
    return re.sub(r"\s+", " ", m.group(1)).strip() if m else ""


ROLE_TAIL = ("과장", "동장", "면장", "읍장", "소장", "단장", "관장", "실장", "국장", "센터장")


def org_from_title(title: str) -> str:
    """'2026년 6월 평거동장 업무추진비 집행내역' → '평거동', '도로과 업무(시책)추진비 …' → '도로과'."""
    t = re.sub(r"20\d{2}\s*년\s*(\d{1,2}\s*(~\s*\d{1,2}\s*)?월|\d\s*분기)?", " ", title)
    t = re.split(r"업무\s*(\(|추진|집행)", t)[0]
    t = re.sub(r"[(\[]\s*20\d{2}[^)\]]*[)\]]", " ", t)
    t = re.sub(r"\d*\s*년|\d{1,2}\s*([-~]\s*\d{1,2}\s*)?월|\d\s*분기", " ", t)
    t = re.sub(r"\s+", " ", t).strip(" -_·.,")
    if t.endswith("센터소장"):
        return t[:-2]
    for tail in ROLE_TAIL:
        if t.endswith(tail) and len(t) > len(tail):
            t = t[: -len(tail)] + tail[:-1] if tail != "센터장" else t[:-1]
            break
    return t


def load_titles(raw_dir: Path) -> dict[str, str]:
    """수집 목록(index.csv)의 파일명 → 게시글 제목."""
    p = raw_dir / "index.csv"
    if not p.exists():
        return {}
    with p.open(encoding="utf-8-sig") as f:
        return {r["파일명"]: r["게시글제목"] for r in csv.DictReader(f) if r.get("파일명")}


def parse_raw(raw_dir: Path, source_name: str = "") -> tuple[list, list[str]]:
    records, problems = [], []
    files = sorted(p for p in raw_dir.rglob("*") if p.is_file() and p.suffix.lower() in SUPPORTED
                   and p.name != "index.csv")
    for p in files:
        source = source_name or (p.parent.name if p.parent != raw_dir else "기타")
        try:
            recs = table_records(read_tables(p), source=source, file=p.name)
        except Exception as e:  # noqa: BLE001
            problems.append(f"{p.relative_to(raw_dir)}: 읽기 실패 — {e}")
            continue
        if not recs:
            problems.append(f"{p.relative_to(raw_dir)}: 표에서 '장소' 열을 찾지 못함")
        records += recs
    print(f"파일 {len(files)}개 → 집행 {len(records)}건")
    return records, problems


def read_since() -> str:
    p = HERE / "sources.toml"
    return tomllib.loads(p.read_text(encoding="utf-8")).get("since", "") if p.exists() else ""


def fix_future_years(records, today: str) -> int:
    """OCR이 연도를 잘못 읽어 미래 날짜가 된 건은 파일 제목의 연도로 바꾼다."""
    n = 0
    for r in records:
        if r.date and r.date > today:
            m = re.search(r"(20\d{2})\s*[년.]", r.file or "")
            if m and f"{m.group(1)}{r.date[4:]}" <= today:
                r.date = m.group(1) + r.date[4:]
                n += 1
    if n:
        print(f"미래 날짜 {n}건 → 파일 제목 연도로 고침")
    return n


def build(raw_dir: Path, cache: Path, *, today: date | None = None, label: str = "", use_since: bool = True,
          city: dict | None = None) -> dict:
    city = city or {}
    records, problems = parse_raw(raw_dir, city.get("source", ""))
    titles = load_titles(raw_dir)
    fix_future_years(records, (today or date.today()).isoformat())
    since = read_since() if use_since else ""
    if since:
        n = len(records)
        records = [r for r in records if not r.date or r.date >= since]
        print(f"{since} 이후만: {n}건 → {len(records)}건")
    until = city.get("until")
    if until:
        records = [r for r in records if not r.date or r.date <= until]
    aliases = load_aliases(HERE / "aliases.csv")
    excludes = load_excludes(HERE / "exclude.txt")
    geo = Geocoder(cache, region_word=city.get("word", "창원"), **({"rect": city["rect"]} if city.get("rect") else {}))
    if not geo.api_key:
        print("※ KAKAO_REST_API_KEY가 없어 캐시에 없는 가게는 지도에 안 나옵니다 (목록에는 나옴).")

    OUT.mkdir(exist_ok=True)
    rows, review = [], []
    for r in records:
        name, branch = clean_place(r.place)
        name = aliases.get(place_key(name), name)
        reason = ""
        if not is_food(r.place, r.purpose):
            reason = "식당 아님(상호·목적)"
        elif place_key(name) in excludes:
            reason = "exclude.txt"
        g = None
        if not reason:
            g = geo.lookup(name, branch)
            if g and g.get("kakao_category") and g.get("group") not in FOOD_GROUPS:
                reason = f"카카오 분류: {g.get('kakao_category', '')}"
            elif not g or g.get("lat") is None:
                reason = "위치 못 찾음"
        review.append({**r.as_dict(), "가게": name, "지점": branch, "제외사유": reason,
                       "카카오이름": (g or {}).get("kakao_name", ""), "주소": (g or {}).get("addr", "")})
        if reason:
            continue
        if g and g.get("lat") is not None and "dong" not in g:
            reg = geo.region(g["lat"], g["lng"])
            if reg:
                g.update(reg)  # 캐시 항목에도 구·동이 저장됨
        org = org_from_title(titles[r.file]) if r.file in titles else org_from_file(r.file)
        role = r.dept if r.dept and r.dept != "미상" and r.dept not in org and org not in r.dept else ""
        rows.append({
            "key": place_key(g["kakao_name"]) + "@" + g["addr"] if g else place_key(name),
            "name": name, "branch": branch, "source": r.source,
            "org": org or r.dept, "dept": " · ".join(x for x in (org, role) if x) or r.dept,
            "date": r.date, "purpose": r.purpose, "people": r.people, "amount": r.amount,
            "geo": g, "category": guess_category(name, (g or {}).get("kakao_category", "")),
        })
    geo.save()

    sfx0 = "" if city.get("out", "places") == "places" else "_" + city["out"]
    with (OUT / f"집행내역_검토용{sfx0}.csv").open("w", encoding="utf-8-sig", newline="") as f:
        if review:
            w = csv.DictWriter(f, fieldnames=list(review[0]))
            w.writeheader()
            w.writerows(review)

    places = build_places(rows, today=today)
    dates = sorted(r["date"] for r in rows if r["date"])
    data = {
        "generated": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "label": label,
        "period": [dates[0], dates[-1]] if dates else [],
        "sources": sorted({r["source"] for r in rows}),
        "depts": len({(r["source"], r["org"]) for r in rows}),
        "counts": {"records": len(records), "food_records": len(rows), "places": len(places),
                   "mapped": sum(1 for p in places if p["lat"]), **summary(places)},
        "places": places,
    }
    WEB_DATA.mkdir(parents=True, exist_ok=True)
    js = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    out = city.get("out", "places")
    (WEB_DATA / f"{out}.json").write_text(js, encoding="utf-8")
    # file:// 로 열어도 되도록 같은 내용을 스크립트로도 저장
    (WEB_DATA / f"{out}.js").write_text(f"window.MATJIP_DATA={js};\n", encoding="utf-8")
    sfx = "" if out == "places" else f"_{out}"
    (OUT / f"문제파일{sfx}.txt").write_text("\n".join(problems) or "없음\n", encoding="utf-8")

    c = data["counts"]
    print(f"식당 집행 {c['food_records']}건 → 가게 {c['places']}곳 (지도 표시 {c['mapped']}곳)")
    print("티어별: " + ", ".join(f"{t}티어 {c[f'tier{t}']}곳" for t in range(1, 6)))
    if problems:
        print(f"읽지 못한 파일 {len(problems)}개 → output/문제파일{sfx}.txt")
    print("검토용 표 → output/집행내역_검토용.csv,  지도 → web/index.html")
    return data


def collect():
    from mjlib.collect import Collector

    cfg = tomllib.loads((HERE / "sources.toml").read_text(encoding="utf-8"))
    Collector(RAW, delay=0.4).run(cfg.get("source", []))


def demo():
    from demo_data import make_demo

    demo_raw = HERE / "demo" / "raw"
    cache = make_demo(demo_raw, HERE / "demo" / "geocode_cache.json")
    build(demo_raw, cache, today=date(2026, 11, 30), label="예시 데이터 (실제 가게 아님)", use_since=False)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=["collect", "build", "demo"])
    ap.add_argument("--city", choices=[*CITIES, "all"], default="all", help="build 할 시 (기본: 전부)")
    a = ap.parse_args()
    if a.cmd == "collect":
        collect()
    elif a.cmd == "build":
        for key, c in CITIES.items():
            if a.city in ("all", key) and (RAW / c["raw"]).exists():
                print(f"\n=== {c['source']} ===")
                build(RAW / c["raw"], HERE / "cache" / c["cache"], city=c)
    else:
        demo()


if __name__ == "__main__":
    main()
