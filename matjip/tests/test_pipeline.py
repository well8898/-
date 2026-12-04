import sys
import zipfile
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mjlib.clean import clean_place, guess_category, is_food, place_key  # noqa: E402
from mjlib.geocode import pick_best  # noqa: E402
from mjlib.records import dept_from_filename, map_header, parse_date, parse_people, table_records  # noqa: E402
from mjlib.tables import html_tables, read_tables  # noqa: E402
from mjlib.tier import assign_tiers, build_places  # noqa: E402


def test_parse_date_forms():
    assert parse_date("2025-03-04 12:30") == "2025-03-04"
    assert parse_date("2025.3.4.") == "2025-03-04"
    assert parse_date("25.03.04", 2025) == "2025-03-04"
    assert parse_date("3.4(화)", 2025) == "2025-03-04"
    assert parse_date("3월 4일", 2025) == "2025-03-04"
    assert parse_date("4일", 2025, 3) == "2025-03-04"
    assert parse_date("3.4") == ""          # 연도를 모르면 비움
    assert parse_date("2025.2.30") == ""    # 없는 날짜


def test_people_and_header():
    assert parse_people("직원 등 12명") == 12
    assert parse_people("8") == 8
    assert parse_people("-") is None
    h = map_header(["연번", "집행일시", "집행장소", "집행목적", "대상인원", "집행금액(원)", "결제방법"])
    assert h == {"date": 1, "place": 2, "purpose": 3, "people": 4, "amount": 5, "method": 6}
    assert map_header(["2025년 3월 시장 업무추진비"]) is None


def test_clean_place():
    assert clean_place("(주)상남 한정식(상남점) 외 1곳") == ("상남 한정식", "상남점")
    assert clean_place("가나식당, 다라카페") == ("가나식당", "")
    assert clean_place("㈜마바횟집") == ("마바횟집", "")
    assert place_key("가나 식당") == place_key("가나식당")
    assert not is_food("○○꽃집", "축하 화분")
    assert not is_food("가나식당", "근조화환 구입")
    assert is_food("가나식당", "업무협의 간담회")
    assert guess_category("가나돼지국밥") == "국밥·면·탕"
    assert guess_category("가나소고기국밥") == "국밥·면·탕"
    assert guess_category("가나", "음식점 > 중식 > 중국요리") == "중식"


def test_dept_from_filename():
    assert dept_from_filename("2025년 3월 업무추진비 집행내역__부시장 업무추진비(3월).pdf") == "부시장"
    assert dept_from_filename("2025년 3월 시장 업무추진비 집행내역__본문.html") == "시장"


def test_records_skip_totals_and_carry_header():
    t1 = [["2025년 3월 시장 업무추진비"], ["일시", "장소", "목적", "인원", "금액"],
          ["3.4", "가나식당", "간담회", "5명", "150,000"]]
    t2 = [["3.10", "다라국밥", "격려", "4", "80,000"], ["합계", "", "", "", "230,000"]]
    recs = table_records([t1, t2], source="창원시청", file="2025년 3월__시장.xlsx")
    assert [(r.date, r.place, r.people, r.amount) for r in recs] == [
        ("2025-03-04", "가나식당", 5, 150000), ("2025-03-10", "다라국밥", 4, 80000)]
    assert recs[0].dept == "시장"


def test_html_and_hwpx_tables(tmp_path):
    html = "<table><tr><th>일자</th><th colspan=2>사용처</th></tr><tr><td>1</td><td>가</td><td>나</td></tr></table>"
    assert html_tables(html) == [[["일자", "사용처", ""], ["1", "가", "나"]]]

    ns = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
    xml = (f'<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" {ns}><hp:p><hp:run><hp:tbl>'
           '<hp:tr><hp:tc><hp:subList><hp:p><hp:run><hp:t>장소</hp:t></hp:run></hp:p></hp:subList></hp:tc>'
           '<hp:tc><hp:subList><hp:p><hp:run><hp:t>금액</hp:t></hp:run></hp:p></hp:subList></hp:tc></hp:tr>'
           '<hp:tr><hp:tc><hp:subList><hp:p><hp:run><hp:t>가나식당</hp:t></hp:run></hp:p></hp:subList></hp:tc>'
           '<hp:tc><hp:subList><hp:p><hp:run><hp:t>10,000</hp:t></hp:run></hp:p></hp:subList></hp:tc></hp:tr>'
           '</hp:tbl></hp:run></hp:p></hs:sec>')
    p = tmp_path / "a.hwpx"
    with zipfile.ZipFile(p, "w") as z:
        z.writestr("Contents/section0.xml", xml)
    assert read_tables(p) == [[["장소", "금액"], ["가나식당", "10,000"]]]


def test_pick_best_prefers_changwon_food():
    docs = [
        {"place_name": "가나식당", "address_name": "부산 해운대구", "category_group_code": "FD6"},
        {"place_name": "가나식당 주차장", "address_name": "경남 창원시 성산구", "category_group_code": "PK6"},
        {"place_name": "가나식당", "address_name": "경남 창원시 의창구", "category_group_code": "FD6"},
    ]
    assert pick_best("가나 식당", docs)["address_name"] == "경남 창원시 의창구"
    assert pick_best("없는집", docs) is None


def test_tiers():
    scores = list(range(100, 0, -1))
    visits = [10] * 100
    t = assign_tiers(scores, visits)
    assert [t.count(i) for i in range(1, 6)] == [5, 10, 20, 30, 35]
    # 1건뿐인 곳은 점수가 높아도 4티어
    assert assign_tiers([99, 1, 1], [1, 5, 5])[0] == 4


def test_build_places_groups_and_scores():
    def row(key, d, dept):
        return {"key": key, "name": key, "branch": "", "source": "시청", "dept": dept, "date": d,
                "purpose": "", "people": 4, "amount": 100000, "geo": None, "category": "기타"}
    rows = [row("a", "2026-11-01", "시장"), row("a", "2026-10-01", "부시장"),
            row("b", "2024-01-01", "시장"), row("b", "2024-02-01", "시장")]
    ps = {p["id"]: p for p in build_places(rows, today=date(2026, 11, 30))}
    assert ps["a"]["visits"] == 2 and ps["a"]["who_count"] == 2 and ps["a"]["per_head"] == 25000
    assert ps["a"]["score"] > ps["b"]["score"]   # 최근·여러 부서가 더 높다


def test_dept_column_overrides_filename():
    t = [["집행주체", "일자", "장소", "금액"], ["행정국장", "2025-03-04", "가나식당", "50,000"]]
    recs = table_records([t], source="창원시청", file="정보공개청구 결과.xlsx")
    assert recs[0].dept == "행정국장"


def test_title_month():
    from mjlib.collect import title_month
    assert title_month("(성산도서관과)2026년 11월 업무추진비 집행내역") == "2026-11"
    assert title_month("(진해구 웅동1동) 2025년 7~12월 업무추진비") == "2025-12"
    assert title_month("(안전건설과) 2025년 10월~12월  업무추진비") == "2025-12"
    assert title_month("(가정복지과) 2024.12월 업무추진비") == "2024-12"
    assert title_month("업무추진비 공개") == ""


def test_ocr_cleanups():
    from mjlib.ocr import tidy
    from mjlib.records import parse_int
    assert tidy("토 담 갈 비 찜") == "토담갈비찜"
    assert tidy("해 쉬 커피 합 성 동 롯 데 캐 슬 점") == "해쉬커피합성동롯데캐슬점"
    assert parse_int("140.000") == 140000
    assert parse_int("1,430,000") == 1430000
    assert parse_people("_ 4") == 4
