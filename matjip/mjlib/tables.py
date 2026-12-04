"""공개 파일(엑셀·CSV·PDF·HWPX·HWP·HTML)에서 표를 꺼낸다.

모든 형식을 '표 목록'으로 바꾼다. 표 하나 = 행 목록, 행 하나 = 칸 문자열 목록.
어떤 칸이 날짜·장소·금액인지는 records.py가 머리글을 보고 판단한다.
"""
from __future__ import annotations

import csv
import io
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

Table = list[list[str]]

SUPPORTED = {".xlsx", ".xlsm", ".xls", ".csv", ".pdf", ".hwpx", ".hwp", ".html", ".htm"}


def _cell(v) -> str:
    if v is None:
        return ""
    if hasattr(v, "strftime"):  # 엑셀 날짜 칸
        return v.strftime("%Y-%m-%d %H:%M") if getattr(v, "hour", 0) or getattr(v, "minute", 0) else v.strftime("%Y-%m-%d")
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return re.sub(r"\s+", " ", str(v)).strip()


def read_tables(path: Path) -> list[Table]:
    ext = path.suffix.lower()
    if ext in (".xlsx", ".xlsm"):
        return _xlsx(path)
    if ext == ".xls":
        return _xls(path)
    if ext == ".csv":
        return _csv(path)
    if ext == ".pdf":
        return _pdf(path)
    if ext == ".hwpx":
        return _hwpx(path)
    if ext == ".hwp":
        return _hwp(path)
    if ext in (".html", ".htm"):
        return html_tables(_decode(path.read_bytes()))
    raise ValueError(f"지원하지 않는 형식: {path.name}")


def _decode(b: bytes) -> str:
    for enc in ("utf-8-sig", "cp949", "euc-kr"):
        try:
            return b.decode(enc)
        except UnicodeDecodeError:
            pass
    return b.decode("utf-8", errors="replace")


def _xlsx(path: Path) -> list[Table]:
    import openpyxl

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    out = []
    for ws in wb.worksheets:
        rows = [[_cell(c) for c in r] for r in ws.iter_rows(values_only=True)]
        rows = [r for r in rows if any(r)]
        if rows:
            out.append(rows)
    return out


def _xls(path: Path) -> list[Table]:
    import xlrd

    wb = xlrd.open_workbook(str(path))
    out = []
    for sh in wb.sheets():
        rows = []
        for i in range(sh.nrows):
            r = []
            for j in range(sh.ncols):
                c = sh.cell(i, j)
                if c.ctype == xlrd.XL_CELL_DATE:
                    r.append(_cell(xlrd.xldate.xldate_as_datetime(c.value, wb.datemode)))
                else:
                    r.append(_cell(c.value))
            if any(r):
                rows.append(r)
        if rows:
            out.append(rows)
    return out


def _csv(path: Path) -> list[Table]:
    text = _decode(path.read_bytes())
    rows = [[_cell(c) for c in r] for r in csv.reader(io.StringIO(text))]
    return [[r for r in rows if any(r)]]


OCR_CACHE = Path(__file__).resolve().parents[1] / "cache" / "ocr"


def _pdf(path: Path) -> list[Table]:
    """글자가 든 PDF는 표를 바로 읽고, 스캔본은 OCR한다(결과는 cache/ocr에 저장)."""
    import hashlib
    import json

    key = hashlib.sha1(path.read_bytes()).hexdigest()
    cached = OCR_CACHE / f"{key}.json"
    if cached.exists():
        return json.loads(cached.read_text(encoding="utf-8"))
    out, used_ocr = _pdf_read(path)
    if used_ocr:
        OCR_CACHE.mkdir(parents=True, exist_ok=True)
        cached.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out


def _pdf_read(path: Path) -> tuple[list[Table], bool]:
    import pdfplumber

    from . import ocr

    used_ocr = False

    out = []
    with pdfplumber.open(path) as pdf:
        for page in pdf.pages:
            if not page.chars:  # 글자가 없는 쪽 = 스캔 그림 → OCR
                if not ocr.available():
                    raise RuntimeError("스캔한 PDF입니다. 글자 인식(OCR)을 하려면 tesseract(한국어)를 설치하세요.")
                used_ocr = True
                t = ocr.page_table(page.to_image(resolution=ocr.DPI).original)
                if t:
                    out.append(t)
                continue
            for t in page.extract_tables():
                rows = [[_cell(c) for c in r] for r in t]
                rows = [r for r in rows if any(r)]
                if rows:
                    out.append(rows)
    return out, used_ocr


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _hwpx(path: Path) -> list[Table]:
    out = []
    with zipfile.ZipFile(path) as z:
        names = sorted(n for n in z.namelist() if re.match(r"Contents/section\d+\.xml$", n))
        for n in names:
            root = ET.fromstring(z.read(n))
            for tbl in root.iter():
                if _local(tbl.tag) != "tbl":
                    continue
                rows = []
                for tr in tbl:
                    if _local(tr.tag) != "tr":
                        continue
                    row = []
                    for tc in tr:
                        if _local(tc.tag) != "tc":
                            continue
                        texts = [t.text or "" for t in tc.iter() if _local(t.tag) == "t"]
                        row.append(_cell(" ".join(texts)))
                        # 가로로 합친 칸은 빈 칸으로 채워 열 위치를 맞춘다
                        for sp in tc.iter():
                            if _local(sp.tag) == "cellSpan":
                                row.extend([""] * (int(sp.get("colSpan", "1")) - 1))
                    if any(row):
                        rows.append(row)
                if rows:
                    out.append(rows)
    return out


def _hwp(path: Path) -> list[Table]:
    """옛 한글(.hwp)은 pyhwp의 hwp5html로 HTML로 바꿔서 읽는다."""
    exe = shutil.which("hwp5html")
    if not exe:
        raise RuntimeError(
            f"{path.name}: .hwp를 읽으려면 'pip install pyhwp'가 필요합니다. "
            "또는 한글에서 '다른 이름으로 저장 → HWPX/PDF'로 바꿔 raw 폴더에 넣으세요."
        )
    with tempfile.TemporaryDirectory() as d:
        subprocess.run([exe, "--output", d, str(path)], check=True, capture_output=True)
        tables = []
        for f in Path(d).rglob("*.xhtml"):
            tables += html_tables(_decode(f.read_bytes()))
        return tables


def html_tables(html: str) -> list[Table]:
    from bs4 import BeautifulSoup

    soup = BeautifulSoup(html, "lxml")
    out = []
    for t in soup.find_all("table"):
        if t.find("table"):  # 레이아웃용 바깥 표는 건너뛴다
            continue
        rows = []
        for tr in t.find_all("tr"):
            row = []
            for c in tr.find_all(["td", "th"]):
                row.append(_cell(c.get_text(" ")))
                row.extend([""] * (int(c.get("colspan", 1) or 1) - 1))
            if any(row):
                rows.append(row)
        if rows:
            out.append(rows)
    return out
