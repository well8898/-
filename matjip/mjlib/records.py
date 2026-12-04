"""표 → 집행 건(레코드). 머리글 낱말로 열의 뜻을 알아낸다."""
from __future__ import annotations

import re
from dataclasses import dataclass, asdict
from datetime import date
from pathlib import Path

from .tables import Table

# 열 이름 후보. 앞에 있는 낱말일수록 우선한다.
COLUMNS = {
    "date": ["집행일시", "사용일시", "집행일자", "사용일자", "일시", "일자", "날짜", "사용일", "집행일"],
    "place": ["사용장소", "집행장소", "사용처", "가맹점", "거래처", "업소명", "상호", "업체", "장소", "집행처"],
    "purpose": ["집행목적", "사용목적", "집행내용", "사용내용", "목적", "내용", "사유", "건명"],
    "people": ["대상인원", "인원", "대상자", "집행대상", "대상", "참석"],
    "amount": ["집행금액", "사용금액", "집행액", "사용액", "금액"],
    "method": ["결제방법", "결제수단", "집행방법", "사용방법", "결제", "지급방법"],
    "dept": ["집행주체", "집행자", "사용자", "부서명", "부서", "직위", "소속"],
}


@dataclass
class Record:
    source: str      # 기관 (창원시청 등)
    dept: str        # 집행 주체 (시장, 부시장, ○○국 …), 파일 이름에서 추정
    date: str        # YYYY-MM-DD, 모르면 ""
    place: str       # 적힌 그대로의 장소
    purpose: str
    people: int | None
    amount: int | None
    method: str
    file: str

    def as_dict(self):
        return asdict(self)


def _norm(s: str) -> str:
    return re.sub(r"[\s()\[\]·/]", "", s)


def map_header(row: list[str]) -> dict[str, int] | None:
    """머리글 행이면 {열 뜻: 위치}를, 아니면 None을 돌려준다."""
    cells = [_norm(c) for c in row]
    found: dict[str, int] = {}
    for key, words in COLUMNS.items():
        best = None
        for rank, w in enumerate(words):
            for i, c in enumerate(cells):
                if c and w in c and len(c) <= 12 and i not in found.values():
                    if best is None or rank < best[0]:
                        best = (rank, i)
                    break
        if best:
            found[key] = best[1]
    # '금액' 칸이 '대상'처럼 잘못 잡히지 않도록 최소 조건: 장소 + (날짜 또는 금액)
    if "place" in found and ("date" in found or "amount" in found):
        return found
    return None


_YM_FILE = re.compile(r"(20\d{2})\s*[년.\-_ ]\s*(\d{1,2})\s*월?")


def year_month_hint(text: str) -> tuple[int | None, int | None]:
    m = _YM_FILE.search(text)
    if m and 1 <= int(m.group(2)) <= 12:
        return int(m.group(1)), int(m.group(2))
    m = re.search(r"(20\d{2})", text)
    return (int(m.group(1)) if m else None), None


def parse_date(s: str, year: int | None = None, month: int | None = None) -> str:
    s = s.strip()
    m = re.search(r"(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})", s)
    if m:
        y, mo, d = map(int, m.groups())
    else:
        m = re.search(r"(?<!\d)(\d{2})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})(?!\d)", s)
        if m and year and int(m.group(1)) == year % 100:
            y, mo, d = 2000 + int(m.group(1)), int(m.group(2)), int(m.group(3))
        else:
            m = re.search(r"(?<!\d)(\d{1,2})\s*[.\-/월]\s*(\d{1,2})(?!\d)", s)
            if m and year:
                y, mo, d = year, int(m.group(1)), int(m.group(2))
            else:
                m = re.fullmatch(r"(\d{1,2})\s*일?(\s.*)?", s)
                if m and year and month:
                    y, mo, d = year, month, int(m.group(1))
                else:
                    return ""
    try:
        return date(y, mo, d).isoformat()
    except ValueError:
        return ""


def parse_int(s: str) -> int | None:
    if re.fullmatch(r"\s*\d{1,3}([.,]\d{3})+\s*원?\s*", s):  # '140.000'(OCR) → 140000
        s = re.sub(r"[.,]", "", s)
    s = s.replace(",", "")
    m = re.search(r"\d+", s)
    return int(m.group()) if m else None


def parse_people(s: str) -> int | None:
    m = re.search(r"(\d+)\s*(명|인)", s)
    if m:
        return int(m.group(1))
    nums = re.findall(r"\d+", s)
    return int(nums[0]) if len(nums) == 1 and re.fullmatch(r"[\d,\s_.\-|]+", s) else None


def _dept_text(stem: str) -> str:
    stem = re.sub(r"20\d{2}\s*[년.\-_]?\s*(\d{1,2}\s*월)?", " ", stem)
    stem = re.sub(r"\d{1,2}\s*월(분)?", " ", stem)
    stem = re.sub(r"\[[^\]]*\]|\d+", " ", stem)
    stem = re.sub(r"(업무추진비|집행내역|사용내역|집행현황|공개|현황|내역|본문|첨부|파일|분|\(|\)|_|-|\.)", " ", stem)
    return re.sub(r"\s+", " ", stem).strip()


def dept_from_filename(name: str) -> str:
    """'2025년 3월 업무추진비__부시장 업무추진비(3월).pdf' → '부시장'.
    수집기가 붙인 '게시글 제목__첨부파일 이름' 꼴이면 파일 이름을 먼저 보고, 비면 제목을 본다."""
    parts = Path(name).stem.split("__")
    for part in reversed(parts):
        d = _dept_text(part)
        if d:
            return d
    return "미상"


def table_records(tables: list[Table], *, source: str, file: str, dept: str | None = None,
                  hint_text: str = "") -> list[Record]:
    year, month = year_month_hint(hint_text or file)
    dept = dept or dept_from_filename(file)
    out: list[Record] = []
    header: dict[str, int] | None = None
    width = 0
    for t in tables:
        start = 0
        for i, row in enumerate(t[:6]):
            h = map_header(row)
            if h:
                header, width, start = h, len(row), i + 1
                break
        else:
            # 머리글 없는 표: 앞 표(PDF 다음 쪽)와 열 수가 같으면 이어진 표로 본다
            if not header or abs(len(t[0]) - width) > 1:
                continue
        for row in t[start:]:
            if map_header(row):
                continue

            def g(k):
                i = header.get(k)
                return row[i] if i is not None and i < len(row) else ""

            place = g("place")
            if not place or re.search(r"^(계|합계|소계|총계)$", _norm(place)):
                continue
            if re.search(r"(합계|소계|총계)", _norm(g("date"))):
                continue
            out.append(Record(
                source=source, dept=g("dept") or dept,
                date=parse_date(g("date"), year, month),
                place=place, purpose=g("purpose"),
                people=parse_people(g("people")), amount=parse_int(g("amount")),
                method=g("method"), file=file,
            ))
    return out
